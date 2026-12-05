/**
 * Tests for Attendance Router endpoints
 *
 * These tests require:
 * - TEST_DATABASE_URL environment variable to be set
 * - Test database to be seeded with test data
 */

import { vi } from "vitest";

// Use vi.hoisted to ensure mockLimit is available when vi.mock runs (mocks are hoisted)
const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

vi.mock("../logger", { spy: true });

import { ORPCError } from "@orpc/server";

import { and, eq, inArray, schema, sql } from "@acme/db";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import {
  cleanup,
  createAdminSession,
  createEditorSession,
  createNoPermissionSession,
  createTestClient,
  createUserSession,
  db,
  ensureAttendanceTypes,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";
import { logError } from "../logger";

/**
 * Store attendance type IDs fetched/created during setup
 */
let ATTENDANCE_TYPE_IDS: {
  PAX: number;
  Q: number;
  COQ: number;
} | null = null;

/**
 * Get or create required attendance types for testing
 */
const getOrCreateAttendanceTypes = async () => {
  ATTENDANCE_TYPE_IDS ??= await ensureAttendanceTypes();
  return ATTENDANCE_TYPE_IDS;
};

describe("Attendance Router", () => {
  // Track created resources for cleanup
  const createdEventInstanceIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdUserIds: number[] = [];
  const createdAttendanceIds: number[] = [];

  // Set up attendance types before all tests
  beforeAll(async () => {
    await getOrCreateAttendanceTypes();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset rate limiter to allow requests
    mockLimit.mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: Date.now() + 60000,
    });
  });

  // Deletes every fixture registered so far, in reverse order respecting FK
  // constraints, and empties the lists
  const cleanupFixtures = async () => {
    for (const attendanceId of createdAttendanceIds.splice(0).reverse()) {
      try {
        await db
          .delete(schema.attendanceXAttendanceTypes)
          .where(
            eq(schema.attendanceXAttendanceTypes.attendanceId, attendanceId),
          );
        await db
          .delete(schema.attendance)
          .where(eq(schema.attendance.id, attendanceId));
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const eventInstanceId of createdEventInstanceIds.splice(0).reverse()) {
      try {
        // Attendance the API created without the test registering it
        await db
          .delete(schema.attendance)
          .where(eq(schema.attendance.eventInstanceId, eventInstanceId));
        await db
          .delete(schema.eventInstances)
          .where(eq(schema.eventInstances.id, eventInstanceId));
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const userId of createdUserIds.splice(0).reverse()) {
      try {
        await cleanup.user(userId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const orgId of createdOrgIds.splice(0).reverse()) {
      try {
        await cleanup.org(orgId);
      } catch {
        // Ignore errors during cleanup
      }
    }
  };

  afterAll(cleanupFixtures, 30000); // 30 second timeout for cleanup

  // Helper to create a test AO org with region parent
  const createTestAO = async () => {
    const nationOrg = await getOrCreateF3NationOrg();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Test Region ${uniqueId()}`,
        orgType: "region",
        parentId: nationOrg.id,
        isActive: true,
      })
      .returning();

    if (region) {
      createdOrgIds.push(region.id);
    }

    const [ao] = await db
      .insert(schema.orgs)
      .values({
        name: `Test AO ${uniqueId()}`,
        orgType: "ao",
        parentId: region?.id,
        isActive: true,
      })
      .returning();

    if (ao) {
      createdOrgIds.push(ao.id);
    }

    return { region, ao };
  };

  // Helper to create a test event instance
  const createTestEventInstance = async (orgId: number) => {
    const [eventInstance] = await db
      .insert(schema.eventInstances)
      .values({
        name: `Test Event ${uniqueId()}`,
        orgId,
        startDate: new Date().toISOString().split("T")[0]!,
        isActive: true,
        highlight: false,
      })
      .returning();

    if (eventInstance) {
      createdEventInstanceIds.push(eventInstance.id);
    }

    return eventInstance;
  };

  // Helper to create a test user
  const createTestUser = async () => {
    const [user] = await db
      .insert(schema.users)
      .values({
        email: `test-${uniqueId()}@example.com`,
        f3Name: `TestUser ${uniqueId()}`,
      })
      .returning();

    if (user) {
      createdUserIds.push(user.id);
    }

    return user;
  };

  // Helper to give a user attendance with the given types: planned
  // (preblast) by default, actual (backblast) when isPlanned is false
  const createPlannedAttendanceWithTypes = async (
    eventInstanceId: number,
    userId: number,
    typeIds: number[],
    isPlanned = true,
  ) => {
    const [attendance] = await db
      .insert(schema.attendance)
      .values({ eventInstanceId, userId, isPlanned })
      .returning();
    createdAttendanceIds.push(attendance!.id);
    await db.insert(schema.attendanceXAttendanceTypes).values(
      typeIds.map((attendanceTypeId) => ({
        attendanceId: attendance!.id,
        attendanceTypeId,
      })),
    );
    return attendance!;
  };

  // Helper to list the users holding planned Q on an event instance
  const getPlannedQUserIds = async (eventInstanceId: number) => {
    const rows = await db
      .select({ userId: schema.attendance.userId })
      .from(schema.attendance)
      .innerJoin(
        schema.attendanceXAttendanceTypes,
        eq(
          schema.attendanceXAttendanceTypes.attendanceId,
          schema.attendance.id,
        ),
      )
      .where(
        and(
          eq(schema.attendance.eventInstanceId, eventInstanceId),
          eq(schema.attendance.isPlanned, true),
          eq(
            schema.attendanceXAttendanceTypes.attendanceTypeId,
            ATTENDANCE_TYPE_IDS!.Q,
          ),
        ),
      );
    return rows.map((row) => row.userId);
  };

  // Helper to read an attendance record's type ids, sorted
  const getTypeIds = async (attendanceId: number) => {
    const rows = await db
      .select({ id: schema.attendanceXAttendanceTypes.attendanceTypeId })
      .from(schema.attendanceXAttendanceTypes)
      .where(eq(schema.attendanceXAttendanceTypes.attendanceId, attendanceId));
    return rows.map((row) => row.id).sort((a, b) => a - b);
  };

  // Helper to sign in as a plain member
  const signInAs = async (user: {
    id: number;
    email: string;
    f3Name: string | null;
  }) => {
    await mockAuthWithSession(
      createUserSession({
        userId: user.id,
        email: user.email,
        f3Name: user.f3Name ?? undefined,
      }),
    );
  };

  describe("getForEventInstance", () => {
    it("should return empty attendance for new event instance", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const client = createTestClient();
      const result = await client.attendance.getForEventInstance({
        eventInstanceId: eventInstance.id,
        isPlanned: true,
      });

      expect(result).toHaveProperty("attendance");
      expect(Array.isArray(result.attendance)).toBe(true);
      expect(result.attendance.length).toBe(0);
    });

    it("should return attendance records with user info", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      // Create attendance record
      const [attendance] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          isPlanned: true,
        })
        .returning();

      if (attendance) {
        createdAttendanceIds.push(attendance.id);
      }

      const client = createTestClient();
      const result = await client.attendance.getForEventInstance({
        eventInstanceId: eventInstance.id,
        isPlanned: true,
      });

      expect(result.attendance.length).toBe(1);
      expect(result.attendance[0]?.userId).toBe(user.id);
      expect(result.attendance[0]?.user?.f3Name).toBe(user.f3Name);
    });

    it("should filter by isPlanned flag", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      // Create planned attendance
      const [plannedAttendance] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          isPlanned: true,
        })
        .returning();

      if (plannedAttendance) {
        createdAttendanceIds.push(plannedAttendance.id);
      }

      const client = createTestClient();

      // Get planned attendance
      const plannedResult = await client.attendance.getForEventInstance({
        eventInstanceId: eventInstance.id,
        isPlanned: true,
      });
      expect(plannedResult.attendance.length).toBe(1);

      // Get actual attendance (should be empty)
      const actualResult = await client.attendance.getForEventInstance({
        eventInstanceId: eventInstance.id,
        isPlanned: false,
      });
      expect(actualResult.attendance.length).toBe(0);
    });

    it("should not return attendee email in responses", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const [attendance] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          isPlanned: true,
        })
        .returning();

      if (attendance) {
        createdAttendanceIds.push(attendance.id);
      }

      const noPermSession = createNoPermissionSession();
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      const result = await client.attendance.getForEventInstance({
        eventInstanceId: eventInstance.id,
        isPlanned: true,
      });

      expect(result.attendance.length).toBe(1);
      expect(result.attendance[0]?.user?.f3Name).toBe(user.f3Name);
      expect(result.attendance[0]?.user).not.toHaveProperty("email");
    });

    it("should not return attendee email for editors on a different AO", async () => {
      const { ao: eventAo } = await createTestAO();
      const { ao: editorAo } = await createTestAO();
      if (!eventAo || !editorAo) return;

      const eventInstance = await createTestEventInstance(eventAo.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const [attendance] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          isPlanned: true,
        })
        .returning();

      if (attendance) {
        createdAttendanceIds.push(attendance.id);
      }

      const editorSession = createEditorSession({
        orgId: editorAo.id,
        orgName: editorAo.name,
      });
      await mockAuthWithSession(editorSession);

      const client = createTestClient();
      const result = await client.attendance.getForEventInstance({
        eventInstanceId: eventInstance.id,
        isPlanned: true,
      });

      expect(result.attendance.length).toBe(1);
      expect(result.attendance[0]?.user?.f3Name).toBe(user.f3Name);
      expect(result.attendance[0]?.user).not.toHaveProperty("email");
    });

    it("should return every attendance field callers read", async () => {
      await mockAuthWithSession(await createAdminSession());

      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const user = await createTestUser();
      const [attendance] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance!.id,
          userId: user!.id,
          isPlanned: true,
          meta: { source: "test" },
        })
        .returning();
      createdAttendanceIds.push(attendance!.id);

      const client = createTestClient();
      const result = await client.attendance.getForEventInstance({
        eventInstanceId: eventInstance!.id,
        isPlanned: true,
      });

      expect(result.attendance).toEqual([
        {
          id: attendance!.id,
          userId: user!.id,
          eventInstanceId: eventInstance!.id,
          isPlanned: true,
          meta: { source: "test" },
          created: attendance!.created,
          user: { id: user!.id, f3Name: user!.f3Name },
          attendanceType: "pax",
          attendanceTypes: [{ id: ATTENDANCE_TYPE_IDS!.PAX, type: "PAX" }],
        },
      ]);
    });

    it("should return each record's attendance type as a single named value", async () => {
      await mockAuthWithSession(await createAdminSession());

      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const paxUser = await createTestUser();
      const qUser = await createTestUser();
      const coQUser = await createTestUser();
      const untypedUser = await createTestUser();
      const ids = ATTENDANCE_TYPE_IDS!;

      const pax = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        paxUser!.id,
        [ids.PAX],
      );
      // A Q who also signed up as PAX is reported as Q alone.
      const q = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        qUser!.id,
        [ids.Q, ids.PAX],
      );
      const coQ = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        coQUser!.id,
        [ids.COQ],
      );
      // A record with no type rows is PAX.
      const [untyped] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance!.id,
          userId: untypedUser!.id,
          isPlanned: true,
        })
        .returning();
      createdAttendanceIds.push(untyped!.id);

      const client = createTestClient();
      const result = await client.attendance.getForEventInstance({
        eventInstanceId: eventInstance!.id,
        isPlanned: true,
      });

      const byId = new Map(result.attendance.map((r) => [r.id, r]));
      expect(byId.get(pax.id)).toMatchObject({
        attendanceType: "pax",
        attendanceTypes: [{ id: ids.PAX, type: "PAX" }],
      });
      expect(byId.get(q.id)).toMatchObject({
        attendanceType: "q",
        attendanceTypes: [{ id: ids.Q, type: "Q" }],
      });
      expect(byId.get(coQ.id)).toMatchObject({
        attendanceType: "co_q",
        attendanceTypes: [{ id: ids.COQ, type: "Co-Q" }],
      });
      expect(byId.get(untyped!.id)).toMatchObject({
        attendanceType: "pax",
        attendanceTypes: [{ id: ids.PAX, type: "PAX" }],
      });
    });
  });
  describe("createPlanned", () => {
    it("should create planned attendance for a user", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const client = createTestClient();
      const result = await client.attendance.createPlanned({
        eventInstanceId: eventInstance.id,
        userId: user.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX], // PAX attendance type
      });

      expect(result.success).toBe(true);
      expect(result.attendanceId).toBeDefined();

      if (result.attendanceId) {
        createdAttendanceIds.push(result.attendanceId);
      }

      // Verify attendance was created
      const [created] = await db
        .select()
        .from(schema.attendance)
        .where(eq(schema.attendance.id, result.attendanceId));

      expect(created).toBeDefined();
      expect(created?.userId).toBe(user.id);
      expect(created?.isPlanned).toBe(true);
    });

    it("should update existing planned attendance", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const client = createTestClient();

      // Create first attendance with PAX type
      const result1 = await client.attendance.createPlanned({
        eventInstanceId: eventInstance.id,
        userId: user.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX], // PAX
      });

      if (result1.attendanceId) {
        createdAttendanceIds.push(result1.attendanceId);
      }

      // Update with Q type
      const result2 = await client.attendance.createPlanned({
        eventInstanceId: eventInstance.id,
        userId: user.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q], // PAX + Q
      });

      // Should return same attendance ID
      expect(result2.attendanceId).toBe(result1.attendanceId);
    });

    it("should throw NOT_FOUND for non-existent event instance", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const user = await createTestUser();
      if (!user) return;

      const client = createTestClient();

      await expect(
        client.attendance.createPlanned({
          eventInstanceId: 999999,
          userId: user.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX],
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("should allow users to create planned attendance for themselves", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const userSession = createUserSession({
        userId: user.id,
        email: user.email,
        f3Name: user.f3Name ?? undefined,
      });
      await mockAuthWithSession(userSession);

      const client = createTestClient();
      const result = await client.attendance.createPlanned({
        eventInstanceId: eventInstance.id,
        userId: user.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX],
      });

      expect(result.success).toBe(true);
      if (result.attendanceId) {
        createdAttendanceIds.push(result.attendanceId);
      }
    });

    it("should allow users with string session id to create planned attendance for themselves", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const userSession = createUserSession({
        userId: user.id,
        email: user.email,
        f3Name: user.f3Name ?? undefined,
      });
      await mockAuthWithSession({
        ...userSession,
        // NextAuth stores user ids as strings on session.id
        id: String(user.id) as unknown as typeof userSession.id,
      });

      const client = createTestClient();
      const result = await client.attendance.createPlanned({
        eventInstanceId: eventInstance.id,
        userId: user.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX],
      });

      expect(result.success).toBe(true);
      if (result.attendanceId) {
        createdAttendanceIds.push(result.attendanceId);
      }
    });

    it("should reject a member signing up as Q when another user is Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const scheduledQ = await createTestUser();
      const member = await createTestUser();

      await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        scheduledQ!.id,
        [ATTENDANCE_TYPE_IDS!.Q],
      );
      await signInAs(member!);

      const client = createTestClient();
      await expect(
        client.attendance.createPlanned({
          eventInstanceId: eventInstance!.id,
          userId: member!.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });

      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([
        scheduledQ!.id,
      ]);
      const memberAttendance = await db
        .select()
        .from(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, eventInstance!.id),
            eq(schema.attendance.userId, member!.id),
          ),
        );
      expect(memberAttendance).toEqual([]);
    });

    it("should reject an editor signing a second user up as Q", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const scheduledQ = await createTestUser();
      const other = await createTestUser();

      await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        scheduledQ!.id,
        [ATTENDANCE_TYPE_IDS!.Q],
      );

      const client = createTestClient();
      await expect(
        client.attendance.createPlanned({
          eventInstanceId: eventInstance!.id,
          userId: other!.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.Q],
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });

      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([
        scheduledQ!.id,
      ]);
    });

    it("should let a member sign up as Q when the event has no Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const member = await createTestUser();
      await signInAs(member!);

      const client = createTestClient();
      const result = await client.attendance.createPlanned({
        eventInstanceId: eventInstance!.id,
        userId: member!.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
      });
      createdAttendanceIds.push(result.attendanceId);

      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([member!.id]);
    });

    it("should let the current Q re-submit their sign-up with Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const q = await createTestUser();
      const attendance = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        q!.id,
        [ATTENDANCE_TYPE_IDS!.Q],
      );
      await signInAs(q!);

      const client = createTestClient();
      const result = await client.attendance.createPlanned({
        eventInstanceId: eventInstance!.id,
        userId: q!.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
      });

      expect(result.attendanceId).toBe(attendance.id);
      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([q!.id]);
    });

    it("should let a member sign up as PAX when another user is Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const scheduledQ = await createTestUser();
      const member = await createTestUser();
      await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        scheduledQ!.id,
        [ATTENDANCE_TYPE_IDS!.Q],
      );
      await signInAs(member!);

      const client = createTestClient();
      const result = await client.attendance.createPlanned({
        eventInstanceId: eventInstance!.id,
        userId: member!.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX],
      });
      createdAttendanceIds.push(result.attendanceId);

      expect(await getTypeIds(result.attendanceId)).toEqual([
        ATTENDANCE_TYPE_IDS!.PAX,
      ]);
      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([
        scheduledQ!.id,
      ]);
    });

    it("should let a member sign up as Q when another user is Co-Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const coQ = await createTestUser();
      const member = await createTestUser();
      await createPlannedAttendanceWithTypes(eventInstance!.id, coQ!.id, [
        ATTENDANCE_TYPE_IDS!.COQ,
      ]);
      await signInAs(member!);

      const client = createTestClient();
      const result = await client.attendance.createPlanned({
        eventInstanceId: eventInstance!.id,
        userId: member!.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.Q],
      });
      createdAttendanceIds.push(result.attendanceId);

      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([member!.id]);
    });

    it("should reject creating planned attendance for another user", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const targetUser = await createTestUser();
      if (!targetUser) return;

      const noPermSession = createNoPermissionSession();
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      await expect(
        client.attendance.createPlanned({
          eventInstanceId: eventInstance.id,
          userId: targetUser.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX],
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("createActual", () => {
    it("should create actual attendance for backblast", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const client = createTestClient();
      const result = await client.attendance.createActual({
        eventInstanceId: eventInstance.id,
        userId: user.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX], // PAX
      });

      expect(result.success).toBe(true);
      expect(result.attendanceId).toBeDefined();

      if (result.attendanceId) {
        createdAttendanceIds.push(result.attendanceId);
      }

      // Verify attendance was created with isPlanned=false
      const [created] = await db
        .select()
        .from(schema.attendance)
        .where(eq(schema.attendance.id, result.attendanceId));

      expect(created?.isPlanned).toBe(false);
    });

    it("should reject creating actual attendance without editor role", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const targetUser = await createTestUser();
      if (!targetUser) return;

      const noPermSession = createNoPermissionSession();
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      await expect(
        client.attendance.createActual({
          eventInstanceId: eventInstance.id,
          userId: targetUser.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX],
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("should reject creating actual attendance for self without editor role", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const userSession = createUserSession({
        userId: user.id,
        email: user.email,
        f3Name: user.f3Name ?? undefined,
      });
      await mockAuthWithSession(userSession);

      const client = createTestClient();
      await expect(
        client.attendance.createActual({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX],
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("should reject creating actual attendance as editor on a different org (cross-org IDOR)", async () => {
      const { ao: eventAo } = await createTestAO();
      const { ao: editorAo } = await createTestAO();
      if (!eventAo || !editorAo) return;

      const eventInstance = await createTestEventInstance(eventAo.id);
      if (!eventInstance) return;

      const targetUser = await createTestUser();
      if (!targetUser) return;

      const editorSession = createEditorSession({
        orgId: editorAo.id,
        orgName: editorAo.name,
      });
      await mockAuthWithSession(editorSession);

      const client = createTestClient();
      await expect(
        client.attendance.createActual({
          eventInstanceId: eventInstance.id,
          userId: targetUser.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX],
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("removePlanned", () => {
    it("should remove planned attendance", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      // Create attendance
      const [attendance] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          isPlanned: true,
        })
        .returning();

      if (attendance) {
        createdAttendanceIds.push(attendance.id);
      }

      const client = createTestClient();
      const result = await client.attendance.removePlanned({
        eventInstanceId: eventInstance.id,
        userId: user.id,
      });

      expect(result.success).toBe(true);

      // Verify attendance was deleted
      const remaining = await db
        .select()
        .from(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, eventInstance.id),
            eq(schema.attendance.userId, user.id),
            eq(schema.attendance.isPlanned, true),
          ),
        );

      expect(remaining.length).toBe(0);
    });

    it("should reject removing another user's planned attendance", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const targetUser = await createTestUser();
      if (!targetUser) return;

      const [attendance] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: targetUser.id,
          isPlanned: true,
        })
        .returning();

      if (attendance) {
        createdAttendanceIds.push(attendance.id);
      }

      const noPermSession = createNoPermissionSession();
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      await expect(
        client.attendance.removePlanned({
          eventInstanceId: eventInstance.id,
          userId: targetUser.id,
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("takeQ", () => {
    it("should assign Q to a user", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const client = createTestClient();
      const result = await client.attendance.takeQ({
        eventInstanceId: eventInstance.id,
        userId: user.id,
      });

      expect(result.success).toBe(true);
      expect(result.attendanceId).toBeDefined();

      if (result.attendanceId) {
        createdAttendanceIds.push(result.attendanceId);
      }

      // Verify Q attendance type was created
      const attendanceTypes = await db
        .select()
        .from(schema.attendanceXAttendanceTypes)
        .where(
          eq(
            schema.attendanceXAttendanceTypes.attendanceId,
            result.attendanceId,
          ),
        );

      // A Q record carries only the Q type
      const typeIds = attendanceTypes.map((at) => at.attendanceTypeId);
      expect(typeIds).toEqual([ATTENDANCE_TYPE_IDS!.Q]);
    });

    it("should add Q to a user already signed up as PAX", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const user = await createTestUser();
      const existing = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        user!.id,
        [ATTENDANCE_TYPE_IDS!.PAX],
      );

      const client = createTestClient();
      const result = await client.attendance.takeQ({
        eventInstanceId: eventInstance!.id,
        userId: user!.id,
      });

      expect(result.attendanceId).toBe(existing.id);
      expect(await getTypeIds(existing.id)).toEqual([ATTENDANCE_TYPE_IDS!.Q]);
      const [row] = await db
        .select({ attendanceType: schema.attendance.attendanceType })
        .from(schema.attendance)
        .where(eq(schema.attendance.id, existing.id));
      expect(row?.attendanceType).toBe("q");
    });

    it("should add Q to a user already signed up as Co-Q", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const user = await createTestUser();
      const existing = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        user!.id,
        [ATTENDANCE_TYPE_IDS!.COQ],
      );

      const client = createTestClient();
      const result = await client.attendance.takeQ({
        eventInstanceId: eventInstance!.id,
        userId: user!.id,
      });

      expect(result.attendanceId).toBe(existing.id);
      expect(await getTypeIds(existing.id)).toContain(ATTENDANCE_TYPE_IDS!.Q);
      const [row] = await db
        .select({ attendanceType: schema.attendance.attendanceType })
        .from(schema.attendance)
        .where(eq(schema.attendance.id, existing.id));
      expect(row?.attendanceType).toBe("q");
    });

    it("should leave a user who is already Q unchanged when they take Q again", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const user = await createTestUser();
      const existing = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        user!.id,
        [ATTENDANCE_TYPE_IDS!.Q],
      );

      const client = createTestClient();
      const result = await client.attendance.takeQ({
        eventInstanceId: eventInstance!.id,
        userId: user!.id,
      });

      expect(result.attendanceId).toBe(existing.id);
      expect(await getTypeIds(existing.id)).toEqual([ATTENDANCE_TYPE_IDS!.Q]);
    });

    it("should throw CONFLICT when Q already assigned to another user", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user1 = await createTestUser();
      const user2 = await createTestUser();
      if (!user1 || !user2) return;

      const client = createTestClient();

      // User1 takes Q
      const result1 = await client.attendance.takeQ({
        eventInstanceId: eventInstance.id,
        userId: user1.id,
      });

      if (result1.attendanceId) {
        createdAttendanceIds.push(result1.attendanceId);
      }

      // User2 tries to take Q - should fail
      await expect(
        client.attendance.takeQ({
          eventInstanceId: eventInstance.id,
          userId: user2.id,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("should reject taking Q for another user without editor role", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const targetUser = await createTestUser();
      if (!targetUser) return;

      const noPermSession = createNoPermissionSession();
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      await expect(
        client.attendance.takeQ({
          eventInstanceId: eventInstance.id,
          userId: targetUser.id,
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("removeQ", () => {
    it("should remove Q status from user", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const client = createTestClient();

      // Take Q first
      const takeResult = await client.attendance.takeQ({
        eventInstanceId: eventInstance.id,
        userId: user.id,
      });

      if (takeResult.attendanceId) {
        createdAttendanceIds.push(takeResult.attendanceId);
      }

      // Remove Q
      const removeResult = await client.attendance.removeQ({
        eventInstanceId: eventInstance.id,
        userId: user.id,
      });

      expect(removeResult.success).toBe(true);

      // Verify Q type was removed (should only have PAX left)
      const attendanceTypes = await db
        .select()
        .from(schema.attendanceXAttendanceTypes)
        .where(
          eq(
            schema.attendanceXAttendanceTypes.attendanceId,
            takeResult.attendanceId,
          ),
        );

      const typeIds = attendanceTypes.map((at) => at.attendanceTypeId);
      expect(typeIds).not.toContain(ATTENDANCE_TYPE_IDS!.Q); // Q should be removed
    });

    it("should reject removing Q for another user without editor role", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const targetUser = await createTestUser();
      if (!targetUser) return;

      const [attendance] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: targetUser.id,
          isPlanned: true,
        })
        .returning();

      if (attendance) {
        createdAttendanceIds.push(attendance.id);
        await db.insert(schema.attendanceXAttendanceTypes).values({
          attendanceId: attendance.id,
          attendanceTypeId: ATTENDANCE_TYPE_IDS!.Q,
        });
      }

      const noPermSession = createNoPermissionSession();
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      await expect(
        client.attendance.removeQ({
          eventInstanceId: eventInstance.id,
          userId: targetUser.id,
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("updateAttendanceTypes", () => {
    it("should allow a user to update attendance types for their own attendance", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const [attendance] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          isPlanned: true,
        })
        .returning();

      if (attendance) {
        createdAttendanceIds.push(attendance.id);
      }

      const userSession = createUserSession({
        userId: user.id,
        email: user.email,
        f3Name: user.f3Name ?? undefined,
      });
      await mockAuthWithSession(userSession);

      const client = createTestClient();
      const result = await client.attendance.updateAttendanceTypes({
        attendanceId: attendance!.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX],
      });

      expect(result.success).toBe(true);
    });

    it("should reject a member adding Q to their attendance when another user is Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const scheduledQ = await createTestUser();
      const member = await createTestUser();

      await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        scheduledQ!.id,
        [ATTENDANCE_TYPE_IDS!.Q],
      );
      const memberAttendance = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        member!.id,
        [ATTENDANCE_TYPE_IDS!.PAX],
      );
      await signInAs(member!);

      const client = createTestClient();
      await expect(
        client.attendance.updateAttendanceTypes({
          attendanceId: memberAttendance.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });

      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([
        scheduledQ!.id,
      ]);
      const memberTypes = await db
        .select()
        .from(schema.attendanceXAttendanceTypes)
        .where(
          eq(
            schema.attendanceXAttendanceTypes.attendanceId,
            memberAttendance.id,
          ),
        );
      expect(memberTypes.map((t) => t.attendanceTypeId)).toEqual([
        ATTENDANCE_TYPE_IDS!.PAX,
      ]);
    });

    it("should let the current Q keep Q while changing their other types", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const q = await createTestUser();
      const attendance = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        q!.id,
        [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
      );
      await signInAs(q!);

      const client = createTestClient();
      await client.attendance.updateAttendanceTypes({
        attendanceId: attendance.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.Q],
      });

      const types = await db
        .select()
        .from(schema.attendanceXAttendanceTypes)
        .where(
          eq(schema.attendanceXAttendanceTypes.attendanceId, attendance.id),
        );
      expect(types.map((t) => t.attendanceTypeId)).toEqual([
        ATTENDANCE_TYPE_IDS!.Q,
      ]);
    });

    it("should let a member change non-Q types when another user is Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const scheduledQ = await createTestUser();
      const member = await createTestUser();
      await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        scheduledQ!.id,
        [ATTENDANCE_TYPE_IDS!.Q],
      );
      const memberAttendance = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        member!.id,
        [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.COQ],
      );
      await signInAs(member!);

      const client = createTestClient();
      await client.attendance.updateAttendanceTypes({
        attendanceId: memberAttendance.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX],
      });

      expect(await getTypeIds(memberAttendance.id)).toEqual([
        ATTENDANCE_TYPE_IDS!.PAX,
      ]);
    });

    it("should reject a member adding Q to their actual attendance when another user is the actual Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const actualQ = await createTestUser();
      const member = await createTestUser();
      await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        actualQ!.id,
        [ATTENDANCE_TYPE_IDS!.Q],
        false,
      );
      const memberAttendance = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        member!.id,
        [ATTENDANCE_TYPE_IDS!.PAX],
        false,
      );
      await signInAs(member!);

      const client = createTestClient();
      await expect(
        client.attendance.updateAttendanceTypes({
          attendanceId: memberAttendance.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });

      expect(await getTypeIds(memberAttendance.id)).toEqual([
        ATTENDANCE_TYPE_IDS!.PAX,
      ]);
    });

    it("should let a member record Q on actual attendance when someone else was the planned Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const plannedQ = await createTestUser();
      const member = await createTestUser();
      await createPlannedAttendanceWithTypes(eventInstance!.id, plannedQ!.id, [
        ATTENDANCE_TYPE_IDS!.Q,
      ]);
      const memberAttendance = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        member!.id,
        [ATTENDANCE_TYPE_IDS!.PAX],
        false,
      );
      await signInAs(member!);

      const client = createTestClient();
      await client.attendance.updateAttendanceTypes({
        attendanceId: memberAttendance.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
      });

      expect(await getTypeIds(memberAttendance.id)).toEqual([
        ATTENDANCE_TYPE_IDS!.Q,
      ]);
      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([
        plannedQ!.id,
      ]);
    });

    it("should reject updating attendance types for another user without editor role", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const targetUser = await createTestUser();
      if (!targetUser) return;

      const [attendance] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: targetUser.id,
          isPlanned: true,
        })
        .returning();

      if (attendance) {
        createdAttendanceIds.push(attendance.id);
      }

      const noPermSession = createNoPermissionSession();
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      await expect(
        client.attendance.updateAttendanceTypes({
          attendanceId: attendance!.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.Q],
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("assignQAndCoQs", () => {
    it("should assign Q and Co-Qs to an event", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const qUser = await createTestUser();
      const coQUser = await createTestUser();
      if (!qUser || !coQUser) return;

      const client = createTestClient();
      const result = await client.attendance.assignQAndCoQs({
        eventInstanceId: eventInstance.id,
        qUserId: qUser.id,
        coQUserIds: [coQUser.id],
      });

      expect(result.success).toBe(true);

      // Verify Q and Co-Q were assigned
      const attendance = await db
        .select({
          id: schema.attendance.id,
          userId: schema.attendance.userId,
        })
        .from(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, eventInstance.id),
            eq(schema.attendance.isPlanned, true),
          ),
        );

      // Track for cleanup
      attendance.forEach((a) => createdAttendanceIds.push(a.id));

      expect(attendance.length).toBe(2);

      // Verify attendance types
      const qAttendance = attendance.find((a) => a.userId === qUser.id);
      const coQAttendance = attendance.find((a) => a.userId === coQUser.id);

      expect(qAttendance).toBeDefined();
      expect(coQAttendance).toBeDefined();

      if (qAttendance) {
        const qTypes = await db
          .select()
          .from(schema.attendanceXAttendanceTypes)
          .where(
            eq(schema.attendanceXAttendanceTypes.attendanceId, qAttendance.id),
          );
        const qTypeIds = qTypes.map((t) => t.attendanceTypeId);
        expect(qTypeIds).toEqual([ATTENDANCE_TYPE_IDS!.Q]); // Q type only
      }

      if (coQAttendance) {
        const coQTypes = await db
          .select()
          .from(schema.attendanceXAttendanceTypes)
          .where(
            eq(
              schema.attendanceXAttendanceTypes.attendanceId,
              coQAttendance.id,
            ),
          );
        const coQTypeIds = coQTypes.map((t) => t.attendanceTypeId);
        expect(coQTypeIds).toEqual([ATTENDANCE_TYPE_IDS!.COQ]); // Co-Q type only
      }
    });

    it("should demote prior Q and Co-Q users to PAX when no longer assigned", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const oldQUser = await createTestUser();
      const oldCoQUser = await createTestUser();
      const newQUser = await createTestUser();
      if (!oldQUser || !oldCoQUser || !newQUser) return;

      const oldAttendance = await db
        .insert(schema.attendance)
        .values([
          {
            eventInstanceId: eventInstance.id,
            userId: oldQUser.id,
            isPlanned: true,
          },
          {
            eventInstanceId: eventInstance.id,
            userId: oldCoQUser.id,
            isPlanned: true,
          },
        ])
        .returning({
          id: schema.attendance.id,
          userId: schema.attendance.userId,
        });

      oldAttendance.forEach((attendance) =>
        createdAttendanceIds.push(attendance.id),
      );

      await db.insert(schema.attendanceXAttendanceTypes).values(
        oldAttendance.map((attendance) => ({
          attendanceId: attendance.id,
          attendanceTypeId:
            attendance.userId === oldQUser.id
              ? ATTENDANCE_TYPE_IDS!.Q
              : ATTENDANCE_TYPE_IDS!.COQ,
        })),
      );

      const client = createTestClient();
      const result = await client.attendance.assignQAndCoQs({
        eventInstanceId: eventInstance.id,
        qUserId: newQUser.id,
        coQUserIds: [],
      });

      expect(result.success).toBe(true);

      const [newQAttendance] = await db
        .select({ id: schema.attendance.id })
        .from(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, eventInstance.id),
            eq(schema.attendance.userId, newQUser.id),
          ),
        );
      if (newQAttendance) createdAttendanceIds.push(newQAttendance.id);

      const attendanceTypes = await db
        .select()
        .from(schema.attendanceXAttendanceTypes)
        .where(
          inArray(
            schema.attendanceXAttendanceTypes.attendanceId,
            oldAttendance.map((attendance) => attendance.id),
          ),
        );

      for (const attendance of oldAttendance) {
        expect(
          attendanceTypes
            .filter((type) => type.attendanceId === attendance.id)
            .map((type) => type.attendanceTypeId),
        ).toEqual([ATTENDANCE_TYPE_IDS!.PAX]);
      }
    });

    it("should reject assigning Q and Co-Qs without editor role", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const qUser = await createTestUser();
      if (!qUser) return;

      const noPermSession = createNoPermissionSession();
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      await expect(
        client.attendance.assignQAndCoQs({
          eventInstanceId: eventInstance.id,
          qUserId: qUser.id,
          coQUserIds: [],
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("should reject assigning Q as editor on a different org (cross-org IDOR)", async () => {
      const { ao: eventAo } = await createTestAO();
      const { ao: editorAo } = await createTestAO();
      if (!eventAo || !editorAo) return;

      const eventInstance = await createTestEventInstance(eventAo.id);
      if (!eventInstance) return;

      const qUser = await createTestUser();
      if (!qUser) return;

      const editorSession = createEditorSession({
        orgId: editorAo.id,
        orgName: editorAo.name,
      });
      await mockAuthWithSession(editorSession);

      const client = createTestClient();
      await expect(
        client.attendance.assignQAndCoQs({
          eventInstanceId: eventInstance.id,
          qUserId: qUser.id,
          coQUserIds: [],
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("deleteActualForEvent", () => {
    it("should delete all actual attendance for an event", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user1 = await createTestUser();
      const user2 = await createTestUser();
      if (!user1 || !user2) return;

      // Create actual attendance for both users, each with a link row
      const actualIds = [
        (
          await createPlannedAttendanceWithTypes(
            eventInstance.id,
            user1.id,
            [ATTENDANCE_TYPE_IDS!.Q],
            false,
          )
        ).id,
        (
          await createPlannedAttendanceWithTypes(
            eventInstance.id,
            user2.id,
            [ATTENDANCE_TYPE_IDS!.PAX],
            false,
          )
        ).id,
      ];

      const client = createTestClient();
      const result = await client.attendance.deleteActualForEvent({
        eventInstanceId: eventInstance.id,
      });

      expect(result.success).toBe(true);
      expect(result.deletedCount).toBe(2);

      // Verify deletion
      const remaining = await db
        .select()
        .from(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, eventInstance.id),
            eq(schema.attendance.isPlanned, false),
          ),
        );

      expect(remaining.length).toBe(0);
      // The link rows go with their records (ON DELETE CASCADE)
      expect(
        await db
          .select()
          .from(schema.attendanceXAttendanceTypes)
          .where(
            inArray(schema.attendanceXAttendanceTypes.attendanceId, actualIds),
          ),
      ).toEqual([]);
    });

    it("should reject deleting actual attendance without editor role", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;

      const user = await createTestUser();
      if (!user) return;

      const [attendance] = await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          isPlanned: false,
        })
        .returning();

      if (attendance) {
        createdAttendanceIds.push(attendance.id);
      }

      const noPermSession = createNoPermissionSession();
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      await expect(
        client.attendance.deleteActualForEvent({
          eventInstanceId: eventInstance.id,
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("should reject deleting actual attendance as editor on a different org (cross-org IDOR)", async () => {
      const { ao: eventAo } = await createTestAO();
      const { ao: editorAo } = await createTestAO();
      if (!eventAo || !editorAo) return;

      const eventInstance = await createTestEventInstance(eventAo.id);
      if (!eventInstance) return;

      const editorSession = createEditorSession({
        orgId: editorAo.id,
        orgName: editorAo.name,
      });
      await mockAuthWithSession(editorSession);

      const client = createTestClient();
      await expect(
        client.attendance.deleteActualForEvent({
          eventInstanceId: eventInstance.id,
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  // Records whose attendance_type is set with no link rows behind it. The Q
  // checks must read the column: each test fails if its check reads
  // attendance_x_attendance_types instead.
  describe("Q checks read the attendance_type column", () => {
    const createAttendanceWithColumnType = async (
      eventInstanceId: number,
      userId: number,
      attendanceType: "pax" | "q" | "co_q",
    ) => {
      const [attendance] = await db
        .insert(schema.attendance)
        .values({ eventInstanceId, userId, isPlanned: true, attendanceType })
        .returning();
      createdAttendanceIds.push(attendance!.id);
      return attendance!;
    };

    it("should reject signing up as Q when another user's record is type q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const scheduledQ = await createTestUser();
      const member = await createTestUser();
      await createAttendanceWithColumnType(
        eventInstance!.id,
        scheduledQ!.id,
        "q",
      );
      await signInAs(member!);

      const client = createTestClient();
      await expect(
        client.attendance.createPlanned({
          eventInstanceId: eventInstance!.id,
          userId: member!.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.Q],
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("should give a type-q record with no link rows its matching Q link when taking Q", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const user = await createTestUser();
      const existing = await createAttendanceWithColumnType(
        eventInstance!.id,
        user!.id,
        "q",
      );

      const client = createTestClient();
      const result = await client.attendance.takeQ({
        eventInstanceId: eventInstance!.id,
        userId: user!.id,
      });

      expect(result.attendanceId).toBe(existing.id);
      expect(await getTypeIds(existing.id)).toEqual([ATTENDANCE_TYPE_IDS!.Q]);
    });

    it("should demote a record of type co_q when assigning a different Q", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const oldCoQ = await createTestUser();
      const newQ = await createTestUser();
      const oldCoQAttendance = await createAttendanceWithColumnType(
        eventInstance!.id,
        oldCoQ!.id,
        "co_q",
      );

      const client = createTestClient();
      await client.attendance.assignQAndCoQs({
        eventInstanceId: eventInstance!.id,
        qUserId: newQ!.id,
        coQUserIds: [],
      });

      expect(await getTypeIds(oldCoQAttendance.id)).toEqual([
        ATTENDANCE_TYPE_IDS!.PAX,
      ]);
    });
  });

  // Each write sets attendance.attendance_type and leaves exactly one matching
  // link row, so the sync trigger derives the same type from the links.
  describe("attendance type writes", () => {
    afterEach(cleanupFixtures, 30000);

    const getStored = async (attendanceId: number) => {
      const [row] = await db
        .select({ attendanceType: schema.attendance.attendanceType })
        .from(schema.attendance)
        .where(eq(schema.attendance.id, attendanceId));
      return {
        attendanceType: row?.attendanceType,
        linkTypeIds: await getTypeIds(attendanceId),
      };
    };

    const linkIdFor = (type: "pax" | "q" | "co_q") =>
      ({
        pax: ATTENDANCE_TYPE_IDS!.PAX,
        q: ATTENDANCE_TYPE_IDS!.Q,
        co_q: ATTENDANCE_TYPE_IDS!.COQ,
      })[type];

    const stored = (type: "pax" | "q" | "co_q") => ({
      attendanceType: type,
      linkTypeIds: [linkIdFor(type)],
    });

    const setUp = async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const user = await createTestUser();
      return { eventInstanceId: eventInstance!.id, userId: user!.id };
    };

    // Deletes the record in a transaction on another connection, starts
    // `call` while that delete is uncommitted, and commits it once `call` has
    // had time to read the record. Returns how `call` settled.
    const withdrawDuring = async (
      attendanceId: number,
      call: () => Promise<unknown>,
    ) => {
      let deleted!: () => void;
      const deletedPromise = new Promise<void>(
        (resolve) => (deleted = resolve),
      );
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      const holder = db.transaction(async (tx) => {
        await tx
          .delete(schema.attendance)
          .where(eq(schema.attendance.id, attendanceId));
        deleted();
        await released;
      });

      try {
        await deletedPromise;
        const settled = call().then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        release();
        await holder;
        return await settled;
      } finally {
        release();
        await holder;
      }
    };

    const countPlannedRecords = async (eventInstanceId: number) =>
      (
        await db
          .select({ id: schema.attendance.id })
          .from(schema.attendance)
          .where(eq(schema.attendance.eventInstanceId, eventInstanceId))
      ).length;

    describe("createPlanned", () => {
      it("should store a named attendanceType on a new record", async () => {
        const { eventInstanceId, userId } = await setUp();

        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId,
          userId,
          attendanceType: "q",
        });
        createdAttendanceIds.push(result.attendanceId);

        expect(await getStored(result.attendanceId)).toEqual(stored("q"));
      });

      // A record inserted as pax would be corrected by the sync trigger when
      // its link row goes in, at the cost of a second audit entry.
      it("should insert a new record with its type already set", async () => {
        const { eventInstanceId, userId } = await setUp();

        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId,
          userId,
          attendanceType: "q",
        });
        createdAttendanceIds.push(result.attendanceId);

        const history = await db.execute<{
          op: string;
          attendance_type: string;
        }>(
          sql`SELECT op, new_row ->> 'attendance_type' AS attendance_type
              FROM public_history.attendance
              WHERE row_id = ${String(result.attendanceId)} ORDER BY id`,
        );
        expect([...history]).toEqual([{ op: "I", attendance_type: "q" }]);
      });

      it("should change an existing record to a named attendanceType", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
        );

        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId,
          userId,
          attendanceType: "co_q",
        });

        expect(result.attendanceId).toBe(existing.id);
        expect(await getStored(existing.id)).toEqual(stored("co_q"));
      });

      it.each([
        { ids: ["PAX", "Q"], expected: "q" },
        { ids: ["Q", "COQ"], expected: "q" },
        { ids: ["PAX", "COQ"], expected: "co_q" },
        { ids: ["PAX"], expected: "pax" },
        { ids: [], expected: "pax" },
      ] as const)(
        "should collapse legacy attendanceTypeIds $ids to $expected",
        async ({ ids, expected }) => {
          const { eventInstanceId, userId } = await setUp();

          const result = await createTestClient().attendance.createPlanned({
            eventInstanceId,
            userId,
            attendanceTypeIds: ids.map((key) => ATTENDANCE_TYPE_IDS![key]),
          });
          createdAttendanceIds.push(result.attendanceId);

          expect(await getStored(result.attendanceId)).toEqual(
            stored(expected),
          );
        },
      );

      it("should prefer attendanceType over attendanceTypeIds when both are sent", async () => {
        const { eventInstanceId, userId } = await setUp();

        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId,
          userId,
          attendanceType: "pax",
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.Q],
        });
        createdAttendanceIds.push(result.attendanceId);

        expect(await getStored(result.attendanceId)).toEqual(stored("pax"));
      });

      it("should store pax when no type is sent", async () => {
        const { eventInstanceId, userId } = await setUp();

        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId,
          userId,
        });
        createdAttendanceIds.push(result.attendanceId);

        expect(await getStored(result.attendanceId)).toEqual(stored("pax"));
      });

      it("should reject an unknown attendance type id without creating a record", async () => {
        const { eventInstanceId, userId } = await setUp();

        await expect(
          createTestClient().attendance.createPlanned({
            eventInstanceId,
            userId,
            attendanceTypeIds: [999],
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await countPlannedRecords(eventInstanceId)).toBe(0);
      });

      it("should reject Q for a second user on a named attendanceType", async () => {
        const { eventInstanceId, userId } = await setUp();
        const otherQ = await createTestUser();
        const otherQAttendance = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          otherQ!.id,
          [ATTENDANCE_TYPE_IDS!.Q],
        );

        await expect(
          createTestClient().attendance.createPlanned({
            eventInstanceId,
            userId,
            attendanceType: "q",
          }),
        ).rejects.toMatchObject({ code: "CONFLICT" });
        expect(await countPlannedRecords(eventInstanceId)).toBe(1);
        expect(await getStored(otherQAttendance.id)).toEqual(stored("q"));
      });
    });

    describe("createActual", () => {
      it("should store pax on actual attendance when no type is sent", async () => {
        const { eventInstanceId, userId } = await setUp();

        const result = await createTestClient().attendance.createActual({
          eventInstanceId,
          userId,
        });
        createdAttendanceIds.push(result.attendanceId);

        expect(await getStored(result.attendanceId)).toEqual(stored("pax"));
      });

      it("should store a named attendanceType on actual attendance", async () => {
        const { eventInstanceId, userId } = await setUp();

        const result = await createTestClient().attendance.createActual({
          eventInstanceId,
          userId,
          attendanceType: "co_q",
        });
        createdAttendanceIds.push(result.attendanceId);

        expect(await getStored(result.attendanceId)).toEqual(stored("co_q"));
      });

      it("should collapse legacy attendanceTypeIds on existing actual attendance", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.PAX],
          false,
        );

        const result = await createTestClient().attendance.createActual({
          eventInstanceId,
          userId,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
        });

        expect(result.attendanceId).toBe(existing.id);
        expect(await getStored(existing.id)).toEqual(stored("q"));
      });
    });

    describe("updateAttendanceTypes", () => {
      it("should set a named attendanceType", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
        );

        await createTestClient().attendance.updateAttendanceTypes({
          attendanceId: existing.id,
          attendanceType: "pax",
        });

        expect(await getStored(existing.id)).toEqual(stored("pax"));
      });

      it("should collapse a multi-id legacy attendanceTypeIds", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.PAX],
        );

        await createTestClient().attendance.updateAttendanceTypes({
          attendanceId: existing.id,
          attendanceTypeIds: [
            ATTENDANCE_TYPE_IDS!.PAX,
            ATTENDANCE_TYPE_IDS!.COQ,
          ],
        });

        expect(await getStored(existing.id)).toEqual(stored("co_q"));
      });

      it("should reject a request with no type and leave the record unchanged", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.Q],
        );

        await expect(
          createTestClient().attendance.updateAttendanceTypes({
            attendanceId: existing.id,
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await getStored(existing.id)).toEqual(stored("q"));
      });

      it("should reject an unknown attendance type id and leave the record unchanged", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.Q],
        );

        await expect(
          createTestClient().attendance.updateAttendanceTypes({
            attendanceId: existing.id,
            attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX, 999],
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await getStored(existing.id)).toEqual(stored("q"));
      });

      // A link-row write by another writer (the Slack bot, or another API
      // request) holds FOR KEY SHARE on the record until it commits. Without
      // the FOR UPDATE lock, the API's link writes would interleave with it.
      it("should wait for a concurrent link-row writer to commit before writing", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.PAX],
        );
        let lockHeld!: () => void;
        const held = new Promise<void>((resolve) => (lockHeld = resolve));
        let release!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const holder = db.transaction(async (tx) => {
          await tx
            .select({ id: schema.attendance.id })
            .from(schema.attendance)
            .where(eq(schema.attendance.id, existing.id))
            .for("key share");
          lockHeld();
          await released;
        });

        try {
          await held;
          let settled = false;
          const write = createTestClient()
            .attendance.updateAttendanceTypes({
              attendanceId: existing.id,
              attendanceType: "q",
            })
            .finally(() => {
              settled = true;
            });
          await new Promise((resolve) => setTimeout(resolve, 300));
          expect(settled).toBe(false);

          release();
          await holder;
          await write;
        } finally {
          release();
          await holder;
        }

        expect(await getStored(existing.id)).toEqual(stored("q"));
      });

      // The link rows already match, so the sync trigger never fires: only
      // the API's own UPDATE can bring the column back in step.
      it("should set the column when the link rows already match but the column is stale", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.Q],
        );
        await db
          .update(schema.attendance)
          .set({ attendanceType: "pax" })
          .where(eq(schema.attendance.id, existing.id));

        await createTestClient().attendance.updateAttendanceTypes({
          attendanceId: existing.id,
          attendanceType: "q",
        });

        expect(await getStored(existing.id)).toEqual(stored("q"));
      });

      it("should throw NOT_FOUND for an attendance id that does not exist", async () => {
        await setUp();

        await expect(
          createTestClient().attendance.updateAttendanceTypes({
            attendanceId: 2147483647,
            attendanceType: "q",
          }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      });

      it("should throw NOT_FOUND, not a server error, when the record is withdrawn mid-request", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.PAX],
        );

        const outcome = await withdrawDuring(existing.id, () =>
          createTestClient().attendance.updateAttendanceTypes({
            attendanceId: existing.id,
            attendanceType: "co_q",
          }),
        );

        expect(outcome).toMatchObject({ error: { code: "NOT_FOUND" } });
        expect(await countPlannedRecords(eventInstanceId)).toBe(0);
      });

      // Starts at Co-Q: removing the old link first would pass through pax
      // (co_q → pax → q) and record two updates.
      it("should record one audit-history update for one type change", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.COQ],
        );
        const countUpdates = async () => {
          const rows = await db.execute<{ count: number }>(
            sql`SELECT count(*)::int AS count FROM public_history.attendance
                WHERE row_id = ${String(existing.id)} AND op = 'U'`,
          );
          return rows[0]!.count;
        };
        const before = await countUpdates();

        await createTestClient().attendance.updateAttendanceTypes({
          attendanceId: existing.id,
          attendanceType: "q",
        });

        expect(await getStored(existing.id)).toEqual(stored("q"));
        expect(await countUpdates()).toBe(before + 1);
      });
    });

    describe("deleteActualForEvent", () => {
      it("should report zero deletions and keep planned attendance when the event has no actual attendance", async () => {
        const { eventInstanceId, userId } = await setUp();
        await createPlannedAttendanceWithTypes(eventInstanceId, userId, [
          ATTENDANCE_TYPE_IDS!.PAX,
        ]);

        const result = await createTestClient().attendance.deleteActualForEvent(
          { eventInstanceId },
        );

        expect(result).toEqual({ success: true, deletedCount: 0 });
        expect(await countPlannedRecords(eventInstanceId)).toBe(1);
      });
    });

    describe("takeQ", () => {
      it("should store q on a new record", async () => {
        const { eventInstanceId, userId } = await setUp();

        const result = await createTestClient().attendance.takeQ({
          eventInstanceId,
          userId,
        });
        createdAttendanceIds.push(result.attendanceId);

        expect(await getStored(result.attendanceId)).toEqual(stored("q"));
      });

      it("should create a fresh record when the existing one is withdrawn mid-request", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.PAX],
        );

        const outcome = await withdrawDuring(existing.id, () =>
          createTestClient().attendance.takeQ({ eventInstanceId, userId }),
        );

        expect(outcome).toMatchObject({ value: { success: true } });
        const { attendanceId } = (
          outcome as { value: { attendanceId: number } }
        ).value;
        expect(attendanceId).not.toBe(existing.id);
        expect(await getStored(attendanceId)).toEqual(stored("q"));
        expect(await countPlannedRecords(eventInstanceId)).toBe(1);
      });

      it.each([["PAX"], ["COQ"]] as const)(
        "should change a %s record to q",
        async (from) => {
          const { eventInstanceId, userId } = await setUp();
          const existing = await createPlannedAttendanceWithTypes(
            eventInstanceId,
            userId,
            [ATTENDANCE_TYPE_IDS![from]],
          );

          await createTestClient().attendance.takeQ({
            eventInstanceId,
            userId,
          });

          expect(await getStored(existing.id)).toEqual(stored("q"));
        },
      );
    });

    describe("removeQ", () => {
      it("should throw NOT_FOUND when the user has no planned attendance", async () => {
        const { eventInstanceId, userId } = await setUp();

        await expect(
          createTestClient().attendance.removeQ({ eventInstanceId, userId }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(await countPlannedRecords(eventInstanceId)).toBe(0);
      });

      it("should throw NOT_FOUND, not a server error, when the record is withdrawn mid-request", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          [ATTENDANCE_TYPE_IDS!.Q],
        );

        const outcome = await withdrawDuring(existing.id, () =>
          createTestClient().attendance.removeQ({ eventInstanceId, userId }),
        );

        expect(outcome).toMatchObject({ error: { code: "NOT_FOUND" } });
        expect(await countPlannedRecords(eventInstanceId)).toBe(0);
      });

      it.each([
        { from: ["Q", "PAX"], label: "Q" },
        { from: ["COQ"], label: "Co-Q" },
      ] as const)("should demote a $label record to pax", async ({ from }) => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          userId,
          from.map((key) => ATTENDANCE_TYPE_IDS![key]),
        );

        await createTestClient().attendance.removeQ({
          eventInstanceId,
          userId,
        });

        expect(await getStored(existing.id)).toEqual(stored("pax"));
      });
    });

    describe("assignQAndCoQs", () => {
      // Co-Qs are written before the Q, so the event never holds two Q
      // records, even inside the transaction.
      it("should swap the Q to Co-Q and a Co-Q to Q", async () => {
        const { eventInstanceId, userId: oldQId } = await setUp();
        const oldCoQ = await createTestUser();
        const oldQAttendance = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          oldQId,
          [ATTENDANCE_TYPE_IDS!.Q],
        );
        const oldCoQAttendance = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          oldCoQ!.id,
          [ATTENDANCE_TYPE_IDS!.COQ],
        );

        const [{ lastId }] = [
          ...(await db.execute<{ lastId: number }>(
            sql`SELECT coalesce(max(id), 0)::int AS "lastId" FROM public_history.attendance`,
          )),
        ] as [{ lastId: number }];

        await createTestClient().attendance.assignQAndCoQs({
          eventInstanceId,
          qUserId: oldCoQ!.id,
          coQUserIds: [oldQId],
        });

        expect(await getStored(oldQAttendance.id)).toEqual(stored("co_q"));
        expect(await getStored(oldCoQAttendance.id)).toEqual(stored("q"));
        const qHistory = await db.execute<{ attendance_type: string }>(
          sql`SELECT new_row ->> 'attendance_type' AS attendance_type
              FROM public_history.attendance
              WHERE row_id IN (${String(oldQAttendance.id)}, ${String(oldCoQAttendance.id)})
                AND op = 'U' AND id > ${lastId}
              ORDER BY id`,
        );
        // The old Q's demotion is recorded before the new Q's promotion
        expect([...qHistory].map((row) => row.attendance_type)).toEqual([
          "co_q",
          "q",
        ]);
      });

      it("should assign Co-Qs without a Q and demote the prior Q to pax", async () => {
        const { eventInstanceId, userId: oldQId } = await setUp();
        const newCoQ = await createTestUser();
        const oldQAttendance = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          oldQId,
          [ATTENDANCE_TYPE_IDS!.Q],
        );
        const newCoQAttendance = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          newCoQ!.id,
          [ATTENDANCE_TYPE_IDS!.PAX],
        );

        await createTestClient().attendance.assignQAndCoQs({
          eventInstanceId,
          coQUserIds: [newCoQ!.id],
        });

        expect(await getStored(oldQAttendance.id)).toEqual(stored("pax"));
        expect(await getStored(newCoQAttendance.id)).toEqual(stored("co_q"));
      });

      it("should store q and co_q on assignees and demote prior holders to pax", async () => {
        const { eventInstanceId, userId: oldQId } = await setUp();
        const oldCoQ = await createTestUser();
        const paxUser = await createTestUser();
        const newQ = await createTestUser();
        const newCoQ = await createTestUser();
        const oldQAttendance = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          oldQId,
          [ATTENDANCE_TYPE_IDS!.Q, ATTENDANCE_TYPE_IDS!.PAX],
        );
        const oldCoQAttendance = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          oldCoQ!.id,
          [ATTENDANCE_TYPE_IDS!.COQ],
        );
        const paxAttendance = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          paxUser!.id,
          [ATTENDANCE_TYPE_IDS!.PAX],
        );
        const newCoQAttendance = await createPlannedAttendanceWithTypes(
          eventInstanceId,
          newCoQ!.id,
          [ATTENDANCE_TYPE_IDS!.PAX],
        );

        await createTestClient().attendance.assignQAndCoQs({
          eventInstanceId,
          qUserId: newQ!.id,
          coQUserIds: [newCoQ!.id],
        });

        const [newQAttendance] = await db
          .select({ id: schema.attendance.id })
          .from(schema.attendance)
          .where(
            and(
              eq(schema.attendance.eventInstanceId, eventInstanceId),
              eq(schema.attendance.userId, newQ!.id),
            ),
          );
        createdAttendanceIds.push(newQAttendance!.id);

        expect(await getStored(newQAttendance!.id)).toEqual(stored("q"));
        expect(await getStored(newCoQAttendance.id)).toEqual(stored("co_q"));
        expect(await getStored(oldQAttendance.id)).toEqual(stored("pax"));
        expect(await getStored(oldCoQAttendance.id)).toEqual(stored("pax"));
        expect(await getStored(paxAttendance.id)).toEqual(stored("pax"));
      });
    });
  });

  // The attendance_planned_q_event_instance_id_key index allows one planned
  // Q per event instance. These tests let a write pass the assertNoOtherQ
  // pre-check and then meet another user's Q in the index.
  describe("one planned Q per event instance", () => {
    const setUpEvent = async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      if (!eventInstance) throw new Error("Expected an event instance");
      return eventInstance.id;
    };

    const newUserId = async () => {
      const user = await createTestUser();
      if (!user) throw new Error("Expected a user");
      return user.id;
    };

    // The users holding planned Q on the event, by the attendance_type column
    const plannedQHolders = async (eventInstanceId: number) =>
      (
        await db
          .select({ userId: schema.attendance.userId })
          .from(schema.attendance)
          .where(
            and(
              eq(schema.attendance.eventInstanceId, eventInstanceId),
              eq(schema.attendance.isPlanned, true),
              eq(schema.attendance.attendanceType, "q"),
            ),
          )
      ).map((row) => row.userId);

    const plannedRecordOf = async (eventInstanceId: number, userId: number) => {
      const [row] = await db
        .select({
          id: schema.attendance.id,
          attendanceType: schema.attendance.attendanceType,
        })
        .from(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, eventInstanceId),
            eq(schema.attendance.userId, userId),
            eq(schema.attendance.isPlanned, true),
          ),
        );
      return row;
    };

    // Gives `holderUserId` planned Q in a transaction on another connection
    // and starts `call` while that Q is still uncommitted, so `call` passes
    // the pre-check. The transaction commits once `call` is waiting on it,
    // that is, once `call`'s own Q write has reached the index. Returns how
    // `call` settled.
    const qCommittedDuring = async (
      eventInstanceId: number,
      holderUserId: number,
      call: () => Promise<unknown>,
    ) => {
      let holderPid!: number;
      let written!: () => void;
      const writtenPromise = new Promise<void>(
        (resolve) => (written = resolve),
      );
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      const holder = db.transaction(async (tx) => {
        const [pidRow] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        holderPid = pidRow!.pid;
        const [record] = await tx
          .insert(schema.attendance)
          .values({
            eventInstanceId,
            userId: holderUserId,
            isPlanned: true,
            attendanceType: "q",
          })
          .returning({ id: schema.attendance.id });
        await tx.insert(schema.attendanceXAttendanceTypes).values({
          attendanceId: record!.id,
          attendanceTypeId: ATTENDANCE_TYPE_IDS!.Q,
        });
        written();
        await released;
      });

      try {
        // `holder` settles before `written()` only if its setup failed, so
        // that failure surfaces here instead of as a test timeout.
        await Promise.race([writtenPromise, holder]);
        const state = { settled: false };
        const settled = call().then(
          (value) => {
            state.settled = true;
            return { value };
          },
          (error: unknown) => {
            state.settled = true;
            return { error };
          },
        );
        const deadline = Date.now() + 5_000;
        for (;;) {
          if (state.settled) {
            throw new Error(
              `Expected the call to wait on the uncommitted Q; it settled with ${JSON.stringify(await settled)}`,
            );
          }
          const [blocked] = await db.execute<{ count: number }>(sql`
            SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE ${holderPid} = ANY (pg_blocking_pids(pid))`);
          if (blocked && blocked.count > 0) break;
          if (Date.now() > deadline) {
            throw new Error("Timed out waiting for the call to block");
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        release();
        await holder;
        return await settled;
      } finally {
        release();
        await holder.catch(() => undefined);
      }
    };

    it("should reject a second planned Q on the event in the database", async () => {
      const eventInstanceId = await setUpEvent();
      const firstQ = await newUserId();
      const secondQ = await newUserId();
      await db.insert(schema.attendance).values({
        eventInstanceId,
        userId: firstQ,
        isPlanned: true,
        attendanceType: "q",
      });

      const insertSecond = db.insert(schema.attendance).values({
        eventInstanceId,
        userId: secondQ,
        isPlanned: true,
        attendanceType: "q",
      });

      await expect(insertSecond).rejects.toMatchObject({
        cause: {
          code: "23505",
          constraint_name: "attendance_planned_q_event_instance_id_key",
        },
      });
      expect(await plannedQHolders(eventInstanceId)).toEqual([firstQ]);
    });

    it("should allow several actual Qs and one planned Q on each event", async () => {
      const eventInstanceId = await setUpEvent();
      const otherEventInstanceId = await setUpEvent();
      const firstQ = await newUserId();
      const secondQ = await newUserId();

      await db.insert(schema.attendance).values([
        {
          eventInstanceId,
          userId: firstQ,
          isPlanned: false,
          attendanceType: "q",
        },
        {
          eventInstanceId,
          userId: secondQ,
          isPlanned: false,
          attendanceType: "q",
        },
        {
          eventInstanceId,
          userId: firstQ,
          isPlanned: true,
          attendanceType: "q",
        },
        {
          eventInstanceId: otherEventInstanceId,
          userId: secondQ,
          isPlanned: true,
          attendanceType: "q",
        },
      ]);

      expect(await plannedQHolders(eventInstanceId)).toEqual([firstQ]);
      expect(await plannedQHolders(otherEventInstanceId)).toEqual([secondQ]);
    });

    it("should let exactly one of two simultaneous takeQ calls win", async () => {
      for (let round = 0; round < 5; round++) {
        const eventInstanceId = await setUpEvent();
        const firstUser = await newUserId();
        const secondUser = await newUserId();
        const client = createTestClient();

        const results = await Promise.allSettled([
          client.attendance.takeQ({ eventInstanceId, userId: firstUser }),
          client.attendance.takeQ({ eventInstanceId, userId: secondUser }),
        ]);

        const won = results.filter((result) => result.status === "fulfilled");
        const lost = results.filter((result) => result.status === "rejected");
        expect(won).toHaveLength(1);
        expect(lost).toHaveLength(1);
        expect(lost[0]!.reason).toMatchObject({
          code: "CONFLICT",
          message: "Event already has a Q assigned",
        });
        const holders = await plannedQHolders(eventInstanceId);
        expect(holders).toHaveLength(1);
        expect([firstUser, secondUser]).toContain(holders[0]);
      }
    });

    it("should refuse takeQ with CONFLICT when another Q commits first", async () => {
      const eventInstanceId = await setUpEvent();
      const holder = await newUserId();
      const taker = await newUserId();

      const outcome = await qCommittedDuring(eventInstanceId, holder, () =>
        createTestClient().attendance.takeQ({ eventInstanceId, userId: taker }),
      );

      expect(outcome).toMatchObject({
        error: { code: "CONFLICT", message: "Event already has a Q assigned" },
      });
      expect(await plannedQHolders(eventInstanceId)).toEqual([holder]);
      expect(await plannedRecordOf(eventInstanceId, taker)).toBeUndefined();
    });

    it("should refuse createPlanned as Q with CONFLICT when another Q commits first", async () => {
      const eventInstanceId = await setUpEvent();
      const holder = await newUserId();
      const taker = await newUserId();

      const outcome = await qCommittedDuring(eventInstanceId, holder, () =>
        createTestClient().attendance.createPlanned({
          eventInstanceId,
          userId: taker,
          attendanceType: "q",
        }),
      );

      expect(outcome).toMatchObject({
        error: { code: "CONFLICT", message: "Event already has a Q assigned" },
      });
      expect(await plannedQHolders(eventInstanceId)).toEqual([holder]);
      expect(await plannedRecordOf(eventInstanceId, taker)).toBeUndefined();
    });

    it("should refuse updateAttendanceTypes to Q with CONFLICT when another Q commits first", async () => {
      const eventInstanceId = await setUpEvent();
      const holder = await newUserId();
      const taker = await newUserId();
      const takerAttendance = await createPlannedAttendanceWithTypes(
        eventInstanceId,
        taker,
        [ATTENDANCE_TYPE_IDS!.PAX],
      );

      const outcome = await qCommittedDuring(eventInstanceId, holder, () =>
        createTestClient().attendance.updateAttendanceTypes({
          attendanceId: takerAttendance.id,
          attendanceType: "q",
        }),
      );

      expect(outcome).toMatchObject({
        error: { code: "CONFLICT", message: "Event already has a Q assigned" },
      });
      expect(await plannedQHolders(eventInstanceId)).toEqual([holder]);
      expect(await plannedRecordOf(eventInstanceId, taker)).toEqual({
        id: takerAttendance.id,
        attendanceType: "pax",
      });
      expect(await getTypeIds(takerAttendance.id)).toEqual([
        ATTENDANCE_TYPE_IDS!.PAX,
      ]);
    });

    it("should refuse assignQAndCoQs with a CONFLICT asking to retry when another Q commits first", async () => {
      const eventInstanceId = await setUpEvent();
      const holder = await newUserId();
      const assigned = await newUserId();

      const outcome = await qCommittedDuring(eventInstanceId, holder, () =>
        createTestClient().attendance.assignQAndCoQs({
          eventInstanceId,
          qUserId: assigned,
        }),
      );

      expect(outcome).toMatchObject({
        error: {
          code: "CONFLICT",
          message: "Someone else took Q while you were assigning it; try again",
        },
      });
      expect(await plannedQHolders(eventInstanceId)).toEqual([holder]);
      expect(await plannedRecordOf(eventInstanceId, assigned)).toBeUndefined();
    });

    // Fails the endpoint's transaction with `error` and returns how takeQ settled.
    const takeQFailingWith = async (error: Error) => {
      const eventInstanceId = await setUpEvent();
      const userId = await newUserId();
      if (!globalThis.db)
        throw new Error("Database fixture was not initialized");
      const transaction = vi
        .spyOn(globalThis.db, "transaction")
        .mockRejectedValueOnce(error);
      try {
        return {
          eventInstanceId,
          outcome: await createTestClient()
            .attendance.takeQ({ eventInstanceId, userId })
            .then(
              (value) => ({ value }),
              (rejected: unknown) => ({ error: rejected }),
            ),
        };
      } finally {
        transaction.mockRestore();
      }
    };

    it("should log any other database failure and report INTERNAL_SERVER_ERROR", async () => {
      const otherViolation = new Error("duplicate key", {
        cause: {
          code: "23505",
          constraint_name:
            "attendance_event_instance_id_user_id_is_planned_key",
        },
      });

      const { eventInstanceId, outcome } =
        await takeQFailingWith(otherViolation);

      expect(outcome).toMatchObject({
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to save attendance",
        },
      });
      expect(logError).toHaveBeenCalledWith(
        "api.attendance.write_failed",
        { eventInstanceId },
        otherViolation,
      );
    });

    it("should pass an API error from the write through unchanged", async () => {
      const apiError = new ORPCError("NOT_FOUND", {
        message: "Attendance record not found",
      });

      const { outcome } = await takeQFailingWith(apiError);

      expect(outcome).toEqual({ error: apiError });
      expect(logError).not.toHaveBeenCalled();
    });

    it("should still let a user who holds the Q take it again", async () => {
      const eventInstanceId = await setUpEvent();
      const qUser = await newUserId();
      const existing = await createPlannedAttendanceWithTypes(
        eventInstanceId,
        qUser,
        [ATTENDANCE_TYPE_IDS!.Q],
      );

      const result = await createTestClient().attendance.takeQ({
        eventInstanceId,
        userId: qUser,
      });

      expect(result).toEqual({ success: true, attendanceId: existing.id });
      expect(await plannedQHolders(eventInstanceId)).toEqual([qUser]);
    });
  });
});
