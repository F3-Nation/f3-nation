/**
 * `pnpm db:migrate:staging` / `pnpm db:migrate:prod`: apply main's pending
 * migrations to staging or prod, with guards (migrate-guards.ts).
 *
 * Never reads packages/db/.env. The migration login's URL comes from Google
 * Secret Manager (MIGRATE_DATABASE_URL_STAGING / MIGRATE_DATABASE_URL_PROD in
 * project f3data, read with your own gcloud login) and is never printed.
 * Overrides, for unusual cases: MIGRATE_DATABASE_URL (use this URL instead),
 * MIGRATE_SECRET / MIGRATE_SECRET_PROJECT (read a different secret).
 *
 * In order, refusing with what to do at the first failure:
 *   1. run by a person in a terminal (it asks for confirmation);
 *   2. packages/db (the migrations and this runner) and the root package.json
 *      are main's (git fetch first), with no local changes;
 *   3. the URL names exactly f3_staging / f3_prod, so the migrations table
 *      is the one the environment has always used;
 *   4. read-only: the server's current_database() is that database, the login
 *      owns the schema objects, and the database's migration rows agree with
 *      main's journal (planMigrations);
 *   5. shows the pending migrations and asks you to type the database name.
 * Then it runs Drizzle's migrator, which applies them in one transaction.
 * After prod, it starts the Staging refresh image rebuild with your gh login
 * (startRefreshRebuild), or prints the command when it can't.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate as migrator } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

import type {
  AppliedRow,
  GitState,
  JournalEntry,
  RemoteEnvironment,
} from "./migrate-guards";
import {
  checkGitState,
  checkPlan,
  confirmationMatches,
  connectionHint,
  DEFAULT_SECRET_PROJECT,
  ENVIRONMENTS,
  isMainRepoUrl,
  planMigrations,
} from "./migrate-guards";
import { migrationsDatabaseName, postgresArgs } from "./utils/functions";

const MIGRATIONS_DIR = path.resolve(__dirname, "../drizzle");
/**
 * What must be main's: the migrations, and the code that applies them (this
 * runner, everything it imports from the package, the package's scripts) plus
 * the root package.json that defines `pnpm db:migrate:*`.
 */
export const GUARDED_PATHS = ["packages/db", "package.json"];

class Refusal extends Error {}

/**
 * How far a run got, so a failure can say whether anything was written:
 * "checks" (nothing written), "migrating" (inside Drizzle's transaction),
 * "applied" (migrations committed, the check afterwards failed).
 */
export type MigratePhase = "checks" | "migrating" | "applied";

export class PhaseError extends Error {
  constructor(
    readonly phase: MigratePhase,
    options: { cause: unknown },
  ) {
    super(`failed during ${phase}`, options);
  }
}

const PHASE_MESSAGES: Record<MigratePhase, string> = {
  checks: "Stopped before changing anything.",
  migrating:
    "The migration transaction failed and should have rolled back. Check the drizzle migrations table before retrying.",
  applied:
    "The migrations were applied, but the check afterwards failed. Check the database before doing anything else.",
};

const REBUILD_ARGS = [
  "workflow",
  "run",
  "rebuild-staging-refresh.yml",
  "-R",
  "F3-Nation/f3-nation",
  "--ref",
  "main",
];
const REBUILD_COMMAND = `gh ${REBUILD_ARGS.join(" ")}`;
const REBUILD_RUNS_URL =
  "https://github.com/F3-Nation/f3-nation/actions/workflows/rebuild-staging-refresh.yml";

/**
 * Migrations the rebuild alone doesn't cover: they need the full setup too.
 * The same list as docs/STAGING_REFRESH.md ("Migrations that need the full
 * setup") and REFRESH_SETUP_PATTERN in
 * .agents/skills/release/scripts/release-facts.sh; change all three together.
 */
const FULL_SETUP_NOTE = [
  "If a migration you just applied creates a table or schema, changes an owner,",
  "revokes privileges or calls audit.enable_tracking, an f3data Owner also",
  "runs the full tooling/scripts/staging-refresh/setup.sh (it re-grants the",
  "job's logins), then the rebuild again (docs/STAGING_REFRESH.md, \"Migrations",
  'that need the full setup").',
];

/**
 * What to do once a migration is applied, when this script didn't start the
 * rebuild itself (a failed check after the commit). After prod: rebuild the
 * Staging refresh image, which refuses to run while prod has a migration it
 * doesn't know (docs/STAGING_REFRESH.md). Nothing after staging.
 */
export function afterMigrationSteps(target: RemoteEnvironment): string[] {
  if (target !== "prod") return [];
  return [
    "",
    "Next: rebuild the Staging refresh image so the refresh and the developer",
    "snapshot know this migration (anyone with write access to the repo):",
    `  ${REBUILD_COMMAND}`,
    ...FULL_SETUP_NOTE,
  ];
}

export interface CommandResult {
  status: number | null;
  stderr: string;
  error?: Error;
}
export type CommandRunner = (command: string, args: string[]) => CommandResult;

export const runCommand: CommandRunner = (command, args) => {
  const res = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  // spawnSync leaves stderr null when the command fails to start.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- see above
  return { status: res.status, stderr: res.stderr ?? "", error: res.error };
};

/**
 * After a prod migration: start the Staging refresh image rebuild with the
 * person's own gh login, so nobody has to remember it. gh only queues the
 * workflow; the build runs in GitHub. On any failure it returns the reason
 * and the command to run by hand. Never throws: the migration is already
 * committed, and this must not read as a failed migration.
 */
export function startRefreshRebuild(run: CommandRunner = runCommand): string[] {
  let res: CommandResult;
  try {
    res = run("gh", REBUILD_ARGS);
  } catch (e) {
    res = { status: null, stderr: "", error: e as Error };
  }
  if (res.status === 0 && !res.error) {
    return [
      "",
      "Started the Staging refresh image rebuild, so the refresh and the developer",
      "snapshot know this migration. It runs in GitHub once CI on main is green",
      "(a few minutes). Check that it finishes green:",
      `  ${REBUILD_RUNS_URL}`,
      ...FULL_SETUP_NOTE,
    ];
  }
  const errorCode =
    res.error && "code" in res.error ? res.error.code : undefined;
  const stderrLine = res.stderr.trim().split("\n", 1).join("");
  const why =
    errorCode === "ENOENT"
      ? "gh isn't installed"
      : (res.error?.message ??
        (stderrLine.length > 0
          ? stderrLine
          : `gh exited ${String(res.status)}`));
  return [
    "",
    `Couldn't start the Staging refresh image rebuild (${why}).`,
    "Start it yourself (anyone with write access to the repo), so the refresh",
    "and the developer snapshot know this migration:",
    `  ${REBUILD_COMMAND}`,
    ...FULL_SETUP_NOTE,
  ];
}

/** For cleanup after a run, whose failure must not replace the run's result. */
export function ignoreCleanupError(): void {
  // Nothing to do: the result of the run is what gets reported.
}

/** Removes the migrator's temp copy; a copy left behind is harmless. */
export function removeSnapshot(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Leaving it is fine; don't let it hide the migration's result.
  }
}

/**
 * The lines to print for a failed run: the phase line, then every message in
 * the cause chain with any Postgres code/detail/hint. Drizzle wraps a failed
 * statement in an error whose message is only the SQL; the Postgres error
 * (e.g. `column "x" already exists`) is its cause.
 */
export function describeFailure(
  error: unknown,
  target?: RemoteEnvironment,
): string[] {
  const phase = error instanceof PhaseError ? error.phase : "checks";
  const lines = [PHASE_MESSAGES[phase]];
  let e: unknown = error instanceof PhaseError ? error.cause : error;
  const seen = new Set<unknown>();
  while (e !== undefined && e !== null && !seen.has(e)) {
    seen.add(e);
    if (!(e instanceof Error)) {
      lines.push(`  ${typeof e === "string" ? e : JSON.stringify(e)}`);
      break;
    }
    // Drizzle's "Failed query: <the whole migration>" would bury the cause.
    const message = e.message.startsWith("Failed query:")
      ? `${e.message.split("\n")[0]?.slice(0, 200)} ...`
      : e.message;
    lines.push(`  ${message}`);
    const pg = e as { code?: unknown; detail?: unknown; hint?: unknown };
    const extra = [pg.code, pg.detail, pg.hint]
      .filter((v) => typeof v === "string" && v.length > 0)
      .join(" ");
    if (extra) lines.push(`    ${extra}`);
    e = e.cause;
  }
  // Committed even though the check afterwards failed: the next steps still apply.
  if (phase === "applied" && target) lines.push(...afterMigrationSteps(target));
  return lines;
}

function git(
  cwd: string,
  args: string[],
): { status: number; stdout: string; stderr: string } {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  // spawnSync leaves stdout/stderr null when git fails to start.
  return {
    status: res.status ?? 1,
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- see above
    stdout: res.stdout ?? "",
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- see above
    stderr: res.stderr ?? "",
  };
}

/**
 * The remote whose FETCH URL is github.com/F3-Nation/f3-nation (origin, or
 * upstream in a fork). Push URLs don't count: main is what is fetched.
 */
export function findMainRemote(repoRoot: string): string | undefined {
  const remotes = git(repoRoot, ["remote", "-v"]).stdout.split("\n");
  for (const line of remotes) {
    const [name, url, kind] = line.split(/\s+/);
    if (name && url && kind === "(fetch)" && isMainRepoUrl(url)) return name;
  }
  return undefined;
}

/**
 * A fingerprint of everything the migrator reads (the journal and every .sql
 * file), so the folder can be re-checked right before migrating: the files
 * mustn't change between the checks and the confirmation and the run.
 */
export function migrationsFingerprint(folder: string): string {
  const hash = createHash("sha256");
  const files = [
    "meta/_journal.json",
    ...readdirSync(folder)
      .filter((f) => f.endsWith(".sql"))
      .sort(),
  ];
  for (const f of files) {
    hash
      .update(f)
      .update("\0")
      .update(readFileSync(path.join(folder, f)))
      .update("\0");
  }
  return hash.digest("hex");
}

/**
 * Copy what the migrator reads (the journal and every .sql file) into a new
 * temporary folder, so the migrator reads files nothing else can change.
 * The caller checks the copy's fingerprint and removes the folder.
 */
export function snapshotMigrations(folder: string): string {
  const snapshot = mkdtempSync(path.join(os.tmpdir(), "f3-db-migrate-"));
  mkdirSync(path.join(snapshot, "meta"));
  copyFileSync(
    path.join(folder, "meta/_journal.json"),
    path.join(snapshot, "meta/_journal.json"),
  );
  for (const f of readdirSync(folder).filter((f) => f.endsWith(".sql"))) {
    copyFileSync(path.join(folder, f), path.join(snapshot, f));
  }
  return snapshot;
}

/**
 * The git facts checkGitState needs, comparing with `<remote>/main` (fetch it
 * first). Exported for tests, which run it on a throwaway repository.
 */
export function readGitState(repoRoot: string, mainRef: string): GitState {
  const diff = git(repoRoot, [
    "diff",
    "--quiet",
    mainRef,
    "--",
    ...GUARDED_PATHS,
  ]);
  if (diff.status > 1)
    throw new Refusal(`git diff failed: ${diff.stderr.trim()}`);
  const status = git(repoRoot, [
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--",
    ...GUARDED_PATHS,
  ]);
  const ancestor = git(repoRoot, [
    "merge-base",
    "--is-ancestor",
    "HEAD",
    mainRef,
  ]);
  // An empty `git status` must mean "no changes", not "git failed".
  if (status.status !== 0)
    throw new Refusal(`git status failed: ${status.stderr.trim()}`);
  if (ancestor.status > 1)
    throw new Refusal(
      `git merge-base failed (a shallow clone? run git fetch --unshallow): ${ancestor.stderr.trim()}`,
    );
  return {
    differsFromMain: diff.status === 1,
    localChanges: status.stdout
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => l.trim()),
    headOnMain: ancestor.status === 0,
  };
}

function migrationUrl(target: RemoteEnvironment): string {
  const override = process.env.MIGRATE_DATABASE_URL;
  if (override) {
    console.log("Using MIGRATE_DATABASE_URL from your environment.");
    return override.trim();
  }
  const secret = process.env.MIGRATE_SECRET ?? ENVIRONMENTS[target].secret;
  const project = process.env.MIGRATE_SECRET_PROJECT ?? DEFAULT_SECRET_PROJECT;
  const res = spawnSync(
    "gcloud",
    [
      "secrets",
      "versions",
      "access",
      "latest",
      "--secret",
      secret,
      "--project",
      project,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (res.error) {
    throw new Refusal(
      "gcloud isn't installed or isn't on your PATH. Install the Google Cloud CLI and run `gcloud auth login`.",
    );
  }
  if (res.status !== 0) {
    const err = res.stderr;
    if (err.includes("NOT_FOUND")) {
      throw new Refusal(
        `Secret ${secret} doesn't exist in project ${project}. Ask an admin to create it ` +
          `(docs/db-migrations.md, "Deploying migrations").`,
      );
    }
    if (/PERMISSION_DENIED|403/.test(err)) {
      throw new Refusal(
        `Your gcloud login can't read secret ${secret} in project ${project}. ` +
          `Ask an admin for roles/secretmanager.secretAccessor on it.`,
      );
    }
    if (/reauth|login|credentials/i.test(err)) {
      throw new Refusal(
        "gcloud needs you to log in: run `gcloud auth login`, then try again.",
      );
    }
    throw new Refusal(
      `Couldn't read secret ${secret} in project ${project} with gcloud.`,
    );
  }
  const url = res.stdout.trim();
  if (!url)
    throw new Refusal(`Secret ${secret} in project ${project} is empty.`);
  return url;
}

function readJournal(): JournalEntry[] {
  const journal = JSON.parse(
    readFileSync(path.join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8"),
  ) as { entries: { tag: string; when: number }[] };
  return journal.entries.map((e) => ({ tag: e.tag, when: e.when }));
}

async function confirm(database: string, count: number): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const typed = await rl.question(
      `\nType ${database} to apply ${count === 1 ? "this migration" : `these ${count} migrations`} to ${database} (anything else stops): `,
    );
    return confirmationMatches(typed, database);
  } finally {
    rl.close();
  }
}

// Migrations alter tables, types and functions, create objects in the
// schemas and sometimes create schemas: the login must own every such
// object (extension members aside, e.g. citext's) and may create in them.
// A schema that does not exist yet (codex on a database never provisioned
// from the Codex dump) contributes nothing; one that does must be reachable
// through the owner role, here app_codex.
export async function readOwnershipGaps(ro: postgres.Sql) {
  const [owner] = await ro<
    { n: number; owners: string | null; missing: string | null }[]
  >`
      WITH schemas AS (
        SELECT oid, nspname FROM pg_namespace
        WHERE nspname IN ('public', 'auth', 'identity', 'slackbot', 'drizzle', 'codex')
      ), objects AS (
        SELECT c.relowner AS owner, 'pg_class'::regclass AS cls, c.oid
        FROM pg_class c JOIN schemas s ON s.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S')
        UNION ALL
        SELECT t.typowner, 'pg_type'::regclass, t.oid
        FROM pg_type t JOIN schemas s ON s.oid = t.typnamespace
        WHERE t.typtype IN ('e', 'd', 'c', 'r', 'm') AND t.typrelid = 0
        UNION ALL
        SELECT p.proowner, 'pg_proc'::regclass, p.oid
        FROM pg_proc p JOIN schemas s ON s.oid = p.pronamespace
      )
      SELECT count(*)::int AS n,
        string_agg(DISTINCT pg_get_userbyid(o.owner), ', ') AS owners,
        concat_ws(', ',
          (SELECT string_agg(nspname, ', ') FROM schemas
            WHERE NOT (has_schema_privilege(current_user, oid, 'CREATE')
              AND has_schema_privilege(current_user, oid, 'USAGE'))),
          CASE WHEN NOT has_database_privilege(current_database(), 'CREATE')
            THEN 'the database (new schemas)' END) AS missing
      FROM objects o
      WHERE NOT pg_has_role(current_user, o.owner, 'USAGE')
        AND NOT EXISTS (SELECT 1 FROM pg_depend d
          WHERE d.classid = o.cls AND d.objid = o.oid AND d.deptype = 'e')`;
  return owner;
}

export async function migrateRemote(target: RemoteEnvironment): Promise<void> {
  const env = ENVIRONMENTS[target];
  const { database } = env;

  // 1. A person, in a terminal.
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Refusal(
      `Migrating ${database} asks you to confirm, so it must be run in a terminal, not a script or CI.`,
    );
  }

  // 2. Migrations from main only.
  const repoRoot = git(__dirname, [
    "rev-parse",
    "--show-toplevel",
  ]).stdout.trim();
  if (!repoRoot)
    throw new Refusal("Run this from a clone of F3-Nation/f3-nation.");
  const remote = findMainRemote(repoRoot);
  if (!remote) {
    throw new Refusal(
      "None of this clone's git remotes is github.com/F3-Nation/f3-nation, so there's no main to check against.",
    );
  }
  console.log(`Fetching ${remote}/main ...`);
  const fetched = git(repoRoot, ["fetch", "--quiet", remote, "main"]);
  if (fetched.status !== 0) {
    throw new Refusal(
      `git fetch ${remote} main failed, so this can't check your migrations against main: ${fetched.stderr.trim()}`,
    );
  }
  // Exactly the commit just fetched, not <remote>/main, which a custom fetch
  // refspec could leave stale.
  const mainSha = git(repoRoot, [
    "rev-parse",
    "--verify",
    "FETCH_HEAD^{commit}",
  ]).stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(mainSha)) {
    throw new Refusal(
      `Couldn't read the main commit git fetch just got (FETCH_HEAD).`,
    );
  }
  // Taken before the git check and compared again after the plan is read and
  // after the confirmation: the files git checked, the plan shown and the
  // files applied must all be the same.
  const fingerprint = migrationsFingerprint(MIGRATIONS_DIR);
  const gitRefusal = checkGitState(readGitState(repoRoot, mainSha));
  if (gitRefusal) throw new Refusal(gitRefusal);

  // 3. The URL names exactly this database (also the migrations table name).
  const url = migrationUrl(target);
  let tableDb: string | undefined;
  try {
    tableDb = migrationsDatabaseName(url);
  } catch (e) {
    throw new Refusal(
      `The migration URL is malformed: ${(e as Error).message}`,
    );
  }
  if (tableDb !== database) {
    throw new Refusal(
      `The migration URL must name database ${database} with no other URL parameters ` +
        `(they would rename the migrations table, and Drizzle would re-run every migration). ` +
        `It names "${tableDb ?? "?"}". Ask an admin to fix the secret.`,
    );
  }
  const migrationsTable = `__drizzle_migrations_${database}`;
  const { url: pgUrl, hostOptions } = postgresArgs(url);

  // 4. Read-only checks.
  const ro = postgres(pgUrl, {
    ...hostOptions,
    max: 1,
    connect_timeout: 15,
    // Keep preparation disabled; enabling it requires separate validation.
    prepare: false,
    onnotice: () => undefined,
    connection: {
      application_name: "f3-db-migrate (read-only checks)",
      default_transaction_read_only: true,
    },
  });
  let plan;
  // The newest applied migration when the checks ran; re-checked under the
  // lock right before migrating.
  let newestApplied = 0;
  try {
    let current: { db: string; user: string } | undefined;
    try {
      [current] = await ro<{ db: string; user: string }[]>`
        SELECT current_database() AS db, current_user AS "user"`;
    } catch (e) {
      throw new Refusal(connectionHint(e, url, env.instance));
    }
    if (current?.db !== database) {
      throw new Refusal(
        `The migration URL connects to database "${current?.db}", not ${database}. Ask an admin to fix the secret.`,
      );
    }
    const [table] = await ro<{ present: boolean }[]>`
      SELECT to_regclass(${`drizzle.${migrationsTable}`}) IS NOT NULL AS present`;
    if (!table?.present) {
      throw new Refusal(
        `${database} has no drizzle.${migrationsTable}: this isn't the database it should be. Stop and ask in #monorepo.`,
      );
    }
    const owner = await readOwnershipGaps(ro);
    if ((owner?.n ?? 0) > 0 || owner?.missing) {
      throw new Refusal(
        `The migration login (${current.user}) can't run every migration: ` +
          ((owner?.n ?? 0) > 0
            ? `it doesn't own ${owner?.n} table(s), type(s) or function(s) (owned by ${owner?.owners})`
            : `it can't create objects in ${owner?.missing}`) +
          `. The migration secret must use a login that owns the schema. Ask an admin.`,
      );
    }
    const rows = (
      await ro<{ created_at: string; hash: string }[]>`
        SELECT created_at::text AS created_at, hash
        FROM ${ro(`drizzle.${migrationsTable}`)}`
    ).map((r): AppliedRow => ({
      createdAt: Number(r.created_at),
      hash: r.hash,
    }));
    const fileHashes = new Map(
      readMigrationFiles({ migrationsFolder: MIGRATIONS_DIR }).map((m) => [
        m.folderMillis,
        m.hash,
      ]),
    );
    newestApplied = rows.reduce((max, r) => Math.max(max, r.createdAt), 0);
    plan = planMigrations(readJournal(), rows, fileHashes, env.knownSkipped);
  } finally {
    await ro.end();
  }
  if (migrationsFingerprint(MIGRATIONS_DIR) !== fingerprint) {
    throw new Refusal(
      "packages/db/drizzle changed while the checks were running. Run the command again.",
    );
  }

  for (const e of plan.hashMismatches) {
    console.log(
      `  note: ${e.tag} was edited after it ran on ${database} (hash differs); Drizzle ignores that.`,
    );
  }
  for (const e of plan.knownSkipped) {
    console.log(
      `  note: ${e.tag} is known never to have run on ${database}; Drizzle skips it.`,
    );
  }
  const planRefusal = checkPlan(plan, database);
  if (planRefusal) throw new Refusal(planRefusal);
  if (plan.pending.length === 0) {
    console.log(`\n${database} is up to date with main. Nothing to migrate.`);
    return;
  }

  // 5. Show and confirm.
  console.log(
    `\nPending migrations for ${database} (applied together, in one transaction):`,
  );
  for (const e of plan.pending) {
    console.log(
      `  ${e.tag}   (when ${e.when}, ${new Date(e.when).toISOString()})`,
    );
  }
  if (!(await confirm(database, plan.pending.length))) {
    console.log("Stopped. Nothing was changed.");
    return;
  }
  async function applyMigrations(
    folder: string,
    expected: JournalEntry,
  ): Promise<void> {
    const rw = postgres(pgUrl, {
      ...hostOptions,
      max: 1,
      connect_timeout: 15,
      prepare: false,
      onnotice: () => undefined,
      connection: { application_name: "f3-db-migrate" },
    });
    try {
      // One migration run at a time: Drizzle reads the newest applied row
      // before its transaction starts, so two runs confirmed together would
      // both apply the same migrations. The lock is held by this session (the
      // pool has one connection) until rw.end() below; then make sure nothing
      // was applied since the checks.
      const [lock] = await rw<{ ok: boolean }[]>`
        SELECT pg_try_advisory_lock(hashtext(${`f3-db-migrate:${database}`})) AS ok`;
      if (!lock?.ok) {
        throw new Refusal(
          `Someone else is migrating ${database} right now. Wait for them to finish, then run this again.`,
        );
      }
      const [now] = await rw<{ newest: string | null }[]>`
        SELECT max(created_at)::text AS newest FROM ${rw(`drizzle.${migrationsTable}`)}`;
      if (Number(now?.newest ?? 0) !== newestApplied) {
        throw new Refusal(
          `${database} was migrated by someone else while you were confirming. Run this again to see what is still pending.`,
        );
      }
      console.log(`Migrating ${database} ...`);
      try {
        await migrator(drizzle(rw), {
          migrationsTable,
          migrationsFolder: folder,
        });
      } catch (e) {
        throw new PhaseError("migrating", { cause: e });
      }
      // Committed from here on: a failure now must not read as "rolled back".
      try {
        const [after] = await rw<{ newest: string | null }[]>`
          SELECT max(created_at)::text AS newest FROM ${rw(`drizzle.${migrationsTable}`)}`;
        if (Number(after?.newest) !== expected.when) {
          throw new Error(
            `After migrating, ${database}'s newest migration is ${after?.newest}, expected ${expected.when} (${expected.tag}).`,
          );
        }
        console.log(`Done: ${database} is at ${expected.tag}.`);
      } catch (e) {
        throw new PhaseError("applied", { cause: e });
      }
    } finally {
      // Closing can't change the outcome, and a close error must not replace
      // the migration's own error or read as "nothing was changed" after a commit.
      await rw.end().catch(ignoreCleanupError);
    }
  }

  // Exactly the files that were checked and shown: the migrator reads a
  // private copy, taken now and checked against the fingerprint, so nothing
  // can change them between the confirmation and the migration.
  const snapshot = snapshotMigrations(MIGRATIONS_DIR);
  try {
    if (migrationsFingerprint(snapshot) !== fingerprint) {
      throw new Refusal(
        "packages/db/drizzle changed while you were confirming. Run the command again.",
      );
    }
    const last = plan.pending[plan.pending.length - 1];
    if (!last) throw new Error("No pending migration to apply.");
    await applyMigrations(snapshot, last);
  } finally {
    removeSnapshot(snapshot);
  }
  if (target === "prod") {
    for (const line of startRefreshRebuild()) console.log(line);
  }
}

if (require.main === module) {
  const target = process.argv[2];
  if (target !== "staging" && target !== "prod") {
    console.error("usage: migrate-remote.ts staging|prod");
    process.exit(2);
  }
  migrateRemote(target)
    .then(() => process.exit(0))
    .catch((error: unknown) => {
      if (error instanceof Refusal) {
        console.error(`\nREFUSED: ${error.message}`);
        console.error("Nothing was changed.");
      } else {
        console.error("\nMigration failed.");
        for (const line of describeFailure(error, target)) console.error(line);
      }
      process.exit(1);
    });
}
