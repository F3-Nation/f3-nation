/**
 * Tests for the Event Instance Router's `dismissBackblast` procedure.
 *
 * These tests require TEST_DATABASE_URL to point at a seeded test database.
 */

import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import type { Session } from "@acme/auth";
import { asc, eq, schema, sql } from "@acme/db";
import { backblastDismissals } from "@acme/db/schema/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanup,
  createEditorSession,
  createTestClient,
  createUserSession,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";
import { API_KEY_SESSION_USER_ID } from "../shared";

const MISSING_ID = 2_147_483_647;

describe("Event Instance dismissBackblast", () => {
  const createdEventInstanceIds: number[] = [];
  const createdOrgIds: number[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    mockLimit.mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: Date.now() + 60000,
    });
  });

  afterEach(async () => {
    for (const id of createdEventInstanceIds.splice(0)) {
      await db
        .delete(schema.eventInstances)
        .where(eq(schema.eventInstances.id, id));
    }
    for (const id of createdOrgIds.splice(0).reverse()) {
      await cleanup.org(id);
    }
  });

  const createOrg = async (orgType: "ao" | "region", parentId: number) => {
    const [org] = await db
      .insert(schema.orgs)
      .values({
        name: `Test ${orgType} ${uniqueId()}`,
        orgType,
        parentId,
        isActive: true,
      })
      .returning();
    createdOrgIds.push(org!.id);
    return org!;
  };

  const createRegion = async () =>
    createOrg("region", (await getOrCreateF3NationOrg()).id);

  const createWorkout = async (orgId: number, isActive = true) => {
    const [workout] = await db
      .insert(schema.eventInstances)
      .values({
        name: `Test Event ${uniqueId()}`,
        orgId,
        startDate: "2026-03-07",
        isActive,
        highlight: false,
        meta: { Custom: "value" },
      })
      .returning();
    createdEventInstanceIds.push(workout!.id);
    return workout!;
  };

  /** A region, and a workout on one of its AOs. */
  const setup = async (isActive = true) => {
    const region = await createRegion();
    const ao = await createOrg("ao", region.id);
    return { region, workout: await createWorkout(ao.id, isActive) };
  };

  const editorOf = (org: { id: number; name: string | null }) =>
    createEditorSession({ orgId: org.id, orgName: org.name ?? "" });

  const dismissals = (eventInstanceId: number) =>
    db
      .select({
        kind: backblastDismissals.kind,
        created: backblastDismissals.created,
      })
      .from(backblastDismissals)
      .where(eq(backblastDismissals.eventInstanceId, eventInstanceId))
      .orderBy(asc(backblastDismissals.kind));

  const kinds = async (eventInstanceId: number) =>
    (await dismissals(eventInstanceId)).map(({ kind }) => kind);

  const client = () => createTestClient().eventInstance;

  it("records the dismissal for an API key with an editor role, and changes nothing on the workout", async () => {
    const { region, workout } = await setup();
    const other = await createWorkout(workout.orgId);
    await mockAuthWithSession({
      ...editorOf(region),
      id: API_KEY_SESSION_USER_ID,
      email: undefined,
      apiKey: { id: 1 },
    } as Session);

    expect(
      await client().dismissBackblast({
        id: workout.id,
        kind: "already_posted",
      }),
    ).toEqual({ eventInstanceId: workout.id, kind: "already_posted" });

    expect(await kinds(workout.id)).toEqual(["already_posted"]);
    expect(await kinds(other.id)).toEqual([]);
    expect(
      await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, workout.id)),
    ).toEqual([workout]);
  });

  it("keeps the first record when the dismissal is repeated", async () => {
    const { region, workout } = await setup();
    await mockAuthWithSession(editorOf(region));
    const input = { id: workout.id, kind: "removed_from_list" } as const;
    await client().dismissBackblast(input);
    const first = await dismissals(workout.id);

    expect(await client().dismissBackblast(input)).toEqual({
      eventInstanceId: workout.id,
      kind: "removed_from_list",
    });

    expect(first).toHaveLength(1);
    expect(await dismissals(workout.id)).toEqual(first);
  });

  it("keeps the two kinds apart, and accepts a canceled workout", async () => {
    const { region, workout } = await setup(false);
    await mockAuthWithSession(editorOf(region));

    await client().dismissBackblast({
      id: workout.id,
      kind: "removed_from_list",
    });
    expect(await kinds(workout.id)).toEqual(["removed_from_list"]);

    await client().dismissBackblast({ id: workout.id, kind: "already_posted" });
    expect(await kinds(workout.id)).toEqual([
      "already_posted",
      "removed_from_list",
    ]);
  });

  it("refuses an editor of another region, and a member with no editor role", async () => {
    const { workout } = await setup();
    const otherRegion = await createRegion();
    const callers = [
      editorOf(otherRegion),
      createUserSession({ userId: 1, email: "member@example.test" }),
    ];

    for (const session of callers) {
      await mockAuthWithSession(session);
      await expect(
        client().dismissBackblast({ id: workout.id, kind: "already_posted" }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }

    expect(await kinds(workout.id)).toEqual([]);
  });

  it("refuses the editor of the region a workout is leaving, once the move is saved", async () => {
    const { region, workout } = await setup();
    const newAo = await createOrg("ao", (await createRegion()).id);
    await mockAuthWithSession(editorOf(region));

    let outcome: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      const [blocker] = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      await tx
        .update(schema.eventInstances)
        .set({ orgId: newAo.id })
        .where(eq(schema.eventInstances.id, workout.id));
      outcome = client()
        .dismissBackblast({ id: workout.id, kind: "already_posted" })
        .catch((error: unknown) => error);
      await vi.waitFor(
        async () => {
          const waiting = await db.execute(
            sql`SELECT pid FROM pg_stat_activity WHERE ${blocker!.pid}::int = ANY(pg_blocking_pids(pid))`,
          );
          expect(waiting).toHaveLength(1);
        },
        { timeout: 3_000, interval: 25 },
      );
    });

    expect(await outcome).toMatchObject({ code: "UNAUTHORIZED" });
    expect(await kinds(workout.id)).toEqual([]);
  });

  it("refuses a workout that doesn't exist and an unknown kind", async () => {
    const { region, workout } = await setup();
    await mockAuthWithSession(editorOf(region));

    await expect(
      client().dismissBackblast({ id: MISSING_ID, kind: "already_posted" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      client().dismissBackblast({ id: workout.id, kind: "other" as never }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(await kinds(workout.id)).toEqual([]);
  });

  it("drops a workout's dismissals when the workout is deleted from the database", async () => {
    const { region, workout } = await setup();
    await mockAuthWithSession(editorOf(region));
    await client().dismissBackblast({ id: workout.id, kind: "already_posted" });
    expect(await kinds(workout.id)).toEqual(["already_posted"]);

    await db
      .delete(schema.eventInstances)
      .where(eq(schema.eventInstances.id, workout.id));

    expect(await kinds(workout.id)).toEqual([]);
  });
});
