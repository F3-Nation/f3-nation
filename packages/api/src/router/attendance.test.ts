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
import type { AppDb } from "@acme/db/client";
import { db as appDb } from "@acme/db/client";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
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
import { logError, logWarn } from "../logger";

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

  afterAll(async () => {
    // Clean up in reverse order respecting FK constraints
    for (const attendanceId of createdAttendanceIds.reverse()) {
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
    for (const eventInstanceId of createdEventInstanceIds.reverse()) {
      try {
        await db
          .delete(schema.eventInstances)
          .where(eq(schema.eventInstances.id, eventInstanceId));
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const userId of createdUserIds.reverse()) {
      try {
        await cleanup.user(userId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const orgId of createdOrgIds.reverse()) {
      try {
        await cleanup.org(orgId);
      } catch {
        // Ignore errors during cleanup
      }
    }
  }, 30000); // 30 second timeout for cleanup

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

    // Deletes a user's planned attendance on an event instance (its type
    // links cascade) when the test ends. Register it before the call that can
    // create the record, so a failed call or assertion leaves nothing behind.
    const cleanUpPlannedAttendanceOnFinish = (
      eventInstanceId: number,
      userId: number,
    ) => {
      onTestFinished(async () => {
        await db
          .delete(schema.attendance)
          .where(
            and(
              eq(schema.attendance.eventInstanceId, eventInstanceId),
              eq(schema.attendance.userId, userId),
              eq(schema.attendance.isPlanned, true),
            ),
          );
      });
    };

    // Returns a fixture, or fails the test when it wasn't created
    const required = <T>(value: T | null | undefined, fixture: string): T => {
      if (value == null) throw new Error(`Test fixture missing: ${fixture}`);
      return value;
    };

    it("should keep the record and clear its types when re-sent with none", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { ao } = await createTestAO();
      const eventInstance = required(
        await createTestEventInstance(required(ao, "AO").id),
        "event instance",
      );
      const user = required(await createTestUser(), "user");
      cleanUpPlannedAttendanceOnFinish(eventInstance.id, user.id);
      const client = createTestClient();

      const first = await client.attendance.createPlanned({
        eventInstanceId: eventInstance.id,
        userId: user.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX],
      });

      const second = await client.attendance.createPlanned({
        eventInstanceId: eventInstance.id,
        userId: user.id,
        attendanceTypeIds: [],
      });

      expect(second.attendanceId).toBe(first.attendanceId);
      const links = await db
        .select()
        .from(schema.attendanceXAttendanceTypes)
        .where(
          eq(
            schema.attendanceXAttendanceTypes.attendanceId,
            first.attendanceId,
          ),
        );
      expect(links).toEqual([]);
    });

    // A double tap or a retry sends the same sign-up twice at once
    it("should let two concurrent identical sign-ups both succeed with one record", async () => {
      const { ao } = await createTestAO();
      const aoId = required(ao, "AO").id;
      const user = required(await createTestUser(), "user");
      await signInAs(user);

      const client = createTestClient();
      const typeIds = [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q];

      // Several event instances, so the race is hit even if one pair of
      // calls happens not to overlap
      for (let i = 0; i < 5; i++) {
        const eventInstance = required(
          await createTestEventInstance(aoId),
          "event instance",
        );
        cleanUpPlannedAttendanceOnFinish(eventInstance.id, user.id);

        const signUp = () =>
          client.attendance.createPlanned({
            eventInstanceId: eventInstance.id,
            userId: user.id,
            attendanceTypeIds: typeIds,
          });
        const results = await Promise.allSettled([signUp(), signUp()]);

        const rows = await db
          .select({ id: schema.attendance.id })
          .from(schema.attendance)
          .where(
            and(
              eq(schema.attendance.eventInstanceId, eventInstance.id),
              eq(schema.attendance.userId, user.id),
              eq(schema.attendance.isPlanned, true),
            ),
          );

        expect(rejectionMessages(results)).toEqual([]);
        expect(rows).toHaveLength(1);
        for (const result of results) {
          if (result.status === "fulfilled") {
            expect(result.value.attendanceId).toBe(rows[0]!.id);
          }
        }
        expect(await getTypeIds(rows[0]!.id)).toEqual(
          [...typeIds].sort((a, b) => a - b),
        );
      }
    });

    it("should let two concurrent sign-ups relink an existing record without a conflict", async () => {
      const { ao } = await createTestAO();
      const aoId = required(ao, "AO").id;
      const user = required(await createTestUser(), "user");
      await signInAs(user);

      const client = createTestClient();
      const paxOnly = [ATTENDANCE_TYPE_IDS!.PAX];
      const paxAndQ = [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q].sort(
        (a, b) => a - b,
      );

      for (let i = 0; i < 5; i++) {
        const eventInstance = required(
          await createTestEventInstance(aoId),
          "event instance",
        );
        cleanUpPlannedAttendanceOnFinish(eventInstance.id, user.id);
        const existing = await createPlannedAttendanceWithTypes(
          eventInstance.id,
          user.id,
          paxOnly,
        );

        const results = await Promise.allSettled(
          [paxAndQ, paxAndQ].map((attendanceTypeIds) =>
            client.attendance.createPlanned({
              eventInstanceId: eventInstance.id,
              userId: user.id,
              attendanceTypeIds,
            }),
          ),
        );

        expect(rejectionMessages(results)).toEqual([]);
        expect(await getTypeIds(existing.id)).toEqual(paxAndQ);
      }
    });

    describe("retry", () => {
      // A Postgres error as the driver surfaces it: the PostgresError, with
      // its SQLSTATE, wrapped in the query error's cause
      const pgError = (code: string) =>
        new Error("Failed query", {
          cause: Object.assign(new Error("database error"), { code }),
        });

      // ctx.db is a lazy proxy over the real client; spy on that client
      const spyOnTransaction = () => {
        void appDb.transaction;
        return vi.spyOn(globalThis.db!, "transaction");
      };

      type Transaction = AppDb["transaction"];
      type Tx = Parameters<Parameters<Transaction>[0]>[0];

      // Makes the next createPlanned transaction run for real, but calls
      // `aroundLock` around the query that locks the attendance record:
      // `before` runs just ahead of it, `after` once it has returned
      const hookAroundRecordLock = (aroundLock: {
        before?: () => Promise<void>;
        after?: () => Promise<void>;
      }) => {
        void appDb.transaction;
        const client = globalThis.db!;
        const realTransaction = client.transaction.bind(client);
        const transaction = vi.spyOn(client, "transaction");
        transaction.mockImplementationOnce((callback, config) =>
          realTransaction((tx) => {
            let selects = 0;
            const hookedTx = new Proxy(tx, {
              get(target, property) {
                const value: unknown = Reflect.get(target, property, target);
                if (property !== "select" || typeof value !== "function") {
                  return typeof value === "function"
                    ? (value as (...args: unknown[]) => unknown).bind(target)
                    : value;
                }
                // The record lock is the transaction's only select
                return (...args: Parameters<Tx["select"]>) => {
                  selects += 1;
                  if (selects > 1) {
                    throw new Error(
                      "hookAroundRecordLock expects the record lock to be the transaction's only select",
                    );
                  }
                  const builder = target.select(...args);
                  return new Proxy(builder, {
                    get(builderTarget, builderProperty) {
                      if (builderProperty !== "from") {
                        const builderValue: unknown = Reflect.get(
                          builderTarget,
                          builderProperty,
                        );
                        return builderValue;
                      }
                      return (...fromArgs: Parameters<typeof builder.from>) => {
                        const query = builderTarget.from(...fromArgs);
                        const run = query.then.bind(query);
                        Object.assign(query, {
                          then: async (
                            onFulfilled?: (value: unknown) => unknown,
                            onRejected?: (reason: unknown) => unknown,
                          ) => {
                            try {
                              await aroundLock.before?.();
                              const rows = await run();
                              await aroundLock.after?.();
                              return onFulfilled ? onFulfilled(rows) : rows;
                            } catch (error) {
                              if (onRejected) return onRejected(error);
                              throw error;
                            }
                          },
                        });
                        return query;
                      };
                    },
                  });
                };
              },
            });
            return callback(hookedTx);
          }, config),
        );
        return transaction;
      };

      const setUp = async () => {
        const { ao } = await createTestAO();
        const eventInstance = required(
          await createTestEventInstance(required(ao, "AO").id),
          "event instance",
        );
        const user = required(await createTestUser(), "user");
        await signInAs(user);
        cleanUpPlannedAttendanceOnFinish(eventInstance.id, user.id);
        const input = {
          eventInstanceId: eventInstance.id,
          userId: user.id,
          attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
        };
        const plannedRows = () =>
          db
            .select({ id: schema.attendance.id })
            .from(schema.attendance)
            .where(
              and(
                eq(schema.attendance.eventInstanceId, input.eventInstanceId),
                eq(schema.attendance.userId, input.userId),
                eq(schema.attendance.isPlanned, true),
              ),
            );
        return { input, plannedRows };
      };

      it("should retry once after a deadlock", async () => {
        const { input, plannedRows } = await setUp();
        const transaction = spyOnTransaction().mockRejectedValueOnce(
          pgError("40P01"),
        );
        try {
          const result =
            await createTestClient().attendance.createPlanned(input);
          const rows = await plannedRows();
          expect(transaction).toHaveBeenCalledTimes(2);
          expect(rows).toEqual([{ id: result.attendanceId }]);
          expect(await getTypeIds(result.attendanceId)).toEqual(
            [...input.attendanceTypeIds].sort((a, b) => a - b),
          );
          expect(logWarn).toHaveBeenCalledWith(
            "api.attendance.create_planned_retry",
            {
              eventInstanceId: input.eventInstanceId,
              userId: input.userId,
              attempt: 1,
              code: "40P01",
            },
          );
        } finally {
          transaction.mockRestore();
        }
      });

      it("should fail with a server error after a second deadlock and not retry other errors", async () => {
        const { input, plannedRows } = await setUp();
        const transaction = spyOnTransaction()
          .mockRejectedValueOnce(pgError("40P01"))
          .mockRejectedValueOnce(pgError("40P01"));
        try {
          await expect(
            createTestClient().attendance.createPlanned(input),
          ).rejects.toMatchObject({
            code: "INTERNAL_SERVER_ERROR",
          });
          expect(transaction).toHaveBeenCalledTimes(2);
          expect(logError).toHaveBeenCalledWith(
            "api.attendance.create_planned_failed",
            {
              eventInstanceId: input.eventInstanceId,
              userId: input.userId,
              attempt: 2,
              code: "40P01",
              constraint: undefined,
              errorName: "Error",
            },
          );

          transaction.mockClear();
          transaction.mockRejectedValueOnce(pgError("XX000"));
          await expect(
            createTestClient().attendance.createPlanned(input),
          ).rejects.toMatchObject({
            code: "INTERNAL_SERVER_ERROR",
          });
          expect(transaction).toHaveBeenCalledTimes(1);
          expect(logError).toHaveBeenLastCalledWith(
            "api.attendance.create_planned_failed",
            expect.objectContaining({ attempt: 1, code: "XX000" }),
          );
          expect(await plannedRows()).toEqual([]);
        } finally {
          transaction.mockRestore();
        }
      });

      it("should log a rejection that isn't a database error by its type alone", async () => {
        const { input } = await setUp();
        const transaction =
          spyOnTransaction().mockRejectedValueOnce("connection reset");
        try {
          await expect(
            createTestClient().attendance.createPlanned(input),
          ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
          expect(logError).toHaveBeenLastCalledWith(
            "api.attendance.create_planned_failed",
            {
              eventInstanceId: input.eventInstanceId,
              userId: input.userId,
              attempt: 1,
              code: undefined,
              constraint: undefined,
              errorName: "string",
            },
          );
        } finally {
          transaction.mockRestore();
        }
      });

      it("should keep the query's bind values out of the failure log and the error", async () => {
        const { input } = await setUp();
        const marker = "secret-marker@example.com";
        // Drizzle's query error message lists the bind values
        const queryError = new Error(
          `Failed query: insert into "attendance" values ($1) params: ${marker}`,
          {
            cause: Object.assign(new Error(`database error near ${marker}`), {
              code: "XX000",
            }),
          },
        );
        const transaction =
          spyOnTransaction().mockRejectedValueOnce(queryError);
        vi.mocked(logError).mockClear();
        try {
          const error: unknown = await createTestClient()
            .attendance.createPlanned(input)
            .then(
              () => undefined,
              (e: unknown) => e,
            );
          expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
          // No cause: the handler would report the raw error's message
          expect((error as Error).cause).toBeUndefined();
          const calls = vi
            .mocked(logError)
            .mock.calls.filter(
              ([event]) => event === "api.attendance.create_planned_failed",
            );
          expect(calls).toHaveLength(1);
          // Serialize errors with their message, stack and cause chain
          const serialize = (value: unknown): string =>
            JSON.stringify(value, (_key, v: unknown) =>
              v instanceof Error
                ? { message: v.message, stack: v.stack, cause: v.cause }
                : v,
            );
          expect(serialize(calls)).not.toContain(marker);
          expect(serialize(error)).not.toContain(marker);
        } finally {
          transaction.mockRestore();
        }
      });

      it("should pass an API error from the transaction through unchanged", async () => {
        const { input } = await setUp();
        const apiError = new ORPCError("CONFLICT", { message: "Taken" });
        const transaction = spyOnTransaction().mockRejectedValueOnce(apiError);
        try {
          await expect(
            createTestClient().attendance.createPlanned(input),
          ).rejects.toBe(apiError);
          expect(transaction).toHaveBeenCalledTimes(1);
        } finally {
          transaction.mockRestore();
        }
      });

      it("should refuse a type that doesn't exist and leave the record's types as they were", async () => {
        const { input } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          input.eventInstanceId,
          input.userId,
          [ATTENDANCE_TYPE_IDS!.PAX],
        );
        const [{ maxTypeId } = { maxTypeId: 0 }] = await db
          .select({ maxTypeId: sql<number>`max(${schema.attendanceTypes.id})` })
          .from(schema.attendanceTypes);
        const transaction = spyOnTransaction();
        try {
          const error: unknown = await createTestClient()
            .attendance.createPlanned({
              ...input,
              attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.Q, maxTypeId + 1],
            })
            .catch((rejection: unknown) => rejection);
          expect(error).toMatchObject({
            code: "CONFLICT",
            message:
              "The user, event instance or an attendance type does not exist",
          });
          // No cause: a client's bad id is not reported as a server fault
          expect((error as Error).cause).toBeUndefined();
          expect(logWarn).toHaveBeenCalledWith(
            "api.attendance.create_planned_missing_reference",
            {
              eventInstanceId: input.eventInstanceId,
              userId: input.userId,
              constraint:
                "attendance_x_attendance_types_attendance_type_id_fkey",
            },
          );
          expect(transaction).toHaveBeenCalledTimes(1);
          // The delete of the old links rolled back with the failed insert
          expect(await getTypeIds(existing.id)).toEqual([
            ATTENDANCE_TYPE_IDS!.PAX,
          ]);
        } finally {
          transaction.mockRestore();
        }
      });

      it("should start over when the record is deleted before it is locked", async () => {
        const { input, plannedRows } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          input.eventInstanceId,
          input.userId,
          [ATTENDANCE_TYPE_IDS!.PAX],
        );
        // The first attempt's insert skips the existing record, then a
        // concurrent removePlanned deletes it before the lock, so the
        // attempt finds no record and writes nothing
        const transaction = hookAroundRecordLock({
          before: async () => {
            await db
              .delete(schema.attendance)
              .where(eq(schema.attendance.id, existing.id));
          },
        });
        try {
          const result =
            await createTestClient().attendance.createPlanned(input);
          const rows = await plannedRows();
          expect(transaction).toHaveBeenCalledTimes(2);
          expect(rows).toEqual([{ id: result.attendanceId }]);
          expect(result.attendanceId).not.toBe(existing.id);
          expect(await getTypeIds(result.attendanceId)).toEqual(
            [...input.attendanceTypeIds].sort((a, b) => a - b),
          );
        } finally {
          transaction.mockRestore();
        }
      });

      it("should back off and retry rather than deadlock another writer of the record's types", async () => {
        const { input, plannedRows } = await setUp();
        const existing = await createPlannedAttendanceWithTypes(
          input.eventInstanceId,
          input.userId,
          [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
        );
        const marker = `other-writer-${uniqueId()}`;
        let otherWriter: Promise<unknown> | undefined;

        // Once the sign-up holds the record lock, another writer deletes the
        // record's links in one statement: it locks the PAX link, pauses on
        // the Q link, and then its trigger waits for the record lock. Only
        // when it is waiting does the sign-up go on to delete the same links,
        // so each waits on the other.
        const transaction = hookAroundRecordLock({
          after: async () => {
            // A drizzle query runs each time it is awaited, so start it once
            otherWriter = Promise.resolve(
              db.execute(
                sql.raw(`/* ${marker} */
                  DELETE FROM attendance_x_attendance_types
                  WHERE attendance_id = ${existing.id}
                    AND (attendance_type_id = ${ATTENDANCE_TYPE_IDS!.PAX}
                      OR (SELECT true FROM pg_sleep(0.1)))`),
              ),
            );
            otherWriter.catch(() => undefined);
            const deadline = Date.now() + 5000;
            for (;;) {
              const waiting = await db.execute(
                sql`SELECT 1 FROM pg_stat_activity
                    WHERE wait_event_type = 'Lock'
                      AND query LIKE ${`%${marker}%`}
                      AND query NOT LIKE '%pg_stat_activity%'`,
              );
              if (waiting.length > 0) return;
              if (Date.now() > deadline) {
                throw new Error("The other writer never waited for the lock");
              }
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
          },
        });
        try {
          const result =
            await createTestClient().attendance.createPlanned(input);
          await expect(otherWriter).resolves.toBeDefined();
          expect(transaction).toHaveBeenCalledTimes(2);
          expect(await plannedRows()).toEqual([{ id: existing.id }]);
          expect(result.attendanceId).toBe(existing.id);
          expect(await getTypeIds(existing.id)).toEqual(
            [...input.attendanceTypeIds].sort((a, b) => a - b),
          );
          expect(logWarn).toHaveBeenCalledWith(
            "api.attendance.create_planned_retry",
            expect.objectContaining({ attempt: 1, code: "55P03" }),
          );
        } finally {
          transaction.mockRestore();
          await otherWriter?.catch(() => undefined);
        }
      });

      it("should fail with a server error when the record keeps disappearing", async () => {
        const { input, plannedRows } = await setUp();
        const transaction = spyOnTransaction()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null);
        try {
          await expect(
            createTestClient().attendance.createPlanned(input),
          ).rejects.toMatchObject({
            code: "INTERNAL_SERVER_ERROR",
            message:
              "The attendance record was deleted while it was being saved",
          });
          expect(transaction).toHaveBeenCalledTimes(2);
          expect(logError).toHaveBeenCalledWith(
            "api.attendance.create_planned_record_vanished",
            {
              eventInstanceId: input.eventInstanceId,
              userId: input.userId,
              attempt: 2,
            },
          );
          expect(await plannedRows()).toEqual([]);
        } finally {
          transaction.mockRestore();
        }
      });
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

      // Should have both PAX (1) and Q (2) types
      const typeIds = attendanceTypes.map((at) => at.attendanceTypeId);
      expect(typeIds).toContain(ATTENDANCE_TYPE_IDS!.PAX); // PAX
      expect(typeIds).toContain(ATTENDANCE_TYPE_IDS!.Q); // Q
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
      expect(await getTypeIds(existing.id)).toEqual([
        ATTENDANCE_TYPE_IDS!.PAX,
        ATTENDANCE_TYPE_IDS!.Q,
      ]);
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

    it("should let one of two existing Qs change their other types", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const qA = await createTestUser();
      const qB = await createTestUser();
      const attendanceA = await createPlannedAttendanceWithTypes(
        eventInstance!.id,
        qA!.id,
        [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q],
      );
      await createPlannedAttendanceWithTypes(eventInstance!.id, qB!.id, [
        ATTENDANCE_TYPE_IDS!.Q,
      ]);
      await signInAs(qA!);

      const client = createTestClient();
      await client.attendance.updateAttendanceTypes({
        attendanceId: attendanceA.id,
        attendanceTypeIds: [ATTENDANCE_TYPE_IDS!.Q],
      });

      expect(await getTypeIds(attendanceA.id)).toEqual([
        ATTENDANCE_TYPE_IDS!.Q,
      ]);
    });

    it("should reject a third user adding Q when the event has two Qs", async () => {
      const { ao } = await createTestAO();
      const eventInstance = await createTestEventInstance(ao!.id);
      const qA = await createTestUser();
      const qB = await createTestUser();
      const member = await createTestUser();
      await createPlannedAttendanceWithTypes(eventInstance!.id, qA!.id, [
        ATTENDANCE_TYPE_IDS!.PAX,
        ATTENDANCE_TYPE_IDS!.Q,
      ]);
      await createPlannedAttendanceWithTypes(eventInstance!.id, qB!.id, [
        ATTENDANCE_TYPE_IDS!.Q,
      ]);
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

      expect(await getTypeIds(memberAttendance.id)).toEqual([
        ATTENDANCE_TYPE_IDS!.PAX,
      ]);
      const qUserIds = await getPlannedQUserIds(eventInstance!.id);
      expect(qUserIds.sort((a, b) => a - b)).toEqual(
        [qA!.id, qB!.id].sort((a, b) => a - b),
      );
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

      expect(await getTypeIds(memberAttendance.id)).toEqual(
        [ATTENDANCE_TYPE_IDS!.PAX, ATTENDANCE_TYPE_IDS!.Q].sort(
          (a, b) => a - b,
        ),
      );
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

      // Create actual attendance for both users
      await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: user1.id,
          isPlanned: false,
        })
        .returning();

      await db
        .insert(schema.attendance)
        .values({
          eventInstanceId: eventInstance.id,
          userId: user2.id,
          isPlanned: false,
        })
        .returning();

      // Don't add to cleanup since we're deleting them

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

    it("should not add a Q link when taking Q on a record that is already type q", async () => {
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
      expect(await getTypeIds(existing.id)).toEqual([]);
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
});
