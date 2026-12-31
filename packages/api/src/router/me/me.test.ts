/**
 * Tests for Me Router endpoints
 *
 * These are integration tests that require:
 * - TEST_DATABASE_URL environment variable to be set
 * - Test database to be seeded with test data
 *
 * Run with: pnpm test --filter @acme/api
 */

import { vi } from "vitest";

// Use vi.hoisted to ensure mockLimit is available when vi.mock runs (mocks are hoisted)
const mockLimit = vi.hoisted(() => vi.fn());
const logError = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

vi.mock("../../logger", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logError,
}));

import type { Session } from "@acme/auth";
import { and, eq, schema, sql } from "@acme/db";
import { db } from "@acme/db/client";
import { ORG_TREE_MAX_DEPTH } from "@acme/shared/app/org-hierarchy";
import { Client, Header } from "@acme/shared/common/enums";
import { createRouterClient } from "@orpc/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { mockAuthWithSession } from "../../__tests__/test-utils";
import { router } from "../../index";
import { MAX_USERS_RESULTS } from "./index";

/** Build a minimal Session object for test mocking. */
const makeTestSession = (
  id: number,
  email: string,
  name = "TestPax",
): Session => ({
  id,
  email,
  user: { id: String(id), email, name, roles: [] },
  roles: [],
  expires: new Date(Date.now() + 86400000).toISOString(),
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Create a test client that simulates a direct API caller.
 * Auth is provided via the mocked auth() function.
 */
const createDirectClient = () => {
  const headers: Record<string, string> = {
    [Header.Client]: Client.ORPC,
  };
  return createRouterClient(router, {
    context: () =>
      Promise.resolve({
        reqHeaders: new Headers(headers),
      }),
  });
};

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Waits for a checkpoint inside a paused request, failing fast if the request
// settles first so an early error can't leave the test waiting for a timeout.
function untilCheckpoint<T>(
  checkpoint: Promise<T>,
  request: Promise<unknown>,
  label: string,
) {
  return Promise.race([
    checkpoint,
    request.then(() => {
      throw new Error(`${label} save finished before its checkpoint`);
    }),
  ]);
}

const uniqueEmail = () =>
  `me-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

// ---------------------------------------------------------------------------
// Test-scoped state — cleaned up in afterAll
// ---------------------------------------------------------------------------
const createdUserIds: number[] = [];
const createdOrgIds: number[] = [];
const createdRoleIds: number[] = [];
let testUserId: number;
let testUserEmail: string;
let regionOrgId: number;
let regionOrgName: string;
let positionId: number;
let roleId: number;

describe("Me Router", () => {
  beforeAll(async () => {
    // --- ensure a region org exists ---
    const [existingRegion] = await db
      .select({ id: schema.orgs.id, name: schema.orgs.name })
      .from(schema.orgs)
      .where(eq(schema.orgs.orgType, "region"))
      .limit(1);

    if (existingRegion) {
      regionOrgId = existingRegion.id;
      regionOrgName = existingRegion.name;
    } else {
      const [created] = await db
        .insert(schema.orgs)
        .values({ name: "Test Region", orgType: "region", isActive: true })
        .returning({ id: schema.orgs.id, name: schema.orgs.name });
      regionOrgId = created!.id;
      regionOrgName = created!.name;
      createdOrgIds.push(regionOrgId);
    }

    // --- create a test user ---
    testUserEmail = uniqueEmail();
    const [user] = await db
      .insert(schema.users)
      .values({
        email: testUserEmail,
        f3Name: "TestPax",
        firstName: "Test",
        lastName: "Pax",
        homeRegionId: regionOrgId,
      })
      .returning({ id: schema.users.id });
    testUserId = user!.id;
    createdUserIds.push(testUserId);

    // --- ensure we have a position & role to assign ---
    const [existingPos] = await db
      .select({ id: schema.positions.id })
      .from(schema.positions)
      .where(eq(schema.positions.isActive, true))
      .limit(1);

    if (existingPos) {
      positionId = existingPos.id;
    } else {
      const [created] = await db
        .insert(schema.positions)
        .values({ name: "Site Q", isActive: true })
        .returning({ id: schema.positions.id });
      positionId = created!.id;
    }

    const [existingRole] = await db
      .select({ id: schema.roles.id })
      .from(schema.roles)
      .limit(1);

    if (existingRole) {
      roleId = existingRole.id;
    } else {
      const [created] = await db
        .insert(schema.roles)
        .values({ name: "user" })
        .returning({ id: schema.roles.id });
      roleId = created!.id;
      createdRoleIds.push(roleId);
    }

    // --- give the test user a position and a role ---
    await db.insert(schema.positionsXOrgsXUsers).values({
      positionId,
      orgId: regionOrgId,
      userId: testUserId,
    });
    await db.insert(schema.rolesXUsersXOrg).values({
      roleId,
      orgId: regionOrgId,
      userId: testUserId,
    });
  });

  afterAll(async () => {
    // Clean up in FK-safe order
    for (const uid of createdUserIds) {
      await db
        .delete(schema.positionsXOrgsXUsers)
        .where(eq(schema.positionsXOrgsXUsers.userId, uid));
      await db
        .delete(schema.rolesXUsersXOrg)
        .where(eq(schema.rolesXUsersXOrg.userId, uid));
      await db.delete(schema.users).where(eq(schema.users.id, uid));
    }
    for (const oid of createdOrgIds) {
      await db.delete(schema.orgs).where(eq(schema.orgs.id, oid));
    }
    for (const rid of createdRoleIds) {
      await db.delete(schema.roles).where(eq(schema.roles.id, rid));
    }
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mockLimit.mockResolvedValue({
      success: true,
      limit: 200,
      remaining: 199,
      reset: Date.now() + 60000,
    });
    // Restore auth mock to the test user after clearAllMocks
    await mockAuthWithSession(makeTestSession(testUserId, testUserEmail));
  });

  // -----------------------------------------------------------------------
  // profile (GET)
  // -----------------------------------------------------------------------
  describe("profile", () => {
    it("should return the user's full profile with roles and positions", async () => {
      const client = createDirectClient();
      const result = await client.me.profile();

      expect(result.user).toBeDefined();
      expect(result.user.id).toBe(testUserId);
      expect(result.user.f3Name).toBe("TestPax");
      expect(result.user.email).toBe(testUserEmail);
      expect(Array.isArray(result.user.roles)).toBe(true);
      expect(Array.isArray(result.user.positions)).toBe(true);
      expect(result.user.roles.length).toBeGreaterThanOrEqual(1);
      expect(result.user.positions.length).toBeGreaterThanOrEqual(1);
    });

    it("returns created and updated as Postgres prints them", async () => {
      await db
        .update(schema.users)
        .set({ created: sql`'2026-01-02 03:04:05.678901'::timestamp` })
        .where(eq(schema.users.id, testUserId));
      const client = createDirectClient();
      const result = await client.me.profile();

      expect(result.user.created).toBe("2026-01-02 03:04:05.678901");
      // A trigger sets `updated` on every write; only its format is fixed.
      expect(result.user.updated).toMatch(
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/,
      );
    });

    it("should throw NOT_FOUND for a non-existent user ID", async () => {
      await mockAuthWithSession(
        makeTestSession(999999, "ghost@example.com", "Ghost"),
      );
      const client = createDirectClient();
      await expect(client.me.profile()).rejects.toThrow();
    });
  });

  // -----------------------------------------------------------------------
  // updateProfile (PATCH)
  // -----------------------------------------------------------------------
  describe("home region eligibility", () => {
    const orgIds: number[] = [];
    let activeRegionId: number;
    let inactiveRegionId: number;
    let regionUnderInactiveId: number;
    let aoId: number;

    const createOrg = async (
      orgType: "area" | "region" | "ao",
      isActive: boolean,
      parentId: number | null = null,
    ) => {
      const [org] = await db
        .insert(schema.orgs)
        .values({
          name: `Me home region ${orgType} ${uniqueEmail()}`,
          orgType,
          isActive,
          parentId,
        })
        .returning({ id: schema.orgs.id });
      orgIds.unshift(org!.id);
      return org!.id;
    };

    const storedProfile = async () => {
      const [row] = await db
        .select({
          f3Name: schema.users.f3Name,
          homeRegionId: schema.users.homeRegionId,
        })
        .from(schema.users)
        .where(eq(schema.users.id, testUserId));
      return row;
    };

    beforeAll(async () => {
      activeRegionId = await createOrg("region", true);
      inactiveRegionId = await createOrg("region", false);
      regionUnderInactiveId = await createOrg(
        "region",
        true,
        await createOrg("area", false),
      );
      aoId = await createOrg("ao", true, activeRegionId);
    });

    afterEach(async () => {
      await db
        .update(schema.users)
        .set({ f3Name: "TestPax", homeRegionId: regionOrgId })
        .where(eq(schema.users.id, testUserId));
    });

    afterAll(async () => {
      for (const id of orgIds) {
        await db.delete(schema.orgs).where(eq(schema.orgs.id, id));
      }
    });

    it("distinguishes a region's own activity from home region eligibility", async () => {
      const nested = await createOrg(
        "region",
        true,
        await createOrg("area", true),
      );
      const inactiveChild = await createOrg("region", false, activeRegionId);
      const hidden = await createOrg(
        "region",
        true,
        await createOrg(
          "area",
          true,
          await createOrg("area", false, activeRegionId),
        ),
      );
      const { orgs } = await createDirectClient().me.regions();
      const region = (id: number) => orgs.find((org) => org.id === id);
      expect(region(activeRegionId)).toMatchObject({
        isHomeRegionEligible: true,
      });
      expect(region(nested)).toMatchObject({ isHomeRegionEligible: true });
      expect(region(inactiveRegionId)).toMatchObject({
        isActive: false,
        isHomeRegionEligible: false,
      });
      expect(region(regionUnderInactiveId)).toMatchObject({
        isActive: true,
        isHomeRegionEligible: false,
      });
      expect(region(inactiveChild)).toMatchObject({
        isActive: false,
        isHomeRegionEligible: false,
      });
      expect(region(hidden)).toMatchObject({
        isActive: true,
        isHomeRegionEligible: false,
      });
      expect(region(aoId)).toBeUndefined();
    });

    it("offers a complete chain at the depth limit but not beyond it", async () => {
      let parent = await createOrg("area", true);
      for (let depth = 1; depth < ORG_TREE_MAX_DEPTH; depth++) {
        parent = await createOrg("area", true, parent);
      }
      const boundary = await createOrg("region", true, parent);
      const beyond = await createOrg("region", true, boundary);
      const { orgs } = await createDirectClient().me.regions();
      expect(
        orgs.find((org) => org.id === boundary)?.isHomeRegionEligible,
      ).toBe(true);
      expect(orgs.find((org) => org.id === beyond)?.isHomeRegionEligible).toBe(
        false,
      );
      await createDirectClient().me.updateProfile({ homeRegionId: boundary });
      expect((await storedProfile())?.homeRegionId).toBe(boundary);
      await expect(
        createDirectClient().me.updateProfile({ homeRegionId: beyond }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect((await storedProfile())?.homeRegionId).toBe(boundary);
    });

    it("moves the member to an active region", async () => {
      const result = await createDirectClient().me.updateProfile({
        homeRegionId: activeRegionId,
      });
      expect(result.user.homeRegionId).toBe(activeRegionId);
      expect(await storedProfile()).toEqual({
        f3Name: "TestPax",
        homeRegionId: activeRegionId,
      });
    });

    it("refuses a region that doesn't exist and saves nothing", async () => {
      await expect(
        createDirectClient().me.updateProfile({
          f3Name: "Not Saved",
          homeRegionId: 2_147_483_000,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await storedProfile()).toEqual({
        f3Name: "TestPax",
        homeRegionId: regionOrgId,
      });
    });

    it.each([
      ["an AO", () => aoId],
      ["an inactive region", () => inactiveRegionId],
      ["a region under an inactive org", () => regionUnderInactiveId],
    ])("refuses %s and saves nothing", async (_label, destination) => {
      await expect(
        createDirectClient().me.updateProfile({
          f3Name: "Not Saved",
          homeRegionId: destination(),
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await storedProfile()).toEqual({
        f3Name: "TestPax",
        homeRegionId: regionOrgId,
      });
    });

    it.each(["40P01", "55P03"])(
      "maps database concurrency error %s to a retryable conflict and saves nothing",
      async (code) => {
        for (const stage of ["execute", "update"] as const) {
          if (!globalThis.db)
            throw new Error("Database fixture was not initialized");
          const transaction = db.transaction.bind(db);
          const spy = vi
            .spyOn(globalThis.db, "transaction")
            .mockImplementationOnce((callback, config) =>
              transaction(async (tx) => {
                const failing = vi
                  .spyOn(tx, stage)
                  .mockImplementationOnce(() => {
                    throw new Error("Synthetic driver wrapper", {
                      cause: Object.assign(
                        new Error("Synthetic concurrency fault"),
                        { code },
                      ),
                    });
                  });
                try {
                  return await callback(tx);
                } finally {
                  failing.mockRestore();
                }
              }, config),
            );
          try {
            await expect(
              createDirectClient().me.updateProfile({
                f3Name: "Not Saved",
                homeRegionId: activeRegionId,
              }),
            ).rejects.toMatchObject({ code: "CONFLICT" });
          } finally {
            spy.mockRestore();
          }
          expect(await storedProfile()).toEqual({
            f3Name: "TestPax",
            homeRegionId: regionOrgId,
          });
        }
      },
    );

    it("wraps an unexpected database failure as INTERNAL_SERVER_ERROR", async () => {
      if (!globalThis.db)
        throw new Error("Database fixture was not initialized");
      logError.mockClear();
      const spy = vi.spyOn(globalThis.db, "transaction").mockRejectedValueOnce(
        new Error("Failed query: params: 555-0100", {
          cause: Object.assign(new Error("Synthetic pool failure"), {
            code: "08006",
          }),
        }),
      );
      try {
        await expect(
          createDirectClient().me.updateProfile({ f3Name: "Not Saved" }),
        ).rejects.toMatchObject({
          code: "INTERNAL_SERVER_ERROR",
          message: "Unable to save profile",
        });
      } finally {
        spy.mockRestore();
      }
      expect(logError).toHaveBeenCalledWith("api.me.update_profile_tx_failed", {
        userId: testUserId,
        code: "08006",
      });
      expect(JSON.stringify(logError.mock.calls)).not.toContain("555-0100");
      expect(await storedProfile()).toEqual({
        f3Name: "TestPax",
        homeRegionId: regionOrgId,
      });
    });

    it("saves the rest of the profile for a member whose region is now inactive", async () => {
      await db
        .update(schema.users)
        .set({ homeRegionId: inactiveRegionId })
        .where(eq(schema.users.id, testUserId));

      await createDirectClient().me.updateProfile({
        f3Name: "Still Editable",
        homeRegionId: inactiveRegionId,
      });

      expect(await storedProfile()).toEqual({
        f3Name: "Still Editable",
        homeRegionId: inactiveRegionId,
      });
    });

    it("keeps an overlapping move off an unchanged inactive region", async () => {
      await db
        .update(schema.users)
        .set({ homeRegionId: inactiveRegionId })
        .where(eq(schema.users.id, testUserId));
      if (!globalThis.db)
        throw new Error("Database fixture was not initialized");
      const firstRead = deferred<void>();
      const release = deferred<void>();
      const secondPid = deferred<number>();
      const transaction = db.transaction.bind(db);
      const spy = vi
        .spyOn(globalThis.db, "transaction")
        // Pause the first save after its member read, before its UPDATE runs.
        .mockImplementationOnce((callback, config) =>
          transaction((tx) => {
            const update = tx.update.bind(tx);
            vi.spyOn(tx, "update").mockImplementationOnce(((
              table: Parameters<typeof update>[0],
            ) => {
              const builder = update(table);
              return {
                set: (values: Parameters<typeof builder.set>[0]) => ({
                  where: (
                    condition: Parameters<
                      ReturnType<typeof builder.set>["where"]
                    >[0],
                  ) => {
                    firstRead.resolve();
                    return release.promise.then(() =>
                      builder.set(values).where(condition),
                    );
                  },
                }),
              };
            }) as unknown as typeof tx.update);
            return callback(tx);
          }, config),
        )
        .mockImplementationOnce((callback, config) =>
          transaction(async (tx) => {
            const [row] = await tx.execute<{ pid: number }>(
              sql`SELECT pg_backend_pid() AS pid`,
            );
            if (!row) throw new Error("Missing second save's backend");
            secondPid.resolve(row.pid);
            return callback(tx);
          }, config),
        );
      const first = createDirectClient().me.updateProfile({
        f3Name: "Kept",
        homeRegionId: inactiveRegionId,
      });
      let second: Promise<unknown> | undefined;
      try {
        await untilCheckpoint(firstRead.promise, first, "First");
        second = createDirectClient().me.updateProfile({
          homeRegionId: activeRegionId,
        });
        const pid = await untilCheckpoint(secondPid.promise, second, "Second");
        await vi.waitFor(async () => {
          const [row] = await db.execute<{ blocked: boolean }>(
            sql`SELECT cardinality(pg_blocking_pids(${pid})) > 0 AS blocked`,
          );
          expect(row?.blocked).toBe(true);
        });
        release.resolve();
        await first;
        await second;
        expect(await storedProfile()).toEqual({
          f3Name: "Kept",
          homeRegionId: activeRegionId,
        });
      } finally {
        release.resolve();
        await Promise.allSettled([first, ...(second ? [second] : [])]);
        spy.mockRestore();
      }
    });
  });

  describe("updateProfile", () => {
    it("should update basic string fields", async () => {
      const client = createDirectClient();
      const result = await client.me.updateProfile({
        f3Name: "UpdatedPax",
        firstName: "Updated",
        lastName: "Name",
      });

      expect(result.user.f3Name).toBe("UpdatedPax");
      expect(result.user.firstName).toBe("Updated");
      expect(result.user.lastName).toBe("Name");

      // Restore original values
      await client.me.updateProfile({
        f3Name: "TestPax",
        firstName: "Test",
        lastName: "Pax",
      });
    });

    it("should update phone", async () => {
      const client = createDirectClient();
      const result = await client.me.updateProfile({ phone: "555-1234" });
      expect(result.user.phone).toBe("555-1234");

      // Clean up
      await client.me.updateProfile({ phone: null });
    });

    it("should update homeRegionId", async () => {
      const client = createDirectClient();
      const result = await client.me.updateProfile({
        homeRegionId: regionOrgId,
      });
      expect(result.user.homeRegionId).toBe(regionOrgId);
    });

    it("should set homeRegionId to null", async () => {
      const client = createDirectClient();
      await client.me.updateProfile({ homeRegionId: null });
      const profile = await client.me.profile();
      expect(profile.user.homeRegionId).toBeNull();

      // Restore
      await client.me.updateProfile({ homeRegionId: regionOrgId });
    });

    it("should update emergency contact fields", async () => {
      const client = createDirectClient();
      const result = await client.me.updateProfile({
        emergencyContact: "Jane Doe",
        emergencyPhone: "555-9876",
        emergencyNotes: "No allergies",
      });

      expect(result.user.emergencyContact).toBe("Jane Doe");
      expect(result.user.emergencyPhone).toBe("555-9876");
      expect(result.user.emergencyNotes).toBe("No allergies");

      // Clean up
      await client.me.updateProfile({
        emergencyContact: null,
        emergencyPhone: null,
        emergencyNotes: null,
      });
    });

    it("should merge meta fields with existing meta", async () => {
      const client = createDirectClient();

      // Set initial meta
      await client.me.updateProfile({ meta: { f3_name_origin: "First post" } });
      // Merge additional meta
      const result = await client.me.updateProfile({
        meta: { my_f3_why: "Brotherhood" },
      });

      const meta = result.user.meta!;
      expect(meta.f3_name_origin).toBe("First post");
      expect(meta.my_f3_why).toBe("Brotherhood");
    });

    it("should update avatarUrl with a valid URL", async () => {
      const client = createDirectClient();
      const url = "https://storage.example.com/avatar.jpg";
      const result = await client.me.updateProfile({ avatarUrl: url });
      expect(result.user.avatarUrl).toBe(url);

      // Clean up
      await client.me.updateProfile({ avatarUrl: null });
    });

    it("should reject an invalid avatarUrl", async () => {
      const client = createDirectClient();
      await expect(
        client.me.updateProfile({ avatarUrl: "not-a-url" }),
      ).rejects.toThrow();
    });

    it("should reject unknown fields (strict schema)", async () => {
      const client = createDirectClient();
      await expect(
        client.me.updateProfile({
          // @ts-expect-error — testing runtime validation
          status: "inactive",
        }),
      ).rejects.toThrow();
    });

    it("should return the full profile after a no-op update", async () => {
      const client = createDirectClient();
      // Empty object — nothing to update, but should still return profile
      const result = await client.me.updateProfile({});
      expect(result.user.id).toBe(testUserId);
      expect(Array.isArray(result.user.roles)).toBe(true);
      expect(Array.isArray(result.user.positions)).toBe(true);
    });

    it("should throw NOT_FOUND when updating a non-existent user", async () => {
      await mockAuthWithSession(
        makeTestSession(999999, "ghost@example.com", "Ghost"),
      );
      const client = createDirectClient();
      await expect(
        client.me.updateProfile({ f3Name: "Ghost" }),
      ).rejects.toThrow();
    });
  });

  // -----------------------------------------------------------------------
  // regions (GET)
  // -----------------------------------------------------------------------
  describe("regions", () => {
    it("should return a list of region orgs", async () => {
      const client = createDirectClient();
      const result = await client.me.regions();

      expect(result).toHaveProperty("orgs");
      expect(Array.isArray(result.orgs)).toBe(true);
      expect(result.orgs.length).toBeGreaterThanOrEqual(1);

      const region = result.orgs.find((o) => o.id === regionOrgId);
      expect(region).toBeDefined();
      expect(region!.name).toBe(regionOrgName);
    });

    it("should include isActive flag on each region", async () => {
      const client = createDirectClient();
      const result = await client.me.regions();

      for (const org of result.orgs) {
        expect(typeof org.isActive).toBe("boolean");
      }
    });

    it("should return regions in alphabetical order", async () => {
      const client = createDirectClient();
      const result = await client.me.regions();

      const names = result.orgs.map((o) => o.name);
      const sorted = [...names].sort((a, b) => a.localeCompare(b));
      expect(names).toEqual(sorted);
    });
  });

  // -----------------------------------------------------------------------
  // deletePosition (DELETE)
  // -----------------------------------------------------------------------
  describe("deletePosition", () => {
    it("should remove a position assignment and return found:true", async () => {
      const client = createDirectClient();

      // First add a position to delete
      await db
        .insert(schema.positionsXOrgsXUsers)
        .values({
          positionId,
          orgId: regionOrgId,
          userId: testUserId,
        })
        .onConflictDoNothing();

      const result = await client.me.deletePosition({
        positionId,
        orgId: regionOrgId,
      });

      expect(result.success).toBe(true);
      expect(result.found).toBe(true);

      // Verify it's gone
      const [remaining] = await db
        .select()
        .from(schema.positionsXOrgsXUsers)
        .where(
          and(
            eq(schema.positionsXOrgsXUsers.userId, testUserId),
            eq(schema.positionsXOrgsXUsers.positionId, positionId),
            eq(schema.positionsXOrgsXUsers.orgId, regionOrgId),
          ),
        );
      expect(remaining).toBeUndefined();
    });

    it("should return found:false when assignment does not exist", async () => {
      const client = createDirectClient();
      const result = await client.me.deletePosition({
        positionId: 999999,
        orgId: regionOrgId,
      });

      expect(result.success).toBe(true);
      expect(result.found).toBe(false);
    });

    it("should reject invalid positionId", async () => {
      const client = createDirectClient();
      await expect(
        client.me.deletePosition({ positionId: 0, orgId: regionOrgId }),
      ).rejects.toThrow();
    });

    it("should reject invalid orgId", async () => {
      const client = createDirectClient();
      await expect(
        client.me.deletePosition({ positionId, orgId: -1 }),
      ).rejects.toThrow();
    });
  });

  // -----------------------------------------------------------------------
  // deleteRole (DELETE)
  // -----------------------------------------------------------------------
  describe("deleteRole", () => {
    it("should remove a role assignment and return found:true", async () => {
      const client = createDirectClient();

      // Ensure the role assignment exists
      await db
        .insert(schema.rolesXUsersXOrg)
        .values({
          roleId,
          orgId: regionOrgId,
          userId: testUserId,
        })
        .onConflictDoNothing();

      const result = await client.me.deleteRole({
        roleId,
        orgId: regionOrgId,
      });

      expect(result.success).toBe(true);
      expect(result.found).toBe(true);

      // Verify it's gone
      const [remaining] = await db
        .select()
        .from(schema.rolesXUsersXOrg)
        .where(
          and(
            eq(schema.rolesXUsersXOrg.userId, testUserId),
            eq(schema.rolesXUsersXOrg.roleId, roleId),
            eq(schema.rolesXUsersXOrg.orgId, regionOrgId),
          ),
        );
      expect(remaining).toBeUndefined();
    });

    it("should return found:false when role assignment does not exist", async () => {
      const client = createDirectClient();
      const result = await client.me.deleteRole({
        roleId: 999999,
        orgId: regionOrgId,
      });

      expect(result.success).toBe(true);
      expect(result.found).toBe(false);
    });

    it("should reject invalid roleId", async () => {
      const client = createDirectClient();
      await expect(
        client.me.deleteRole({ roleId: 0, orgId: regionOrgId }),
      ).rejects.toThrow();
    });

    it("should reject invalid orgId", async () => {
      const client = createDirectClient();
      await expect(
        client.me.deleteRole({ roleId, orgId: -1 }),
      ).rejects.toThrow();
    });
  });

  // -----------------------------------------------------------------------
  // users (GET)
  // -----------------------------------------------------------------------
  describe("users", () => {
    it("should reject a call without userId or searchTerm", async () => {
      const client = createDirectClient();
      // @ts-expect-error - input is required; the empty call is the regression under test
      await expect(client.me.users()).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      await expect(client.me.users({})).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    });

    it("should filter by searchTerm", async () => {
      const client = createDirectClient();
      const result = await client.me.users({
        searchTerm: "tEsT",
      });

      expect(result.users.length).toBeGreaterThanOrEqual(1);
      for (const u of result.users) {
        expect(u.f3Name?.toLowerCase()).toContain("Test".toLowerCase());
      }

      // Verify shape
      const first = result.users[0]!;
      expect(first).toHaveProperty("id");
      expect(first).toHaveProperty("f3Name");
      expect(first).toHaveProperty("homeRegionId");
      expect(first).toHaveProperty("status");
      expect(first).not.toHaveProperty("firstName");
      expect(first).not.toHaveProperty("lastName");
    });

    it("should return empty array for a searchTerm with no matches", async () => {
      const client = createDirectClient();
      const result = await client.me.users({ searchTerm: "zzznomatch" });
      expect(result.users).toEqual([]);
    });

    it("should include homeRegionName via left join", async () => {
      const client = createDirectClient();
      const result = await client.me.users({ userId: testUserId });

      const testUser = result.users.find((u) => u.id === testUserId);
      expect(testUser).toBeDefined();
      expect(testUser!.homeRegionName).toBe(regionOrgName);
    });

    it("should return results in a consistent order", async () => {
      const client = createDirectClient();

      const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const prefix = `OrderTest-${suffix}`;

      const inserted = await db
        .insert(schema.users)
        .values([
          {
            email: `${prefix}-a@example.com`,
            f3Name: `${prefix}-B`,
            homeRegionId: regionOrgId,
          },
          {
            email: `${prefix}-b@example.com`,
            f3Name: `${prefix}-A`,
            homeRegionId: regionOrgId,
          },
        ])
        .returning({ id: schema.users.id });

      createdUserIds.push(...inserted.map((u) => u.id));

      const result1 = await client.me.users({ searchTerm: prefix });
      const result2 = await client.me.users({ searchTerm: prefix });

      // Same query should yield the same order
      const ids1 = result1.users.map((u) => u.id);
      const ids2 = result2.users.map((u) => u.id);

      expect(result1.users).toHaveLength(2);
      expect(result2.users).toHaveLength(2);
      expect(ids1).toEqual(ids2);

      const names1 = result1.users.map((u) => u.f3Name);
      expect(names1).toEqual([`${prefix}-A`, `${prefix}-B`]);
    });

    it("should cap results at MAX_USERS_RESULTS rows", async () => {
      const client = createDirectClient();

      const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const prefix = `LimitTest-${suffix}`;

      const inserted = await db
        .insert(schema.users)
        .values(
          Array.from({ length: MAX_USERS_RESULTS + 1 }, (_, i) => ({
            email: `${prefix}-${i}@example.com`,
            f3Name: `${prefix}-${String(i).padStart(3, "0")}`,
            homeRegionId: regionOrgId,
          })),
        )
        .returning({ id: schema.users.id });

      createdUserIds.push(...inserted.map((u) => u.id));

      const result = await client.me.users({ searchTerm: prefix });
      expect(result.users).toHaveLength(MAX_USERS_RESULTS);
    });

    it("should reject a searchTerm shorter than 2 characters", async () => {
      const client = createDirectClient();
      await expect(client.me.users({ searchTerm: "x" })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    });
  });
});
