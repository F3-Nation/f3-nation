import { and, eq, isNull } from "..";
import { schema } from "..";
import type { AppDb } from "../client";
import { POSITIONS } from "./data";

export async function seedPositions(db: AppDb): Promise<void> {
  // 11. Positions — global standard F3 positions (orgId null = applies to all orgs)
  //
  // Only global rows are considered. A region can define a position with the same
  // name as a nation position, a region's own "Site Q", and those rows belong to
  // the region: an earlier seed made per-region copies, but a fresh local:setup
  // does not, so nothing here deletes or converts an org-owned row.
  for (const position of POSITIONS) {
    const globalRows = await db
      .select()
      .from(schema.positions)
      .where(
        and(
          eq(schema.positions.name, position.name),
          isNull(schema.positions.orgId),
        ),
      );

    if (globalRows.length > 0) {
      continue;
    }

    await db.insert(schema.positions).values({
      name: position.name,
      description: position.description,
      orgId: null,
      orgType: "region",
      isActive: true,
    });
    console.log(`  + Inserted position "${position.name}" (global)`);
  }
}
