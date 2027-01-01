// @vitest-environment node

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const SCRIPTS = [
  {
    name: "cloud-run-env.sh",
    scriptPath: fileURLToPath(
      new URL("../../scripts/cloud-run-env.sh", import.meta.url),
    ),
    serviceName: "identity",
    envFileName: (target: "prod" | "staging") => `.env.cloud-run.${target}`,
  },
] as const;

const GCLOUD_ENV_VARS_LIB = fileURLToPath(
  new URL("../../scripts/lib/gcloud-env-vars.sh", import.meta.url),
);

function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

const STORED_SECRET = "test-better-auth-secret-at-least-32-chars";

function prepareScript(
  config: (typeof SCRIPTS)[number],
  target: "prod" | "staging",
  fileChannel: string | undefined,
  parentEnv: Record<string, string> = {},
  omit: string[] = [],
  extra: string[] = [],
) {
  const root = mkdtempSync(join(tmpdir(), "auth-cloud-run-env-"));
  try {
    const app = join(root, "apps", "auth");
    const script = join(app, "scripts", config.name);
    const libDir = join(app, "scripts", "lib");
    const bin = join(root, "bin");
    const callsFile = join(root, "gcloud-calls.jsonl");
    const recorder = join(root, "record-gcloud.mjs");
    mkdirSync(libDir, { recursive: true });
    mkdirSync(bin);
    copyFileSync(config.scriptPath, script);
    copyFileSync(GCLOUD_ENV_VARS_LIB, join(libDir, "gcloud-env-vars.sh"));

    const envLines = [
      ...(fileChannel === undefined
        ? []
        : [`F3_CHANNEL=${shellQuote(fileChannel)}`]),
      "BETTER_AUTH_URL='https://auth.example.invalid'",
      `BETTER_AUTH_SECRET='${STORED_SECRET}'`,
      "F3_API_AUDIENCE='https://api.example.invalid'",
      "EMAIL_FROM='F3 Nation <noreply@example.invalid>'",
      "DATABASE_PASSWORD='must-not-be-pushed'",
    ]
      .filter((line) => !omit.some((name) => line.startsWith(`${name}=`)))
      .concat(extra, "");
    writeFileSync(join(app, config.envFileName(target)), envLines.join("\n"));

    writeFileSync(
      recorder,
      `import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + "\\n");
const command = args.slice(0, 3).join(" ");
// FAKE_WAIT / FAKE_MARK: {"<command>": "<file>"}. Wait for the file before
// running the command, or create it after, so a test can interleave two runs.
const waitFor = JSON.parse(process.env.FAKE_WAIT ?? "{}")[command];
if (waitFor) {
  const deadline = Date.now() + 8000;
  while (!existsSync(waitFor)) {
    if (Date.now() > deadline) {
      process.stderr.write("fake gcloud: timed out waiting for " + waitFor + "\\n");
      process.exit(2);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
}
const markAfter = JSON.parse(process.env.FAKE_MARK ?? "{}")[command];
process.on("exit", () => {
  if (markAfter) writeFileSync(markAfter, "");
});
if (process.env.FAKE_FAIL === command) {
  process.stderr.write("ERROR: fake failure of " + command + "\\n");
  process.exit(1);
}
// FAKE_STATE_DIR: a Secret Manager shared by every run given the same
// directory. Creating the secret is atomic (mkdir), like the real API.
const state = process.env.FAKE_STATE_DIR;
if (state && args[0] === "secrets" && !args.includes("add-iam-policy-binding")) {
  const secretDir = join(state, "better-auth-secret");
  const versions = () =>
    existsSync(secretDir) ? readdirSync(secretDir).map(Number).sort((a, b) => a - b) : [];
  if (command === "secrets describe better-auth-secret") {
    if (!existsSync(secretDir)) {
      process.stderr.write("ERROR: NOT_FOUND: Secret [better-auth-secret] not found\\n");
      process.exit(1);
    }
  } else if (command === "secrets create better-auth-secret") {
    try {
      mkdirSync(secretDir);
    } catch {
      process.stderr.write("ERROR: ALREADY_EXISTS: Secret [better-auth-secret] already exists\\n");
      process.exit(1);
    }
  } else if (command === "secrets versions add") {
    const next = (versions().at(-1) ?? 0) + 1;
    writeFileSync(join(secretDir, String(next)), readFileSync(0, "utf8"));
  } else if (command === "secrets versions list") {
    const latest = versions().at(-1);
    if (latest) process.stdout.write(latest + "\\n");
  } else if (command === "secrets versions access") {
    process.stdout.write(readFileSync(join(secretDir, String(versions().at(-1))), "utf8"));
  }
  process.exit(0);
}
if (command === "run services describe") {
  if (process.env.FAKE_SERVICE_MISSING) {
    process.stderr.write("ERROR: Cannot find service [identity]: not found\\n");
    process.exit(1);
  }
  const project = args[args.indexOf("--project") + 1];
  process.stdout.write(
    (process.env.FAKE_SERVICE_ACCOUNT ??
      "cloudrun-identity@" + project + ".iam.gserviceaccount.com") + "\\n",
  );
}
if (command === "secrets describe better-auth-secret") {
  if (process.env.FAKE_SECRET_MISSING) {
    process.stderr.write("ERROR: NOT_FOUND: Secret [better-auth-secret] not found\\n");
    process.exit(1);
  }
  if (process.env.FAKE_DESCRIBE_FAILS) {
    process.stderr.write("ERROR: UNAVAILABLE: The service is currently unavailable\\n");
    process.exit(1);
  }
}
if (command === "secrets create better-auth-secret" && process.env.FAKE_CREATE_CONFLICT) {
  process.stderr.write("ERROR: ALREADY_EXISTS: Secret [better-auth-secret] already exists\\n");
  process.exit(1);
}
// By default the secret holds one enabled version with the env file's value.
if (command === "secrets versions list" && !process.env.FAKE_NO_ENABLED_VERSION) {
  process.stdout.write("1\\n");
}
if (command === "secrets versions access") {
  if (process.env.FAKE_SECRET_READ_FAILS) {
    process.stderr.write("ERROR: Permission denied\\n");
    process.exit(1);
  }
  process.stdout.write(process.env.FAKE_STORED_SECRET ?? ${JSON.stringify(STORED_SECRET)});
}
`,
    );
    writeFileSync(
      join(bin, "gcloud"),
      `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(recorder)} "$@"\n`,
      { mode: 0o755 },
    );

    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      HOME: root,
      PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      LC_ALL: "C",
      ...parentEnv,
    };
    const readCalls = () =>
      existsSync(callsFile)
        ? readFileSync(callsFile, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as string[])
        : [];
    const cleanup = () => rmSync(root, { recursive: true, force: true });
    return {
      root,
      script,
      args: [script, "--env", target],
      env,
      readCalls,
      cleanup,
    };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function runScript(...params: Parameters<typeof prepareScript>) {
  const prepared = prepareScript(...params);
  try {
    const result = spawnSync("bash", prepared.args, {
      cwd: prepared.root,
      env: prepared.env,
      encoding: "utf8",
      timeout: 10_000,
    });
    return { ...result, calls: prepared.readCalls() };
  } finally {
    prepared.cleanup();
  }
}

/** Runs the script without blocking, so two runs can overlap. */
function startScript(...params: Parameters<typeof prepareScript>) {
  const prepared = prepareScript(...params);
  return new Promise<{
    status: number | null;
    stderr: string;
    calls: string[][];
  }>((resolve, reject) => {
    const child: ChildProcessWithoutNullStreams = spawn("bash", prepared.args, {
      cwd: prepared.root,
      env: prepared.env,
      stdio: "pipe",
      timeout: 12_000,
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.stdout.resume();
    child.on("error", (error: Error) => {
      prepared.cleanup();
      reject(error);
    });
    child.on("close", (status: number | null) => {
      const calls = prepared.readCalls();
      prepared.cleanup();
      resolve({ status, stderr, calls });
    });
  });
}

const commandsOf = (calls: string[][]) =>
  calls.map((args) => args.slice(0, 3).join(" "));

function storedVersions(stateDir: string) {
  const dir = join(stateDir, "better-auth-secret");
  return existsSync(dir)
    ? readdirSync(dir)
        .sort((a, b) => Number(a) - Number(b))
        .map((name) => readFileSync(join(dir, name), "utf8"))
    : [];
}

describe.each(SCRIPTS)("$name channel guards", (config) => {
  beforeAll(() => {
    const probe = spawnSync("bash", ["-c", "echo ${BASH_VERSINFO[0]}"], {
      encoding: "utf8",
      timeout: 5_000,
    });
    const version = probe.error ? "" : probe.stdout.trim();
    const major = Number(version);
    if (
      probe.error ||
      probe.status !== 0 ||
      probe.signal !== null ||
      !Number.isInteger(major) ||
      major < 4
    ) {
      const found = Number.isInteger(major) && major > 0 ? major : "none";
      throw new Error(
        `cloud-run-env tests need Bash 4+ first on PATH (found ${found}); see docs/LOCAL_DEV_DOCKER.md#bash-for-deployment-helper-tests`,
      );
    }
  });

  it.each(["prod", "staging"] as const)(
    "allows matching %s configuration to update the intended service",
    (target) => {
      const result = runScript(config, target, target);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      const update = result.calls.find(
        (args) => args.slice(0, 3).join(" ") === "run services update",
      );
      expect(update).toBeDefined();
      expect(update).toContain(config.serviceName);
      expect(update?.[update.indexOf("--project") + 1]).toBe(
        target === "prod" ? "f3nation-identity" : "f3nation-identity-staging",
      );
      expect(update?.[update.indexOf("--update-env-vars") + 1]).toContain(
        `F3_CHANNEL=${target}`,
      );
    },
    // Above runScript's own limit, so a slow runner gets all of it and a hung
    // script fails on result.error.
    15_000,
  );

  it.each([
    ["prod", "staging"],
    ["staging", "prod"],
    ["prod", undefined],
    ["staging", undefined],
    ["prod", ""],
    ["staging", ""],
    ["prod", "development"],
  ] as const)(
    "exits non-zero for --env %s when file F3_CHANNEL is %j without calling gcloud",
    (target, fileChannel) => {
      const result = runScript(config, target, fileChannel);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`must be '${target}'`);
      expect(result.calls).toEqual([]);
    },
  );

  it("ignores an inherited shell F3_CHANNEL when the env file omits it", () => {
    const result = runScript(config, "prod", undefined, {
      F3_CHANNEL: "prod",
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must be 'prod'");
    expect(result.calls).toEqual([]);
  });

  it.each([
    "BETTER_AUTH_URL",
    "BETTER_AUTH_SECRET",
    "F3_API_AUDIENCE",
    "EMAIL_FROM",
  ])("exits non-zero without calling gcloud when %s is missing", (name) => {
    const result = runScript(config, "staging", "staging", {}, [name]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${name} is not set`);
    expect(result.calls).toEqual([]);
  });

  it("exits non-zero without calling gcloud when BETTER_AUTH_SECRET is short", () => {
    const result = runScript(
      config,
      "staging",
      "staging",
      {},
      ["BETTER_AUTH_SECRET"],
      ["BETTER_AUTH_SECRET='only-31-characters-long-secret!'"],
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("at least 32 characters");
    expect(result.calls).toEqual([]);
  });

  it("stops before granting anything when the service doesn't exist", () => {
    const result = runScript(config, "staging", "staging", {
      FAKE_SERVICE_MISSING: "1",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("does not exist");
    const writes = result.calls.filter(
      (args) =>
        args[0] === "secrets" ||
        args.slice(0, 3).join(" ") === "run services update",
    );
    expect(writes).toEqual([]);
  });

  it.each([
    ["another account", "other@example.invalid", "runs as other@"],
    ["no account of its own", "", "the default Compute Engine account"],
  ])(
    "stops before changing anything when the service has %s",
    (_case, account, message) => {
      const result = runScript(config, "staging", "staging", {
        FAKE_SERVICE_ACCOUNT: account,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.stderr).toContain(
        "--service-account=cloudrun-identity@f3nation-identity-staging.iam.gserviceaccount.com",
      );
      expect(result.calls.map((args) => args.slice(0, 3).join(" "))).toEqual([
        "run services describe",
      ]);
    },
  );

  it("refuses to replace a stored BETTER_AUTH_SECRET and destroys no version", () => {
    const result = runScript(config, "staging", "staging", {
      FAKE_STORED_SECRET: "a-different-secret-already-in-secret-manager",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ROTATE_BETTER_AUTH_SECRET=1");
    const changes = result.calls.filter((args) =>
      ["secrets versions add", "secrets versions destroy"].includes(
        args.slice(0, 3).join(" "),
      ),
    );
    expect(changes).toEqual([]);
    expect(
      result.calls.some(
        (args) => args.slice(0, 3).join(" ") === "run services update",
      ),
    ).toBe(false);
  });

  it("stops when the stored BETTER_AUTH_SECRET can't be read", () => {
    const result = runScript(config, "staging", "staging", {
      FAKE_STORED_SECRET: "a-different-secret-already-in-secret-manager",
      FAKE_SECRET_READ_FAILS: "1",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Could not read better-auth-secret");
    const commands = result.calls.map((args) => args.slice(0, 3).join(" "));
    expect(commands).not.toContain("secrets versions add");
    expect(commands).not.toContain("run services update");
  });

  it.each([
    ["the lookup fails", { FAKE_DESCRIBE_FAILS: "1" }, "Could not look up"],
    [
      "someone else creates the secret first",
      { FAKE_SECRET_MISSING: "1", FAKE_CREATE_CONFLICT: "1" },
      "Could not create",
    ],
  ])(
    "stops without adding a version when %s",
    (_case, env: Record<string, string>, message) => {
      const result = runScript(config, "staging", "staging", env);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      const commands = result.calls.map((args) => args.slice(0, 3).join(" "));
      expect(commands).not.toContain("secrets versions add");
      expect(commands).not.toContain("run services update");
    },
  );

  it("creates a missing secret with its first version", () => {
    const result = runScript(config, "staging", "staging", {
      FAKE_SECRET_MISSING: "1",
    });
    expect(result.status).toBe(0);
    const commands = result.calls.map((args) => args.slice(0, 3).join(" "));
    expect(commands).toContain("secrets create better-auth-secret");
    expect(commands).toContain("secrets versions add");
    expect(commands).toContain("run services update");
  });

  it("adds a new version for a planned rotation and keeps the old ones", () => {
    const result = runScript(config, "staging", "staging", {
      FAKE_STORED_SECRET: "a-different-secret-already-in-secret-manager",
      ROTATE_BETTER_AUTH_SECRET: "1",
    });
    expect(result.status).toBe(0);
    const commands = result.calls.map((args) => args.slice(0, 3).join(" "));
    expect(commands).toContain("secrets versions add");
    expect(commands).not.toContain("secrets versions destroy");
  });

  it("leaves a stored secret with the same value alone", () => {
    const result = runScript(config, "staging", "staging");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Value is unchanged");
    expect(commandsOf(result.calls)).not.toContain("secrets versions add");
  });

  describe("a secret with no enabled version", () => {
    const stateDirs: string[] = [];
    const newState = () => {
      const dir = mkdtempSync(join(tmpdir(), "auth-fake-secret-manager-"));
      stateDirs.push(dir);
      return dir;
    };
    afterEach(() => {
      for (const dir of stateDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("stops after an interrupted setup until recovery is asked for", () => {
      const state = newState();

      // The first run creates the secret, then stops before its value is in.
      const interrupted = runScript(config, "staging", "staging", {
        FAKE_STATE_DIR: state,
        FAKE_FAIL: "secrets versions add",
      });
      expect(interrupted.status).toBe(1);
      expect(commandsOf(interrupted.calls)).toContain(
        "secrets create better-auth-secret",
      );
      expect(storedVersions(state)).toEqual([]);

      // Running it again doesn't quietly finish the job.
      const rerun = runScript(config, "staging", "staging", {
        FAKE_STATE_DIR: state,
      });
      expect(rerun.status).toBe(1);
      expect(rerun.stderr).toContain("has no enabled version");
      expect(rerun.stderr).toContain("RECOVER_BETTER_AUTH_SECRET=1");
      expect(rerun.stderr).toContain("identity.jwks");
      expect(commandsOf(rerun.calls)).not.toContain("secrets versions add");
      expect(commandsOf(rerun.calls)).not.toContain("run services update");
      expect(storedVersions(state)).toEqual([]);

      // A planned rotation isn't a recovery.
      const rotate = runScript(config, "staging", "staging", {
        FAKE_STATE_DIR: state,
        ROTATE_BETTER_AUTH_SECRET: "1",
      });
      expect(rotate.status).toBe(1);
      expect(storedVersions(state)).toEqual([]);

      const recovered = runScript(config, "staging", "staging", {
        FAKE_STATE_DIR: state,
        RECOVER_BETTER_AUTH_SECRET: "1",
      });
      expect(recovered.status).toBe(0);
      expect(storedVersions(state)).toEqual([STORED_SECRET]);
      expect(commandsOf(recovered.calls)).toContain("run services update");

      // Once it holds a value, the flag has nothing left to recover.
      const after = runScript(config, "staging", "staging", {
        FAKE_STATE_DIR: state,
        RECOVER_BETTER_AUTH_SECRET: "1",
      });
      expect(after.status).toBe(0);
      expect(commandsOf(after.calls)).not.toContain("secrets versions add");
      expect(storedVersions(state)).toEqual([STORED_SECRET]);
    }, 30_000);

    it("stops when its versions were disabled, without adding one", () => {
      const result = runScript(config, "staging", "staging", {
        FAKE_NO_ENABLED_VERSION: "1",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("gcloud secrets versions enable");
      expect(commandsOf(result.calls)).not.toContain("secrets versions add");
      expect(commandsOf(result.calls)).not.toContain("run services update");
    });
  });

  describe("two runs at once", () => {
    const OTHER_SECRET = "a-second-operators-secret-of-32-chars-plus";
    let state: string;
    afterEach(() => rmSync(state, { recursive: true, force: true }));

    it("leaves one value when both find no secret", async () => {
      state = mkdtempSync(join(tmpdir(), "auth-fake-secret-manager-"));
      const mark = (name: string) => join(state, `${name}.mark`);
      // Both look the secret up before either creates it.
      const [first, second] = await Promise.all([
        startScript(config, "staging", "staging", {
          FAKE_STATE_DIR: state,
          FAKE_MARK: JSON.stringify({
            "secrets describe better-auth-secret": mark("a-looked"),
          }),
          FAKE_WAIT: JSON.stringify({
            "secrets create better-auth-secret": mark("b-looked"),
          }),
        }),
        startScript(
          config,
          "staging",
          "staging",
          {
            FAKE_STATE_DIR: state,
            FAKE_MARK: JSON.stringify({
              "secrets describe better-auth-secret": mark("b-looked"),
            }),
            FAKE_WAIT: JSON.stringify({
              "secrets create better-auth-secret": mark("a-looked"),
            }),
          },
          ["BETTER_AUTH_SECRET"],
          [`BETTER_AUTH_SECRET='${OTHER_SECRET}'`],
        ),
      ]);

      const runs = [first, second];
      expect(runs.map((run) => run.status).sort()).toEqual([0, 1]);
      const loser = runs.find((run) => run.status === 1)!;
      expect(loser.stderr).toContain("Could not create");
      expect(commandsOf(loser.calls)).not.toContain("secrets versions add");
      expect(storedVersions(state)).toHaveLength(1);
    }, 30_000);

    it("stops the second run while the first is adding the value", async () => {
      state = mkdtempSync(join(tmpdir(), "auth-fake-secret-manager-"));
      const mark = (name: string) => join(state, `${name}.mark`);
      // The first run has created the secret but not added its value when
      // the second one looks.
      const first = startScript(config, "staging", "staging", {
        FAKE_STATE_DIR: state,
        FAKE_MARK: JSON.stringify({
          "secrets create better-auth-secret": mark("created"),
        }),
        FAKE_WAIT: JSON.stringify({
          "secrets versions add": mark("second-listed"),
        }),
      });
      const second = startScript(
        config,
        "staging",
        "staging",
        {
          FAKE_STATE_DIR: state,
          FAKE_WAIT: JSON.stringify({
            "secrets describe better-auth-secret": mark("created"),
          }),
          FAKE_MARK: JSON.stringify({
            "secrets versions list": mark("second-listed"),
          }),
        },
        ["BETTER_AUTH_SECRET"],
        [`BETTER_AUTH_SECRET='${OTHER_SECRET}'`],
      );
      const [a, b] = await Promise.all([first, second]);

      expect(a.status).toBe(0);
      expect(b.status).toBe(1);
      expect(b.stderr).toContain("has no enabled version");
      expect(commandsOf(b.calls)).not.toContain("secrets versions add");
      expect(commandsOf(b.calls)).not.toContain("run services update");
      expect(storedVersions(state)).toEqual([STORED_SECRET]);
    }, 30_000);
  });

  it("pushes only its own secret and removes variables it no longer reads", () => {
    const result = runScript(config, "staging", "staging", {
      FAKE_SECRET_MISSING: "1",
    });
    expect(result.status).toBe(0);
    const pushed = result.calls
      .filter((args) => args.slice(0, 3).join(" ") === "secrets versions add")
      .map((args) => args[3]);
    expect(pushed).toEqual(["better-auth-secret"]);

    const update = result.calls.find(
      (args) => args.slice(0, 3).join(" ") === "run services update",
    )!;
    const flag = (name: string) => update[update.indexOf(name) + 1];
    expect(flag("--update-env-vars")).toContain(
      "BETTER_AUTH_URL=https://auth.example.invalid",
    );
    expect(flag("--update-env-vars")).toContain(
      "F3_API_AUDIENCE=https://api.example.invalid",
    );
    expect(flag("--update-secrets")?.split(",").sort()).toEqual([
      "BETTER_AUTH_SECRET=better-auth-secret:latest",
      "DATABASE_HOST=database-host:latest",
      "DATABASE_NAME=database-name:latest",
      "DATABASE_PASSWORD=database-password:latest",
      "DATABASE_USER=database-user:latest",
      "EMAIL_SERVER=email-server:latest",
    ]);
    expect(flag("--remove-env-vars")?.split(",")).toEqual([
      "AUTH_USE_BETTER_AUTH",
      "NEXTAUTH_URL",
      "NEXT_PUBLIC_AUTH_URL",
      "NEXT_PUBLIC_API_URL",
      "APPS_DIRECTORY_ENABLED",
      "APPS_DIRECTORY_URL",
    ]);
    expect(flag("--remove-secrets")?.split(",")).toEqual([
      "AUTH_SECRET",
      "AUTH_JWT_PRIVATE_KEY",
      "API_KEY",
    ]);
  });
});
