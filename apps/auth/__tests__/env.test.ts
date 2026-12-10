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

  // API_KEY is a required non-empty string, so blanking it makes the import
  // throw unless the bypass under test actually fired.
  it("skips validation when running in CI (operand 1)", async () => {
    vi.stubEnv("CI", "1");
    vi.stubEnv("SKIP_ENV_VALIDATION", "");
    vi.stubEnv("API_KEY", "");
    expect((await importEnv()).API_KEY).toBeFalsy();
  });

  it("skips validation when SKIP_ENV_VALIDATION is set (operand 2)", async () => {
    vi.stubEnv("CI", "");
    vi.stubEnv("SKIP_ENV_VALIDATION", "1");
    vi.stubEnv("API_KEY", "");
    expect((await importEnv()).API_KEY).toBeFalsy();
  });

  it("validates when no bypass is active", async () => {
    vi.stubEnv("CI", "");
    vi.stubEnv("SKIP_ENV_VALIDATION", "");
    vi.stubEnv("API_KEY", "");
    await expect(importEnv()).rejects.toThrow();
  });

  it.each([undefined, "", "staging", "typo-channel"])(
    "does not reject startup when F3_CHANNEL is %j",
    async (channel) => {
      vi.stubEnv("CI", "");
      vi.stubEnv("SKIP_ENV_VALIDATION", "");
      vi.stubEnv("API_KEY", "test-api-key");
      vi.stubEnv("AUTH_JWT_PRIVATE_KEY", "test-jwt-key");
      vi.stubEnv("AUTH_SECRET", "test-auth-secret");
      vi.stubEnv("DATABASE_HOST", "localhost");
      vi.stubEnv("DATABASE_USER", "user");
      vi.stubEnv("DATABASE_PASSWORD", "pass");
      vi.stubEnv("DATABASE_NAME", "db");
      vi.stubEnv("EMAIL_FROM", "noreply@example.com");
      vi.stubEnv("EMAIL_SERVER", "smtp://localhost:1025");
      vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:3001");
      vi.stubEnv("NEXT_PUBLIC_AUTH_URL", "http://localhost:3004");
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
