import { describe, expect, it } from "vitest";

import { providerIssuer } from "./provider-issuer";

describe("providerIssuer", () => {
  it("is off when both are unset or empty", () => {
    expect(providerIssuer(undefined, undefined)).toBeNull();
    expect(providerIssuer(" ", "")).toBeNull();
  });

  it("keeps the values as written, trimmed", () => {
    expect(
      providerIssuer(
        " https://auth.f3nation.com/api/auth ",
        "https://api.f3nation.com",
      ),
    ).toEqual({
      issuer: "https://auth.f3nation.com/api/auth",
      audience: "https://api.f3nation.com",
    });
    expect(
      providerIssuer("http://localhost:3004/api/auth", "http://localhost:3001"),
    ).toEqual({
      issuer: "http://localhost:3004/api/auth",
      audience: "http://localhost:3001",
    });
  });

  it("throws when only one is set", () => {
    expect(() => providerIssuer("https://auth.test/api/auth", "")).toThrow(
      "F3_API_AUDIENCE is missing",
    );
    expect(() => providerIssuer(undefined, "https://api.test")).toThrow(
      "AUTH_ISSUER is missing",
    );
  });

  it.each([
    ["not a URL", "auth.test/api/auth", "not a URL"],
    ["plain http off loopback", "http://auth.test/api/auth", "must use https"],
    [
      "credentials",
      "https://user:pw@auth.test/api/auth",
      "must not carry credentials",
    ],
    ["a query", "https://auth.test/api/auth?x=1", "must not carry"],
  ])("rejects an issuer with %s", (_, issuer, message) => {
    expect(() => providerIssuer(issuer, "https://api.test")).toThrow(message);
  });

  it("accepts any URL as the audience, but not a non-URL", () => {
    expect(
      providerIssuer("https://auth.test/api/auth", "http://api.test"),
    ).toEqual({
      issuer: "https://auth.test/api/auth",
      audience: "http://api.test",
    });
    expect(() =>
      providerIssuer("https://auth.test/api/auth", "api.test"),
    ).toThrow('Invalid F3_API_AUDIENCE "api.test": not a URL');
  });
});
