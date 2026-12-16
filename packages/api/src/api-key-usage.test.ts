import { ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({ info: vi.fn() }));

vi.mock("./logger", () => ({
  logInfo: mocks.info,
}));

import {
  declaredFieldNames,
  parameterNames,
  recordApiKeyUsage,
  statusFromError,
} from "./api-key-usage";

describe("parameterNames", () => {
  const declared = new Set(["regionOrgId", "startDate"]);

  it("returns sorted declared keys and drops values", () => {
    expect(
      parameterNames({ startDate: "2026-12-14", regionOrgId: 25124 }, declared),
    ).toEqual({
      parameterNames: ["regionOrgId", "startDate"],
      parameterCount: 2,
    });
  });

  it("counts a key the route does not declare without naming it", () => {
    expect(
      parameterNames(
        { "person@example.invalid": 1, regionOrgId: 9, "555-0100": true },
        declared,
      ),
    ).toEqual({
      parameterNames: ["regionOrgId"],
      parameterCount: 3,
    });
  });

  it("names nothing when the route declares no fields", () => {
    expect(parameterNames({ id: 9, toString: 1 }, new Set())).toEqual({
      parameterNames: [],
      parameterCount: 2,
    });
  });

  it("returns nothing for a missing or non-object input", () => {
    for (const input of [undefined, null, ["regionOrgId"], "regionOrgId"]) {
      expect(parameterNames(input, declared)).toEqual({
        parameterNames: [],
        parameterCount: 0,
      });
    }
  });
});

describe("declaredFieldNames", () => {
  const names = (schema: unknown) => [...declaredFieldNames(schema)].sort();

  it("reads the fields of an object schema", () => {
    expect(names(z.object({ id: z.number(), name: z.string() }))).toEqual([
      "id",
      "name",
    ]);
  });

  it("reads through optional, default, refine, partial and readonly", () => {
    const base = z.object({ id: z.number(), name: z.string() });
    expect(names(base.optional())).toEqual(["id", "name"]);
    expect(names(base.nullable().default(null))).toEqual(["id", "name"]);
    expect(names(base.refine(() => true))).toEqual(["id", "name"]);
    expect(names(base.partial({ id: true }).readonly())).toEqual([
      "id",
      "name",
    ]);
  });

  it("reads both sides of a transform or preprocess", () => {
    expect(names(z.object({ id: z.number() }).transform((v) => v))).toEqual([
      "id",
    ]);
    expect(
      names(z.preprocess((v) => v, z.object({ slug: z.string() }))),
    ).toEqual(["slug"]);
  });

  it("merges the members of a union and an intersection", () => {
    expect(
      names(
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("a"), aoId: z.number() }),
          z.object({ kind: z.literal("b"), regionId: z.number() }),
        ]),
      ),
    ).toEqual(["aoId", "kind", "regionId"]);
    expect(
      names(z.object({ id: z.number() }).and(z.object({ q: z.string() }))),
    ).toEqual(["id", "q"]);
  });

  it("stops on a lazy schema that wraps itself", () => {
    const loop: z.ZodType = z.lazy(() => loop);
    expect(names(loop)).toEqual([]);
    expect(names(z.lazy(() => z.object({ id: z.number() })))).toEqual(["id"]);
  });

  it("declares nothing for a record, a missing schema or a non-Zod value", () => {
    expect(names(z.record(z.string(), z.number()))).toEqual([]);
    expect(names(z.array(z.object({ id: z.number() })))).toEqual([]);
    expect(names(undefined)).toEqual([]);
    expect(names({ shape: { id: 1 } })).toEqual([]);
  });
});

describe("statusFromError", () => {
  it("uses the oRPC status and 500 for anything else", () => {
    expect(statusFromError(new ORPCError("UNAUTHORIZED"))).toBe(401);
    expect(statusFromError(new Error("db down"))).toBe(500);
  });
});

describe("recordApiKeyUsage", () => {
  const inputSchema = z.object({
    orgId: z.number(),
    pageSize: z.number().optional(),
  });

  beforeEach(() => {
    mocks.info.mockReset();
  });

  it("logs the key id, procedure, parameter names and status", () => {
    recordApiKeyUsage({
      session: { apiKey: { id: 42 } },
      path: ["event", "list"],
      input: { pageSize: 100, orgId: 7 },
      inputSchema,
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

  it("keeps personal data sent as a field name out of the line", () => {
    recordApiKeyUsage({
      session: { apiKey: { id: 42 } },
      path: ["event", "list"],
      input: { "person@example.invalid": 1, orgId: 9 },
      inputSchema,
      status: 400,
    });

    expect(mocks.info).toHaveBeenCalledWith("api.auth.api_key_usage", {
      apiKeyId: 42,
      procedure: "event.list",
      parameterNames: ["orgId"],
      parameterCount: 2,
      status: 400,
    });
    expect(JSON.stringify(mocks.info.mock.calls)).not.toContain("person@");
  });

  it("skips calls that did not authenticate with an API key", () => {
    recordApiKeyUsage({
      session: { apiKey: null },
      path: ["event", "list"],
      input: { pageSize: 100 },
      inputSchema,
      status: 200,
    });
    recordApiKeyUsage({
      session: null,
      path: ["event", "list"],
      input: {},
      inputSchema,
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
        inputSchema,
        status: 200,
      }),
    ).not.toThrow();
  });

  it("does not throw when the schema cannot be read", () => {
    const broken = z.lazy(() => {
      throw new Error("schema getter failed");
    });

    expect(() =>
      recordApiKeyUsage({
        session: { apiKey: { id: 1 } },
        path: ["user", "get"],
        input: { id: 9 },
        inputSchema: broken,
        status: 200,
      }),
    ).not.toThrow();
    expect(mocks.info).not.toHaveBeenCalled();
  });
});
