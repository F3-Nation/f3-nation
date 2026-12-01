/**
 * `pnpm db:repair:series-drift [--apply] [--all-series] [--skip-location]
 * [--skip-name] [--skip-ao]`: set the future dates of a recurring series back
 * to the series' time, location, AO and name. See repair-series-drift-lib.ts
 * for which dates it changes.
 *
 * Connects to DATABASE_URL (packages/db/.env, unless you export another one
 * first) and prints only the database name, series ids and counts. Without
 * `--apply` it only reads.
 */
import { createInterface } from "node:readline/promises";
import postgres from "postgres";

import { logError } from "./lib/logging";
import {
  askOrDecline,
  connectionDeps,
  parseArgs,
  runRepair,
} from "./repair-series-drift-lib";
import { poolOptions, postgresArgs } from "./utils/functions";

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");

  const { url, hostOptions } = postgresArgs(databaseUrl);
  const sql = postgres(url, { ...poolOptions(hostOptions), max: 1 });
  try {
    const [row] = await sql<
      { database: string }[]
    >`SELECT current_database() AS database`;
    if (!row) throw new Error("Couldn't read current_database()");

    await runRepair(args, {
      database: row.database,
      isTTY: Boolean(process.stdin.isTTY),
      ...connectionDeps(sql),
      confirm: async (question) => {
        const rl = createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        try {
          return await askOrDecline(rl, question);
        } finally {
          rl.close();
        }
      },
      print: (text) => process.stdout.write(`${text}\n`),
    });
  } finally {
    await sql.end();
  }
}

// No process.exit(): main() closes the connection, so Node exits on its own
// once stdout and stderr have flushed, and a piped report isn't cut short.
void main().catch((err: unknown) => {
  logError("db.series_drift_repair.failed", {}, err);
  process.stderr.write(
    `\n${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exitCode = 1;
});
