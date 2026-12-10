import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";

import { schema } from "@acme/db";
import { removeUndefinedFromObject } from "@acme/shared/common/functions";

import { assertValidParentType } from "../assert-valid-parent-type";
import type { Context } from "../shared";
import {
  assertDefaultLocationIsActive,
  moveAOLocsToNewRegion,
} from "./move-ao-locs-to-new-region";

/**
 * Creates a new AO using the provided data
 */
export const createAO = async (
  ctx: Context,
  {
    regionId,
    locationId,
    aoName,
    aoWebsite,
    aoLogo,
  }: {
    regionId?: number | null;
    locationId?: number | null;
    aoName?: string;
    aoWebsite?: string | null;
    aoLogo?: string | null;
  },
): Promise<number> => {
  const normalizedAoName = aoName?.trim();

  if (!normalizedAoName || normalizedAoName.length < 2) {
    throw new ORPCError("BAD_REQUEST", {
      message: "AO name must be at least 2 characters",
    });
  }

  if (regionId != null) {
    await assertValidParentType(ctx.db, regionId, "ao");
  }

  const [ao] = await ctx.db
    .insert(schema.orgs)
    .values({
      parentId: regionId ?? undefined,
      orgType: "ao",
      website: aoWebsite ?? undefined,
      defaultLocationId: locationId ?? undefined,
      name: normalizedAoName,
      isActive: true,
      logoUrl: aoLogo ?? undefined,
    })
    .returning();

  if (!ao)
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "Failed to insert AO",
    });
  return ao.id;
};

/**
 * Updates an existing AO with the provided data
 */
export const updateAO = async (
  ctx: Context,
  {
    id,
    internal,
    ...params
  }: Partial<typeof schema.orgs.$inferInsert> & {
    id: number;
    /**
     * Already-authorized caller. Forwarded to the region move so a missing
     * session does not switch a venue off. Never written onto the org row.
     */
    internal?: boolean;
  },
) => {
  const set: Partial<typeof schema.orgs.$inferInsert> = {
    ...removeUndefinedFromObject(params),
  };

  // The region move (which copies locations and re-points events) and the AO
  // row update are mutually dependent. Run them in a single transaction so a
  // failure can't leave the AO's parentId and its locations inconsistent.
  return ctx.db.transaction(async (tx) => {
    const txCtx: Context = { ...ctx, db: tx as unknown as Context["db"] };
    // Read and lock the AO in the same transaction before copying locations or
    // touching events. A concurrent reparent must not split those writes across
    // different region snapshots.
    const [ao] = await txCtx.db
      .select()
      .from(schema.orgs)
      .where(eq(schema.orgs.id, id))
      .for("no key update");

    if (!ao) {
      throw new ORPCError("NOT_FOUND", {
        message: "Failed to find ao to update. Does the AO exist?",
      });
    }

    if (ao.orgType !== "ao") {
      throw new ORPCError("BAD_REQUEST", {
        message: "Organization is not an AO",
      });
    }

    const newLocationIds: number[] = [];
    // Captured before the move rewrites an echoed default to its copy. The
    // copy of an inactive venue is inactive too, and that is not a new choice.
    const echoedStoredDefault =
      typeof set.defaultLocationId === "number" &&
      set.defaultLocationId === ao.defaultLocationId;

    if (params.parentId != null && params.parentId !== ao.parentId) {
      await assertValidParentType(txCtx.db, params.parentId, "ao");

      if (ao.parentId) {
        const result = await moveAOLocsToNewRegion(txCtx, {
          aoId: ao.id,
          oldRegionId: ao.parentId,
          newRegionId: params.parentId,
          alsoLockLocationIds:
            typeof set.defaultLocationId === "number"
              ? [set.defaultLocationId]
              : [],
          // A different or cleared default is written below; only an omitted
          // or echoed one follows the AO.
          keepDefaultLocation:
            set.defaultLocationId === undefined || echoedStoredDefault,
          internal,
        });
        newLocationIds.push(...result.newLocationIds);
        // The move already pointed the AO's default at its copy. A caller
        // that echoes the old default back must not write it over the copy.
        const copiedDefaultLocationId =
          set.defaultLocationId != null
            ? result.copiedLocationIds.get(set.defaultLocationId)
            : undefined;
        if (copiedDefaultLocationId !== undefined) {
          set.defaultLocationId = copiedDefaultLocationId;
        }
      }
    }

    if (
      typeof set.defaultLocationId === "number" &&
      set.defaultLocationId !== ao.defaultLocationId &&
      !echoedStoredDefault
    ) {
      await assertDefaultLocationIsActive({
        ctx: txCtx,
        locationId: set.defaultLocationId,
      });
    }

    const [updatedAO] = await txCtx.db
      .update(schema.orgs)
      .set(set)
      .where(eq(schema.orgs.id, ao.id))
      .returning();

    if (!updatedAO) {
      // Keep the missing-row outcome aligned with the locked lookup above if
      // the update unexpectedly returns no row.
      throw new ORPCError("NOT_FOUND", {
        message: "Failed to find ao to update. Does the AO exist?",
      });
    }

    return {
      ...updatedAO,
      oldRegionId: ao.parentId,
      newRegionId: updatedAO.parentId,
      newLocationIds,
    };
  });
};
