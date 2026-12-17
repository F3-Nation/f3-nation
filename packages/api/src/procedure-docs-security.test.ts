import { OpenAPIGenerator } from "@orpc/openapi";
import { describe, expect, it } from "vitest";

import {
  protectedProcedure,
  publicProcedure,
  publicReadProcedure,
} from "./shared";

describe("procedure tiers document their auth in OpenAPI", () => {
  it("sets each operation's security from the tier it is built on", async () => {
    const spec = await new OpenAPIGenerator().generate(
      {
        open: publicProcedure
          .route({ method: "GET", path: "/open" })
          .handler(() => "ran"),
        read: publicReadProcedure
          .route({ method: "GET", path: "/read" })
          .handler(() => "ran"),
        locked: protectedProcedure
          .route({ method: "GET", path: "/locked" })
          .handler(() => "ran"),
      },
      { info: { title: "test", version: "0" } },
    );

    expect(spec.paths?.["/open"]?.get?.security).toEqual([]);
    expect(spec.paths?.["/read"]?.get?.security).toEqual([
      {},
      { bearerAuth: [] },
    ]);
    // Left unset, so it inherits the document's required bearer token.
    expect(spec.paths?.["/locked"]?.get?.security).toBeUndefined();
  });

  it("keeps a security a route sets for itself", async () => {
    const spec = await new OpenAPIGenerator().generate(
      {
        own: publicReadProcedure
          .route({
            method: "GET",
            path: "/own",
            spec: (operation) => ({
              ...operation,
              security: [{ bearerAuth: [] }],
            }),
          })
          .handler(() => "ran"),
      },
      { info: { title: "test", version: "0" } },
    );

    expect(spec.paths?.["/own"]?.get?.security).toEqual([{ bearerAuth: [] }]);
  });

  it("tags the public tiers in meta and leaves the others untagged", () => {
    const handler = () => "ran";
    expect(publicProcedure.handler(handler)["~orpc"].meta.tier).toBe("public");
    expect(publicReadProcedure.handler(handler)["~orpc"].meta.tier).toBe(
      "publicRead",
    );
    expect(
      protectedProcedure.handler(handler)["~orpc"].meta.tier,
    ).toBeUndefined();
    // A route's own meta merges with the tier's instead of replacing it.
    expect(
      publicReadProcedure.meta({ actsForUser: true }).handler(handler)["~orpc"]
        .meta,
    ).toEqual({ actsForUser: true, tier: "publicRead" });
  });
});
