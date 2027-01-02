import { authTestDatabaseUrl } from "./__tests__/support/test-database";

/** Creates and migrates the provider tests' database. */
export async function setup() {
  // getDbUrl() reads NODE_ENV and TEST_DATABASE_URL when @acme/db loads, so
  // set both before the dynamic import (see packages/api/vitest.global-setup.ts).
  const prevSkip = process.env.SKIP_ENV_VALIDATION;
  const prevUrl = process.env.TEST_DATABASE_URL;
  Object.assign(process.env, {
    NODE_ENV: "test",
    SKIP_ENV_VALIDATION: "1",
    TEST_DATABASE_URL: authTestDatabaseUrl(),
  });

  const { resetTestDb, createDbClient } = await import("@acme/db/testing");
  const { db, close } = createDbClient();
  try {
    await resetTestDb({ db, shouldReset: true, shouldSeed: false });
  } finally {
    await close();
    Object.assign(process.env, { TEST_DATABASE_URL: prevUrl });
    if (prevSkip === undefined) delete process.env.SKIP_ENV_VALIDATION;
    else Object.assign(process.env, { SKIP_ENV_VALIDATION: prevSkip });
  }
}
