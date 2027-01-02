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

import { and, eq, schema, sql } from "@acme/db";
import type { AttendanceType } from "@acme/shared/app/enums";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanup,
  createAdminSession,
  createEditorSession,
  createNoPermissionSession,
  createTestClient,
  createUserSession,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";
import { logError, logWarn } from "../logger";

describe("Attendance Router", () => {
  // Track created resources for cleanup
  const createdEventInstanceIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdUserIds: number[] = [];
  const createdAttendanceIds: number[] = [];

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

  // Helper to give a user attendance of the given type: planned (preblast)
  // by default, actual (backblast) when isPlanned is false
  const createAttendanceOfType = async (
    eventInstanceId: number,
    userId: number,
    attendanceType: AttendanceType,
    isPlanned = true,
  ) => {
    const [attendance] = await db
      .insert(schema.attendance)
      .values({ eventInstanceId, userId, isPlanned, attendanceType })
      .returning();
    createdAttendanceIds.push(attendance!.id);
    return attendance!;
  };

  // Helper to list the users holding planned Q on an event instance
  const getPlannedQUserIds = async (eventInstanceId: number) => {
    const rows = await db
      .select({ userId: schema.attendance.userId })
      .from(schema.attendance)
      .where(
        and(
          eq(schema.attendance.eventInstanceId, eventInstanceId),
          eq(schema.attendance.isPlanned, true),
          eq(schema.attendance.attendanceType, "q"),
        ),
      );
    return rows.map((row) => row.userId);
  };

  // Helper to read an attendance record's stored type; undefined when the
  // record does not exist
  const getAttendanceType = async (attendanceId: number) => {
    const [row] = await db
      .select({ attendanceType: schema.attendance.attendanceType })
      .from(schema.attendance)
      .where(eq(schema.attendance.id, attendanceId));
    return row?.attendanceType;
  };

  const pgFailure = (code: string, constraint?: string) =>
    Object.assign(new Error("Failed query"), {
      code,
      constraint_name: constraint,
    });

  const plannedSignupFixture = async () => {
    const { ao } = await createTestAO();
    if (!ao) return;
    const eventInstance = await createTestEventInstance(ao.id);
    if (!eventInstance) return;
    const user = await createTestUser();
    if (!user) return;
    await signInAs(user);
    const database = globalThis.db;
    if (!database) throw new Error("Database fixture was not initialized");
    return { eventInstance, user, database };
  };

  // The insert is skipped and the caller's row is absent. `otherUserIds`
  // is only read when the sign-up is for Q.
  const missingPlannedRow = (otherUserIds: number[] = []) => {
    let selects = 0;
    return {
      execute: () => Promise.resolve(undefined),
      insert: () => ({
        values: () => ({
          onConflictDoNothing: () => Promise.resolve(undefined),
        }),
      }),
      select: () => ({
        from: () => ({
          where: () => {
            selects += 1;
            const rows =
              selects === 1 ? [] : otherUserIds.map((userId) => ({ userId }));
            return Object.assign(Promise.resolve(rows), {
              for: () => Promise.resolve([]),
            });
          },
        }),
      }),
    };
  };

  // The caller's row locks, then disappears before its type is written.
  const rowVanishesBeforeTypeWrite = () => {
    let selects = 0;
    return {
      execute: () => Promise.resolve(undefined),
      insert: () => ({
        values: () => ({
          onConflictDoNothing: () => Promise.resolve(undefined),
        }),
      }),
      select: () => ({
        from: () => ({
          where: () => {
            selects += 1;
            const locked = selects === 1 ? [{ id: 1 }] : [];
            return {
              for: () => Promise.resolve(locked),
            };
          },
        }),
      }),
      update: () => ({
        set: () => ({ where: () => Promise.resolve(undefined) }),
      }),
    };
  };

  const signUpOnceAgainstStandIn = (
    database: NonNullable<typeof globalThis.db>,
    tx: object,
  ) => {
    const transaction = vi.spyOn(database, "transaction");
    transaction.mockImplementationOnce((callback) => {
      const run = callback as (client: object) => Promise<unknown>;
      return run(tx);
    });
    return transaction;
  };

  // Helper to list why any of a batch of settled calls failed, following
  // each error's cause chain so a database error shows its own message
  const rejectionMessages = (results: PromiseSettledResult<unknown>[]) =>
    results.flatMap((result) => {
      if (result.status === "fulfilled") return [];
      const messages: string[] = [];
      let error: unknown = result.reason;
      while (error instanceof Error) {
        messages.push(error.message);
        error = error.cause;
      }
      return [messages.join(" <- ")];
    });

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

    it("should read the Python spelling False as actual attendance", async () => {
      await mockAuthWithSession(await createAdminSession());

      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const plannedUser = await createTestUser();
      const actualUser = await createTestUser();
      await createAttendanceOfType(eventInstance!.id, plannedUser!.id, "pax");
      const actual = await createAttendanceOfType(
        eventInstance!.id,
        actualUser!.id,
        "pax",
        false,
      );

      const result = await createTestClient().attendance.getForEventInstance({
        eventInstanceId: eventInstance!.id,
        isPlanned: "False",
      });

      expect(result.attendance.map((record) => record.id)).toEqual([actual.id]);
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

      const pax = await createAttendanceOfType(
        eventInstance!.id,
        paxUser!.id,
        "pax",
      );
      const q = await createAttendanceOfType(eventInstance!.id, qUser!.id, "q");
      const coQ = await createAttendanceOfType(
        eventInstance!.id,
        coQUser!.id,
        "co_q",
      );
      // A record inserted without a type is PAX.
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
      expect(byId.get(pax.id)).toMatchObject({ attendanceType: "pax" });
      expect(byId.get(q.id)).toMatchObject({ attendanceType: "q" });
      expect(byId.get(coQ.id)).toMatchObject({ attendanceType: "co_q" });
      expect(byId.get(untyped!.id)).toMatchObject({ attendanceType: "pax" });
      for (const record of result.attendance) {
        expect(record).not.toHaveProperty("attendanceTypes");
      }
    });
  });
  describe("Co-Q assignments", () => {
    afterEach(cleanupFixtures);

    it.each([
      ["member", "UNAUTHORIZED"],
      ["admin", "NOT_FOUND"],
    ] as const)(
      "checks the %s before rejecting an inactive event",
      async (role, code) => {
        const { eventInstance, user } = (await plannedSignupFixture())!;
        await db
          .update(schema.eventInstances)
          .set({ isActive: false })
          .where(eq(schema.eventInstances.id, eventInstance.id));
        if (role === "admin")
          await mockAuthWithSession(await createAdminSession());
        await expect(
          createTestClient().attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceType: "co_q",
          }),
        ).rejects.toMatchObject({ code });
        expect(
          await db
            .select()
            .from(schema.attendance)
            .where(eq(schema.attendance.eventInstanceId, eventInstance.id)),
        ).toEqual([]);
      },
    );

    it("returns NOT_FOUND when the event no longer exists", async () => {
      const { eventInstance, user } = (await plannedSignupFixture())!;
      await db
        .delete(schema.eventInstances)
        .where(eq(schema.eventInstances.id, eventInstance.id));
      await expect(
        createTestClient().attendance.createPlanned({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          attendanceType: "co_q",
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(
        await db
          .select()
          .from(schema.attendance)
          .where(eq(schema.attendance.eventInstanceId, eventInstance.id)),
      ).toEqual([]);
    });

    it("refuses a member creating their own Co-Q attendance", async () => {
      const { eventInstance, user } = (await plannedSignupFixture())!;
      await expect(
        createTestClient().attendance.createPlanned({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          attendanceType: "co_q",
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(
        await db
          .select()
          .from(schema.attendance)
          .where(eq(schema.attendance.eventInstanceId, eventInstance.id)),
      ).toEqual([]);
    });

    describe.each(["create", "update planned", "update actual"] as const)(
      "%s",
      (method) => {
        const isPlanned = method !== "update actual";
        const assign = (
          eventInstanceId: number,
          userId: number,
          attendanceId: number,
        ) => {
          const { attendance } = createTestClient();
          return method === "create"
            ? attendance.createPlanned({
                eventInstanceId,
                userId,
                attendanceType: "co_q",
              })
            : attendance.updateAttendanceTypes({
                attendanceId,
                attendanceType: "co_q",
              });
        };

        it.each(["q", "co_q", "editor"] as const)(
          "lets the %s assign another member",
          async (role) => {
            const { eventInstance, user } = (await plannedSignupFixture())!;
            const target = (await createTestUser())!;
            if (role === "editor") {
              await mockAuthWithSession(
                createEditorSession({
                  orgId: eventInstance.orgId,
                  orgName: "Test AO",
                }),
              );
            } else {
              await createAttendanceOfType(
                eventInstance.id,
                user.id,
                role,
                isPlanned,
              );
            }
            const row = await createAttendanceOfType(
              eventInstance.id,
              target.id,
              "pax",
              isPlanned,
            );
            await assign(eventInstance.id, target.id, row.id);
            expect(await getAttendanceType(row.id)).toBe("co_q");
          },
        );

        it("lets the Q change their own role", async () => {
          const { eventInstance, user } = (await plannedSignupFixture())!;
          const row = await createAttendanceOfType(
            eventInstance.id,
            user.id,
            "q",
            isPlanned,
          );
          await assign(eventInstance.id, user.id, row.id);
          expect(await getAttendanceType(row.id)).toBe("co_q");
        });

        it("refuses self-promotion even for a leader on another event or roster", async () => {
          const { eventInstance, user } = (await plannedSignupFixture())!;
          const other = (await createTestEventInstance(eventInstance.orgId))!;
          const row = await createAttendanceOfType(
            eventInstance.id,
            user.id,
            "pax",
            isPlanned,
          );
          await createAttendanceOfType(other.id, user.id, "co_q", isPlanned);
          await createAttendanceOfType(
            eventInstance.id,
            user.id,
            "q",
            !isPlanned,
          );
          await expect(
            assign(eventInstance.id, user.id, row.id),
          ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
          expect(await getAttendanceType(row.id)).toBe("pax");
        });

        it("does not count someone else's Q as the caller's authority", async () => {
          const { eventInstance, user } = (await plannedSignupFixture())!;
          const q = (await createTestUser())!;
          const leader = await createAttendanceOfType(
            eventInstance.id,
            q.id,
            "q",
            isPlanned,
          );
          const row = await createAttendanceOfType(
            eventInstance.id,
            user.id,
            "pax",
            isPlanned,
          );
          await expect(
            assign(eventInstance.id, user.id, row.id),
          ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
          expect(await getAttendanceType(row.id)).toBe("pax");
          expect(await getAttendanceType(leader.id)).toBe("q");
        });

        it("rejects editors of a different org", async () => {
          const { eventInstance, user } = (await plannedSignupFixture())!;
          const { ao } = await createTestAO();
          await mockAuthWithSession(
            createEditorSession({ orgId: ao!.id, orgName: ao!.name }),
          );
          const row = await createAttendanceOfType(
            eventInstance.id,
            user.id,
            "pax",
            isPlanned,
          );
          await expect(
            assign(eventInstance.id, user.id, row.id),
          ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
          expect(await getAttendanceType(row.id)).toBe("pax");
        });

        it("refuses to assign an inactive member", async () => {
          const { eventInstance, user } = (await plannedSignupFixture())!;
          await createAttendanceOfType(
            eventInstance.id,
            user.id,
            "q",
            isPlanned,
          );
          const target = (await createTestUser())!;
          const row = await createAttendanceOfType(
            eventInstance.id,
            target.id,
            "pax",
            isPlanned,
          );
          await db
            .update(schema.users)
            .set({ status: "inactive" })
            .where(eq(schema.users.id, target.id));
          await expect(
            assign(eventInstance.id, target.id, row.id),
          ).rejects.toMatchObject({ code: "NOT_FOUND" });
          expect(await getAttendanceType(row.id)).toBe("pax");
        });

        it("lets an editor who is also a Co-Q demote another Q", async () => {
          const { eventInstance, user } = (await plannedSignupFixture())!;
          const session = createEditorSession({
            orgId: eventInstance.orgId,
            orgName: "Test AO",
          });
          if (!session.user) throw new Error("missing editor user");
          await mockAuthWithSession({
            ...session,
            id: user.id,
            user: { ...session.user, id: String(user.id) },
          });
          await createAttendanceOfType(
            eventInstance.id,
            user.id,
            "co_q",
            isPlanned,
          );
          const target = (await createTestUser())!;
          const row = await createAttendanceOfType(
            eventInstance.id,
            target.id,
            "q",
            isPlanned,
          );
          await assign(eventInstance.id, target.id, row.id);
          expect(await getAttendanceType(row.id)).toBe("co_q");
        });

        it("does not let a Co-Q demote another Q", async () => {
          const { eventInstance, user } = (await plannedSignupFixture())!;
          await createAttendanceOfType(
            eventInstance.id,
            user.id,
            "co_q",
            isPlanned,
          );
          const target = (await createTestUser())!;
          const row = await createAttendanceOfType(
            eventInstance.id,
            target.id,
            "q",
            isPlanned,
          );
          await expect(
            assign(eventInstance.id, target.id, row.id),
          ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
          expect(await getAttendanceType(row.id)).toBe("q");
        });
      },
    );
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
        attendanceType: "pax",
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
        attendanceType: "pax",
      });

      if (result1.attendanceId) {
        createdAttendanceIds.push(result1.attendanceId);
      }

      // Update with Q type
      const result2 = await client.attendance.createPlanned({
        eventInstanceId: eventInstance.id,
        userId: user.id,
        attendanceType: "q",
      });

      // Should return same attendance ID
      expect(result2.attendanceId).toBe(result1.attendanceId);
    });

    it.each(["q", "co_q", "pax"] as const)(
      "should keep an existing %s record when asked to keep existing",
      async (existingType) => {
        const { eventInstance, user } = (await plannedSignupFixture())!;
        const existing = await createAttendanceOfType(
          eventInstance.id,
          user.id,
          existingType,
          true,
        );

        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          attendanceType: "pax",
          keepExisting: true,
        });

        expect(result).toEqual({
          success: true,
          attendanceId: existing.id,
          attendanceType: existingType,
        });
        expect(
          await db
            .select({ type: schema.attendance.attendanceType })
            .from(schema.attendance)
            .where(eq(schema.attendance.eventInstanceId, eventInstance.id)),
        ).toEqual([{ type: existingType }]);
      },
    );

    it("should create the record when asked to keep existing and there is none", async () => {
      const { eventInstance, user } = (await plannedSignupFixture())!;

      const result = await createTestClient().attendance.createPlanned({
        eventInstanceId: eventInstance.id,
        userId: user.id,
        keepExisting: true,
      });

      expect(result.attendanceType).toBe("pax");
      expect(
        await db
          .select({ type: schema.attendance.attendanceType })
          .from(schema.attendance)
          .where(eq(schema.attendance.eventInstanceId, eventInstance.id)),
      ).toEqual([{ type: "pax" }]);
    });

    it("should change an existing type when not asked to keep it", async () => {
      const { eventInstance, user } = (await plannedSignupFixture())!;
      await createAttendanceOfType(eventInstance.id, user.id, "co_q", true);

      const result = await createTestClient().attendance.createPlanned({
        eventInstanceId: eventInstance.id,
        userId: user.id,
        attendanceType: "pax",
      });

      expect(result.attendanceType).toBe("pax");
      expect(
        await db
          .select({ type: schema.attendance.attendanceType })
          .from(schema.attendance)
          .where(eq(schema.attendance.eventInstanceId, eventInstance.id)),
      ).toEqual([{ type: "pax" }]);
    });

    it("should let two concurrent identical sign-ups both succeed with one record", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const user = await createTestUser();
      if (!user) return;
      await signInAs(user);

      const client = createTestClient();

      for (let i = 0; i < 5; i++) {
        const eventInstance = await createTestEventInstance(ao.id);
        if (!eventInstance) return;

        const signUp = () =>
          client.attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceType: "pax",
          });
        const results = await Promise.allSettled([signUp(), signUp()]);

        const rows = await db
          .select({
            id: schema.attendance.id,
            attendanceType: schema.attendance.attendanceType,
          })
          .from(schema.attendance)
          .where(
            and(
              eq(schema.attendance.eventInstanceId, eventInstance.id),
              eq(schema.attendance.userId, user.id),
              eq(schema.attendance.isPlanned, true),
            ),
          );
        createdAttendanceIds.push(...rows.map((row) => row.id));

        const row = rows[0];
        expect(rejectionMessages(results)).toEqual([]);
        expect(rows).toHaveLength(1);
        expect(row?.attendanceType).toBe("pax");
        for (const result of results) {
          if (result.status === "fulfilled") {
            expect(result.value.attendanceId).toBe(row?.id);
          }
        }
      }
    });

    it("should let one of two concurrent first-time Q sign-ups win", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      if (!ao) return;
      const first = await createTestUser();
      const second = await createTestUser();
      if (!first || !second) return;
      const client = createTestClient();

      for (let i = 0; i < 5; i++) {
        const eventInstance = await createTestEventInstance(ao.id);
        if (!eventInstance) return;
        const signUp = (userId: number) =>
          client.attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId,
            attendanceType: "q",
          });
        const results = await Promise.allSettled([
          signUp(first.id),
          signUp(second.id),
        ]);
        const rows = await db
          .select({
            id: schema.attendance.id,
            userId: schema.attendance.userId,
          })
          .from(schema.attendance)
          .where(
            and(
              eq(schema.attendance.eventInstanceId, eventInstance.id),
              eq(schema.attendance.isPlanned, true),
              eq(schema.attendance.attendanceType, "q"),
            ),
          );
        createdAttendanceIds.push(...rows.map((row) => row.id));

        const fulfilled = results.filter(
          (result) => result.status === "fulfilled",
        );
        const rejected = results.filter(
          (result) => result.status === "rejected",
        );
        expect(rows).toHaveLength(1);
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        const winner = fulfilled[0];
        const loser = rejected[0];
        if (winner?.status !== "fulfilled" || loser?.status !== "rejected")
          return;
        expect(winner.value.attendanceId).toBe(rows[0]?.id);
        expect(loser.reason).toMatchObject({
          code: "CONFLICT",
          message: "Event already has a Q assigned",
        });
      }
    });

    it("should let two concurrent sign-ups update an existing record without a conflict", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;

      const user = await createTestUser();
      if (!user) return;
      await signInAs(user);

      const client = createTestClient();

      for (let i = 0; i < 5; i++) {
        const eventInstance = await createTestEventInstance(ao.id);
        if (!eventInstance) return;
        const existing = await client.attendance.createPlanned({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          attendanceType: "pax",
        });
        createdAttendanceIds.push(existing.attendanceId);

        const results = await Promise.allSettled([
          client.attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceType: "q",
          }),
          client.attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceType: "q",
          }),
        ]);

        expect(rejectionMessages(results)).toEqual([]);
        expect(await getAttendanceType(existing.attendanceId)).toBe("q");
      }
    });

    it("should retry once after a deadlock", async () => {
      const { ao } = await createTestAO();
      if (!ao) return;
      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) return;
      const user = await createTestUser();
      if (!user) return;
      await signInAs(user);

      const database = globalThis.db;
      if (!database) throw new Error("Database fixture was not initialized");
      const transaction = vi
        .spyOn(database, "transaction")
        .mockRejectedValueOnce(
          new Error("Failed query", {
            cause: Object.assign(new Error("database error"), {
              code: "40P01",
            }),
          }),
        );
      try {
        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          attendanceType: "pax",
        });
        createdAttendanceIds.push(result.attendanceId);
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(logWarn).toHaveBeenCalledWith(
          "api.attendance.create_planned_retry",
          {
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attempt: 1,
            code: "40P01",
          },
        );
        expect(await getAttendanceType(result.attendanceId)).toBe("pax");
      } finally {
        transaction.mockRestore();
      }
    });

    it("should fail after a second deadlock and keep the query text out of the error", async () => {
      const ready = await plannedSignupFixture();
      if (!ready) return;
      const { eventInstance, user, database } = ready;
      const transaction = vi
        .spyOn(database, "transaction")
        .mockRejectedValue(pgFailure("40P01"));
      vi.mocked(logError).mockClear();
      try {
        await expect(
          createTestClient().attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceType: "pax",
          }),
        ).rejects.toMatchObject({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create attendance record",
        });
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(logError).toHaveBeenCalledWith(
          "api.attendance.create_planned_failed",
          expect.objectContaining({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attempt: 2,
            code: "40P01",
          }),
        );
      } finally {
        transaction.mockRestore();
      }
    });

    it("should report a second planned Q as a conflict", async () => {
      const ready = await plannedSignupFixture();
      if (!ready) return;
      const { eventInstance, user, database } = ready;
      const transaction = vi
        .spyOn(database, "transaction")
        .mockRejectedValue(
          pgFailure("23505", "attendance_planned_q_event_instance_id_key"),
        );
      vi.mocked(logError).mockClear();
      try {
        await expect(
          createTestClient().attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceType: "q",
          }),
        ).rejects.toMatchObject({
          code: "CONFLICT",
          message: "Event already has a Q assigned",
        });
        expect(logError).not.toHaveBeenCalled();
      } finally {
        transaction.mockRestore();
      }
    });

    it("should report a missing user or event as a conflict", async () => {
      const ready = await plannedSignupFixture();
      if (!ready) return;
      const { eventInstance, user, database } = ready;
      const transaction = vi
        .spyOn(database, "transaction")
        .mockRejectedValue(pgFailure("23503", "attendance_user_id_fkey"));
      vi.mocked(logWarn).mockClear();
      try {
        await expect(
          createTestClient().attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceType: "pax",
          }),
        ).rejects.toMatchObject({
          code: "CONFLICT",
          message: "The user or event instance does not exist",
        });
        expect(logWarn).toHaveBeenCalledWith(
          "api.attendance.create_planned_missing_reference",
          expect.objectContaining({
            constraint: "attendance_user_id_fkey",
          }),
        );
      } finally {
        transaction.mockRestore();
      }
    });

    it("should fail when the record keeps disappearing before it is locked", async () => {
      const ready = await plannedSignupFixture();
      if (!ready) return;
      const { eventInstance, user, database } = ready;
      const transaction = vi
        .spyOn(database, "transaction")
        .mockResolvedValue(null);
      vi.mocked(logError).mockClear();
      try {
        await expect(
          createTestClient().attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceType: "pax",
          }),
        ).rejects.toMatchObject({
          code: "INTERNAL_SERVER_ERROR",
          message: "The attendance record was deleted while it was being saved",
        });
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(logError).toHaveBeenCalledWith(
          "api.attendance.create_planned_record_vanished",
          expect.objectContaining({ attempt: 2 }),
        );
      } finally {
        transaction.mockRestore();
      }
    });

    it("should pass an API error from the transaction through unchanged", async () => {
      const ready = await plannedSignupFixture();
      if (!ready) return;
      const { eventInstance, user, database } = ready;
      const transaction = vi
        .spyOn(database, "transaction")
        .mockRejectedValue(new ORPCError("BAD_REQUEST", { message: "nope" }));
      try {
        await expect(
          createTestClient().attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceType: "pax",
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST", message: "nope" });
      } finally {
        transaction.mockRestore();
      }
    });

    it("should retry a non-leader sign-up when the row is missing after the insert", async () => {
      const ready = await plannedSignupFixture();
      if (!ready) return;
      const { eventInstance, user, database } = ready;
      const transaction = signUpOnceAgainstStandIn(
        database,
        missingPlannedRow(),
      );
      try {
        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          attendanceType: "pax",
        });
        createdAttendanceIds.push(result.attendanceId);
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(await getAttendanceType(result.attendanceId)).toBe("pax");
      } finally {
        transaction.mockRestore();
      }
    });

    it("should retry a leader sign-up that only sees the caller's own Q row", async () => {
      const ready = await plannedSignupFixture();
      if (!ready) return;
      const { eventInstance, user, database } = ready;
      const transaction = signUpOnceAgainstStandIn(
        database,
        missingPlannedRow([user.id]),
      );
      try {
        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          attendanceType: "q",
        });
        createdAttendanceIds.push(result.attendanceId);
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(await getAttendanceType(result.attendanceId)).toBe("q");
      } finally {
        transaction.mockRestore();
      }
    });

    it("should retry when the locked row disappears before its type is written", async () => {
      const ready = await plannedSignupFixture();
      if (!ready) return;
      const { eventInstance, user, database } = ready;
      const transaction = signUpOnceAgainstStandIn(
        database,
        rowVanishesBeforeTypeWrite(),
      );
      try {
        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId: eventInstance.id,
          userId: user.id,
          attendanceType: "pax",
        });
        createdAttendanceIds.push(result.attendanceId);
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(await getAttendanceType(result.attendanceId)).toBe("pax");
      } finally {
        transaction.mockRestore();
      }
    });

    it("should report a unique-index clash that is not the planned Q index", async () => {
      const ready = await plannedSignupFixture();
      if (!ready) return;
      const { eventInstance, user, database } = ready;
      const transaction = vi
        .spyOn(database, "transaction")
        .mockRejectedValue(
          pgFailure(
            "23505",
            "attendance_event_instance_id_user_id_is_planned_key",
          ),
        );
      vi.mocked(logError).mockClear();
      try {
        await expect(
          createTestClient().attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceType: "pax",
          }),
        ).rejects.toMatchObject({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create attendance record",
        });
        expect(logError).toHaveBeenCalledWith(
          "api.attendance.create_planned_failed",
          expect.objectContaining({
            code: "23505",
            constraint: "attendance_event_instance_id_user_id_is_planned_key",
          }),
        );
      } finally {
        transaction.mockRestore();
      }
    });

    it("should log a non-error failure without a database code", async () => {
      const ready = await plannedSignupFixture();
      if (!ready) return;
      const { eventInstance, user, database } = ready;
      const transaction = vi
        .spyOn(database, "transaction")
        .mockRejectedValue("database down");
      vi.mocked(logError).mockClear();
      try {
        await expect(
          createTestClient().attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceType: "pax",
          }),
        ).rejects.toMatchObject({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create attendance record",
        });
        expect(logError).toHaveBeenCalledWith(
          "api.attendance.create_planned_failed",
          expect.objectContaining({
            errorName: "string",
            attempt: 1,
          }),
        );
      } finally {
        transaction.mockRestore();
      }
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
          attendanceType: "pax",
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
        attendanceType: "pax",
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
        attendanceType: "pax",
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

      await createAttendanceOfType(eventInstance!.id, scheduledQ!.id, "q");
      await signInAs(member!);

      const client = createTestClient();
      await expect(
        client.attendance.createPlanned({
          eventInstanceId: eventInstance!.id,
          userId: member!.id,
          attendanceType: "q",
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

      await createAttendanceOfType(eventInstance!.id, scheduledQ!.id, "q");

      const client = createTestClient();
      await expect(
        client.attendance.createPlanned({
          eventInstanceId: eventInstance!.id,
          userId: other!.id,
          attendanceType: "q",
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
        attendanceType: "q",
      });
      createdAttendanceIds.push(result.attendanceId);

      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([member!.id]);
    });

    it("should let the current Q re-submit their sign-up with Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const q = await createTestUser();
      const attendance = await createAttendanceOfType(
        eventInstance!.id,
        q!.id,
        "q",
      );
      await signInAs(q!);

      const client = createTestClient();
      const result = await client.attendance.createPlanned({
        eventInstanceId: eventInstance!.id,
        userId: q!.id,
        attendanceType: "q",
      });

      expect(result.attendanceId).toBe(attendance.id);
      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([q!.id]);
    });

    it("should let a member sign up as PAX when another user is Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const scheduledQ = await createTestUser();
      const member = await createTestUser();
      await createAttendanceOfType(eventInstance!.id, scheduledQ!.id, "q");
      await signInAs(member!);

      const client = createTestClient();
      const result = await client.attendance.createPlanned({
        eventInstanceId: eventInstance!.id,
        userId: member!.id,
        attendanceType: "pax",
      });
      createdAttendanceIds.push(result.attendanceId);

      expect(await getAttendanceType(result.attendanceId)).toBe("pax");
      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([
        scheduledQ!.id,
      ]);
    });

    it("should let a member sign up as Q when another user is Co-Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const coQ = await createTestUser();
      const member = await createTestUser();
      await createAttendanceOfType(eventInstance!.id, coQ!.id, "co_q");
      await signInAs(member!);

      const client = createTestClient();
      const result = await client.attendance.createPlanned({
        eventInstanceId: eventInstance!.id,
        userId: member!.id,
        attendanceType: "q",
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
          attendanceType: "pax",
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
        attendanceType: "pax",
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
          attendanceType: "pax",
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
          attendanceType: "pax",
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
          attendanceType: "pax",
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("removePlanned", () => {
    it.each(["q", "co_q", "pax"] as const)(
      "guards Un-HC against a role change to %s",
      async (attendanceType) => {
        await mockAuthWithSession(await createAdminSession());
        const { ao } = await createTestAO();
        if (!ao) throw new Error("Missing AO");
        const event = await createTestEventInstance(ao.id);
        const user = await createTestUser();
        if (!event || !user) throw new Error("Missing fixture");
        const [row] = await db
          .insert(schema.attendance)
          .values({
            eventInstanceId: event.id,
            userId: user.id,
            isPlanned: true,
            attendanceType,
          })
          .returning();
        if (!row) throw new Error("Missing attendance");
        createdAttendanceIds.push(row.id);
        const result = await createTestClient().attendance.removePlanned({
          eventInstanceId: event.id,
          userId: user.id,
          expectedType: "pax",
        });
        expect(result.deletedCount).toBe(attendanceType === "pax" ? 1 : 0);
        expect(
          await db
            .select()
            .from(schema.attendance)
            .where(eq(schema.attendance.id, row.id)),
        ).toEqual(attendanceType === "pax" ? [] : [row]);
      },
    );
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

      expect(await getAttendanceType(result.attendanceId)).toBe("q");
    });

    it("should add Q to a user already signed up as PAX", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const user = await createTestUser();
      const existing = await createAttendanceOfType(
        eventInstance!.id,
        user!.id,
        "pax",
      );

      const client = createTestClient();
      const result = await client.attendance.takeQ({
        eventInstanceId: eventInstance!.id,
        userId: user!.id,
      });

      expect(result.attendanceId).toBe(existing.id);
      expect(await getAttendanceType(existing.id)).toBe("q");
    });

    it("should add Q to a user already signed up as Co-Q", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const user = await createTestUser();
      const existing = await createAttendanceOfType(
        eventInstance!.id,
        user!.id,
        "co_q",
      );

      const client = createTestClient();
      const result = await client.attendance.takeQ({
        eventInstanceId: eventInstance!.id,
        userId: user!.id,
      });

      expect(result.attendanceId).toBe(existing.id);
      expect(await getAttendanceType(existing.id)).toBe("q");
    });

    it("should leave a user who is already Q unchanged when they take Q again", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const user = await createTestUser();
      const existing = await createAttendanceOfType(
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
      expect(await getAttendanceType(existing.id)).toBe("q");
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

      // The record stays, demoted to PAX
      expect(await getAttendanceType(takeResult.attendanceId)).toBe("pax");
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
          attendanceType: "q",
        })
        .returning();

      if (attendance) {
        createdAttendanceIds.push(attendance.id);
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
      expect(await getAttendanceType(attendance!.id)).toBe("q");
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
        attendanceType: "pax",
      });

      expect(result.success).toBe(true);
    });

    it("should reject a member adding Q to their attendance when another user is Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const scheduledQ = await createTestUser();
      const member = await createTestUser();

      await createAttendanceOfType(eventInstance!.id, scheduledQ!.id, "q");
      const memberAttendance = await createAttendanceOfType(
        eventInstance!.id,
        member!.id,
        "pax",
      );
      await signInAs(member!);

      const client = createTestClient();
      await expect(
        client.attendance.updateAttendanceTypes({
          attendanceId: memberAttendance.id,
          attendanceType: "q",
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });

      expect(await getPlannedQUserIds(eventInstance!.id)).toEqual([
        scheduledQ!.id,
      ]);
      expect(await getAttendanceType(memberAttendance.id)).toBe("pax");
    });

    it("should let the current Q set their own record to Q again", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const q = await createTestUser();
      const attendance = await createAttendanceOfType(
        eventInstance!.id,
        q!.id,
        "q",
      );
      await signInAs(q!);

      const client = createTestClient();
      const result = await client.attendance.updateAttendanceTypes({
        attendanceId: attendance.id,
        attendanceType: "q",
      });

      expect(result).toEqual({ success: true });
      expect(await getAttendanceType(attendance.id)).toBe("q");
    });

    it("should let a member change to a non-Q type when another user is Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const scheduledQ = await createTestUser();
      const member = await createTestUser();
      await createAttendanceOfType(eventInstance!.id, scheduledQ!.id, "q");
      const memberAttendance = await createAttendanceOfType(
        eventInstance!.id,
        member!.id,
        "co_q",
      );
      await signInAs(member!);

      const client = createTestClient();
      await client.attendance.updateAttendanceTypes({
        attendanceId: memberAttendance.id,
        attendanceType: "pax",
      });

      expect(await getAttendanceType(memberAttendance.id)).toBe("pax");
    });

    it("should reject a member adding Q to their actual attendance when another user is the actual Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const actualQ = await createTestUser();
      const member = await createTestUser();
      await createAttendanceOfType(eventInstance!.id, actualQ!.id, "q", false);
      const memberAttendance = await createAttendanceOfType(
        eventInstance!.id,
        member!.id,
        "pax",
        false,
      );
      await signInAs(member!);

      const client = createTestClient();
      await expect(
        client.attendance.updateAttendanceTypes({
          attendanceId: memberAttendance.id,
          attendanceType: "q",
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });

      expect(await getAttendanceType(memberAttendance.id)).toBe("pax");
    });

    it("should let a member record Q on actual attendance when someone else was the planned Q", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const plannedQ = await createTestUser();
      const member = await createTestUser();
      await createAttendanceOfType(eventInstance!.id, plannedQ!.id, "q");
      const memberAttendance = await createAttendanceOfType(
        eventInstance!.id,
        member!.id,
        "pax",
        false,
      );
      await signInAs(member!);

      const client = createTestClient();
      await client.attendance.updateAttendanceTypes({
        attendanceId: memberAttendance.id,
        attendanceType: "q",
      });

      expect(await getAttendanceType(memberAttendance.id)).toBe("q");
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
          attendanceType: "q",
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("roster transaction interleavings", () => {
    const withLockedAttendance = async (
      id: number,
      run: (pid: number, release: () => void) => Promise<void>,
    ) => {
      let ready!: () => void;
      let release!: () => void;
      let pid = 0;
      const locked = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const holder = db.transaction(async (tx) => {
        const [backend] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        pid = backend!.pid;
        await tx
          .select()
          .from(schema.attendance)
          .where(eq(schema.attendance.id, id))
          .for("update");
        ready();
        await released;
      });
      try {
        await Promise.race([locked, holder]);
        await run(pid, release);
      } finally {
        release();
        await holder;
      }
    };
    const withPendingEventChange = async (
      eventId: number,
      destinationOrgId: number | undefined,
      run: (pid: number, release: () => void) => Promise<void>,
    ) => {
      let ready!: () => void;
      let release!: () => void;
      let pid = 0;
      const locked = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const holder = db.transaction(async (tx) => {
        const [backend] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        pid = backend!.pid;
        await tx
          .select()
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, eventId))
          .for("update");
        ready();
        await released;
        if (destinationOrgId === undefined) {
          await tx
            .delete(schema.eventInstances)
            .where(eq(schema.eventInstances.id, eventId));
        } else {
          await tx
            .update(schema.eventInstances)
            .set({ orgId: destinationOrgId })
            .where(eq(schema.eventInstances.id, eventId));
        }
      });
      try {
        await Promise.race([locked, holder]);
        await run(pid, release);
      } finally {
        release();
        await holder;
      }
    };
    const waitForBlockedBy = async (pid: number) => {
      const deadline = Date.now() + 5000;
      for (;;) {
        const [blocked] = await db.execute<{ count: number }>(sql`
          SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE datname=current_database() AND ${pid} = ANY(pg_blocking_pids(pid))`);
        if (blocked && blocked.count > 0) return;
        if (Date.now() > deadline)
          throw new Error("Roster call did not block on the event owner");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };

    const waitForBlocked = async (minimum: number) => {
      const deadline = Date.now() + 5000;
      for (;;) {
        const [blocked] = await db.execute<{
          count: number;
        }>(sql`SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid)) > 0`);
        if (blocked && blocked.count >= minimum) return;
        if (Date.now() > deadline)
          throw new Error("Roster call did not reach its blocked write");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };

    it("rechecks a leader losing their role during a Co-Q assignment", async () => {
      const { eventInstance, user } = (await plannedSignupFixture())!;
      const member = (await createTestUser())!;
      const leader = await createAttendanceOfType(
        eventInstance.id,
        user.id,
        "co_q",
      );
      const target = await createAttendanceOfType(
        eventInstance.id,
        member.id,
        "pax",
      );
      const { pending } = await db.transaction(async (tx) => {
        const [backend] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        await tx
          .update(schema.attendance)
          .set({ attendanceType: "pax" })
          .where(eq(schema.attendance.id, leader.id));
        const pending = createTestClient()
          .attendance.updateAttendanceTypes({
            attendanceId: target.id,
            attendanceType: "co_q",
          })
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
        await Promise.race([waitForBlockedBy(backend!.pid), pending]);
        return { pending };
      });
      expect(await pending).toMatchObject({ error: { code: "UNAUTHORIZED" } });
      expect(await getAttendanceType(leader.id)).toBe("pax");
      expect(await getAttendanceType(target.id)).toBe("pax");
    });

    it("serializes delta and full-roster calls whose row orders disagree", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      if (!ao) throw new Error("missing AO");
      const event = await createTestEventInstance(ao.id);
      const first = await createTestUser();
      const second = await createTestUser();
      if (!event || !first || !second) throw new Error("missing fixture");
      const secondRow = await createAttendanceOfType(
        event.id,
        second.id,
        "co_q",
      );
      const firstRow = await createAttendanceOfType(event.id, first.id, "co_q");
      expect(first.id).toBeLessThan(second.id);
      expect(secondRow.id).toBeLessThan(firstRow.id);
      await withLockedAttendance(firstRow.id, async (_pid, release) => {
        const client = createTestClient();
        const delta = client.attendance
          .adjustCoQs({
            eventInstanceId: event.id,
            addUserIds: [],
            removeUserIds: [first.id, second.id],
          })
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
        let roster: Promise<unknown> | undefined;
        try {
          await waitForBlocked(1);
          roster = client.attendance
            .assignQAndCoQs({
              eventInstanceId: event.id,
              coQUserIds: [second.id],
            })
            .then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            );
          await waitForBlocked(2);
          release();
          expect(await delta).toEqual({ value: { success: true } });
          expect(await roster).toEqual({ value: { success: true } });
        } finally {
          release();
          await delta;
          if (roster) await roster;
        }
      });
      expect(await getAttendanceType(firstRow.id)).toBe("pax");
      expect(await getAttendanceType(secondRow.id)).toBe("co_q");
    });

    it("rechecks Co-Q editor rights after an event moves to another org", async () => {
      const { ao: source } = await createTestAO();
      const { ao: destination } = await createTestAO();
      if (!source || !destination) throw new Error("missing AO");
      const event = (await createTestEventInstance(source.id))!;
      const user = (await createTestUser())!;
      const row = await createAttendanceOfType(event.id, user.id, "pax");
      await mockAuthWithSession(
        createEditorSession({ orgId: source.id, orgName: source.name }),
      );
      await withPendingEventChange(
        event.id,
        destination.id,
        async (pid, release) => {
          const pending = createTestClient()
            .attendance.updateAttendanceTypes({
              attendanceId: row.id,
              attendanceType: "co_q",
            })
            .then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            );
          try {
            await Promise.race([waitForBlockedBy(pid), pending]);
            release();
            expect(await pending).toMatchObject({
              error: { code: "UNAUTHORIZED" },
            });
          } finally {
            release();
            await pending;
          }
        },
      );
      expect(await getAttendanceType(row.id)).toBe("pax");
    });

    it.each(["delta", "roster"] as const)(
      "rolls back %s writes after an event moves out of the authorized org",
      async (kind) => {
        const { ao: source } = await createTestAO();
        const { ao: destination } = await createTestAO();
        if (!source || !destination) throw new Error("missing AO");
        const event = await createTestEventInstance(source.id);
        const user = await createTestUser();
        if (!event || !user) throw new Error("missing fixture");
        const row = await createAttendanceOfType(event.id, user.id, "co_q");
        await mockAuthWithSession(
          createEditorSession({ orgId: source.id, orgName: source.name }),
        );
        await withPendingEventChange(
          event.id,
          destination.id,
          async (pid, release) => {
            const client = createTestClient();
            const call =
              kind === "delta"
                ? client.attendance.adjustCoQs({
                    eventInstanceId: event.id,
                    addUserIds: [],
                    removeUserIds: [user.id],
                  })
                : client.attendance.assignQAndCoQs({
                    eventInstanceId: event.id,
                    coQUserIds: [],
                  });
            const pending = call.then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            );
            try {
              await waitForBlockedBy(pid);
              release();
              expect(await pending).toMatchObject({
                error: { code: "CONFLICT" },
              });
            } finally {
              release();
              await pending;
            }
          },
        );
        expect(await getAttendanceType(row.id)).toBe("co_q");
        const [moved] = await db
          .select({ orgId: schema.eventInstances.orgId })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, event.id));
        expect(moved?.orgId).toBe(destination.id);
      },
    );
    describe("roster saves racing cascading event deletion", () => {
      it.each(["delta", "roster"] as const)(
        "finishes %s before a later cascading deletion",
        async (kind) => {
          await mockAuthWithSession(await createAdminSession());
          const { ao } = await createTestAO();
          if (!ao) throw new Error("missing AO");
          const event = await createTestEventInstance(ao.id);
          const user = await createTestUser();
          if (!event || !user) throw new Error("missing fixture");
          const row = await createAttendanceOfType(event.id, user.id, "co_q");
          await withLockedAttendance(row.id, async (_pid, release) => {
            const client = createTestClient();
            const pending = (
              kind === "delta"
                ? client.attendance.adjustCoQs({
                    eventInstanceId: event.id,
                    addUserIds: [],
                    removeUserIds: [user.id],
                  })
                : client.attendance.assignQAndCoQs({
                    eventInstanceId: event.id,
                    coQUserIds: [],
                  })
            ).then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            );
            let deleted: Promise<unknown> | undefined;
            try {
              await waitForBlocked(1);
              deleted = db
                .delete(schema.eventInstances)
                .where(eq(schema.eventInstances.id, event.id))
                .returning({ id: schema.eventInstances.id })
                .then(
                  (value) => ({ value }),
                  (error: unknown) => ({ error }),
                );
              await waitForBlocked(2);
              release();
              expect(await pending).toEqual({ value: { success: true } });
              expect(await deleted).toEqual({ value: [{ id: event.id }] });
            } finally {
              release();
              await pending;
              if (deleted) await deleted;
            }
          });
          expect(await getAttendanceType(row.id)).toBeUndefined();
        },
      );

      it.each(["delta", "roster"] as const)(
        "refuses %s without aborting the deletion",
        async (kind) => {
          await mockAuthWithSession(await createAdminSession());
          const { ao } = await createTestAO();
          if (!ao) throw new Error("missing AO");
          const event = await createTestEventInstance(ao.id);
          const user = await createTestUser();
          if (!event || !user) throw new Error("missing fixture");
          const row = await createAttendanceOfType(event.id, user.id, "co_q");
          await withPendingEventChange(
            event.id,
            undefined,
            async (pid, release) => {
              const client = createTestClient();
              const pending = (
                kind === "delta"
                  ? client.attendance.adjustCoQs({
                      eventInstanceId: event.id,
                      addUserIds: [],
                      removeUserIds: [user.id],
                    })
                  : client.attendance.assignQAndCoQs({
                      eventInstanceId: event.id,
                      coQUserIds: [],
                    })
              ).then(
                (value) => ({ value }),
                (error: unknown) => ({ error }),
              );
              try {
                await waitForBlockedBy(pid);
                release();
                expect(await pending).toMatchObject({
                  error: { code: "CONFLICT" },
                });
              } finally {
                release();
                await pending;
              }
            },
          );
          expect(await getAttendanceType(row.id)).toBeUndefined();
          expect(
            await db
              .select({ id: schema.eventInstances.id })
              .from(schema.eventInstances)
              .where(eq(schema.eventInstances.id, event.id)),
          ).toEqual([]);
        },
      );
    });
  });

  describe("adjustCoQs", () => {
    it("moves the event timestamp when adding a planned Co-Q", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      if (!ao) throw new Error("missing AO");
      const event = await createTestEventInstance(ao.id);
      const user = await createTestUser();
      if (!event || !user) throw new Error("missing fixture");
      const readUpdated = async () => {
        const [row] = await db
          .select({ updated: schema.eventInstances.updated })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, event.id));
        return row!.updated;
      };
      const before = await readUpdated();
      await createTestClient().attendance.adjustCoQs({
        eventInstanceId: event.id,
        addUserIds: [user.id],
        removeUserIds: [],
      });
      expect(await readUpdated()).not.toEqual(before);
    });

    it("changes only explicit planned Co-Qs and preserves Q and unrelated records", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      if (!ao) throw new Error("missing AO fixture");
      const event = await createTestEventInstance(ao.id);
      if (!event) throw new Error("missing event fixture");
      const users = await Promise.all([
        createTestUser(),
        createTestUser(),
        createTestUser(),
        createTestUser(),
      ]);
      const [q, removed, added, unrelated] = users;
      if (!q || !removed || !added || !unrelated)
        throw new Error("missing user fixture");
      const qRow = await createAttendanceOfType(event.id, q.id, "q");
      const removedRow = await createAttendanceOfType(
        event.id,
        removed.id,
        "co_q",
      );
      const unrelatedRow = await createAttendanceOfType(
        event.id,
        unrelated.id,
        "pax",
      );
      const actual = await createAttendanceOfType(
        event.id,
        removed.id,
        "co_q",
        false,
      );
      const result = await createTestClient().attendance.adjustCoQs({
        eventInstanceId: event.id,
        addUserIds: [q.id, added.id, added.id],
        removeUserIds: [removed.id],
      });
      expect(result).toEqual({ success: true });
      expect(await getAttendanceType(qRow.id)).toBe("q");
      expect(await getAttendanceType(removedRow.id)).toBe("pax");
      expect(await getAttendanceType(unrelatedRow.id)).toBe("pax");
      expect(await getAttendanceType(actual.id)).toBe("co_q");
      await createTestClient().attendance.adjustCoQs({
        eventInstanceId: event.id,
        addUserIds: [],
        removeUserIds: [q.id, unrelated.id],
      });
      expect(await getAttendanceType(qRow.id)).toBe("q");
      expect(await getAttendanceType(unrelatedRow.id)).toBe("pax");

      const rows = await db
        .select()
        .from(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, event.id),
            eq(schema.attendance.userId, added.id),
            eq(schema.attendance.isPlanned, true),
          ),
        );
      expect(rows.map((row) => row.attendanceType)).toEqual(["co_q"]);
    });

    it("preserves an unrelated step-down committed while the delta waits on another row", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      if (!ao) throw new Error("missing AO");
      const event = await createTestEventInstance(ao.id);
      const q = await createTestUser();
      const unrelated = await createTestUser();
      const added = await createTestUser();
      if (!event || !q || !unrelated || !added)
        throw new Error("missing fixture");
      const qRow = await createAttendanceOfType(event.id, q.id, "q");
      const coqRow = await createAttendanceOfType(
        event.id,
        unrelated.id,
        "co_q",
      );
      let ready!: () => void;
      let release!: () => void;
      let holderPid = 0;
      const locked = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const holder = db.transaction(async (tx) => {
        const [pid] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        holderPid = pid!.pid;
        await tx
          .select()
          .from(schema.attendance)
          .where(eq(schema.attendance.id, qRow.id))
          .for("update");
        ready();
        await released;
      });
      let pending: Promise<unknown> | undefined;
      try {
        await Promise.race([locked, holder]);
        pending = createTestClient().attendance.adjustCoQs({
          eventInstanceId: event.id,
          addUserIds: [q.id, added.id],
          removeUserIds: [],
        });
        const deadline = Date.now() + 5000;
        for (;;) {
          const [blocked] = await db.execute<{
            count: number;
          }>(sql`SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE ${holderPid} = ANY(pg_blocking_pids(pid))`);
          if (blocked && blocked.count > 0) break;
          if (Date.now() > deadline)
            throw new Error("Delta did not reach its locked write");
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await createTestClient().attendance.removeQ({
          eventInstanceId: event.id,
          userId: unrelated.id,
        });
        release();
        await holder;
        await pending;
        expect(await getAttendanceType(coqRow.id)).toBe("pax");
        expect(await getAttendanceType(qRow.id)).toBe("q");
        const rows = await db
          .select()
          .from(schema.attendance)
          .where(
            and(
              eq(schema.attendance.eventInstanceId, event.id),
              eq(schema.attendance.userId, added.id),
              eq(schema.attendance.isPlanned, true),
            ),
          );
        expect(rows.map((row) => row.attendanceType)).toEqual(["co_q"]);
      } finally {
        release();
        await holder;
        if (pending) await pending;
      }
    });

    it("allows an event editor and rejects invalid deltas atomically", async () => {
      const { ao } = await createTestAO();
      if (!ao) throw new Error("missing AO");
      const event = await createTestEventInstance(ao.id);
      const user = await createTestUser();
      const inactive = await createTestUser();
      if (!event || !user || !inactive) throw new Error("missing fixture");
      const row = await createAttendanceOfType(event.id, user.id, "co_q");
      await mockAuthWithSession(
        createEditorSession({ orgId: ao.id, orgName: ao.name }),
      );
      const client = createTestClient();
      await expect(
        client.attendance.adjustCoQs({
          eventInstanceId: event.id,
          addUserIds: [user.id],
          removeUserIds: [user.id],
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await getAttendanceType(row.id)).toBe("co_q");
      await db
        .update(schema.users)
        .set({ status: "inactive" })
        .where(eq(schema.users.id, inactive.id));
      await expect(
        client.attendance.adjustCoQs({
          eventInstanceId: event.id,
          addUserIds: [inactive.id],
          removeUserIds: [user.id],
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await getAttendanceType(row.id)).toBe("co_q");
      await client.attendance.adjustCoQs({
        eventInstanceId: event.id,
        addUserIds: [],
        removeUserIds: [user.id],
      });
      expect(await getAttendanceType(row.id)).toBe("pax");
    });

    it("rejects missing users without partially removing an existing Co-Q", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      if (!ao) throw new Error("missing AO");
      const event = await createTestEventInstance(ao.id);
      const user = await createTestUser();
      if (!event || !user) throw new Error("missing fixture");
      const row = await createAttendanceOfType(event.id, user.id, "co_q");
      await expect(
        createTestClient().attendance.adjustCoQs({
          eventInstanceId: event.id,
          addUserIds: [2147483647],
          removeUserIds: [user.id],
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await getAttendanceType(row.id)).toBe("co_q");
    });

    it.each([
      [
        Object.assign(new Error("synthetic FK failure"), { code: "23503" }),
        "CONFLICT",
      ],
      [new Error("synthetic database failure"), "INTERNAL_SERVER_ERROR"],
    ] as const)(
      "maps a transaction failure to %s / %s",
      async (error, code) => {
        await mockAuthWithSession(await createAdminSession());
        const { ao } = await createTestAO();
        if (!ao) throw new Error("missing AO");
        const event = await createTestEventInstance(ao.id);
        if (!event) throw new Error("missing event");
        if (!globalThis.db)
          throw new Error("Database fixture was not initialized");
        const transaction = vi
          .spyOn(globalThis.db, "transaction")
          .mockRejectedValueOnce(error);
        try {
          await expect(
            createTestClient().attendance.adjustCoQs({
              eventInstanceId: event.id,
              addUserIds: [],
              removeUserIds: [],
            }),
          ).rejects.toMatchObject({ code });
        } finally {
          transaction.mockRestore();
        }
      },
    );

    it("refuses a cross-org editor without changing attendance", async () => {
      const { ao } = await createTestAO();
      const { ao: other } = await createTestAO();
      if (!ao || !other) throw new Error("missing AO fixture");
      const event = await createTestEventInstance(ao.id);
      const user = await createTestUser();
      if (!event || !user) throw new Error("missing fixture");
      const row = await createAttendanceOfType(event.id, user.id, "co_q");
      await mockAuthWithSession(
        createEditorSession({ orgId: other.id, orgName: other.name }),
      );
      await expect(
        createTestClient().attendance.adjustCoQs({
          eventInstanceId: event.id,
          addUserIds: [],
          removeUserIds: [user.id],
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(await getAttendanceType(row.id)).toBe("co_q");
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
      expect(await getAttendanceType(qAttendance!.id)).toBe("q");
      expect(await getAttendanceType(coQAttendance!.id)).toBe("co_q");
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
            attendanceType: "q",
          },
          {
            eventInstanceId: eventInstance.id,
            userId: oldCoQUser.id,
            isPlanned: true,
            attendanceType: "co_q",
          },
        ])
        .returning({
          id: schema.attendance.id,
          userId: schema.attendance.userId,
        });

      oldAttendance.forEach((attendance) =>
        createdAttendanceIds.push(attendance.id),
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

      for (const attendance of oldAttendance) {
        expect(await getAttendanceType(attendance.id)).toBe("pax");
      }
    });

    // Calendar images are regenerated for events whose `updated` moved.
    it("should move the event instance's updated time", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const qUser = await createTestUser();
      if (!eventInstance || !qUser) throw new Error("Expected test data");
      // A trigger stamps `updated` on every write, so the test reads it
      // rather than setting it.
      const readUpdated = async () => {
        const [row] = await db
          .select({ updated: schema.eventInstances.updated })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, eventInstance.id));
        return row!.updated;
      };
      const before = await readUpdated();

      await createTestClient().attendance.assignQAndCoQs({
        eventInstanceId: eventInstance.id,
        qUserId: qUser.id,
      });

      expect(await readUpdated()).not.toEqual(before);
      const [qAttendance] = await db
        .select({ id: schema.attendance.id })
        .from(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, eventInstance.id),
            eq(schema.attendance.userId, qUser.id),
          ),
        );
      createdAttendanceIds.push(qAttendance!.id);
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

      // Create actual attendance for both users
      await createAttendanceOfType(eventInstance.id, user1.id, "q", false);
      await createAttendanceOfType(eventInstance.id, user2.id, "pax", false);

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

  // Each write stores the record's type in attendance.attendance_type.
  describe("attendance type writes", () => {
    afterEach(cleanupFixtures, 30000);

    // Adds an `attendanceTypeIds` list to a request. The input types don't
    // allow that field, hence the cast.
    const withLegacyTypeIds = <T extends object>(
      input: T,
      attendanceTypeIds: number[],
    ) => ({ ...input, attendanceTypeIds }) as T;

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

        expect(await getAttendanceType(result.attendanceId)).toBe("q");
      });

      // Inserting pax and then updating the type would record a second
      // audit-history entry for one sign-up.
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
        const existing = await createAttendanceOfType(
          eventInstanceId,
          userId,
          "q",
        );

        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId,
          userId,
          attendanceType: "co_q",
        });

        expect(result.attendanceId).toBe(existing.id);
        expect(await getAttendanceType(existing.id)).toBe("co_q");
      });

      it("should reject legacy attendanceTypeIds without creating a record", async () => {
        const { eventInstanceId, userId } = await setUp();

        await expect(
          createTestClient().attendance.createPlanned(
            withLegacyTypeIds({ eventInstanceId, userId }, [2]),
          ),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await countPlannedRecords(eventInstanceId)).toBe(0);
      });

      it("should reject legacy attendanceTypeIds sent alongside attendanceType", async () => {
        const { eventInstanceId, userId } = await setUp();

        await expect(
          createTestClient().attendance.createPlanned(
            withLegacyTypeIds(
              { eventInstanceId, userId, attendanceType: "q" },
              [2],
            ),
          ),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await countPlannedRecords(eventInstanceId)).toBe(0);
      });

      it("should store pax when no type is sent", async () => {
        const { eventInstanceId, userId } = await setUp();

        const result = await createTestClient().attendance.createPlanned({
          eventInstanceId,
          userId,
        });
        createdAttendanceIds.push(result.attendanceId);

        expect(await getAttendanceType(result.attendanceId)).toBe("pax");
      });

      it("should reject Q for a second user on a named attendanceType", async () => {
        const { eventInstanceId, userId } = await setUp();
        const otherQ = await createTestUser();
        const otherQAttendance = await createAttendanceOfType(
          eventInstanceId,
          otherQ!.id,
          "q",
        );

        await expect(
          createTestClient().attendance.createPlanned({
            eventInstanceId,
            userId,
            attendanceType: "q",
          }),
        ).rejects.toMatchObject({ code: "CONFLICT" });
        expect(await countPlannedRecords(eventInstanceId)).toBe(1);
        expect(await getAttendanceType(otherQAttendance.id)).toBe("q");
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

        expect(await getAttendanceType(result.attendanceId)).toBe("pax");
      });

      it("should store a named attendanceType on actual attendance", async () => {
        const { eventInstanceId, userId } = await setUp();

        const result = await createTestClient().attendance.createActual({
          eventInstanceId,
          userId,
          attendanceType: "co_q",
        });
        createdAttendanceIds.push(result.attendanceId);

        expect(await getAttendanceType(result.attendanceId)).toBe("co_q");
      });

      it("should reject legacy attendanceTypeIds and leave existing actual attendance unchanged", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createAttendanceOfType(
          eventInstanceId,
          userId,
          "pax",
          false,
        );

        await expect(
          createTestClient().attendance.createActual(
            withLegacyTypeIds({ eventInstanceId, userId }, [2]),
          ),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await getAttendanceType(existing.id)).toBe("pax");
      });
    });

    describe("updateAttendanceTypes", () => {
      it("should set a named attendanceType", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createAttendanceOfType(
          eventInstanceId,
          userId,
          "q",
        );

        await createTestClient().attendance.updateAttendanceTypes({
          attendanceId: existing.id,
          attendanceType: "pax",
        });

        expect(await getAttendanceType(existing.id)).toBe("pax");
      });

      it("should reject a request with no type and leave the record unchanged", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createAttendanceOfType(
          eventInstanceId,
          userId,
          "q",
        );

        await expect(
          // @ts-expect-error -- the request leaves out the required attendanceType
          createTestClient().attendance.updateAttendanceTypes({
            attendanceId: existing.id,
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await getAttendanceType(existing.id)).toBe("q");
      });

      it("should reject legacy attendanceTypeIds and leave the record unchanged", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createAttendanceOfType(
          eventInstanceId,
          userId,
          "q",
        );

        await expect(
          createTestClient().attendance.updateAttendanceTypes(
            withLegacyTypeIds(
              { attendanceId: existing.id, attendanceType: "pax" as const },
              [1],
            ),
          ),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await getAttendanceType(existing.id)).toBe("q");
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
        const existing = await createAttendanceOfType(
          eventInstanceId,
          userId,
          "pax",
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

      it.each([
        { from: "co_q", updates: 1, label: "one update for one type change" },
        {
          from: "q",
          updates: 0,
          label: "no update when the type is unchanged",
        },
      ] as const)(
        "should record $label in audit history",
        async ({ from, updates }) => {
          const { eventInstanceId, userId } = await setUp();
          const existing = await createAttendanceOfType(
            eventInstanceId,
            userId,
            from,
          );
          const countUpdates = async () => {
            const rows = await db.execute<{ count: number }>(
              sql`SELECT count(*)::int AS count FROM public_history.attendance
                  WHERE row_id = ${String(existing.id)} AND op = 'U'`,
            );
            return rows[0]!.count;
          };
          // The audit trigger skips an update that changes only `updated`,
          // so the row's own timestamp shows whether it was rewritten.
          const readUpdated = async () => {
            const [row] = await db
              .select({ updated: schema.attendance.updated })
              .from(schema.attendance)
              .where(eq(schema.attendance.id, existing.id));
            return row!.updated;
          };
          const before = await countUpdates();
          const updatedBefore = await readUpdated();

          await createTestClient().attendance.updateAttendanceTypes({
            attendanceId: existing.id,
            attendanceType: "q",
          });

          expect(await getAttendanceType(existing.id)).toBe("q");
          expect(await countUpdates()).toBe(before + updates);
          if (updates === 0) {
            expect(await readUpdated()).toBe(updatedBefore);
          } else {
            expect(await readUpdated()).not.toBe(updatedBefore);
          }
        },
      );
    });

    describe("deleteActualForEvent", () => {
      it("should report zero deletions and keep planned attendance when the event has no actual attendance", async () => {
        const { eventInstanceId, userId } = await setUp();
        await createAttendanceOfType(eventInstanceId, userId, "pax");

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

        expect(await getAttendanceType(result.attendanceId)).toBe("q");
      });

      it("should create a fresh record when the existing one is withdrawn mid-request", async () => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createAttendanceOfType(
          eventInstanceId,
          userId,
          "pax",
        );

        const outcome = await withdrawDuring(existing.id, () =>
          createTestClient().attendance.takeQ({ eventInstanceId, userId }),
        );

        expect(outcome).toMatchObject({ value: { success: true } });
        const { attendanceId } = (
          outcome as { value: { attendanceId: number } }
        ).value;
        expect(attendanceId).not.toBe(existing.id);
        expect(await getAttendanceType(attendanceId)).toBe("q");
        expect(await countPlannedRecords(eventInstanceId)).toBe(1);
      });

      it.each([["pax"], ["co_q"]] as const)(
        "should change a %s record to q",
        async (from) => {
          const { eventInstanceId, userId } = await setUp();
          const existing = await createAttendanceOfType(
            eventInstanceId,
            userId,
            from,
          );

          await createTestClient().attendance.takeQ({
            eventInstanceId,
            userId,
          });

          expect(await getAttendanceType(existing.id)).toBe("q");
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
        const existing = await createAttendanceOfType(
          eventInstanceId,
          userId,
          "q",
        );

        const outcome = await withdrawDuring(existing.id, () =>
          createTestClient().attendance.removeQ({ eventInstanceId, userId }),
        );

        expect(outcome).toMatchObject({ error: { code: "NOT_FOUND" } });
        expect(await countPlannedRecords(eventInstanceId)).toBe(0);
      });

      it.each([
        { from: "q", label: "Q" },
        { from: "co_q", label: "Co-Q" },
      ] as const)("should demote a $label record to pax", async ({ from }) => {
        const { eventInstanceId, userId } = await setUp();
        const existing = await createAttendanceOfType(
          eventInstanceId,
          userId,
          from,
        );

        await createTestClient().attendance.removeQ({
          eventInstanceId,
          userId,
        });

        expect(await getAttendanceType(existing.id)).toBe("pax");
      });
    });

    describe("assignQAndCoQs", () => {
      // Co-Qs are written before the Q, so the event never holds two Q
      // records, even inside the transaction.
      it("should swap the Q to Co-Q and a Co-Q to Q", async () => {
        const { eventInstanceId, userId: oldQId } = await setUp();
        const oldCoQ = await createTestUser();
        const oldQAttendance = await createAttendanceOfType(
          eventInstanceId,
          oldQId,
          "q",
        );
        const oldCoQAttendance = await createAttendanceOfType(
          eventInstanceId,
          oldCoQ!.id,
          "co_q",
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

        expect(await getAttendanceType(oldQAttendance.id)).toBe("co_q");
        expect(await getAttendanceType(oldCoQAttendance.id)).toBe("q");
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
        const oldQAttendance = await createAttendanceOfType(
          eventInstanceId,
          oldQId,
          "q",
        );
        const newCoQAttendance = await createAttendanceOfType(
          eventInstanceId,
          newCoQ!.id,
          "pax",
        );

        await createTestClient().attendance.assignQAndCoQs({
          eventInstanceId,
          coQUserIds: [newCoQ!.id],
        });

        expect(await getAttendanceType(oldQAttendance.id)).toBe("pax");
        expect(await getAttendanceType(newCoQAttendance.id)).toBe("co_q");
      });

      it("should store q and co_q on assignees and demote prior holders to pax", async () => {
        const { eventInstanceId, userId: oldQId } = await setUp();
        const oldCoQ = await createTestUser();
        const paxUser = await createTestUser();
        const newQ = await createTestUser();
        const newCoQ = await createTestUser();
        const oldQAttendance = await createAttendanceOfType(
          eventInstanceId,
          oldQId,
          "q",
        );
        const oldCoQAttendance = await createAttendanceOfType(
          eventInstanceId,
          oldCoQ!.id,
          "co_q",
        );
        const paxAttendance = await createAttendanceOfType(
          eventInstanceId,
          paxUser!.id,
          "pax",
        );
        const newCoQAttendance = await createAttendanceOfType(
          eventInstanceId,
          newCoQ!.id,
          "pax",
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

        expect(await getAttendanceType(newQAttendance!.id)).toBe("q");
        expect(await getAttendanceType(newCoQAttendance.id)).toBe("co_q");
        expect(await getAttendanceType(oldQAttendance.id)).toBe("pax");
        expect(await getAttendanceType(oldCoQAttendance.id)).toBe("pax");
        expect(await getAttendanceType(paxAttendance.id)).toBe("pax");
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

    // Inserts `record` in a transaction on another connection and starts
    // `call` while that record is still uncommitted, so `call` cannot see it.
    // The transaction commits once `call` is waiting on it, that is, once
    // `call`'s own write has reached the index. Returns how `call` settled.
    const recordCommittedDuring = async (
      record: typeof schema.attendance.$inferInsert,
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
        await tx.insert(schema.attendance).values(record);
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
              `Expected the call to wait on the uncommitted record; it settled with ${JSON.stringify(await settled)}`,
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

    // As above, with planned Q for `holderUserId`, so `call` passes the
    // pre-check.
    const qCommittedDuring = (
      eventInstanceId: number,
      holderUserId: number,
      call: () => Promise<unknown>,
    ) =>
      recordCommittedDuring(
        {
          eventInstanceId,
          userId: holderUserId,
          isPlanned: true,
          attendanceType: "q",
        },
        call,
      );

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

    it("should give the member Q when their HC commits first", async () => {
      const eventInstanceId = await setUpEvent();
      const userId = await newUserId();

      const outcome = await recordCommittedDuring(
        { eventInstanceId, userId, isPlanned: true, attendanceType: "pax" },
        () => createTestClient().attendance.takeQ({ eventInstanceId, userId }),
      );

      expect(outcome).not.toHaveProperty("error");
      expect(await plannedQHolders(eventInstanceId)).toEqual([userId]);
    });

    it("should let takeQ succeed when the same member's own Q commits first", async () => {
      const eventInstanceId = await setUpEvent();
      const userId = await newUserId();

      const outcome = await recordCommittedDuring(
        { eventInstanceId, userId, isPlanned: true, attendanceType: "q" },
        () => createTestClient().attendance.takeQ({ eventInstanceId, userId }),
      );

      expect(outcome).not.toHaveProperty("error");
      expect(await plannedQHolders(eventInstanceId)).toEqual([userId]);
    });

    it("should assign Q to a member whose HC commits first", async () => {
      const eventInstanceId = await setUpEvent();
      const userId = await newUserId();

      const outcome = await recordCommittedDuring(
        { eventInstanceId, userId, isPlanned: true, attendanceType: "pax" },
        () =>
          createTestClient().attendance.assignQAndCoQs({
            eventInstanceId,
            qUserId: userId,
          }),
      );

      expect(outcome).not.toHaveProperty("error");
      expect(await plannedQHolders(eventInstanceId)).toEqual([userId]);
    });

    it("should create the Q when the record that skipped the insert is gone", async () => {
      const eventInstanceId = await setUpEvent();
      const userId = await newUserId();
      const database = globalThis.db;
      if (!database) throw new Error("Database fixture was not initialized");

      // Only the first insert is a stand-in. It is skipped, as if another
      // request's record had been there; the lookup after it finds no record.
      const realTransaction = database.transaction.bind(database);
      const transaction = vi
        .spyOn(database, "transaction")
        .mockImplementationOnce((callback, config) =>
          realTransaction((tx) => {
            vi.spyOn(tx, "insert").mockReturnValueOnce({
              values: () => ({
                onConflictDoNothing: () => ({
                  returning: () => Promise.resolve([]),
                }),
              }),
            } as never);
            return callback(tx);
          }, config),
        );
      try {
        const { attendanceId } = await createTestClient().attendance.takeQ({
          eventInstanceId,
          userId,
        });

        expect(transaction).toHaveBeenCalledTimes(1);
        expect(await plannedRecordOf(eventInstanceId, userId)).toEqual({
          id: attendanceId,
          attendanceType: "q",
        });
      } finally {
        transaction.mockRestore();
      }
    });

    it("should keep one actual record when another createActual commits first", async () => {
      const eventInstanceId = await setUpEvent();
      const userId = await newUserId();

      const outcome = await recordCommittedDuring(
        { eventInstanceId, userId, isPlanned: false, attendanceType: "pax" },
        () =>
          createTestClient().attendance.createActual({
            eventInstanceId,
            userId,
          }),
      );

      expect(outcome).not.toHaveProperty("error");
      expect(
        await db
          .select({ isPlanned: schema.attendance.isPlanned })
          .from(schema.attendance)
          .where(eq(schema.attendance.eventInstanceId, eventInstanceId)),
      ).toEqual([{ isPlanned: false }]);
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
      const takerAttendance = await createAttendanceOfType(
        eventInstanceId,
        taker,
        "pax",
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
    });

    it("should refuse assignQAndCoQs with a CONFLICT asking to retry when another Q commits first", async () => {
      const eventInstanceId = await setUpEvent();
      const holder = await newUserId();
      const assigned = await newUserId();
      const coQ = await newUserId();
      await db.insert(schema.attendance).values({
        eventInstanceId,
        userId: coQ,
        isPlanned: true,
        attendanceType: "co_q",
      });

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
      // The refused assignment would have demoted the Co-Q; it is rolled back.
      expect(await plannedRecordOf(eventInstanceId, coQ)).toMatchObject({
        attendanceType: "co_q",
      });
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
      const existing = await createAttendanceOfType(
        eventInstanceId,
        qUser,
        "q",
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
