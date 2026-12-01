/**
 * `pnpm db:repair:series-drift [--apply] [--all-series] [--skip-...]`: bring
 * the future dates of recurring series back in line with the series. See
 * src/scripts/series-drift-repair.ts for which dates it changes.
 *
 * Connects to DATABASE_URL (packages/env/.env, unless you export another one
 * first) and prints only the database name, series ids and counts. Without
 * `--apply` it only reads.
 */
import { createInterface } from "node:readline/promises";
import postgres from "postgres";

import { logError } from "../src/logger";
import {
  askOrDecline,
  connectionDeps,
  parseArgs,
  runRepair,
} from "../src/scripts/series-drift-repair";

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");

  const sql = postgres(databaseUrl, { max: 1 });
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
  // Log a fresh error with only the name, message and stack: the logger
  // copies an error's other fields, and a bad DATABASE_URL's TypeError keeps
  // the whole URL, password included, in `input`.
  const safe = new Error(err instanceof Error ? err.message : String(err));
  if (err instanceof Error) {
    safe.name = err.name;
    safe.stack = err.stack;
  }
  logError("db.series_drift_repair.failed", {}, safe);
  process.stderr.write(`\n${safe.message}\n`);
  process.exitCode = 1;
});
