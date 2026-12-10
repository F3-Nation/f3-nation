import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as Functions from "./functions";
import { resetTestDb } from "./reset-test-db";

// Nothing here may reach a database: the migrator, reset and seed are mocked.
const { migrator, reset, testSeed, db } = vi.hoisted(() => ({
  migrator: vi.fn(),
  reset: vi.fn(),
  testSeed: vi.fn(),
  db: {},
}));

vi.mock("drizzle-orm/postgres-js/migrator", () => ({ migrate: migrator }));
vi.mock("../reset", () => ({ reset }));
vi.mock("../test-seed", () => ({ testSeed }));
vi.mock("./functions", async (importOriginal) => ({
  ...(await importOriginal<typeof Functions>()),
  createDatabaseIfNotExists: vi.fn(() => Promise.resolve()),
  getDb: () => db,
  getDbUrl: () => ({
    databaseUrl: "postgres://u:p@localhost:5432/f3nation_test",
    databaseName: "f3nation_test",
    useSsl: false,
  }),
}));

// packages/db/drizzle, located from this test file rather than from the code
// under test.
const DRIZZLE_DIR = fileURLToPath(new URL("../../drizzle", import.meta.url));

describe("resetTestDb", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv(
      "TEST_DATABASE_URL",
      "postgres://u:p@localhost:5432/f3nation_test",
    );
    vi.stubEnv("SKIP_RESET_TEST_DB", "");
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("migrates from packages/db/drizzle whatever directory it is called from", async () => {
    // apps/api's characterization suite calls this from apps/api, where a
    // path relative to the working directory would miss the migrations.
    vi.spyOn(process, "cwd").mockReturnValue("/elsewhere/apps/api");

    await resetTestDb({ shouldReset: true, shouldSeed: true });

    expect(migrator).toHaveBeenCalledTimes(1);
    const [migratedDb, config] = migrator.mock.calls[0] as [
      unknown,
      { migrationsFolder: string; migrationsTable: string },
    ];
    expect(migratedDb).toBe(db);
    expect(config).toEqual({
      migrationsFolder: DRIZZLE_DIR,
      migrationsTable: "__drizzle_migrations_f3nation_test",
    });
    expect(isAbsolute(config.migrationsFolder)).toBe(true);
    expect(
      existsSync(join(config.migrationsFolder, "meta/_journal.json")),
    ).toBe(true);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(testSeed).toHaveBeenCalledWith(db);
  });
});
