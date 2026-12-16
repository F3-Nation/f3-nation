import { sql } from "@acme/db";
import { db } from "@acme/db/client";
import { describe, expect, it } from "vitest";

// attendance.attendance_type is the only store of an attendance record's type
// (ADR 0007): the old lookup and link tables, and the routines that kept the
// column in step with them, are gone, while their audit history stays.
describe("attendance type schema", () => {
  it("has no attendance type lookup or link table", async () => {
    const [row] = await db.execute<{
      types: string | null;
      links: string | null;
    }>(sql`
      SELECT to_regclass('public.attendance_types')::text AS types,
             to_regclass('public.attendance_x_attendance_types')::text AS links
    `);
    expect(row).toEqual({ types: null, links: null });
  });

  it("has no routine that derives the column from link rows", async () => {
    const [row] = await db.execute<{
      fromLinks: string | null;
      sync: string | null;
      backfill: string | null;
    }>(sql`
      SELECT to_regprocedure('public.attendance_type_from_links(integer)')::text AS "fromLinks",
             to_regprocedure('public.sync_attendance_type()')::text AS sync,
             to_regprocedure('public.backfill_attendance_type(integer)')::text AS backfill
    `);
    expect(row).toEqual({ fromLinks: null, sync: null, backfill: null });
  });

  it("keeps the audit history of both tables", async () => {
    const [row] = await db.execute<{
      types: string | null;
      links: string | null;
    }>(sql`
      SELECT to_regclass('public_history.attendance_types')::text AS types,
             to_regclass('public_history.attendance_x_attendance_types')::text AS links
    `);
    expect(row).toEqual({
      types: "public_history.attendance_types",
      links: "public_history.attendance_x_attendance_types",
    });
  });
});
