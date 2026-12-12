import { and, eq, isNull } from "..";
import { schema } from "..";
import type { AppDb } from "../client";
import { POSITIONS } from "./data";

export async function seedPositions(db: AppDb): Promise<void> {
  // 11. Positions — global standard F3 positions (orgId null = applies to all orgs)
  //
  // Only global rows are considered. A region can define a position with the same
  // name as a nation position, a region's own "Site Q", and those rows belong to
  // the region, so nothing here deletes or converts an org-owned row.
  // When the name has exactly one global row, that row's org type is kept
  // equal to POSITIONS. A name with several global rows is one the nation
  // defines once per org type, and those rows are left alone.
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
    const globalRow = globalRows[0];

    if (globalRow) {
      if (
        globalRows.length > 1 &&
        !globalRows.some((p) => p.orgType === position.orgType)
      ) {
        console.log(
          `  ! Position "${position.name}" has ${globalRows.length} global rows, none with org type ${position.orgType}; left unchanged`,
        );
      }
      if (globalRows.length === 1 && globalRow.orgType !== position.orgType) {
        await db
          .update(schema.positions)
          .set({ orgType: position.orgType })
          .where(eq(schema.positions.id, globalRow.id));
        console.log(
          `  ~ Set position "${position.name}" org type to ${position.orgType}`,
        );
      }
      continue;
    }

    await db.insert(schema.positions).values({
      name: position.name,
      description: position.description,
      orgId: null,
      orgType: position.orgType,
      isActive: true,
    });
    console.log(`  + Inserted position "${position.name}" (global)`);
  }
}
