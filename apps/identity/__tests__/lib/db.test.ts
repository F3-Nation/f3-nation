import { describe, expect, it, vi } from "vitest";

const { postgres, drizzle } = vi.hoisted(() => ({
  postgres: vi.fn(() => ({})),
  drizzle: vi.fn(() => ({})),
}));

vi.mock("postgres", () => ({ default: postgres }));
vi.mock("drizzle-orm/postgres-js", () => ({ drizzle }));
vi.mock("@acme/db", () => ({ schema: {} }));
vi.mock("~/lib/logging", () => ({ logError: vi.fn() }));
vi.mock("~/env", () => ({
  env: {
    DATABASE_HOST: "db.example.invalid",
    DATABASE_PORT: 5432,
    DATABASE_USER: "app_auth",
    DATABASE_PASSWORD: "x",
    DATABASE_NAME: "f3",
    NODE_ENV: "production",
  },
}));

await import("~/lib/db");
// The shared config clears mocks before each test, so keep the call made at import.
const calls = postgres.mock.calls.slice();

describe("database client", () => {
  it("bounds the pool to fit the connection budget", () => {
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([
      expect.objectContaining({ max: 4, connect_timeout: 10 }),
    ]);
  });
});
