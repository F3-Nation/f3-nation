import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `~/env` is built with @t3-oss/env-nextjs, which reads process.env once at
// import time. Its `skipValidation` is a two-operand `||` chain whose branch
// coverage otherwise depends on the ambient environment (CI short-circuits on
// `process.env.CI`, so the second operand is never evaluated there). These cases
// drive each operand and the no-bypass case deterministically via vi.stubEnv +
// a fresh import, so env.ts reports identical behavior locally and in CI.
describe("env skipValidation", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function importEnv() {
    const mod = await import("~/env");
    return mod.env;
  }

  // BETTER_AUTH_SECRET is a required 32+ character string, so blanking it makes the import
  // throw unless the bypass under test actually fired.
  it("skips validation when running in CI (operand 1)", async () => {
    vi.stubEnv("CI", "1");
    vi.stubEnv("SKIP_ENV_VALIDATION", "");
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    expect((await importEnv()).BETTER_AUTH_SECRET).toBeFalsy();
  });

  it("skips validation when SKIP_ENV_VALIDATION is set (operand 2)", async () => {
    vi.stubEnv("CI", "");
    vi.stubEnv("SKIP_ENV_VALIDATION", "1");
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    expect((await importEnv()).BETTER_AUTH_SECRET).toBeFalsy();
  });

  it("validates when no bypass is active", async () => {
    vi.stubEnv("CI", "");
    vi.stubEnv("SKIP_ENV_VALIDATION", "");
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    await expect(importEnv()).rejects.toThrow();
  });

  it.each([undefined, "", "staging", "typo-channel"])(
    "does not reject startup when F3_CHANNEL is %j",
    async (channel) => {
      vi.stubEnv("CI", "");
      vi.stubEnv("SKIP_ENV_VALIDATION", "");
      vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3004");
      vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
      vi.stubEnv("F3_API_AUDIENCE", "http://localhost:3001");
      vi.stubEnv("DATABASE_HOST", "localhost");
      vi.stubEnv("DATABASE_USER", "user");
      vi.stubEnv("DATABASE_PASSWORD", "pass");
      vi.stubEnv("DATABASE_NAME", "db");
      vi.stubEnv("EMAIL_FROM", "noreply@example.com");
      vi.stubEnv("EMAIL_SERVER", "smtp://localhost:1025");
      if (channel === undefined) {
        delete process.env.F3_CHANNEL;
      } else {
        vi.stubEnv("F3_CHANNEL", channel);
      }

      const loaded = await importEnv();
      expect(loaded.F3_CHANNEL).toBe(channel);
    },
  );
});
