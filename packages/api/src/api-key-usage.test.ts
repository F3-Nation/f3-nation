import { ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ info: vi.fn() }));

vi.mock("./logger", () => ({
  logInfo: mocks.info,
}));

import {
  parameterNames,
  recordApiKeyUsage,
  statusFromError,
} from "./api-key-usage";

describe("parameterNames", () => {
  it("returns sorted top-level keys and drops values", () => {
    expect(
      parameterNames({ regionOrgId: 25124, startDate: "2026-12-14" }),
    ).toEqual({
      parameterNames: ["regionOrgId", "startDate"],
      parameterCount: 2,
    });
  });

  it("returns nothing for a missing or non-object input", () => {
    expect(parameterNames(undefined)).toEqual({
      parameterNames: [],
      parameterCount: 0,
    });
    expect(parameterNames(null)).toEqual({
      parameterNames: [],
      parameterCount: 0,
    });
    expect(parameterNames(["id"])).toEqual({
      parameterNames: [],
      parameterCount: 0,
    });
    expect(parameterNames("id")).toEqual({
      parameterNames: [],
      parameterCount: 0,
    });
  });

  it("keeps the first 50 sorted names and truncates each name", () => {
    const input: Record<string, number> = {};
    for (let i = 0; i < 60; i++) {
      const key = String(i).padStart(2, "0");
      input[key] = i;
    }
    const longName = `!${"n".repeat(80)}`;
    input[longName] = 1;

    const result = parameterNames(input);

    expect(result.parameterCount).toBe(61);
    expect(result.parameterNames).toHaveLength(50);
    expect(result.parameterNames[0]).toBe(longName.slice(0, 64));
    expect(result.parameterNames[0]?.length).toBe(64);
    expect(result.parameterNames[49]).toBe("48");
  });
});

describe("statusFromError", () => {
  it("uses the oRPC status and 500 for anything else", () => {
    expect(statusFromError(new ORPCError("UNAUTHORIZED"))).toBe(401);
    expect(statusFromError(new Error("db down"))).toBe(500);
  });
});

describe("recordApiKeyUsage", () => {
  beforeEach(() => {
    mocks.info.mockReset();
  });

  it("logs the key id, procedure, parameter names and status", () => {
    recordApiKeyUsage({
      session: { apiKey: { id: 42 } },
      path: ["event", "list"],
      input: { pageSize: 100, orgId: 7 },
      status: 200,
    });

    expect(mocks.info).toHaveBeenCalledWith("api.auth.api_key_usage", {
      apiKeyId: 42,
      procedure: "event.list",
      parameterNames: ["orgId", "pageSize"],
      parameterCount: 2,
      status: 200,
    });
  });

  it("skips calls that did not authenticate with an API key", () => {
    recordApiKeyUsage({
      session: { apiKey: null },
      path: ["event", "list"],
      input: { pageSize: 100 },
      status: 200,
    });
    recordApiKeyUsage({
      session: null,
      path: ["event", "list"],
      input: {},
      status: 401,
    });

    expect(mocks.info).not.toHaveBeenCalled();
  });

  it("does not throw when logging fails", () => {
    mocks.info.mockImplementation(() => {
      throw new Error("stdout closed");
    });

    expect(() =>
      recordApiKeyUsage({
        session: { apiKey: { id: 1 } },
        path: ["user", "get"],
        input: { id: 9 },
        status: 200,
      }),
    ).not.toThrow();
  });
});
