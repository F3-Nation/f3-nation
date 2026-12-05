import { readFileSync } from "node:fs";
import { and, eq, inArray, schema, sql } from "@acme/db";
import { db } from "@acme/db/client";
import { expect, it } from "vitest";

import { uniqueId } from "../__tests__/test-utils";

const migration = readFileSync(
  new URL(
    "../../../db/drizzle/0042_one_planned_q_per_event_instance.sql",
    import.meta.url,
  ),
  "utf8",
);
const rollback = new Error("synthetic transaction rollback");

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type TypeName = "PAX" | "Q" | "Co-Q";

it("keeps each event's earliest planned Q and turns the other planned Qs into PAX", async () => {
  await expect(
    db.transaction(async (tx: Tx) => {
      // The test database is already migrated: replay the migration on
      // duplicates the index would refuse.
      await tx.execute(
        sql`DROP INDEX public.attendance_planned_q_event_instance_id_key`,
      );

      const typeIds = {} as Record<TypeName, number>;
      for (const type of ["PAX", "Q", "Co-Q"] as const) {
        const [existing] = await tx
          .select({ id: schema.attendanceTypes.id })
          .from(schema.attendanceTypes)
          .where(eq(schema.attendanceTypes.type, type));
        const [row] = existing
          ? [existing]
          : await tx
              .insert(schema.attendanceTypes)
              .values({ type })
              .returning({ id: schema.attendanceTypes.id });
        typeIds[type] = row!.id;
      }

      const [org] = await tx
        .insert(schema.orgs)
        .values({
          name: `Planned Q Migration ${uniqueId()}`,
          orgType: "region",
          isActive: true,
        })
        .returning({ id: schema.orgs.id });
      const [duplicated, single, soleLinkOnly, keptLinkOnly] = await tx
        .insert(schema.eventInstances)
        .values(
          [1, 2, 3, 4].map((n) => ({
            name: `Planned Q Migration Event ${n} ${uniqueId()}`,
            orgId: org!.id,
            startDate: "2030-01-01",
            isActive: true,
            highlight: false,
          })),
        )
        .returning({ id: schema.eventInstances.id });
      const users = await tx
        .insert(schema.users)
        .values(
          Array.from({ length: 7 }, () => ({
            email: `planned-q-migration-${uniqueId()}@example.invalid`,
          })),
        )
        .returning({ id: schema.users.id });

      // A record with the given link rows. With `column`, its
      // attendance_type is then forced to that value, as a record looks when
      // the backfill or the trigger hasn't set it from the links.
      const record = async (
        eventInstanceId: number,
        userIndex: number,
        isPlanned: boolean,
        links: TypeName[],
        column?: "pax" | "q",
      ) => {
        const [created] = await tx
          .insert(schema.attendance)
          .values({ eventInstanceId, userId: users[userIndex]!.id, isPlanned })
          .returning({ id: schema.attendance.id });
        await tx.insert(schema.attendanceXAttendanceTypes).values(
          links.map((type) => ({
            attendanceId: created!.id,
            attendanceTypeId: typeIds[type],
          })),
        );
        if (column) {
          await tx
            .update(schema.attendance)
            .set({ attendanceType: column })
            .where(eq(schema.attendance.id, created!.id));
        }
        return created!.id;
      };

      const earliestQ = await record(duplicated!.id, 0, true, ["Q"]);
      const qAndCoQ = await record(duplicated!.id, 1, true, ["Q", "Co-Q"]);
      // Only the demote UPDATE after the deletes changes this one: its link rows are already PAX.
      const columnOnlyQ = await record(duplicated!.id, 2, true, ["PAX"], "q");
      // A Q link the backfill hasn't copied to the column yet.
      const linkOnlyQ = await record(duplicated!.id, 3, true, ["Q"], "pax");
      const actualQs = [
        await record(duplicated!.id, 0, false, ["Q"]),
        await record(duplicated!.id, 1, false, ["Q"]),
      ];
      const otherEventQ = await record(single!.id, 4, true, ["Q"]);
      // An event whose only Q the column doesn't show yet.
      const soleLinkOnlyQ = await record(
        soleLinkOnly!.id,
        5,
        true,
        ["Q"],
        "pax",
      );
      // An event whose earliest Q the column doesn't show, with a later one it does.
      const keptLinkOnlyQ = await record(
        keptLinkOnly!.id,
        5,
        true,
        ["Q"],
        "pax",
      );
      const laterColumnQ = await record(keptLinkOnly!.id, 6, true, ["Q"]);

      await tx.execute(sql.raw(migration));

      const stored = async (attendanceId: number) => {
        const [row] = await tx
          .select({ attendanceType: schema.attendance.attendanceType })
          .from(schema.attendance)
          .where(eq(schema.attendance.id, attendanceId));
        const links = await tx
          .select({ type: schema.attendanceTypes.type })
          .from(schema.attendanceXAttendanceTypes)
          .innerJoin(
            schema.attendanceTypes,
            eq(
              schema.attendanceTypes.id,
              schema.attendanceXAttendanceTypes.attendanceTypeId,
            ),
          )
          .where(
            eq(schema.attendanceXAttendanceTypes.attendanceId, attendanceId),
          );
        return {
          attendanceType: row?.attendanceType,
          links: links.map((link) => link.type).sort(),
        };
      };

      expect(await stored(earliestQ)).toEqual({
        attendanceType: "q",
        links: ["Q"],
      });
      for (const demoted of [qAndCoQ, columnOnlyQ, linkOnlyQ, laterColumnQ]) {
        expect(await stored(demoted)).toEqual({
          attendanceType: "pax",
          links: ["PAX"],
        });
      }
      // The untouched Qs, and the kept link-only Qs, which the column now
      // shows so that the index sees them.
      for (const q of [
        ...actualQs,
        otherEventQ,
        soleLinkOnlyQ,
        keptLinkOnlyQ,
      ]) {
        expect(await stored(q)).toEqual({
          attendanceType: "q",
          links: ["Q"],
        });
      }

      const plannedQs = await tx
        .select({ id: schema.attendance.id })
        .from(schema.attendance)
        .where(
          and(
            inArray(schema.attendance.eventInstanceId, [
              duplicated!.id,
              single!.id,
              soleLinkOnly!.id,
              keptLinkOnly!.id,
            ]),
            eq(schema.attendance.isPlanned, true),
            eq(schema.attendance.attendanceType, "q"),
          ),
        );
      expect(plannedQs.map((row) => row.id).sort((a, b) => a - b)).toEqual(
        [earliestQ, otherEventQ, soleLinkOnlyQ, keptLinkOnlyQ].sort(
          (a, b) => a - b,
        ),
      );

      // A second planned Q on an event whose Q was link-only is refused.
      await expect(
        tx.transaction((savepoint) =>
          savepoint.insert(schema.attendance).values({
            eventInstanceId: soleLinkOnly!.id,
            userId: users[6]!.id,
            isPlanned: true,
            attendanceType: "q",
          }),
        ),
      ).rejects.toMatchObject({
        cause: {
          code: "23505",
          constraint_name: "attendance_planned_q_event_instance_id_key",
        },
      });

      const [index] = await tx.execute<{ indexdef: string }>(sql`
        SELECT indexdef FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname = 'attendance_planned_q_event_instance_id_key'`);
      expect(index?.indexdef).toContain("UNIQUE INDEX");

      throw rollback;
    }),
  ).rejects.toBe(rollback);
});
