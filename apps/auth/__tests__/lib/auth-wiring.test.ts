import { describe, expect, it, vi } from "vitest";

const { betterAuth, buildAuthOptions, toNextJsHandler } = vi.hoisted(() => ({
  betterAuth: vi.fn(() => ({ handler: "handler" })),
  buildAuthOptions: vi.fn(() => ({ options: true })),
  toNextJsHandler: vi.fn(() => ({ GET: "get", POST: "post" })),
}));

vi.mock("better-auth", () => ({ betterAuth }));
vi.mock("better-auth/next-js", () => ({ toNextJsHandler }));
vi.mock("~/lib/provider-options", () => ({ buildAuthOptions }));
vi.mock("~/lib/db", () => ({ db: "db" }));
vi.mock("~/lib/sign-in-email", () => ({ sendSignInCode: "send" }));
vi.mock("~/lib/logging", () => ({ betterAuthLogger: "logger" }));
vi.mock("~/env", () => ({
  env: {
    BETTER_AUTH_URL: "https://auth.example",
    BETTER_AUTH_SECRET: "s".repeat(32),
    F3_API_AUDIENCE: "https://api.example",
    NODE_ENV: "production",
  },
}));

describe("auth wiring", () => {
  it("builds the provider from the environment, with no localhost redirects in production", async () => {
    const route = await import("~/app/api/auth/[...all]/route");
    expect(buildAuthOptions).toHaveBeenCalledWith({
      db: "db",
      baseURL: "https://auth.example",
      secret: "s".repeat(32),
      apiAudience: "https://api.example",
      building: false,
      sendSignInCode: "send",
      allowLocalhostRedirects: false,
      logger: "logger",
    });
    expect(betterAuth).toHaveBeenCalledWith({ options: true });
    expect(toNextJsHandler).toHaveBeenCalledWith({ handler: "handler" });
    expect(route.GET).toBe("get");
    expect(route.POST).toBe("post");
  });
});
