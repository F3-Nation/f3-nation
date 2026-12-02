import type { AnyProcedure } from "@orpc/server";
import { resolveContractProcedures } from "@orpc/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { router } from "@acme/api";
import { publicProcedure, publicReadProcedure } from "@acme/api/testing";

import { openApiJson } from "../src/docs";

// Only the docs are generated here, so no request is ever handled. next-auth's
// ESM graph doesn't load under plain Node resolution, and nothing below calls
// it, so stand in for the factory @acme/auth calls at import.
vi.mock("next-auth", () => ({
  default: () => ({
    handlers: {},
    auth: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
}));

type Security = Record<string, string[]>[];

interface Operation {
  operationId: string;
  security?: Security;
}

interface Spec {
  security?: Security;
  components: { securitySchemes: Record<string, unknown> };
  paths: Record<string, Record<string, Operation>>;
}

const BEARER_REQUIRED: Security = [{ bearerAuth: [] }];
const BEARER_OPTIONAL: Security = [{}, { bearerAuth: [] }];
const NO_CREDENTIAL: Security = [];

/** Whether `procedure` was built on `tier` (its middleware chain starts with the tier's). */
const isBuiltOn = (
  procedure: AnyProcedure,
  tier: { "~orpc": { middlewares: readonly unknown[] } },
): boolean => {
  const tierMiddlewares = tier["~orpc"].middlewares;
  const middlewares = procedure["~orpc"].middlewares;
  return tierMiddlewares.every(
    (middleware, index) => middlewares[index] === middleware,
  );
};

describe("OpenAPI security follows each procedure's tier", () => {
  let spec: Spec;
  const operations = new Map<string, Operation & { where: string }>();
  const tiers = new Map<string, "publicRead" | "public" | "credential">();

  beforeAll(async () => {
    const response = await openApiJson(
      new Request("https://api.example.com/docs/openapi.json"),
    );
    spec = (await response.json()) as Spec;
    for (const [path, item] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(item)) {
        operations.set(operation.operationId, {
          ...operation,
          where: `${method.toUpperCase()} ${path}`,
        });
      }
    }

    await resolveContractProcedures(
      { path: [], router },
      ({ contract, path }) => {
        const procedure = contract as AnyProcedure;
        // Checked most specific first: every tier is built on publicProcedure's
        // rate limiter, so it would match everything.
        tiers.set(
          path.join("."),
          isBuiltOn(procedure, publicReadProcedure)
            ? "publicRead"
            : isBuiltOn(procedure, publicProcedure)
              ? "public"
              : "credential",
        );
      },
    );
  });

  it("documents every procedure", () => {
    expect(spec.components.securitySchemes).toHaveProperty("bearerAuth");
    expect(spec.security).toEqual(BEARER_REQUIRED);
    expect([...operations.keys()].sort()).toEqual([...tiers.keys()].sort());
    // Guards the walk itself: if the tier match broke, every procedure would
    // land in one bucket and the checks below would prove nothing.
    const counts = [...tiers.values()].reduce<Record<string, number>>(
      (acc, tier) => ({ ...acc, [tier]: (acc[tier] ?? 0) + 1 }),
      {},
    );
    expect(counts.publicRead).toBeGreaterThan(10);
    expect(counts.public).toBeGreaterThan(0);
    expect(counts.credential).toBeGreaterThan(10);
  });

  it("marks the token optional on public reads, absent on public procedures, and required elsewhere", () => {
    const wrong: string[] = [];
    for (const [operationId, tier] of tiers) {
      const operation = operations.get(operationId)!;
      const effective = operation.security ?? spec.security;
      const expected =
        tier === "publicRead"
          ? BEARER_OPTIONAL
          : tier === "public"
            ? NO_CREDENTIAL
            : BEARER_REQUIRED;
      if (JSON.stringify(effective) !== JSON.stringify(expected)) {
        wrong.push(
          `${operation.where} (${operationId}, ${tier}): ${JSON.stringify(effective)}`,
        );
      }
    }
    expect(wrong).toEqual([]);
  });

  it.each([
    ["event.all", BEARER_OPTIONAL],
    ["eventInstance.all", BEARER_OPTIONAL],
    ["location.all", BEARER_OPTIONAL],
    ["org.all", BEARER_OPTIONAL],
    ["eventType.all", BEARER_OPTIONAL],
    ["orgChart.all", BEARER_OPTIONAL],
    ["map.location.eventsAndLocations", BEARER_OPTIONAL],
    ["regionPages.regions", BEARER_OPTIONAL],
    ["map.location.regions", BEARER_REQUIRED],
    ["status", NO_CREDENTIAL],
    ["ping", NO_CREDENTIAL],
    ["event.crupdate", BEARER_REQUIRED],
    ["eventInstance.crupdate", BEARER_REQUIRED],
    ["apiKey.list", BEARER_REQUIRED],
  ] as const)("documents %s with %j", (operationId, expected) => {
    const operation = operations.get(operationId);
    expect(operation).toBeDefined();
    expect(operation!.security ?? spec.security).toEqual(expected);
  });
});
