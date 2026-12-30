import { sql } from "drizzle-orm/sql";

import { isTest } from "@acme/shared/common/constants";

import type { AppDb } from "./client";
import { alembicVersion } from "../drizzle/schema";
import { DISPOSABLE_MARKER, DISPOSABLE_REMEDY } from "./migrate-guards";
import { getDb, getDbUrl } from "./utils/functions";

interface DbUser extends Record<string, unknown> {
  rolname: string;
}

export let alembicVersionValue: string | undefined;

export const reset = async (db?: AppDb) => {
  const { databaseUrl, databaseName } = getDbUrl();
  const dbToUse = db ?? getDb();
  if (!databaseUrl) return;
  if (process.env.CI && !isTest) return;

  const isTestDB = databaseName?.endsWith("_test");
  // Check the actual client before ANY destructive DDL, including interactive
  // resets. A loopback URL alone may be a tunnel to a non-disposable database.
  const [connectedDb] = await dbToUse.execute<{
    current_database: string;
    disposable_marker: string | null;
  }>(sql`SELECT current_database(),
    shobj_description(oid, 'pg_database') AS disposable_marker
    FROM pg_database WHERE datname = current_database()`);
  const connectedDbName = connectedDb?.current_database;
  const matchesConfiguredDatabase = connectedDbName === databaseName;

  // wait for confirmation from the command line
  if (isTest) {
    // A caller-supplied `db` can be connected to a different database than
    // TEST_DATABASE_URL describes, so trusting `databaseName` (parsed from
    // the URL, not the live connection) isn't enough before destructive
    // schema operations run against `dbToUse`. Confirm the client we're
    // actually about to drop schemas on is itself a "_test" database.
    if (
      !isTestDB ||
      !connectedDbName?.endsWith("_test") ||
      !matchesConfiguredDatabase
    ) {
      // Automated/non-interactive callers (e.g. Vitest globalSetup) only
      // ever intend to reset a "_test" database. Falling through to the
      // stdin prompt below would hang forever with no TTY to answer it.
      throw new Error(
        `Refusing to reset "${connectedDbName ?? databaseName}": NODE_ENV=test requires a database name ending in "_test" (check TEST_DATABASE_URL).`,
      );
    }
    console.log("Bypassing confirmation for test database");
  } else {
    const target = new URL(databaseUrl);
    if (
      !matchesConfiguredDatabase ||
      !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) ||
      connectedDb?.disposable_marker !== DISPOSABLE_MARKER
    ) {
      throw new Error(
        `Refusing reset: target is not a verified disposable local database. ${DISPOSABLE_REMEDY}`,
      );
    }
    // Interactive path only: automated (isTest) callers have no TTY to answer.
    process.stdout.write(
      `Resetting disposable database ${databaseName}, including all audit history. ARE YOU SURE? (y/n): `,
    );
    const confirmation = await new Promise((resolve) => {
      process.stdin.once("data", (data) => {
        resolve(data.toString().trim());
      });
    });
    if (confirmation !== "y") {
      throw new Error("Reset cancelled");
    }
  }

  // We need to manually handle the alembic version table for moneyball's work
  let version_num: string | undefined;
  try {
    const [result] = await dbToUse.select().from(alembicVersion);
    version_num = result?.versionNum;
    console.log("Alembic version", version_num);
  } catch {
    console.log("Alembic version not found");
  }

  // Get all non-system users before dropping the schema
  const users = await dbToUse.execute<DbUser>(sql`
    SELECT rolname FROM pg_roles
    WHERE rolname NOT IN ('postgres', 'azure_pg_admin', 'azure_superuser', 'cloudsqlsuperuser')
  `);

  // Every destructive step runs in one transaction so a denied or failed drop
  // rolls the whole reset back instead of leaving the database without its
  // schemas. codex is bootstrapped by migration 0046; it is dropped too so
  // local/test resets start clean and 0046 recreates it instead of skipping
  // surviving tables.
  await dbToUse.transaction(async (tx) => {
    await tx.execute(sql`DROP SCHEMA IF EXISTS codex CASCADE`);
    await tx.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
    await tx.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
    await tx.execute(sql`DROP SCHEMA IF EXISTS auth CASCADE`);
    await tx.execute(sql`DROP SCHEMA IF EXISTS identity CASCADE`);
    await tx.execute(sql`DROP SCHEMA IF EXISTS slackbot CASCADE`);
    // Reset intentionally destroys the local/test dataset, including its history.
    // Operational disablement uses audit.disable_tracking and preserves history.
    await tx.execute(sql`DROP SCHEMA IF EXISTS public_history CASCADE`);
    await tx.execute(sql`DROP SCHEMA IF EXISTS audit CASCADE`);
    await tx.execute(sql`CREATE SCHEMA public`);

    for (const user of users) {
      const quotedRolname = `"${user.rolname}"`;
      await tx.execute(sql`
        GRANT USAGE ON SCHEMA public TO ${sql.raw(quotedRolname)};
        GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO ${sql.raw(quotedRolname)};
        GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO ${sql.raw(quotedRolname)};
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL PRIVILEGES ON TABLES TO ${sql.raw(quotedRolname)};
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL PRIVILEGES ON SEQUENCES TO ${sql.raw(quotedRolname)};
      `);
    }
  });

  return;
};

if (require.main === module) {
  void reset()
    .then(() => console.log("Reset done"))
    .catch((e) => {
      process.exitCode = 1;
      console.log("Reset failed", e);
    })
    .finally(() => {
      process.exit();
    });
}
