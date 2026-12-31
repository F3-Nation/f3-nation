import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkGitState } from "./migrate-guards";
import {
  afterMigrationSteps,
  describeFailure,
  findMainRemote,
  ignoreCleanupError,
  migrationsFingerprint,
  PhaseError,
  readGitState,
  removeSnapshot,
  runCommand,
  snapshotMigrations,
  startRefreshRebuild,
} from "./migrate-remote";

// A throwaway "origin" plus a clone, so the git checks run against real git.
let dir: string;
let clone: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
      // Ignore the developer's own git config (commit signing, hooksPath).
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  }).trim();

const write = (repo: string, file: string, content: string) => {
  const full = path.join(repo, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
};

const commit = (repo: string, file: string, content: string, msg: string) => {
  write(repo, file, content);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", msg);
};

const state = () => readGitState(clone, "origin/main");

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "migrate-guards-"));
  const origin = path.join(dir, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  commit(origin, "packages/db/drizzle/0000_a.sql", "create table a();", "a");
  commit(origin, "README.md", "hi", "readme");
  clone = path.join(dir, "clone");
  git(dir, "clone", "-q", origin, clone);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("readGitState + checkGitState", () => {
  it("main is allowed", () => {
    expect(state()).toEqual({
      differsFromMain: false,
      localChanges: [],
      headOnMain: true,
    });
    expect(checkGitState(state())).toBeNull();
  });

  it("a branch with its own migration is refused (2026-10-08)", () => {
    git(clone, "switch", "-q", "-c", "user_role");
    commit(clone, "packages/db/drizzle/0001_b.sql", "alter table a;", "b");
    expect(state()).toMatchObject({ differsFromMain: true, headOnMain: false });
    expect(checkGitState(state())).toMatch(/not main's/);
  });

  it("a branch that doesn't touch migrations is allowed", () => {
    git(clone, "switch", "-q", "-c", "docs");
    commit(clone, "README.md", "changed", "docs");
    expect(checkGitState(state())).toBeNull();
  });

  it("an older commit of main (a release) is allowed", () => {
    const origin = path.join(dir, "origin");
    commit(origin, "packages/db/drizzle/0001_b.sql", "alter table a;", "b");
    git(clone, "fetch", "-q", "origin");
    // clone's HEAD is still the release commit, behind origin/main.
    expect(state()).toMatchObject({ differsFromMain: true, headOnMain: true });
    expect(checkGitState(state())).toBeNull();
  });

  it("an untracked migration file is refused", () => {
    write(clone, "packages/db/drizzle/0001_new.sql", "x");
    expect(state().localChanges).toEqual([
      "?? packages/db/drizzle/0001_new.sql",
    ]);
    expect(checkGitState(state())).toMatch(/uncommitted or untracked/);
  });

  it("an edited migration file is refused", () => {
    write(clone, "packages/db/drizzle/0000_a.sql", "create table b();");
    expect(checkGitState(state())).toMatch(/uncommitted or untracked/);
  });

  it("a branch that changes the runner code is refused", () => {
    git(clone, "switch", "-q", "-c", "edited_runner");
    commit(clone, "packages/db/src/migrate-remote.ts", "// edited", "edit");
    expect(state()).toMatchObject({ differsFromMain: true, headOnMain: false });
    expect(checkGitState(state())).toMatch(/not main's/);
  });

  it("a branch that changes the root package.json is refused", () => {
    git(clone, "switch", "-q", "-c", "scripts");
    commit(clone, "package.json", '{"scripts":{}}', "scripts");
    expect(checkGitState(state())).toMatch(/not main's/);
  });

  it("uncommitted runner edits are refused, even on main", () => {
    write(clone, "packages/db/src/migrate-guards.ts", "// edited");
    expect(checkGitState(state())).toMatch(/uncommitted or untracked/);
  });

  it("a broken index refuses instead of reading as no changes", () => {
    writeFileSync(path.join(clone, ".git/index"), "x");
    expect(state).toThrow(/git (diff|status) failed/);
  });
});

describe("findMainRemote", () => {
  it("finds the F3-Nation/f3-nation remote by URL, whatever its name", () => {
    git(clone, "remote", "rename", "origin", "fork");
    git(
      clone,
      "remote",
      "add",
      "upstream",
      "https://github.com/F3-Nation/f3-nation.git",
    );
    expect(findMainRemote(clone)).toBe("upstream");
  });

  it("finds none in an unrelated clone", () => {
    expect(findMainRemote(clone)).toBeUndefined();
  });

  it("ignores a lookalike host and a matching push URL", () => {
    git(
      clone,
      "remote",
      "add",
      "evil",
      "https://evil.example/F3-Nation/f3-nation.git",
    );
    git(clone, "remote", "add", "pushonly", "https://evil.example/x.git");
    git(
      clone,
      "remote",
      "set-url",
      "--push",
      "pushonly",
      "https://github.com/F3-Nation/f3-nation.git",
    );
    expect(findMainRemote(clone)).toBeUndefined();
  });
});

describe("migrationsFingerprint", () => {
  it("changes when a migration or the journal changes", () => {
    const folder = path.join(clone, "packages/db/drizzle");
    write(clone, "packages/db/drizzle/meta/_journal.json", "{}");
    const before = migrationsFingerprint(folder);
    expect(migrationsFingerprint(folder)).toBe(before);
    write(clone, "packages/db/drizzle/0000_a.sql", "create table b();");
    const edited = migrationsFingerprint(folder);
    expect(edited).not.toBe(before);
    write(clone, "packages/db/drizzle/meta/_journal.json", '{"x":1}');
    expect(migrationsFingerprint(folder)).not.toBe(edited);
  });
});

describe("snapshotMigrations", () => {
  it("copies exactly what the migrator reads, unaffected by later edits", () => {
    const folder = path.join(clone, "packages/db/drizzle");
    write(clone, "packages/db/drizzle/meta/_journal.json", "{}");
    write(clone, "packages/db/drizzle/notes.md", "not read by the migrator");
    const before = migrationsFingerprint(folder);
    const snapshot = snapshotMigrations(folder);
    try {
      expect(migrationsFingerprint(snapshot)).toBe(before);
      expect(existsSync(path.join(snapshot, "notes.md"))).toBe(false);
      write(clone, "packages/db/drizzle/0000_a.sql", "drop table a;");
      expect(migrationsFingerprint(snapshot)).toBe(before);
      expect(readFileSync(path.join(snapshot, "0000_a.sql"), "utf8")).toBe(
        "create table a();",
      );
    } finally {
      rmSync(snapshot, { recursive: true, force: true });
    }
  });
});

describe("describeFailure", () => {
  // What Drizzle throws for a failed statement: the SQL as the message, the
  // Postgres error as the cause.
  const pgError = Object.assign(new Error('column "x" already exists'), {
    code: "42701",
  });
  const drizzleError = new Error(
    `Failed query: alter table "a" add "x" int;\n${"--\n".repeat(500)}params: `,
    { cause: pgError },
  );

  it("prints the Postgres error under the migrating phase", () => {
    expect(
      describeFailure(new PhaseError("migrating", { cause: drizzleError })),
    ).toEqual([
      expect.stringMatching(/should have rolled back/),
      '  Failed query: alter table "a" add "x" int; ...',
      '  column "x" already exists',
      "    42701",
    ]);
  });

  it("says the migrations were applied when the check afterwards fails", () => {
    expect(
      describeFailure(
        new PhaseError("applied", { cause: new Error("boom") }),
      )[0],
    ).toMatch(/were applied/);
  });

  it("says nothing was changed for an error before migrating", () => {
    expect(describeFailure(new Error("connection dropped"))).toEqual([
      "Stopped before changing anything.",
      "  connection dropped",
    ]);
  });
});

describe("afterMigrationSteps", () => {
  it("after prod, says to rebuild the Staging refresh image", () => {
    const text = afterMigrationSteps("prod").join("\n");
    expect(text).toContain(
      "gh workflow run rebuild-staging-refresh.yml -R F3-Nation/f3-nation --ref main",
    );
    expect(text).toContain("docs/STAGING_REFRESH.md#check-refresh-access");
    expect(text).not.toContain("setup.sh");
  });

  it("after staging, says nothing", () => {
    expect(afterMigrationSteps("staging")).toEqual([]);
  });

  it("after prod, a failed check of applied migrations still says to rebuild", () => {
    const failure = new PhaseError("applied", { cause: new Error("boom") });
    expect(describeFailure(failure, "prod").join("\n")).toContain(
      "gh workflow run rebuild-staging-refresh.yml",
    );
    expect(describeFailure(failure, "staging").join("\n")).not.toContain(
      "rebuild-staging-refresh",
    );
    expect(
      describeFailure(new Error("connection dropped"), "prod").join("\n"),
    ).not.toContain("rebuild-staging-refresh");
    expect(
      describeFailure(
        new PhaseError("migrating", { cause: new Error("boom") }),
        "prod",
      ).join("\n"),
    ).not.toContain("rebuild-staging-refresh");
  });
});

describe("startRefreshRebuild", () => {
  const command =
    "gh workflow run rebuild-staging-refresh.yml -R F3-Nation/f3-nation --ref main";

  it("starts the rebuild workflow on main with gh", () => {
    const calls: string[] = [];
    const text = startRefreshRebuild((cmd, args) => {
      calls.push([cmd, ...args].join(" "));
      return { status: 0, stderr: "" };
    }).join("\n");
    expect(calls).toEqual([command]);
    expect(text).toContain("Started the Staging refresh image rebuild");
    expect(text).toContain(
      "https://github.com/F3-Nation/f3-nation/actions/workflows/rebuild-staging-refresh.yml",
    );
    expect(text).toContain("docs/STAGING_REFRESH.md#check-refresh-access");
    expect(text).not.toContain("setup.sh");
    expect(text).not.toContain("Couldn't");
  });

  it("without gh, says to start it by hand", () => {
    const missing = Object.assign(new Error("spawnSync gh ENOENT"), {
      code: "ENOENT",
    });
    const text = startRefreshRebuild(() => ({
      status: null,
      stderr: "",
      error: missing,
    })).join("\n");
    expect(text).toContain(
      "Couldn't start the Staging refresh image rebuild (gh isn't installed)",
    );
    expect(text).toContain(command);
  });

  it("when gh fails (not logged in), gives its first error line and the command", () => {
    const text = startRefreshRebuild(() => ({
      status: 4,
      stderr:
        "To get started with GitHub CLI, please run:  gh auth login\nmore\n",
    })).join("\n");
    expect(text).toContain(
      "(To get started with GitHub CLI, please run:  gh auth login)",
    );
    expect(text).toContain(command);
  });

  it("runs a command and returns its status and stderr", () => {
    const res = runCommand(process.execPath, [
      "-e",
      "console.error('nope'); process.exit(3)",
    ]);
    expect(res.status).toBe(3);
    expect(res.stderr.trim()).toBe("nope");
    expect(res.error).toBeUndefined();
  });

  it("reports a command that isn't installed", () => {
    const res = runCommand("f3-no-such-command-for-this-test", []);
    expect(res.error).toBeDefined();
    expect(startRefreshRebuild(() => res).join("\n")).toContain(
      "(gh isn't installed)",
    );
  });

  it("never throws, even if running gh throws", () => {
    const text = startRefreshRebuild(() => {
      throw new Error("boom");
    }).join("\n");
    expect(text).toContain(
      "Couldn't start the Staging refresh image rebuild (boom)",
    );
    expect(text).toContain(command);
  });
});

describe("cleanup after a run", () => {
  it("a failed close doesn't replace the result", async () => {
    await expect(
      Promise.reject(new Error("close failed")).catch(ignoreCleanupError),
    ).resolves.toBeUndefined();
  });

  it("removeSnapshot removes the copy and never throws", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "snap-"));
    removeSnapshot(dir);
    expect(existsSync(dir)).toBe(false);
    expect(() => removeSnapshot("bad\0path")).not.toThrow();
  });
});
