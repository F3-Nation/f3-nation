import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, getOrCreateF3NationOrg, uniqueId } from "@acme/api/testing";
import { and, eq, inArray, schema } from "@acme/db";

import type { FixtureApiKey } from "../fixtures/api-keys";
import { createApiKey } from "../fixtures/api-keys";
import { req, target } from "../transport";

/**
 * The attendance writes reject `attendanceTypeIds` in a preprocess step that
 * sees the REST input after the OpenAPI handler has merged the JSON body with
 * the path parameters, so these requests go through that handler.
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

    const createInstance = async (label: string) => {
      const [instance] = await db
        .insert(schema.eventInstances)
        .values({
          name: `${prefix} ${label}`,
          orgId: regionId!,
          startDate: "2026-01-01",
          isActive: true,
          highlight: false,
        })
        .returning({ id: schema.eventInstances.id });
      if (!instance) {
        throw new Error("failed to insert attendance fixture instance");
      }
      eventInstanceIds.push(instance.id);
      return instance.id;
    };

    const createPlannedAttendance = async (eventInstanceId: number) => {
      const [attendance] = await db
        .insert(schema.attendance)
        .values({ eventInstanceId, userId, isPlanned: true })
        .returning({ id: schema.attendance.id });
      if (!attendance) {
        throw new Error("failed to insert attendance fixture record");
      }
      return attendance.id;
    };

    const expectTypeIdsRejected = async (res: Response) => {
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: "BAD_REQUEST",
        data: { issues: [{ path: ["attendanceTypeIds"] }] },
      });
    };

    beforeAll(async () => {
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

    it("accepts a backblast without an org only for an existing event", async () => {
      const eventInstanceId = await createInstance("backblast");
      const path = "/v1/event-instance/backblast";
      const body = {
        startDate: "2026-01-01",
        name: prefix,
        backblast: "Workout recap",
        backblastRich: [],
        backblastTs: null,
        paxCount: 1,
        fngCount: 0,
        meta: {},
        formMetaKeys: [],
        qUserId: userId,
        coQUserIds: [],
        paxUserIds: [],
      };
      const stale = await send("POST", path, {
        ...body,
        eventInstanceId,
        expectedOrgId: apiKey!.orgId,
      });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ code: "CONFLICT" });
      expect(await storedTypes(eventInstanceId, false)).toEqual([]);

      const saved = await send("POST", path, {
        ...body,
        eventInstanceId,
        expectedOrgId: regionId,
      });
      expect(await saved.json()).toMatchObject({ eventInstanceId });
      expect(await storedTypes(eventInstanceId, false)).toEqual(["q"]);

      const refused = await send("POST", path, { ...body, eventTypeId: 1 });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({
        code: "BAD_REQUEST",
        message: "An org is required to create an event instance",
      });
    });

    it("saves consecutive Slack posts and guards a planned DELETE by role", async () => {
      const eventInstanceId = await createInstance("repost");
      await createPlannedAttendance(eventInstanceId);
      for (const [channelId, ts, previousTs, previousChannel] of [
        ["CONE", "1700000000.000100", null, null],
        ["CTWO", "1700000001.000200", 1700000000.0001, "CONE"],
      ] as const) {
        const response = await send("POST", "/v1/slack/preblast", {
          eventInstanceId,
          channelId,
          ts,
        });
        expect(await response.json()).toEqual({ previousTs, previousChannel });
      }
      const url = `/v1/attendance/event-instance/${eventInstanceId}/user/${userId}`;
      const guarded = await send("DELETE", url, { expectedType: "q" });
      expect(await guarded.json()).toEqual({ success: true, deletedCount: 0 });
      expect(await storedTypes(eventInstanceId, true)).toEqual(["pax"]);
      const removed = await send("DELETE", url, { expectedType: "pax" });
      expect(await removed.json()).toEqual({ success: true, deletedCount: 1 });
      expect(await storedTypes(eventInstanceId, true)).toEqual([]);
    });

    it("PATCH Co-Q deltas accepts numeric-string IDs and changes only planned attendance", async () => {
      const instanceId = await createInstance("coq delta");
      await createPlannedAttendance(instanceId);
      const res = await send("PATCH", "/v1/attendance/co-qs", {
        eventInstanceId: String(instanceId),
        addUserIds: [String(userId)],
        removeUserIds: [],
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true });
      expect(await storedTypes(instanceId, true)).toEqual(["co_q"]);
      expect(await storedTypes(instanceId, false)).toEqual([]);
      const noAuth = await target.invoke(
        req("/v1/attendance/co-qs", {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "10.98.1.1",
          },
          body: JSON.stringify({
            eventInstanceId: instanceId,
            addUserIds: [],
            removeUserIds: [userId],
          }),
        }),
      );
      expect(noAuth.status).toBe(401);
      expect(await noAuth.json()).toMatchObject({ code: "UNAUTHORIZED" });
      expect(await storedTypes(instanceId, true)).toEqual(["co_q"]);

      const invalid = await send("PATCH", "/v1/attendance/co-qs", {
        eventInstanceId: instanceId,
        addUserIds: [0],
        removeUserIds: [userId],
      });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({ code: "BAD_REQUEST" });
      expect(await storedTypes(instanceId, true)).toEqual(["co_q"]);
    });

    it.each([
      ["POST /v1/attendance", "/v1/attendance", true],
      ["POST /v1/attendance/actual", "/v1/attendance/actual", false],
    ] as const)(
      "%s rejects attendanceTypeIds and writes nothing",
      async (label, path, isPlanned) => {
        const instanceId = await createInstance(label);
        const res = await send("POST", path, {
          eventInstanceId: instanceId,
          userId,
          attendanceType: "pax",
          attendanceTypeIds: [2],
        });

        await expectTypeIdsRejected(res);
        expect(await storedTypes(instanceId, isPlanned)).toEqual([]);
      },
    );

    it.each([
      ["POST /v1/attendance", "/v1/attendance", true, "q"],
      ["POST /v1/attendance/actual", "/v1/attendance/actual", false, "co_q"],
    ] as const)(
      "%s stores a named attendanceType",
      async (label, path, isPlanned, attendanceType) => {
        const instanceId = await createInstance(label);
        const res = await send("POST", path, {
          eventInstanceId: instanceId,
          userId,
          attendanceType,
        });

        expect(res.status).toBe(200);
        expect(await storedTypes(instanceId, isPlanned)).toEqual([
          attendanceType,
        ]);
      },
    );

    it("PATCH /v1/attendance/{attendanceId}/types rejects attendanceTypeIds and leaves the record unchanged", async () => {
      const instanceId = await createInstance("PATCH rejected");
      const attendanceId = await createPlannedAttendance(instanceId);
      const res = await send("PATCH", `/v1/attendance/${attendanceId}/types`, {
        attendanceType: "co_q",
        attendanceTypeIds: [3],
      });

      await expectTypeIdsRejected(res);
      expect(await storedTypes(instanceId, true)).toEqual(["pax"]);
    });

    it("PATCH /v1/attendance/{attendanceId}/types sets a named attendanceType", async () => {
      const instanceId = await createInstance("PATCH named");
      const attendanceId = await createPlannedAttendance(instanceId);
      const res = await send("PATCH", `/v1/attendance/${attendanceId}/types`, {
        attendanceType: "co_q",
      });

      expect(res.status).toBe(200);
      expect(await storedTypes(instanceId, true)).toEqual(["co_q"]);
    });
  },
);
