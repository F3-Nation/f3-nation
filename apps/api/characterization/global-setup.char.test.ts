import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setup, teardown } from "./global-setup";

// The reset itself is @acme/db's; this pins that the suite runs it, and runs
// it with the environment the tests then use.
const { resetTestDb, createDbClient, close, db, seen, constants } = vi.hoisted(
  () => {
    const seen: { nodeEnv?: string; skipEnvValidation?: string } = {};
    const db = {};
    const close = vi.fn(() => Promise.resolve());
    return {
      constants: { isTest: true },
      seen,
      db,
      close,
      createDbClient: vi.fn(() => ({ db, close })),
      resetTestDb: vi.fn(() => {
        seen.nodeEnv = process.env.NODE_ENV;
        seen.skipEnvValidation = process.env.SKIP_ENV_VALIDATION;
        return Promise.resolve();
      }),
    };
  },
);
vi.mock("@acme/db/testing", () => ({ resetTestDb, createDbClient }));
// A getter, so a test can flip isTest after the module has been imported.
vi.mock("@acme/shared/common/constants", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get isTest() {
    return constants.isTest;
  },
}));

// setup() writes process.env directly (it hands values to the test workers),
// so put back exactly what was there.
let savedEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  savedEnv = { ...process.env };
  constants.isTest = true;
  delete seen.nodeEnv;
  delete seen.skipEnvValidation;
  // vitest.characterization.config.ts pins NODE_ENV=test; start from something else
  // so the assertion below proves setup() sets it before the reset.
  Object.assign(process.env, { NODE_ENV: "development" });
  delete process.env.SKIP_ENV_VALIDATION;
  delete process.env.CHAR_TEST_TARGET;
  delete process.env.CHAR_TEST_BASE_URL;
});

afterEach(async () => {
  await teardown();
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
  vi.clearAllMocks();
});

describe("characterization global setup", () => {
  it("resets and seeds the test database for the in-process target", async () => {
    await setup();

    expect(createDbClient).toHaveBeenCalledTimes(1);
    expect(resetTestDb).toHaveBeenCalledTimes(1);
    expect(resetTestDb).toHaveBeenCalledWith({
      db,
      shouldReset: true,
      shouldSeed: true,
    });
    // NODE_ENV=test points the reset at TEST_DATABASE_URL, never DATABASE_URL.
    expect(seen.nodeEnv).toBe("test");
    expect(seen.skipEnvValidation).toBe("1");
    expect(close).toHaveBeenCalledTimes(1);
    expect(process.env.SKIP_ENV_VALIDATION).toBeUndefined();
  });

  it("puts back a SKIP_ENV_VALIDATION the shell already set", async () => {
    process.env.SKIP_ENV_VALIDATION = "true";

    await setup();

    expect(seen.skipEnvValidation).toBe("1");
    expect(process.env.SKIP_ENV_VALIDATION).toBe("true");
  });

  it("closes the client when the reset fails", async () => {
    resetTestDb.mockRejectedValueOnce(new Error("reset failed"));

    await expect(setup()).rejects.toThrow("reset failed");

    expect(close).toHaveBeenCalledTimes(1);
    expect(process.env.SKIP_ENV_VALIDATION).toBeUndefined();
  });

  it("puts SKIP_ENV_VALIDATION back when the client cannot be created", async () => {
    createDbClient.mockImplementationOnce(() => {
      throw new Error("no client");
    });

    await expect(setup()).rejects.toThrow("no client");

    expect(resetTestDb).not.toHaveBeenCalled();
    expect(process.env.SKIP_ENV_VALIDATION).toBeUndefined();
  });

  it("refuses to reset when @acme/shared loaded before NODE_ENV=test", async () => {
    constants.isTest = false;

    await expect(setup()).rejects.toThrow(/refusing to reset/);

    expect(createDbClient).not.toHaveBeenCalled();
    expect(resetTestDb).not.toHaveBeenCalled();
    expect(process.env.SKIP_ENV_VALIDATION).toBeUndefined();
  });

  it("leaves the database alone for the live target", async () => {
    process.env.CHAR_TEST_TARGET = "live";
    process.env.CHAR_TEST_BASE_URL = "http://127.0.0.1:3399";

    await setup();

    expect(createDbClient).not.toHaveBeenCalled();
    expect(resetTestDb).not.toHaveBeenCalled();
  });
});
