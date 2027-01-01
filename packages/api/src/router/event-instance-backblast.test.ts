/**
 * Tests for the backblast procedures of the Event Instance Router:
 * `saveBackblast` and `captureWeather`.
 *
 * These tests require TEST_DATABASE_URL to point at a seeded test database.
 */

import { vi } from "vitest";

import type * as RescopeModule from "../require-editor-on-rescope";

const mockLimit = vi.hoisted(() => vi.fn());
const mockCaptureWeather = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

vi.mock("../lib/weather/capture", () => ({
  captureWeather: mockCaptureWeather,
}));

vi.mock("../logger", { spy: true });

// Runs after the save's authorization and before its row lock, so a test can
// change the event in between.
const afterAuthorization = vi.hoisted(() => ({
  run: undefined as undefined | (() => Promise<void>),
}));

vi.mock("../require-editor-on-rescope", async (importOriginal) => {
  const actual = await importOriginal<typeof RescopeModule>();
  return {
    requireEditorOnRescope: async (
      args: Parameters<typeof actual.requireEditorOnRescope>[0],
    ) => {
      await actual.requireEditorOnRescope(args);
      await afterAuthorization.run?.();
    },
  };
});

import { and, eq, schema, sql } from "@acme/db";
import type { AttendanceType } from "@acme/shared/app/enums";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanup,
  createEditorSession,
  createTestClient,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";
import { logError } from "../logger";

const CAPTURED = {
  status: "captured",
  source: "nws",
  station_id: "KCLT",
  observed_at: "2026-12-02T10:51:00Z",
  temperature_f: 28,
  feels_like_f: 19.4,
  description: "Light Snow",
} as const;

describe("Event Instance backblast procedures", () => {
  const createdEventInstanceIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdUserIds: number[] = [];
  const createdLocationIds: number[] = [];
  const createdEventTypeIds: number[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    afterAuthorization.run = undefined;
    mockLimit.mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: Date.now() + 60000,
    });
  });

  afterAll(async () => {
    for (const id of createdEventInstanceIds.splice(0).reverse()) {
      try {
        await db
          .delete(schema.attendance)
          .where(eq(schema.attendance.eventInstanceId, id));
        await db
          .delete(schema.eventInstancesXEventTypes)
          .where(eq(schema.eventInstancesXEventTypes.eventInstanceId, id));
        await db
          .delete(schema.eventInstances)
          .where(eq(schema.eventInstances.id, id));
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const id of createdEventTypeIds.splice(0)) {
      try {
        await db.delete(schema.eventTypes).where(eq(schema.eventTypes.id, id));
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const id of createdLocationIds.splice(0)) {
      try {
        await db.delete(schema.locations).where(eq(schema.locations.id, id));
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const id of createdUserIds.splice(0)) {
      try {
        await cleanup.user(id);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const id of createdOrgIds.splice(0).reverse()) {
      try {
        await cleanup.org(id);
      } catch {
        // Ignore errors during cleanup
      }
    }
  }, 30000);

  const createRegionWithAO = async () => {
    const nation = await getOrCreateF3NationOrg();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Test Region ${uniqueId()}`,
        orgType: "region",
        parentId: nation.id,
        isActive: true,
      })
      .returning();
    createdOrgIds.push(region!.id);
    const ao = await createAO(region!.id);
    return { region: region!, ao };
  };

  const createAO = async (regionId: number, isActive = true) => {
    const [ao] = await db
      .insert(schema.orgs)
      .values({
        name: `Test AO ${uniqueId()}`,
        orgType: "ao",
        parentId: regionId,
        isActive,
      })
      .returning();
    createdOrgIds.push(ao!.id);
    return ao!;
  };

  const createLocation = async (
    orgId: number,
    options: { isActive?: boolean; latitude?: number | null } = {},
  ) => {
    const [location] = await db
      .insert(schema.locations)
      .values({
        name: `Test Location ${uniqueId()}`,
        orgId,
        isActive: options.isActive ?? true,
        latitude: options.latitude === undefined ? 35.2271 : options.latitude,
        longitude: options.latitude === null ? null : -80.8431,
      })
      .returning();
    createdLocationIds.push(location!.id);
    return location!;
  };

  const createEventType = async (
    options: { isActive?: boolean; specificOrgId?: number } = {},
  ) => {
    const [eventType] = await db
      .insert(schema.eventTypes)
      .values({
        name: `Test Event Type ${uniqueId()}`,
        eventCategory: "first_f",
        isActive: options.isActive ?? true,
        specificOrgId: options.specificOrgId ?? null,
      })
      .returning();
    createdEventTypeIds.push(eventType!.id);
    return eventType!;
  };

  const createUser = async (status: "active" | "inactive" = "active") => {
    const [user] = await db
      .insert(schema.users)
      .values({
        email: `test-${uniqueId()}@example.com`,
        f3Name: `TestUser ${uniqueId()}`,
        status,
      })
      .returning();
    createdUserIds.push(user!.id);
    return user!;
  };

  const createEventInstance = async (
    orgId: number,
    options: {
      locationId?: number | null;
      startTime?: string | null;
      isActive?: boolean;
      meta?: Record<string, unknown>;
      eventTypeId?: number;
    } = {},
  ) => {
    const [eventInstance] = await db
      .insert(schema.eventInstances)
      .values({
        name: `Test Event ${uniqueId()}`,
        orgId,
        locationId: options.locationId ?? null,
        startDate: "2026-12-02",
        startTime: options.startTime === undefined ? "0530" : options.startTime,
        isActive: options.isActive ?? true,
        highlight: false,
        meta: options.meta,
      })
      .returning();
    createdEventInstanceIds.push(eventInstance!.id);
    if (options.eventTypeId) {
      await db.insert(schema.eventInstancesXEventTypes).values({
        eventInstanceId: eventInstance!.id,
        eventTypeId: options.eventTypeId,
      });
    }
    return eventInstance!;
  };

  const addAttendance = async (
    eventInstanceId: number,
    userId: number,
    attendanceType: AttendanceType,
    isPlanned: boolean,
  ) => {
    await db
      .insert(schema.attendance)
      .values({ eventInstanceId, userId, attendanceType, isPlanned });
  };

  const attendanceOf = async (eventInstanceId: number) =>
    (
      await db
        .select({
          userId: schema.attendance.userId,
          attendanceType: schema.attendance.attendanceType,
          isPlanned: schema.attendance.isPlanned,
        })
        .from(schema.attendance)
        .where(eq(schema.attendance.eventInstanceId, eventInstanceId))
    ).sort(
      (a, b) =>
        Number(a.isPlanned) - Number(b.isPlanned) || a.userId - b.userId,
    );

  const eventTypeIdsOf = async (eventInstanceId: number) =>
    (
      await db
        .select({ id: schema.eventInstancesXEventTypes.eventTypeId })
        .from(schema.eventInstancesXEventTypes)
        .where(
          eq(schema.eventInstancesXEventTypes.eventInstanceId, eventInstanceId),
        )
    ).map(({ id }) => id);

  const eventInstanceRow = async (id: number) => {
    const [row] = await db
      .select()
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, id));
    return row!;
  };

  const editorOf = (org: { id: number; name: string }) =>
    mockAuthWithSession(
      createEditorSession({ orgId: org.id, orgName: org.name }),
    );

  /** A region with an AO, location, event type, a scheduled event and three PAX. */
  const scheduledSetup = async () => {
    const { region, ao } = await createRegionWithAO();
    const location = await createLocation(region.id);
    const oldType = await createEventType();
    const newType = await createEventType({ specificOrgId: region.id });
    const event = await createEventInstance(ao.id, {
      locationId: location.id,
      eventTypeId: oldType.id,
    });
    const [q, coQ, pax] = [
      await createUser(),
      await createUser(),
      await createUser(),
    ];
    return { region, ao, location, oldType, newType, event, q, coQ, pax };
  };

  const backblastInput = (
    s: Awaited<ReturnType<typeof scheduledSetup>>,
    overrides: Record<string, unknown> = {},
  ) => ({
    eventInstanceId: s.event.id,
    orgId: s.ao.id,
    startDate: "2026-12-02",
    name: "Cold one",
    backblast: "Backblast! Cold one",
    backblastRich: [{ type: "section", text: { type: "mrkdwn", text: "hi" } }],
    backblastTs: 1764670000.123456,
    paxCount: 3,
    fngCount: 0,
    meta: { "Custom Field": "value" },
    qUserId: s.q.id,
    coQUserIds: [s.coQ.id],
    paxUserIds: [s.pax.id],
    ...overrides,
  });

  describe("saveBackblast", () => {
    it("keeps the current AO, its location and all types when a form omits scheduling IDs", async () => {
      const s = await scheduledSetup();
      const input = backblastInput(s, { orgId: undefined, formMetaKeys: [] });
      const ao = await createAO(s.region.id);
      const location = await createLocation(ao.id);
      const extraType = await createEventType();
      await editorOf(s.region);
      await db
        .update(schema.eventInstances)
        .set({ orgId: ao.id, locationId: location.id })
        .where(eq(schema.eventInstances.id, s.event.id));
      await db
        .update(schema.eventInstancesXEventTypes)
        .set({ eventTypeId: s.newType.id })
        .where(
          eq(schema.eventInstancesXEventTypes.eventInstanceId, s.event.id),
        );
      await db.insert(schema.eventInstancesXEventTypes).values({
        eventInstanceId: s.event.id,
        eventTypeId: extraType.id,
      });

      await expect(
        createTestClient().eventInstance.saveBackblast({
          ...input,
          expectedOrgId: s.ao.id,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await eventInstanceRow(s.event.id)).toMatchObject({
        orgId: ao.id,
        locationId: location.id,
        backblast: null,
        backblastTs: null,
      });
      expect(await attendanceOf(s.event.id)).toEqual([]);
      expect(new Set(await eventTypeIdsOf(s.event.id))).toEqual(
        new Set([s.newType.id, extraType.id]),
      );

      await createTestClient().eventInstance.saveBackblast(input);

      expect(await eventInstanceRow(s.event.id)).toMatchObject({
        orgId: ao.id,
        locationId: location.id,
        backblast: input.backblast,
      });
      expect(new Set(await eventTypeIdsOf(s.event.id))).toEqual(
        new Set([s.newType.id, extraType.id]),
      );
      expect(await attendanceOf(s.event.id)).toContainEqual({
        userId: s.q.id,
        attendanceType: "q",
        isPlanned: false,
      });
    });

    it("applies only form edits to the latest event and replaces actual attendance", async () => {
      const s = await scheduledSetup();
      const location = await createLocation(s.ao.id);
      await addAttendance(s.event.id, s.pax.id, "q", false);
      await editorOf(s.region);
      const input = backblastInput(s, {
        locationId: s.location.id,
        meta: { Notes: "edited", admin: "stale", weather: null },
        formMetaKeys: ["Notes", "exclude_from_pax_vault", "weather"],
      });
      await db
        .update(schema.eventInstances)
        .set({
          startDate: "2026-12-08",
          locationId: location.id,
        })
        .where(eq(schema.eventInstances.id, s.event.id));
      afterAuthorization.run = async () => {
        await db
          .update(schema.eventInstances)
          .set({
            meta: {
              admin: "latest",
              weather: CAPTURED,
              exclude_from_pax_vault: true,
              downrange_posts: ["new"],
            },
          })
          .where(eq(schema.eventInstances.id, s.event.id));
      };

      const result =
        await createTestClient().eventInstance.saveBackblast(input);
      const meta = {
        Notes: "edited",
        admin: "latest",
        weather: CAPTURED,
        gloom_misery_index: 7,
        downrange_posts: ["new"],
      };
      expect(result.meta).toEqual(meta);
      expect(await eventInstanceRow(s.event.id)).toMatchObject({
        startDate: "2026-12-08",
        locationId: location.id,
        name: "Cold one",
        meta,
      });
      expect(await attendanceOf(s.event.id)).toEqual([
        { userId: s.q.id, attendanceType: "q", isPlanned: false },
        { userId: s.coQ.id, attendanceType: "co_q", isPlanned: false },
        { userId: s.pax.id, attendanceType: "pax", isPlanned: false },
      ]);
    });

    it("treats an empty form key list as no edits, even without stored metadata", async () => {
      const s = await scheduledSetup();
      await editorOf(s.region);
      await createTestClient().eventInstance.saveBackblast(
        backblastInput(s, {
          formMetaKeys: [],
          startDate: "2026-12-09",
          locationId: null,
        }),
      );
      const row = await eventInstanceRow(s.event.id);
      expect(row.meta).toEqual({});
      expect(row.startDate).toBe(s.event.startDate);
      expect(row.locationId).toBe(s.location.id);
    });

    it("saves the event, its event type and its attendance with each type", async () => {
      const s = await scheduledSetup();
      const newLocation = await createLocation(s.ao.id);
      await addAttendance(s.event.id, s.q.id, "q", true);
      await addAttendance(s.event.id, s.pax.id, "pax", false);
      await editorOf(s.region);

      const result = await createTestClient().eventInstance.saveBackblast(
        backblastInput(s, {
          locationId: newLocation.id,
          eventTypeId: s.newType.id,
          // The Q and Co-Q also listed as PAX keep their leadership type.
          paxUserIds: [s.pax.id, s.q.id, s.coQ.id],
        }),
      );

      expect(result).toEqual({
        eventInstanceId: s.event.id,
        meta: { "Custom Field": "value" },
      });
      const row = await eventInstanceRow(s.event.id);
      expect(row).toMatchObject({
        name: "Cold one",
        startDate: "2026-12-02",
        orgId: s.ao.id,
        locationId: newLocation.id,
        backblast: "Backblast! Cold one",
        backblastRich: [
          { type: "section", text: { type: "mrkdwn", text: "hi" } },
        ],
        backblastTs: 1764670000.123456,
        paxCount: 3,
        fngCount: 0,
        isActive: true,
        meta: { "Custom Field": "value" },
      });
      expect(await eventTypeIdsOf(s.event.id)).toEqual([s.newType.id]);
      expect(await attendanceOf(s.event.id)).toEqual(
        [
          { userId: s.q.id, attendanceType: "q", isPlanned: false },
          { userId: s.coQ.id, attendanceType: "co_q", isPlanned: false },
          { userId: s.pax.id, attendanceType: "pax", isPlanned: false },
          { userId: s.q.id, attendanceType: "q", isPlanned: true },
        ].sort(
          (a, b) =>
            Number(a.isPlanned) - Number(b.isPlanned) || a.userId - b.userId,
        ),
      );
    });

    it("leaves the location and event type alone when they are not sent", async () => {
      const s = await scheduledSetup();
      await editorOf(s.region);

      await createTestClient().eventInstance.saveBackblast(backblastInput(s));

      expect((await eventInstanceRow(s.event.id)).locationId).toBe(
        s.location.id,
      );
      expect(await eventTypeIdsOf(s.event.id)).toEqual([s.oldType.id]);
    });

    it.each([
      ["explicit", {}],
      ["omitted", { orgId: undefined }],
    ] as const)(
      "keeps every event type when the one sent is already linked (%s org)",
      async (_, options) => {
        const s = await scheduledSetup();
        await db.insert(schema.eventInstancesXEventTypes).values({
          eventInstanceId: s.event.id,
          eventTypeId: s.newType.id,
        });
        await editorOf(s.region);

        await createTestClient().eventInstance.saveBackblast(
          backblastInput(s, { ...options, eventTypeId: s.oldType.id }),
        );

        expect(
          (await eventTypeIdsOf(s.event.id)).sort((a, b) => a - b),
        ).toEqual([s.oldType.id, s.newType.id].sort((a, b) => a - b));
      },
    );

    it.each([{}, { formMetaKeys: [] }])(
      "moves the event and replaces its types when explicitly requested (%j)",
      async (options) => {
        const s = await scheduledSetup();
        const otherAO = await createAO(s.region.id);
        await db.insert(schema.eventInstancesXEventTypes).values({
          eventInstanceId: s.event.id,
          eventTypeId: s.newType.id,
        });
        await editorOf(s.region);

        await createTestClient().eventInstance.saveBackblast(
          backblastInput(s, {
            ...options,
            orgId: otherAO.id,
            eventTypeId: s.oldType.id,
          }),
        );

        expect(await eventInstanceRow(s.event.id)).toMatchObject({
          orgId: otherAO.id,
          locationId: s.location.id,
        });

        expect(await eventTypeIdsOf(s.event.id)).toEqual([s.oldType.id]);
      },
    );

    it("checks the expected host against the source of an explicit move", async () => {
      const s = await scheduledSetup();
      const destination = await createAO(s.region.id);
      await editorOf(s.region);
      const client = createTestClient();
      const move = backblastInput(s, { orgId: destination.id });

      await expect(
        client.eventInstance.saveBackblast({
          ...move,
          expectedOrgId: destination.id,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await eventInstanceRow(s.event.id)).toMatchObject({
        orgId: s.ao.id,
        backblast: null,
      });
      expect(await attendanceOf(s.event.id)).toEqual([]);

      await client.eventInstance.saveBackblast({
        ...move,
        expectedOrgId: s.ao.id,
      });
      expect((await eventInstanceRow(s.event.id)).orgId).toBe(destination.id);
    });

    it("clears the location when null is sent", async () => {
      const s = await scheduledSetup();
      await editorOf(s.region);

      await createTestClient().eventInstance.saveBackblast(
        backblastInput(s, { locationId: null }),
      );

      expect((await eventInstanceRow(s.event.id)).locationId).toBeNull();
    });

    it("can be saved again, replacing the actual attendance", async () => {
      const s = await scheduledSetup();
      await editorOf(s.region);
      const client = createTestClient();

      await client.eventInstance.saveBackblast(backblastInput(s));
      await client.eventInstance.saveBackblast(
        backblastInput(s, { coQUserIds: [], paxUserIds: [s.coQ.id] }),
      );

      expect(await attendanceOf(s.event.id)).toEqual(
        [
          { userId: s.q.id, attendanceType: "q", isPlanned: false },
          { userId: s.coQ.id, attendanceType: "pax", isPlanned: false },
        ].sort((a, b) => a.userId - b.userId),
      );
    });

    it("keeps the stored weather and works out the GMI from it, ignoring reserved keys sent", async () => {
      const s = await scheduledSetup();
      await db
        .update(schema.eventInstances)
        .set({
          meta: {
            weather: CAPTURED,
            gloom_misery_index: 1,
            downrange_posts: [{ team_id: "T1", channel: "C1", ts: "1.2" }],
          },
        })
        .where(eq(schema.eventInstances.id, s.event.id));
      await editorOf(s.region);

      const result = await createTestClient().eventInstance.saveBackblast(
        backblastInput(s, {
          paxCount: 5,
          meta: {
            "Custom Field": "value",
            weather: { status: "captured", temperature_f: 90 },
            gloom_misery_index: 99,
          },
        }),
      );

      // 28°F is 4° below freezing, plus 5 PAX. The 19.4°F feels-like isn't used.
      const expectedMeta = {
        "Custom Field": "value",
        weather: CAPTURED,
        gloom_misery_index: 9,
      };
      expect(result.meta).toEqual(expectedMeta);
      expect((await eventInstanceRow(s.event.id)).meta).toEqual(expectedMeta);
    });

    it("never takes a weather reading or GMI from the caller", async () => {
      const s = await scheduledSetup();
      await editorOf(s.region);

      const result = await createTestClient().eventInstance.saveBackblast(
        backblastInput(s, {
          meta: { weather: CAPTURED, gloom_misery_index: 99, Other: 1 },
        }),
      );

      expect(result.meta).toEqual({ Other: 1 });
      expect((await eventInstanceRow(s.event.id)).meta).toEqual({ Other: 1 });
    });

    it("stores no GMI above freezing, even when it felt colder", async () => {
      const s = await scheduledSetup();
      await db
        .update(schema.eventInstances)
        .set({
          meta: {
            weather: { ...CAPTURED, temperature_f: 35, feels_like_f: 27 },
          },
        })
        .where(eq(schema.eventInstances.id, s.event.id));
      await editorOf(s.region);

      const result = await createTestClient().eventInstance.saveBackblast(
        backblastInput(s, { meta: {} }),
      );

      expect(result.meta).toEqual({
        weather: { ...CAPTURED, temperature_f: 35, feels_like_f: 27 },
      });
    });

    it.each([{}, { formMetaKeys: [] }, { expectedOrgId: 2147483000 }])(
      "creates an unscheduled event with its location, metadata, event type and attendance (%j)",
      async (options) => {
        const s = await scheduledSetup();
        await editorOf(s.region);

        const { eventInstanceId } =
          await createTestClient().eventInstance.saveBackblast(
            backblastInput(s, {
              ...options,
              eventInstanceId: undefined,
              locationId: s.location.id,
              eventTypeId: s.newType.id,
            }),
          );
        createdEventInstanceIds.push(eventInstanceId);

        expect(eventInstanceId).not.toBe(s.event.id);
        expect(await eventInstanceRow(eventInstanceId)).toMatchObject({
          name: "Cold one",
          meta: { "Custom Field": "value" },
          orgId: s.ao.id,
          locationId: s.location.id,
          startDate: "2026-12-02",
          startTime: null,
          isActive: true,
          highlight: false,
          isPrivate: false,
          backblastTs: 1764670000.123456,
        });
        expect(await eventTypeIdsOf(eventInstanceId)).toEqual([s.newType.id]);
        expect(await attendanceOf(eventInstanceId)).toEqual(
          [
            { userId: s.q.id, attendanceType: "q", isPlanned: false },
            { userId: s.coQ.id, attendanceType: "co_q", isPlanned: false },
            { userId: s.pax.id, attendanceType: "pax", isPlanned: false },
            { userId: s.q.id, attendanceType: "q", isPlanned: true },
          ].sort(
            (a, b) =>
              Number(a.isPlanned) - Number(b.isPlanned) || a.userId - b.userId,
          ),
        );
      },
    );

    describe("refusals leave the event unchanged", () => {
      const expectUnchanged = async (
        s: Awaited<ReturnType<typeof scheduledSetup>>,
      ) => {
        const row = await eventInstanceRow(s.event.id);
        expect(row.backblast).toBeNull();
        expect(row.name).toBe(s.event.name);
        expect(await eventTypeIdsOf(s.event.id)).toEqual([s.oldType.id]);
        expect(await attendanceOf(s.event.id)).toEqual([
          { userId: s.pax.id, attendanceType: "pax", isPlanned: false },
        ]);
      };

      const expectRefused = async (
        makeInput: (
          s: Awaited<ReturnType<typeof scheduledSetup>>,
        ) => Promise<Record<string, unknown>> | Record<string, unknown>,
        code: string,
        authAs?: (
          s: Awaited<ReturnType<typeof scheduledSetup>>,
        ) => Promise<void> | void,
      ) => {
        const s = await scheduledSetup();
        await addAttendance(s.event.id, s.pax.id, "pax", false);
        if (authAs) await authAs(s);
        else await editorOf(s.region);
        const input = await makeInput(s);

        await expect(
          createTestClient().eventInstance.saveBackblast(
            input as Parameters<
              ReturnType<
                typeof createTestClient
              >["eventInstance"]["saveBackblast"]
            >[0],
          ),
        ).rejects.toMatchObject({ code });
        await expectUnchanged(s);
      };

      it("checks the stored AO when the form omits the org", async () => {
        await expectRefused(
          (s) => backblastInput(s, { orgId: undefined, formMetaKeys: [] }),
          "UNAUTHORIZED",
          async (s) => editorOf(await createAO(s.region.id)),
        );
      });

      it("checks the stored AO before reporting a stale host", async () => {
        const other = await createRegionWithAO();
        await expectRefused(
          (s) =>
            backblastInput(s, {
              orgId: undefined,
              expectedOrgId: other.ao.id,
              formMetaKeys: [],
            }),
          "UNAUTHORIZED",
          async () => editorOf(other.region),
        );
      });

      it("refuses an editor of another region", async () => {
        await expectRefused(
          (s) => backblastInput(s),
          "UNAUTHORIZED",
          async () => {
            const other = await createRegionWithAO();
            await editorOf(other.region);
          },
        );
      });

      it("refuses moving the event to an AO the caller cannot edit", async () => {
        const other = await createRegionWithAO();
        await expectRefused(
          (s) => backblastInput(s, { orgId: other.ao.id }),
          "UNAUTHORIZED",
        );
      });

      it("refuses moving another region's event into an AO the caller edits", async () => {
        const other = await createRegionWithAO();
        await expectRefused(
          (s) => backblastInput(s, { orgId: other.ao.id }),
          "UNAUTHORIZED",
          async () => {
            await editorOf(other.region);
          },
        );
      });

      it("refuses a missing event", async () => {
        await expectRefused(
          (s) => backblastInput(s, { eventInstanceId: 2147483000 }),
          "NOT_FOUND",
        );
      });

      it("refuses an inactive event", async () => {
        await expectRefused(async (s) => {
          await db
            .update(schema.eventInstances)
            .set({ isActive: false })
            .where(eq(schema.eventInstances.id, s.event.id));
          return backblastInput(s);
        }, "NOT_FOUND");
        // expectUnchanged reads the row it deactivated; is_active stays false.
      });

      it("refuses an inactive AO", async () => {
        await expectRefused(
          async (s) =>
            backblastInput(s, {
              orgId: (await createAO(s.region.id, false)).id,
            }),
          "BAD_REQUEST",
        );
      });

      it("refuses an attendee who does not exist", async () => {
        await expectRefused(
          (s) => backblastInput(s, { paxUserIds: [s.pax.id, 2147483000] }),
          "BAD_REQUEST",
        );
      });

      it("refuses an attendee whose account is inactive", async () => {
        await expectRefused(
          async (s) =>
            backblastInput(s, {
              coQUserIds: [(await createUser("inactive")).id],
            }),
          "BAD_REQUEST",
        );
      });

      it("refuses a location that does not exist", async () => {
        await expectRefused(
          (s) => backblastInput(s, { locationId: 2147483000 }),
          "NOT_FOUND",
        );
      });

      it("refuses an inactive location", async () => {
        await expectRefused(
          async (s) =>
            backblastInput(s, {
              locationId: (
                await createLocation(s.region.id, { isActive: false })
              ).id,
            }),
          "BAD_REQUEST",
        );
      });

      it("refuses a location in another region", async () => {
        const other = await createRegionWithAO();
        await expectRefused(
          async (s) =>
            backblastInput(s, {
              locationId: (await createLocation(other.region.id)).id,
            }),
          "BAD_REQUEST",
        );
      });

      it("refuses an inactive event type", async () => {
        await expectRefused(
          async (s) =>
            backblastInput(s, {
              eventTypeId: (await createEventType({ isActive: false })).id,
            }),
          "BAD_REQUEST",
        );
      });

      it("refuses an event type of another region", async () => {
        const other = await createRegionWithAO();
        await expectRefused(
          async (s) =>
            backblastInput(s, {
              eventTypeId: (
                await createEventType({ specificOrgId: other.region.id })
              ).id,
            }),
          "BAD_REQUEST",
        );
      });

      it("refuses a missing event type", async () => {
        await expectRefused(
          (s) => backblastInput(s, { eventTypeId: 2147483000 }),
          "NOT_FOUND",
        );
      });
    });

    it.each(["explicit", "omitted"])(
      "saves an event whose own location, event type and org have since been closed (%s IDs)",
      async (ids) => {
        const s = await scheduledSetup();
        await db
          .update(schema.locations)
          .set({ isActive: false })
          .where(eq(schema.locations.id, s.location.id));
        await db
          .update(schema.eventTypes)
          .set({ isActive: false })
          .where(eq(schema.eventTypes.id, s.oldType.id));
        await db
          .update(schema.orgs)
          .set({ isActive: false })
          .where(eq(schema.orgs.id, s.ao.id));
        await editorOf(s.region);

        await createTestClient().eventInstance.saveBackblast(
          backblastInput(
            s,
            ids === "omitted"
              ? { orgId: undefined, expectedOrgId: s.ao.id, formMetaKeys: [] }
              : { locationId: s.location.id, eventTypeId: s.oldType.id },
          ),
        );

        const row = await eventInstanceRow(s.event.id);
        expect(row).toMatchObject({
          backblast: "Backblast! Cold one",
          locationId: s.location.id,
          orgId: s.ao.id,
        });
        expect(await eventTypeIdsOf(s.event.id)).toEqual([s.oldType.id]);
      },
    );

    it("refuses creating an event under an AO of another region and creates nothing", async () => {
      const s = await scheduledSetup();
      const other = await createRegionWithAO();
      await editorOf(other.region);

      await expect(
        createTestClient().eventInstance.saveBackblast(
          backblastInput(s, {
            eventInstanceId: undefined,
            eventTypeId: s.newType.id,
          }),
        ),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

      const events = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.orgId, s.ao.id));
      expect(events.map(({ id }) => id)).toEqual([s.event.id]);
    });

    it("refuses an unscheduled save if the insert returns no event for the supplied AO", async () => {
      const s = await scheduledSetup();
      await editorOf(s.region);
      await db.execute(sql`
        create function test_skip_backblast_insert() returns trigger
        language plpgsql as $$ begin return null; end $$`);
      try {
        await db.execute(
          sql.raw(`create trigger skip_backblast_insert before insert on event_instances
            for each row when (new.org_id = ${s.ao.id})
            execute function test_skip_backblast_insert()`),
        );
        await expect(
          createTestClient().eventInstance.saveBackblast(
            backblastInput(s, {
              eventInstanceId: undefined,
              eventTypeId: s.newType.id,
            }),
          ),
        ).rejects.toMatchObject({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create the event instance",
        });
        expect(
          await db
            .select({ id: schema.eventInstances.id })
            .from(schema.eventInstances)
            .where(eq(schema.eventInstances.orgId, s.ao.id)),
        ).toEqual([{ id: s.event.id }]);
        expect(await attendanceOf(s.event.id)).toEqual([]);
      } finally {
        await db.execute(
          sql`drop trigger if exists skip_backblast_insert on event_instances`,
        );
        await db.execute(
          sql`drop function if exists test_skip_backblast_insert()`,
        );
      }
    });

    it("answers CONFLICT when a referenced row disappears during the save", async () => {
      const s = await scheduledSetup();
      await editorOf(s.region);
      await addAttendance(s.event.id, s.pax.id, "pax", false);
      // Stands in for a user deleted between the checks and the write: the
      // attendance insert fails as a foreign-key violation would.
      await db.execute(sql`
        create or replace function test_backblast_fk_violation() returns trigger
        language plpgsql as $$
        begin
          raise exception 'user is gone' using errcode = '23503';
        end $$`);
      await db.execute(
        sql.raw(`create trigger test_backblast_fk_violation before insert on attendance
          for each row when (new.event_instance_id = ${s.event.id})
          execute function test_backblast_fk_violation()`),
      );

      try {
        await expect(
          createTestClient().eventInstance.saveBackblast(
            backblastInput(s, { eventTypeId: s.newType.id }),
          ),
        ).rejects.toMatchObject({ code: "CONFLICT" });
        const row = await eventInstanceRow(s.event.id);
        expect(row.backblast).toBeNull();
        expect(row.name).toBe(s.event.name);
        expect(await eventTypeIdsOf(s.event.id)).toEqual([s.oldType.id]);
        expect(await attendanceOf(s.event.id)).toEqual([
          { userId: s.pax.id, attendanceType: "pax", isPlanned: false },
        ]);
      } finally {
        await db.execute(
          sql`drop trigger if exists test_backblast_fk_violation on attendance`,
        );
        await db.execute(
          sql`drop function if exists test_backblast_fk_violation()`,
        );
      }
    });

    it("logs the ids, the Postgres code and the error when the save fails unexpectedly", async () => {
      const s = await scheduledSetup();
      await editorOf(s.region);

      // Postgres can't store a NUL character in jsonb, so the write fails
      // inside the transaction.
      await expect(
        createTestClient().eventInstance.saveBackblast(
          backblastInput(s, {
            orgId: undefined,
            meta: { Notes: "bad\u0000value" },
          }),
        ),
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });

      expect(vi.mocked(logError).mock.calls).toEqual([
        [
          "api.event_instance.save_backblast_failed",
          {
            eventInstanceId: s.event.id,
            orgId: s.ao.id,
            pgCode: "22P05",
            constraint: null,
          },
          expect.any(Error),
        ],
      ]);
      expect((await eventInstanceRow(s.event.id)).backblast).toBeNull();
    });

    it("lets a region's own event use a location of one of its AOs", async () => {
      const s = await scheduledSetup();
      const regionEvent = await createEventInstance(s.region.id);
      const aoLocation = await createLocation(s.ao.id);
      await editorOf(s.region);

      await createTestClient().eventInstance.saveBackblast(
        backblastInput(s, {
          eventInstanceId: regionEvent.id,
          orgId: s.region.id,
          locationId: aoLocation.id,
        }),
      );

      expect((await eventInstanceRow(regionEvent.id)).locationId).toBe(
        aoLocation.id,
      );
    });

    it("uses the stored org's own location scope when it has no region", async () => {
      const s = await scheduledSetup();
      const nation = await getOrCreateF3NationOrg();
      const event = await createEventInstance(nation.id);
      const location = await createLocation(nation.id);
      await editorOf({ id: nation.id, name: nation.name ?? "F3 Nation" });
      const input = backblastInput(s, {
        eventInstanceId: event.id,
        orgId: undefined,
        locationId: location.id,
      });

      await createTestClient().eventInstance.saveBackblast(input);
      await expect(
        createTestClient().eventInstance.saveBackblast({
          ...input,
          locationId: s.location.id,
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await eventInstanceRow(event.id)).toMatchObject({
        orgId: nation.id,
        locationId: location.id,
      });
    });

    it("refuses a region's own event a location of the nation above it", async () => {
      const s = await scheduledSetup();
      const regionEvent = await createEventInstance(s.region.id);
      const nation = await getOrCreateF3NationOrg();
      const nationLocation = await createLocation(nation.id);
      await editorOf(s.region);

      await expect(
        createTestClient().eventInstance.saveBackblast(
          backblastInput(s, {
            eventInstanceId: regionEvent.id,
            orgId: s.region.id,
            locationId: nationLocation.id,
          }),
        ),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it("re-checks the location and event type it keeps when the event moves to another region", async () => {
      const s = await scheduledSetup();
      const other = await createRegionWithAO();
      // An editor of both regions, so only the references can refuse the move.
      await mockAuthWithSession({
        ...createEditorSession({ orgId: s.region.id, orgName: s.region.name }),
        roles: [
          { orgId: s.region.id, orgName: s.region.name, roleName: "editor" },
          {
            orgId: other.region.id,
            orgName: other.region.name,
            roleName: "editor",
          },
        ],
      });

      await expect(
        createTestClient().eventInstance.saveBackblast(
          backblastInput(s, { orgId: other.ao.id }),
        ),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect((await eventInstanceRow(s.event.id)).orgId).toBe(s.ao.id);
    });

    it.each([
      ["a year-0000 date", { startDate: "0000-01-01" }],
      ["a PAX count past the integer range", { paxCount: 2147483648 }],
      ["an FNG count past the integer range", { fngCount: 2147483648 }],
    ])("refuses %s before writing", async (_label, overrides) => {
      const s = await scheduledSetup();
      await editorOf(s.region);

      await expect(
        createTestClient().eventInstance.saveBackblast(
          backblastInput(s, overrides),
        ),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect((await eventInstanceRow(s.event.id)).backblast).toBeNull();
    });

    it("accepts the largest counts the database stores", async () => {
      const s = await scheduledSetup();
      await editorOf(s.region);

      await createTestClient().eventInstance.saveBackblast(
        backblastInput(s, { paxCount: 2147483647, fngCount: 2147483647 }),
      );

      expect(await eventInstanceRow(s.event.id)).toMatchObject({
        paxCount: 2147483647,
        fngCount: 2147483647,
      });
    });

    it.each<[string, "moved" | "deleted" | "relocated" | "retyped", string]>([
      ["moved to another AO", "moved", "CONFLICT"],
      ["deleted", "deleted", "NOT_FOUND"],
      ["given another location", "relocated", "CONFLICT"],
      ["given another event type", "retyped", "CONFLICT"],
    ])(
      "refuses a save whose event was %s after it was authorized",
      async (_label, change, code) => {
        const s = await scheduledSetup();
        await addAttendance(s.event.id, s.pax.id, "pax", false);
        const otherAO = await createAO(s.region.id);
        const otherLocation = await createLocation(s.region.id);
        afterAuthorization.run = async () => {
          if (change === "retyped") {
            await db
              .update(schema.eventInstancesXEventTypes)
              .set({ eventTypeId: s.newType.id })
              .where(
                eq(
                  schema.eventInstancesXEventTypes.eventInstanceId,
                  s.event.id,
                ),
              );
            return;
          }
          await db
            .update(schema.eventInstances)
            .set(
              {
                moved: { orgId: otherAO.id },
                deleted: { isActive: false },
                relocated: { locationId: otherLocation.id },
              }[change],
            )
            .where(eq(schema.eventInstances.id, s.event.id));
        };
        await editorOf(s.region);

        await expect(
          createTestClient().eventInstance.saveBackblast(backblastInput(s)),
        ).rejects.toMatchObject({ code });

        const row = await eventInstanceRow(s.event.id);
        expect(row.backblast).toBeNull();
        expect(row.isActive).toBe(change !== "deleted");
        expect(await attendanceOf(s.event.id)).toEqual([
          { userId: s.pax.id, attendanceType: "pax", isPlanned: false },
        ]);
      },
    );

    it("re-checks a kept event type on its own when the event moves to another region", async () => {
      const s = await scheduledSetup();
      const regionType = await createEventType({ specificOrgId: s.region.id });
      const event = await createEventInstance(s.ao.id, {
        locationId: null,
        eventTypeId: regionType.id,
      });
      const other = await createRegionWithAO();
      await mockAuthWithSession({
        ...createEditorSession({ orgId: s.region.id, orgName: s.region.name }),
        roles: [
          { orgId: s.region.id, orgName: s.region.name, roleName: "editor" },
          {
            orgId: other.region.id,
            orgName: other.region.name,
            roleName: "editor",
          },
        ],
      });

      await expect(
        createTestClient().eventInstance.saveBackblast(
          backblastInput(s, { eventInstanceId: event.id, orgId: other.ao.id }),
        ),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect((await eventInstanceRow(event.id)).orgId).toBe(s.ao.id);
      expect(await eventTypeIdsOf(event.id)).toEqual([regionType.id]);
    });

    it("refuses creation without an org even when an event type is supplied", async () => {
      const s = await scheduledSetup();
      await editorOf(s.region);
      const name = `Unscheduled ${uniqueId()}`;
      await expect(
        createTestClient().eventInstance.saveBackblast(
          backblastInput(s, {
            name,
            eventInstanceId: undefined,
            orgId: undefined,
            eventTypeId: s.newType.id,
          }),
        ),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(
        await db
          .select({ id: schema.eventInstances.id })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.name, name)),
      ).toEqual([]);
    });

    it("refuses an unscheduled backblast without an event type and creates nothing", async () => {
      const s = await scheduledSetup();
      await editorOf(s.region);

      await expect(
        createTestClient().eventInstance.saveBackblast(
          backblastInput(s, { eventInstanceId: undefined }),
        ),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      const events = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.orgId, s.ao.id));
      expect(events.map(({ id }) => id)).toEqual([s.event.id]);
    });
  });

  describe("captureWeather", () => {
    const weatherOf = async (id: number) =>
      ((await eventInstanceRow(id)).meta as Record<string, unknown> | null)
        ?.weather;

    it("captures the reading at the event's location and start, and stores it", async () => {
      const s = await scheduledSetup();
      mockCaptureWeather.mockResolvedValue(CAPTURED);
      await editorOf(s.region);

      const result = await createTestClient().eventInstance.captureWeather({
        id: s.event.id,
      });

      expect(result).toEqual({ weather: CAPTURED });
      expect(mockCaptureWeather).toHaveBeenCalledWith(
        expect.objectContaining({
          latitude: 35.2271,
          longitude: -80.8431,
          startDate: "2026-12-02",
          startTime: "0530",
          logContext: {
            eventInstanceId: s.event.id,
            locationId: s.location.id,
          },
        }),
      );
      expect(await weatherOf(s.event.id)).toEqual(CAPTURED);
    });

    it("keeps the event's other meta keys", async () => {
      const s = await scheduledSetup();
      await db
        .update(schema.eventInstances)
        .set({ meta: { "Custom Field": "value" } })
        .where(eq(schema.eventInstances.id, s.event.id));
      mockCaptureWeather.mockResolvedValue({ status: "unavailable" });
      await editorOf(s.region);

      await createTestClient().eventInstance.captureWeather({ id: s.event.id });

      expect((await eventInstanceRow(s.event.id)).meta).toEqual({
        "Custom Field": "value",
        weather: { status: "unavailable" },
      });
    });

    it("stores the reading on an event whose meta is JSON null", async () => {
      const s = await scheduledSetup();
      await db.execute(
        sql`update event_instances set meta = 'null'::jsonb where id = ${s.event.id}`,
      );
      mockCaptureWeather.mockResolvedValue(CAPTURED);
      await editorOf(s.region);

      await createTestClient().eventInstance.captureWeather({ id: s.event.id });

      expect((await eventInstanceRow(s.event.id)).meta).toEqual({
        weather: CAPTURED,
      });
    });

    it("returns a stored reading even when the location sent can't be used", async () => {
      const s = await scheduledSetup();
      await db
        .update(schema.eventInstances)
        .set({ meta: { weather: CAPTURED } })
        .where(eq(schema.eventInstances.id, s.event.id));
      const closed = await createLocation(s.ao.id, { isActive: false });
      await editorOf(s.region);

      const result = await createTestClient().eventInstance.captureWeather({
        id: s.event.id,
        locationId: closed.id,
      });

      expect(result).toEqual({ weather: CAPTURED });
    });

    it("uses the location sent in place of the event's", async () => {
      const s = await scheduledSetup();
      const other = await createLocation(s.ao.id, { latitude: 40 });
      mockCaptureWeather.mockResolvedValue(CAPTURED);
      await editorOf(s.region);

      await createTestClient().eventInstance.captureWeather({
        id: s.event.id,
        locationId: other.id,
      });

      expect(mockCaptureWeather).toHaveBeenCalledWith(
        expect.objectContaining({ latitude: 40 }),
      );
    });

    it.each([
      ["captured", CAPTURED],
      ["unavailable", { status: "unavailable" }],
    ])(
      "returns a stored %s reading without looking it up again",
      async (_label, stored) => {
        const s = await scheduledSetup();
        await db
          .update(schema.eventInstances)
          .set({ meta: { weather: stored } })
          .where(eq(schema.eventInstances.id, s.event.id));
        await editorOf(s.region);

        const result = await createTestClient().eventInstance.captureWeather({
          id: s.event.id,
        });

        expect(result).toEqual({ weather: stored });
        expect(mockCaptureWeather).not.toHaveBeenCalled();
      },
    );

    it("refuses an editor of another region before returning a stored reading", async () => {
      const s = await scheduledSetup();
      await db
        .update(schema.eventInstances)
        .set({ meta: { weather: CAPTURED } })
        .where(eq(schema.eventInstances.id, s.event.id));
      await editorOf((await createRegionWithAO()).region);

      await expect(
        createTestClient().eventInstance.captureWeather({ id: s.event.id }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(mockCaptureWeather).not.toHaveBeenCalled();
    });

    it("replaces a weather value that isn't a reading", async () => {
      const s = await scheduledSetup();
      await db
        .update(schema.eventInstances)
        .set({ meta: { weather: "Rainy" } })
        .where(eq(schema.eventInstances.id, s.event.id));
      mockCaptureWeather.mockResolvedValue(CAPTURED);
      await editorOf(s.region);

      const result = await createTestClient().eventInstance.captureWeather({
        id: s.event.id,
      });

      expect(mockCaptureWeather).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ weather: CAPTURED });
      expect(await weatherOf(s.event.id)).toEqual(CAPTURED);
    });

    it("never replaces a reading stored while it was looking one up", async () => {
      const s = await scheduledSetup();
      const storedMeanwhile = { status: "unavailable" };
      mockCaptureWeather.mockImplementation(async () => {
        await db
          .update(schema.eventInstances)
          .set({ meta: { weather: storedMeanwhile } })
          .where(eq(schema.eventInstances.id, s.event.id));
        return CAPTURED;
      });
      await editorOf(s.region);

      const result = await createTestClient().eventInstance.captureWeather({
        id: s.event.id,
      });

      expect(result).toEqual({ weather: storedMeanwhile });
      expect(await weatherOf(s.event.id)).toEqual(storedMeanwhile);
    });

    it.each<
      [string, "org" | "startDate" | "startTime" | "location" | "deleted"]
    >([
      ["moved to another org", "org"],
      ["given another date", "startDate"],
      ["given another start time", "startTime"],
      ["given another location", "location"],
      ["deleted", "deleted"],
    ])(
      "stores nothing when the event was %s during the lookup",
      async (_label, change) => {
        const s = await scheduledSetup();
        const otherAO = await createAO(s.region.id);
        const otherLocation = await createLocation(s.region.id);
        mockCaptureWeather.mockImplementation(async () => {
          await db
            .update(schema.eventInstances)
            .set(
              {
                org: { orgId: otherAO.id },
                startDate: { startDate: "2026-12-03" },
                startTime: { startTime: "0700" },
                location: { locationId: otherLocation.id },
                deleted: { isActive: false },
              }[change],
            )
            .where(eq(schema.eventInstances.id, s.event.id));
          return CAPTURED;
        });
        await editorOf(s.region);

        const result = await createTestClient().eventInstance.captureWeather({
          id: s.event.id,
        });

        expect(result).toEqual({ weather: null });
        expect(await weatherOf(s.event.id)).toBeUndefined();
      },
    );

    it("stores nothing when the lookup has no answer yet", async () => {
      const s = await scheduledSetup();
      mockCaptureWeather.mockResolvedValue(null);
      await editorOf(s.region);

      const result = await createTestClient().eventInstance.captureWeather({
        id: s.event.id,
      });

      expect(result).toEqual({ weather: null });
      expect(await weatherOf(s.event.id)).toBeUndefined();
    });

    it("makes no lookup for an event without a start time", async () => {
      const s = await scheduledSetup();
      await db
        .update(schema.eventInstances)
        .set({ startTime: null })
        .where(eq(schema.eventInstances.id, s.event.id));
      await editorOf(s.region);

      const result = await createTestClient().eventInstance.captureWeather({
        id: s.event.id,
      });

      expect(result).toEqual({ weather: null });
      expect(mockCaptureWeather).not.toHaveBeenCalled();
    });

    it("makes no lookup for a location without coordinates", async () => {
      const s = await scheduledSetup();
      const noCoordinates = await createLocation(s.ao.id, { latitude: null });
      await editorOf(s.region);

      const result = await createTestClient().eventInstance.captureWeather({
        id: s.event.id,
        locationId: noCoordinates.id,
      });

      expect(result).toEqual({ weather: null });
      expect(mockCaptureWeather).not.toHaveBeenCalled();
    });

    it("makes no lookup for an event without a location", async () => {
      const { region, ao } = await createRegionWithAO();
      const event = await createEventInstance(ao.id);
      await editorOf(region);

      const result = await createTestClient().eventInstance.captureWeather({
        id: event.id,
      });

      expect(result).toEqual({ weather: null });
      expect(mockCaptureWeather).not.toHaveBeenCalled();
    });

    it.each([
      ["an editor of another region", "UNAUTHORIZED"],
      ["a missing event", "NOT_FOUND"],
      ["an inactive event", "NOT_FOUND"],
      ["a location in another region", "BAD_REQUEST"],
    ])("refuses %s and stores nothing", async (label, code) => {
      const s = await scheduledSetup();
      let id = s.event.id;
      let locationId: number | undefined;
      await editorOf(s.region);
      if (label === "an editor of another region") {
        await editorOf((await createRegionWithAO()).region);
      } else if (label === "a missing event") {
        id = 2147483000;
      } else if (label === "an inactive event") {
        await db
          .update(schema.eventInstances)
          .set({ isActive: false })
          .where(eq(schema.eventInstances.id, s.event.id));
      } else {
        locationId = (
          await createLocation((await createRegionWithAO()).region.id)
        ).id;
      }
      mockCaptureWeather.mockResolvedValue(CAPTURED);

      await expect(
        createTestClient().eventInstance.captureWeather({ id, locationId }),
      ).rejects.toMatchObject({ code });
      expect(mockCaptureWeather).not.toHaveBeenCalled();
      expect(await weatherOf(s.event.id)).toBeUndefined();
    });
  });

  it("only touches the saved event's attendance", async () => {
    const s = await scheduledSetup();
    const otherEvent = await createEventInstance(s.ao.id);
    await addAttendance(otherEvent.id, s.pax.id, "pax", false);
    await editorOf(s.region);

    await createTestClient().eventInstance.saveBackblast(backblastInput(s));

    const rows = await db
      .select({ userId: schema.attendance.userId })
      .from(schema.attendance)
      .where(
        and(
          eq(schema.attendance.eventInstanceId, otherEvent.id),
          eq(schema.attendance.isPlanned, false),
        ),
      );
    expect(rows).toEqual([{ userId: s.pax.id }]);
  });
});
