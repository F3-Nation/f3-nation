/**
 * Tests for the Event Instance Router's `reassign` procedure.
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

import { eq, inArray, schema, sql } from "@acme/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanup,
  createEditorSession,
  createTestClient,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";

const MISSING_ID = 2_147_483_647;

describe("Event Instance reassign", () => {
  const createdEventInstanceIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdEventTypeIds: number[] = [];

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
        .delete(schema.eventInstancesXEventTypes)
        .where(eq(schema.eventInstancesXEventTypes.eventInstanceId, id));
      await db
        .delete(schema.eventInstances)
        .where(eq(schema.eventInstances.id, id));
    }
    for (const id of createdEventTypeIds.splice(0)) {
      await db.delete(schema.eventTypes).where(eq(schema.eventTypes.id, id));
    }
    if (createdOrgIds.length > 0) {
      await db
        .delete(schema.events)
        .where(inArray(schema.events.orgId, createdOrgIds));
      await db
        .delete(schema.locations)
        .where(inArray(schema.locations.orgId, createdOrgIds));
    }
    for (const id of createdOrgIds.splice(0).reverse()) {
      await cleanup.org(id);
    }
  });

  const createOrg = async (
    orgType: "ao" | "region" | "area",
    parentId: number,
    isActive = true,
  ) => {
    const [org] = await db
      .insert(schema.orgs)
      .values({
        name: `Test ${orgType} ${uniqueId()}`,
        orgType,
        parentId,
        isActive,
      })
      .returning();
    createdOrgIds.push(org!.id);
    return org!;
  };

  const createRegion = async () =>
    createOrg("region", (await getOrCreateF3NationOrg()).id);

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

  const createEventInstance = async (
    orgId: number,
    eventTypeIds: number[],
    isActive = true,
  ) => {
    const [instance] = await db
      .insert(schema.eventInstances)
      .values({
        name: `Test Event ${uniqueId()}`,
        orgId,
        startDate: "2020-03-07",
        startTime: "0530",
        isActive,
        highlight: false,
        meta: { source: "paxminer_import", og_channel: "C1" },
      })
      .returning();
    createdEventInstanceIds.push(instance!.id);
    for (const eventTypeId of eventTypeIds) {
      await db
        .insert(schema.eventInstancesXEventTypes)
        .values({ eventInstanceId: instance!.id, eventTypeId });
    }
    return instance!;
  };

  /** The stored row without its bookkeeping timestamp, and its event types. */
  const stored = async (id: number) => {
    const [row] = await db
      .select()
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, id));
    const { updated: _updated, ...rest } = row!;
    const types = await db
      .select({ id: schema.eventInstancesXEventTypes.eventTypeId })
      .from(schema.eventInstancesXEventTypes)
      .where(eq(schema.eventInstancesXEventTypes.eventInstanceId, id));
    return {
      ...rest,
      eventTypeIds: types.map((type) => type.id).sort((a, b) => a - b),
    };
  };

  const editorOf = (org: { id: number; name: string | null }) =>
    mockAuthWithSession(
      createEditorSession({ orgId: org.id, orgName: org.name ?? "" }),
    );

  /** A region with an imported event on itself and one on an AO, to move to `target`. */
  const setup = async () => {
    const region = await createRegion();
    const otherAo = await createOrg("ao", region.id);
    const target = await createOrg("ao", region.id);
    const oldTypeA = await createEventType();
    const oldTypeB = await createEventType();
    const newType = await createEventType({ specificOrgId: region.id });
    const unmapped = await createEventInstance(region.id, [
      oldTypeA.id,
      oldTypeB.id,
    ]);
    const mapped = await createEventInstance(otherAo.id, [oldTypeA.id]);
    return { region, otherAo, target, oldTypeA, newType, unmapped, mapped };
  };

  const client = () => createTestClient().eventInstance;

  /** Expects the call to be refused with `code` and to leave both events as they were. */
  const expectRefused = async (
    s: Awaited<ReturnType<typeof setup>>,
    overrides: Partial<{
      eventInstanceIds: number[];
      aoId: number;
      eventTypeId: number;
    }>,
    code: string,
  ) => {
    const before = [await stored(s.unmapped.id), await stored(s.mapped.id)];
    await expect(
      client().reassign({
        eventInstanceIds: [s.unmapped.id, s.mapped.id],
        aoId: s.target.id,
        eventTypeId: s.newType.id,
        ...overrides,
      }),
    ).rejects.toMatchObject({ code });
    expect([await stored(s.unmapped.id), await stored(s.mapped.id)]).toEqual(
      before,
    );
  };

  it("moves every event to the AO and replaces its event types, changing nothing else", async () => {
    const s = await setup();
    const untouched = await createEventInstance(s.region.id, [s.oldTypeA.id]);
    const [location] = await db
      .insert(schema.locations)
      .values({
        name: `Test Location ${uniqueId()}`,
        orgId: s.region.id,
        isActive: true,
      })
      .returning();
    await db
      .update(schema.eventInstances)
      .set({ locationId: location!.id, paxCount: 12, backblast: "Imported" })
      .where(eq(schema.eventInstances.id, s.mapped.id));
    const before = {
      unmapped: await stored(s.unmapped.id),
      mapped: await stored(s.mapped.id),
      untouched: await stored(untouched.id),
    };
    await editorOf(s.region);

    const result = await client().reassign({
      eventInstanceIds: [s.unmapped.id, s.mapped.id],
      aoId: s.target.id,
      eventTypeId: s.newType.id,
    });

    expect(result).toEqual({ reassignedCount: 2 });
    const changes = { orgId: s.target.id, eventTypeIds: [s.newType.id] };
    expect(await stored(s.unmapped.id)).toEqual({
      ...before.unmapped,
      ...changes,
    });
    expect(await stored(s.mapped.id)).toEqual({ ...before.mapped, ...changes });
    expect(await stored(untouched.id)).toEqual(before.untouched);
  });

  it("counts a repeated id once, keeps a canceled event canceled, and can be repeated", async () => {
    const s = await setup();
    const canceled = await createEventInstance(
      s.region.id,
      [s.oldTypeA.id],
      false,
    );
    await editorOf(s.region);
    const input = {
      eventInstanceIds: [canceled.id, canceled.id],
      aoId: s.target.id,
      eventTypeId: s.newType.id,
    };

    expect(await client().reassign(input)).toEqual({ reassignedCount: 1 });
    expect(await client().reassign(input)).toEqual({ reassignedCount: 1 });

    expect(await stored(canceled.id)).toMatchObject({
      orgId: s.target.id,
      isActive: false,
      eventTypeIds: [s.newType.id],
    });
  });

  it("accepts a nation-wide event type and an AO in another region the caller edits", async () => {
    const s = await setup();
    const nation = await getOrCreateF3NationOrg();
    const farAo = await createOrg("ao", (await createRegion()).id);
    await editorOf({ id: nation.id, name: nation.name });

    await client().reassign({
      eventInstanceIds: [s.unmapped.id],
      aoId: farAo.id,
      eventTypeId: s.oldTypeA.id,
    });

    expect(await stored(s.unmapped.id)).toMatchObject({
      orgId: farAo.id,
      eventTypeIds: [s.oldTypeA.id],
    });
  });

  describe("refuses the whole list and changes nothing", () => {
    it("when an event doesn't exist", async () => {
      const s = await setup();
      await editorOf(s.region);
      await expectRefused(
        s,
        { eventInstanceIds: [s.unmapped.id, s.mapped.id, MISSING_ID] },
        "NOT_FOUND",
      );
    });

    it("when the AO doesn't exist, is inactive, or is a region", async () => {
      const s = await setup();
      const inactiveAo = await createOrg("ao", s.region.id, false);
      await editorOf(s.region);
      await expectRefused(s, { aoId: MISSING_ID }, "NOT_FOUND");
      await expectRefused(s, { aoId: inactiveAo.id }, "BAD_REQUEST");
      await expectRefused(s, { aoId: s.region.id }, "BAD_REQUEST");
    });

    it("when the event type doesn't exist, is inactive, or is another region's", async () => {
      const s = await setup();
      const inactive = await createEventType({ isActive: false });
      const foreign = await createEventType({
        specificOrgId: (await createRegion()).id,
      });
      await editorOf(s.region);
      await expectRefused(s, { eventTypeId: MISSING_ID }, "NOT_FOUND");
      await expectRefused(s, { eventTypeId: inactive.id }, "BAD_REQUEST");
      await expectRefused(s, { eventTypeId: foreign.id }, "BAD_REQUEST");
    });

    it("when the caller can't edit the AO", async () => {
      const s = await setup();
      const farAo = await createOrg("ao", (await createRegion()).id);
      await editorOf(s.region);
      await expectRefused(
        s,
        { aoId: farAo.id, eventTypeId: s.oldTypeA.id },
        "UNAUTHORIZED",
      );
    });

    it("when the caller can't edit the current org of one of the events", async () => {
      const s = await setup();
      const farAo = await createOrg("ao", (await createRegion()).id);
      const foreign = await createEventInstance(farAo.id, [s.oldTypeA.id]);
      const before = await stored(foreign.id);
      await editorOf(s.region);
      await expectRefused(
        s,
        { eventInstanceIds: [s.unmapped.id, s.mapped.id, foreign.id] },
        "UNAUTHORIZED",
      );
      expect(await stored(foreign.id)).toEqual(before);
    });

    it("when nobody is signed in", async () => {
      const s = await setup();
      await mockAuthWithSession(null);
      await expectRefused(s, {}, "UNAUTHORIZED");
    });

    it("when the list is empty or longer than 1000", async () => {
      const s = await setup();
      await editorOf(s.region);
      await expectRefused(s, { eventInstanceIds: [] }, "BAD_REQUEST");
      await expectRefused(
        s,
        { eventInstanceIds: Array.from({ length: 1001 }, () => s.unmapped.id) },
        "BAD_REQUEST",
      );
    });
  });

  describe("when something changes while it waits for a lock", () => {
    /** Waits until some session is blocked on a lock held by `blockerPid`, and returns its pid. */
    const waitForLockWait = async (blockerPid: number, timeoutMs = 5_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const [waiting] = await db.execute<{ pid: number }>(
          sql`SELECT pid FROM pg_stat_activity WHERE ${blockerPid}::int = ANY(pg_blocking_pids(pid))`,
        );
        if (waiting) return waiting.pid;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`No session waited on a lock held by ${blockerPid}`);
    };

    type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

    /**
     * Makes `change` in an open transaction, starts the reassign, and commits
     * once the reassign is waiting on it. Returns the reassign's outcome.
     */
    const reassignDuring = async (
      s: Awaited<ReturnType<typeof setup>>,
      change: (tx: Tx) => Promise<unknown>,
      whileWaiting?: (tx: Tx) => Promise<void>,
    ) => {
      let outcome: Promise<unknown> | undefined;
      await db.transaction(async (tx) => {
        const [row] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        await change(tx);
        outcome = client()
          .reassign({
            eventInstanceIds: [s.unmapped.id, s.mapped.id],
            aoId: s.target.id,
            eventTypeId: s.newType.id,
          })
          .catch((error: unknown) => error);
        await waitForLockWait(row!.pid);
        await whileWaiting?.(tx);
      });
      return outcome;
    };

    it("refuses an AO that was deactivated, without holding the events meanwhile", async () => {
      const s = await setup();
      const before = [await stored(s.unmapped.id), await stored(s.mapped.id)];
      await editorOf(s.region);

      const outcome = await reassignDuring(
        s,
        (tx) =>
          tx
            .update(schema.orgs)
            .set({ isActive: false })
            .where(eq(schema.orgs.id, s.target.id)),
        async (tx) => {
          const free = await tx
            .select({ id: schema.eventInstances.id })
            .from(schema.eventInstances)
            .where(
              inArray(schema.eventInstances.id, [s.unmapped.id, s.mapped.id]),
            )
            .for("update", { skipLocked: true });
          expect(free).toHaveLength(2);
        },
      );

      expect(outcome).toMatchObject({ code: "BAD_REQUEST" });
      expect([await stored(s.unmapped.id), await stored(s.mapped.id)]).toEqual(
        before,
      );
    });

    it("refuses events the caller can't edit without waiting for their locks", async () => {
      const s = await setup();
      const farAo = await createOrg("ao", (await createRegion()).id);
      const far = await createEventInstance(farAo.id, []);
      const before = await stored(far.id);
      await editorOf(s.region);

      const outcome = await db.transaction(async (tx) => {
        await tx
          .select({ id: schema.eventInstances.id })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, far.id))
          .for("update");
        return Promise.race([
          client()
            .reassign({
              eventInstanceIds: [far.id],
              aoId: s.target.id,
              eventTypeId: s.newType.id,
            })
            .catch((error: unknown) => error),
          new Promise((resolve) => setTimeout(resolve, 3_000, "still waiting")),
        ]);
      });

      expect(outcome).toMatchObject({ code: "UNAUTHORIZED" });
      expect(await stored(far.id)).toEqual(before);
    });

    it("refuses an event type that was deactivated", async () => {
      const s = await setup();
      const before = [await stored(s.unmapped.id), await stored(s.mapped.id)];
      await editorOf(s.region);

      const outcome = await reassignDuring(s, (tx) =>
        tx
          .update(schema.eventTypes)
          .set({ isActive: false })
          .where(eq(schema.eventTypes.id, s.newType.id)),
      );

      expect(outcome).toMatchObject({ code: "BAD_REQUEST" });
      expect([await stored(s.unmapped.id), await stored(s.mapped.id)]).toEqual(
        before,
      );
    });

    it("refuses an event type whose AO moved to another region", async () => {
      const s = await setup();
      const otherRegion = await createRegion();
      const sibling = await createOrg("ao", s.region.id);
      const siblingType = await createEventType({ specificOrgId: sibling.id });
      const before = [await stored(s.unmapped.id), await stored(s.mapped.id)];
      await editorOf(s.region);

      const outcome = await reassignDuring(
        { ...s, newType: siblingType },
        async (tx) => {
          await tx
            .update(schema.orgs)
            .set({ parentId: otherRegion.id })
            .where(eq(schema.orgs.id, sibling.id));
          await tx
            .select({ id: schema.eventInstances.id })
            .from(schema.eventInstances)
            .where(eq(schema.eventInstances.id, s.mapped.id))
            .for("update");
        },
      );

      expect(outcome).toMatchObject({ code: "BAD_REQUEST" });
      expect([await stored(s.unmapped.id), await stored(s.mapped.id)]).toEqual(
        before,
      );
    });

    it("keeps the AO that owns the event type in its region while waiting for the events", async () => {
      const s = await setup();
      const sibling = await createOrg("ao", s.region.id);
      const siblingType = await createEventType({ specificOrgId: sibling.id });
      await editorOf(s.region);

      const outcome = await reassignDuring(
        { ...s, newType: siblingType },
        (tx) =>
          tx
            .select({ id: schema.eventInstances.id })
            .from(schema.eventInstances)
            .where(eq(schema.eventInstances.id, s.mapped.id))
            .for("update"),
        async (tx) => {
          const movable = await tx
            .select({ id: schema.orgs.id })
            .from(schema.orgs)
            .where(eq(schema.orgs.id, sibling.id))
            .for("no key update", { skipLocked: true });
          expect(movable).toEqual([]);
        },
      );

      expect(outcome).toEqual({ reassignedCount: 2 });
    });

    it("doesn't deadlock with an AO move that holds one of the events", async () => {
      // Created first, so cleanup deletes it after the AO that moves into it.
      const newRegion = await createRegion();
      const s = await setup();
      const nation = await getOrCreateF3NationOrg();
      const [location] = await db
        .insert(schema.locations)
        .values({
          name: `Test Location ${uniqueId()}`,
          orgId: s.region.id,
          isActive: true,
        })
        .returning();
      const [series] = await db
        .insert(schema.events)
        .values({
          name: `Test Series ${uniqueId()}`,
          orgId: s.otherAo.id,
          locationId: location!.id,
          dayOfWeek: "monday",
          startTime: "0530",
          recurrencePattern: "weekly",
          recurrenceInterval: 1,
          startDate: "2026-01-05",
          isActive: true,
          highlight: false,
          isPrivate: false,
        })
        .returning();
      // Only an upcoming workout of the AO's series is locked by its move.
      await db
        .update(schema.eventInstances)
        .set({
          seriesId: series!.id,
          locationId: location!.id,
          startDate: "2999-01-07",
        })
        .where(eq(schema.eventInstances.id, s.mapped.id));
      await editorOf({ id: nation.id, name: nation.name });

      let move: Promise<unknown> | undefined;
      let reassign: Promise<unknown> | undefined;
      await db.transaction(async (tx) => {
        const [row] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        // Holds the move at its last step, updating the old region's AO
        // count, when it already holds the workout.
        await tx
          .select({ id: schema.orgs.id })
          .from(schema.orgs)
          .where(eq(schema.orgs.id, s.region.id))
          .for("share");
        move = createTestClient()
          .org.crupdate({
            id: s.otherAo.id,
            name: s.otherAo.name,
            orgType: "ao",
            parentId: newRegion.id,
            isActive: true,
            email: null,
            phone: null,
            description: null,
            website: null,
            twitter: null,
            facebook: null,
            instagram: null,
          })
          .catch((error: unknown) => error);
        const movePid = await waitForLockWait(row!.pid);
        reassign = client()
          .reassign({
            eventInstanceIds: [s.mapped.id],
            aoId: s.target.id,
            eventTypeId: s.newType.id,
          })
          .catch((error: unknown) => error);
        await waitForLockWait(movePid);
      });

      expect(await move).toMatchObject({ org: { parentId: newRegion.id } });
      expect(await reassign).toEqual({ reassignedCount: 1 });
      expect(await stored(s.mapped.id)).toMatchObject({
        orgId: s.target.id,
        eventTypeIds: [s.newType.id],
      });
    });

    it("refuses another region's event type without waiting for its lock", async () => {
      const s = await setup();
      const foreign = await createEventType({
        specificOrgId: (await createRegion()).id,
      });
      await editorOf(s.region);

      const outcome = await db.transaction(async (tx) => {
        await tx
          .select({ id: schema.eventTypes.id })
          .from(schema.eventTypes)
          .where(eq(schema.eventTypes.id, foreign.id))
          .for("update");
        return Promise.race([
          client()
            .reassign({
              eventInstanceIds: [s.unmapped.id],
              aoId: s.target.id,
              eventTypeId: foreign.id,
            })
            .catch((error: unknown) => error),
          new Promise((resolve) => setTimeout(resolve, 3_000, "still waiting")),
        ]);
      });

      expect(outcome).toMatchObject({ code: "BAD_REQUEST" });
    });

    it("refuses when the caller never edits the events and the AO at the same time", async () => {
      const nation = await getOrCreateF3NationOrg();
      const callersArea = await createOrg("area", nation.id);
      const otherArea = await createOrg("area", nation.id);
      const s = await setup();
      const targetRegion = await createOrg("region", callersArea.id);
      const target = await createOrg("ao", targetRegion.id);
      await db
        .update(schema.orgs)
        .set({ parentId: otherArea.id })
        .where(eq(schema.orgs.id, s.region.id));
      const before = [await stored(s.unmapped.id), await stored(s.mapped.id)];
      await editorOf(callersArea);

      // The AO leaves the caller's area as the events enter it, after the AO
      // was checked and before the events are.
      const outcome = await reassignDuring(
        { ...s, target, newType: s.oldTypeA },
        async (tx) => {
          await tx
            .select({ id: schema.eventTypes.id })
            .from(schema.eventTypes)
            .where(eq(schema.eventTypes.id, s.oldTypeA.id))
            .for("update");
          await tx
            .update(schema.orgs)
            .set({ parentId: otherArea.id })
            .where(eq(schema.orgs.id, targetRegion.id));
          await tx
            .update(schema.orgs)
            .set({ parentId: callersArea.id })
            .where(eq(schema.orgs.id, s.region.id));
        },
      );

      expect(outcome).toMatchObject({ code: "UNAUTHORIZED" });
      expect([await stored(s.unmapped.id), await stored(s.mapped.id)]).toEqual(
        before,
      );
    });

    it("gives up on a busy event and frees the event type", async () => {
      const s = await setup();
      const before = [await stored(s.unmapped.id), await stored(s.mapped.id)];
      await editorOf(s.region);

      const outcome = await db.transaction(async (tx) => {
        await tx
          .select({ id: schema.eventInstances.id })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, s.mapped.id))
          .for("update");
        const settled = await Promise.race([
          client()
            .reassign({
              eventInstanceIds: [s.unmapped.id, s.mapped.id],
              aoId: s.target.id,
              eventTypeId: s.newType.id,
            })
            .catch((error: unknown) => error),
          new Promise((resolve) =>
            setTimeout(resolve, 10_000, "still waiting"),
          ),
        ]);
        const free = await tx
          .select({ id: schema.eventTypes.id })
          .from(schema.eventTypes)
          .where(eq(schema.eventTypes.id, s.newType.id))
          .for("update", { skipLocked: true });
        expect(free).toHaveLength(1);
        return settled;
      });

      expect(outcome).toBeInstanceOf(Error);
      expect([await stored(s.unmapped.id), await stored(s.mapped.id)]).toEqual(
        before,
      );
    }, 20_000);

    it("refuses an event that was moved to an org the caller can't edit", async () => {
      const s = await setup();
      const farAo = await createOrg("ao", (await createRegion()).id);
      const before = [await stored(s.unmapped.id), await stored(s.mapped.id)];
      await editorOf(s.region);

      const outcome = await reassignDuring(s, (tx) =>
        tx
          .update(schema.eventInstances)
          .set({ orgId: farAo.id })
          .where(eq(schema.eventInstances.id, s.mapped.id)),
      );

      expect(outcome).toMatchObject({ code: "UNAUTHORIZED" });
      expect([await stored(s.unmapped.id), await stored(s.mapped.id)]).toEqual([
        before[0],
        { ...before[1], orgId: farAo.id },
      ]);
    });
  });

  it("accepts a list of exactly 1000", async () => {
    const s = await setup();
    await editorOf(s.region);
    await expect(
      client().reassign({
        eventInstanceIds: Array.from({ length: 1000 }, () => s.unmapped.id),
        aoId: s.target.id,
        eventTypeId: s.newType.id,
      }),
    ).resolves.toEqual({ reassignedCount: 1 });
  });
});
