import { afterEach, describe, expect, it, vi } from "vitest";

// load-snapshot.ts imports @acme/env, and its own --url flag is the snapshot's
// address. Loading @acme/env must not read that flag as the database address
// (#1962), or the local-database guard connects to the snapshot's host.
describe("@acme/env and the --url flag", () => {
  const argv = process.argv;
  const databaseUrl = process.env.DATABASE_URL;

  afterEach(() => {
    process.argv = argv;
    if (databaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = databaseUrl;
    vi.unstubAllEnvs();
  });

  it.each(["development", "test"])(
    "leaves DATABASE_URL alone when NODE_ENV=%s",
    async (nodeEnv) => {
      vi.stubEnv("NODE_ENV", nodeEnv);
      process.env.DATABASE_URL =
        "postgresql://f3local:f3local@localhost:5433/f3nation";
      process.argv = [
        "node",
        "load-snapshot.ts",
        "--url",
        "http://localhost:9/none.tar",
      ];
      vi.resetModules();

      await import("@acme/env");

      expect(process.env.DATABASE_URL).toBe(
        "postgresql://f3local:f3local@localhost:5433/f3nation",
      );
    },
  );
});
