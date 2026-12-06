import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  db,
  ensureAttendanceTypes,
  getOrCreateF3NationOrg,
  uniqueId,
} from "@acme/api/testing";
import { and, eq, inArray, schema } from "@acme/db";

import type { FixtureApiKey } from "../fixtures/api-keys";
import { createApiKey } from "../fixtures/api-keys";
import { req, target } from "../transport";

/**
 * The attendance writes reject `attendanceTypeIds` in a preprocess step that
 * sees the REST input after the OpenAPI handler has merged the JSON body with
 * the path parameters. These requests go through that handler, which the
 * router-level tests in packages/api skip.
 *
 * Needs fixtures the server can see, so it runs in-process and on the CI
 * bundle leg (CHAR_TEST_SHARED_DB=1), never against Staging.
 */
describe.runIf(target.sharesDatabase)(
  "attendance type writes over REST",
  () => {
    const prefix = `Attendance type writes ${uniqueId()}`;
    const eventInstanceIds: number[] = [];
    let regionId: number | undefined;
    let apiKey: FixtureApiKey | undefined;
    let userId: number;
    let createInstanceId: number;
    let updateInstanceId: number;
    let existingAttendanceId: number;
    let requestIndex = 0;

    const send = (method: string, path: string, body: unknown) =>
      target.invoke(
        req(path, {
          method,
          headers: {
            authorization: `Bearer ${apiKey!.key}`,
            // API-key resolution requires a client header.
            client: "characterization",
            "content-type": "application/json",
            "x-forwarded-for": `10.98.0.${++requestIndex}`,
          },
          body: JSON.stringify(body),
        }),
      );

    const storedTypes = async (eventInstanceId: number, isPlanned: boolean) =>
      (
        await db
          .select({ attendanceType: schema.attendance.attendanceType })
          .from(schema.attendance)
          .where(
            and(
              eq(schema.attendance.eventInstanceId, eventInstanceId),
              eq(schema.attendance.userId, userId),
              eq(schema.attendance.isPlanned, isPlanned),
            ),
          )
      ).map((row) => row.attendanceType);

    const expectTypeIdsRejected = async (res: Response) => {
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: "BAD_REQUEST",
        data: { issues: [{ path: ["attendanceTypeIds"] }] },
      });
    };

    beforeAll(async () => {
      await ensureAttendanceTypes();
      const nation = await getOrCreateF3NationOrg();
      const [region] = await db
        .insert(schema.orgs)
        .values({
          name: prefix,
          orgType: "region",
          parentId: nation.id,
          isActive: true,
        })
        .returning({ id: schema.orgs.id });
      if (!region)
        throw new Error("failed to insert attendance fixture region");
      regionId = region.id;

      apiKey = await createApiKey({
        roles: [{ orgId: region.id, roleName: "editor" }],
      });
      userId = apiKey.ownerId;

      for (const label of ["Create", "Update"]) {
        const [instance] = await db
          .insert(schema.eventInstances)
          .values({
            name: `${prefix} ${label}`,
            orgId: region.id,
            startDate: "2026-01-01",
            isActive: true,
            highlight: false,
          })
          .returning({ id: schema.eventInstances.id });
        if (!instance) {
          throw new Error("failed to insert attendance fixture instance");
        }
        eventInstanceIds.push(instance.id);
      }
      [createInstanceId, updateInstanceId] = eventInstanceIds as [
        number,
        number,
      ];

      const [attendance] = await db
        .insert(schema.attendance)
        .values({ eventInstanceId: updateInstanceId, userId, isPlanned: true })
        .returning({ id: schema.attendance.id });
      if (!attendance) {
        throw new Error("failed to insert attendance fixture record");
      }
      existingAttendanceId = attendance.id;
    });

    afterAll(async () => {
      if (eventInstanceIds.length) {
        await db
          .delete(schema.attendance)
          .where(inArray(schema.attendance.eventInstanceId, eventInstanceIds));
        await db
          .delete(schema.eventInstances)
          .where(inArray(schema.eventInstances.id, eventInstanceIds));
      }
      await apiKey?.cleanup();
      if (regionId !== undefined) {
        await db.delete(schema.orgs).where(eq(schema.orgs.id, regionId));
      }
    });

    it.each([
      ["POST /v1/attendance", "/v1/attendance", true],
      ["POST /v1/attendance/actual", "/v1/attendance/actual", false],
    ] as const)(
      "%s rejects attendanceTypeIds and writes nothing",
      async (_label, path, isPlanned) => {
        const res = await send("POST", path, {
          eventInstanceId: createInstanceId,
          userId,
          attendanceType: "pax",
          attendanceTypeIds: [2],
        });

        await expectTypeIdsRejected(res);
        expect(await storedTypes(createInstanceId, isPlanned)).toEqual([]);
      },
    );

    it.each([
      ["POST /v1/attendance", "/v1/attendance", true, "q"],
      ["POST /v1/attendance/actual", "/v1/attendance/actual", false, "co_q"],
    ] as const)(
      "%s stores a named attendanceType",
      async (_label, path, isPlanned, attendanceType) => {
        const res = await send("POST", path, {
          eventInstanceId: createInstanceId,
          userId,
          attendanceType,
        });

        expect(res.status).toBe(200);
        expect(await storedTypes(createInstanceId, isPlanned)).toEqual([
          attendanceType,
        ]);
      },
    );

    it("PATCH /v1/attendance/{attendanceId}/types rejects attendanceTypeIds and leaves the record unchanged", async () => {
      const res = await send(
        "PATCH",
        `/v1/attendance/${existingAttendanceId}/types`,
        { attendanceType: "co_q", attendanceTypeIds: [3] },
      );

      await expectTypeIdsRejected(res);
      expect(await storedTypes(updateInstanceId, true)).toEqual(["pax"]);
    });

    it("PATCH /v1/attendance/{attendanceId}/types sets a named attendanceType", async () => {
      const res = await send(
        "PATCH",
        `/v1/attendance/${existingAttendanceId}/types`,
        { attendanceType: "co_q" },
      );

      expect(res.status).toBe(200);
      expect(await storedTypes(updateInstanceId, true)).toEqual(["co_q"]);
    });
  },
);
