/**
 * A workout or series written to a venue while an AO region move decides
 * whether to switch that venue off. Needs the seeded test database.
 */
import { eq, inArray, schema, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { db } from "@acme/db/client";
import { TEST_SECTOR_ORG_ID } from "@acme/shared/app/constants";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import * as utils from "../__tests__/test-utils";
import { updateAO } from "./ao-handlers";

const UPCOMING = new Date(Date.now() + 7 * 86_400_000)
  .toISOString()
  .slice(0, 10);
const SCHEDULE = {
  name: "Venue guard",
  startDate: UPCOMING,
  isActive: true,
  highlight: false,
};
const REFUSED = { status: "rejected", reason: { code: "CONFLICT" } };

const orgIds: number[] = [];
vi.setConfig({ testTimeout: 20_000 });

const one = <T>(rows: Iterable<T>): T => {
  const [row] = rows;
  if (!row) throw new Error("Expected a row");
  return row;
};

const createOrg = async (orgType: "region" | "ao", parentId: number) => {
  const name = `Venue Guard ${orgType} ${utils.uniqueId()}`;
  const values = { name, orgType, parentId, isActive: true };
  const org = one(await db.insert(schema.orgs).values(values).returning());
  orgIds.push(org.id);
  return org.id;
};

/** Two AOs in one region, and a venue only the moving AO's series uses. */
const createFixture = async () => {
  const regionId = await createOrg("region", TEST_SECTOR_ORG_ID);
  const destinationId = await createOrg("region", TEST_SECTOR_ORG_ID);
  const movingAoId = await createOrg("ao", regionId);
  const stayingAoId = await createOrg("ao", regionId);
  const place = { name: "Venue guard", orgId: regionId, isActive: true };
  const venue = one(
    await db.insert(schema.locations).values(place).returning(),
  );
  const series = { ...SCHEDULE, orgId: movingAoId, locationId: venue.id };
  await db.insert(schema.events).values(series);
  const eventType = one(await db.select().from(schema.eventTypes).limit(1));
  const ids = { venueId: venue.id, eventTypeId: eventType.id };
  return { regionId, destinationId, movingAoId, stayingAoId, ...ids };
};
type Fixture = Awaited<ReturnType<typeof createFixture>>;

const createWorkout = async (fixture: Fixture, isActive: boolean) => {
  const { stayingAoId: orgId, venueId: locationId } = fixture;
  const workout = { ...SCHEDULE, orgId, locationId, isActive };
  return one(
    await db.insert(schema.eventInstances).values(workout).returning(),
  );
};

const isVenueActive = async ({ venueId }: Fixture) => {
  const where = eq(schema.locations.id, venueId);
  return (await db.query.locations.findFirst({ where }))?.isActive;
};

/** Waits until a session is blocked by `blockerPid`, and returns its pid. */
const waitForBlockedBy = (blockerPid: number) =>
  vi.waitFor(
    async () =>
      one(
        await db.execute<{ pid: number }>(sql`
          SELECT pid FROM pg_stat_activity
          WHERE ${blockerPid}::int = ANY(pg_blocking_pids(pid))`),
      ).pid,
    { timeout: 8_000, interval: 25 },
  );

const moveAo = (database: unknown, { movingAoId, destinationId }: Fixture) =>
  updateAO(
    { session: null, db: database as AppDb },
    { id: movingAoId, parentId: destinationId, internal: true },
  );

const lockRow =
  (table: typeof schema.orgs | typeof schema.eventTypes, id: number) =>
  (tx: unknown) =>
    (tx as AppDb).select().from(table).where(eq(table.id, id)).for("update");

const addWorkout = (fixture: Fixture, orgId: number) =>
  utils.createTestClient().eventInstance.crupdate({
    ...SCHEDULE,
    orgId,
    locationId: fixture.venueId,
    eventTypeIds: [fixture.eventTypeId],
  });

/**
 * Runs `hold` in a transaction, starts `write`, and once that waits on the
 * transaction runs `then` and commits. Returns how `write` ended.
 */
const writeWhileHeld = async (
  hold: (tx: unknown) => Promise<unknown>,
  write: () => Promise<unknown>,
  then?: (tx: unknown, writerPid: number) => Promise<unknown>,
) => {
  let pending = Promise.allSettled([] as Promise<unknown>[]);
  try {
    await db.transaction(async (tx) => {
      await hold(tx);
      const { pid } = one(
        await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`),
      );
      pending = Promise.allSettled([write()]);
      const writerPid = await waitForBlockedBy(pid);
      await then?.(tx, writerPid);
    });
  } finally {
    await pending;
  }
  return one(await pending);
};

const WRITES: Record<string, (fixture: Fixture) => Promise<unknown>> = {
  "a new workout": (fixture) => addWorkout(fixture, fixture.stayingAoId),
  "a new series": (fixture) =>
    utils.createTestClient().event.crupdate({
      ...SCHEDULE,
      aoId: fixture.stayingAoId,
      locationId: fixture.venueId,
      regionId: fixture.regionId,
      email: "",
      startTime: "0530",
      endTime: "0615",
      dayOfWeek: "monday",
      recurrencePattern: "weekly",
      eventTypeIds: [fixture.eventTypeId],
    }),
  "an approved create_event request": (fixture) =>
    utils.createTestClient().request.submitCreateEventRequest({
      id: crypto.randomUUID(),
      requestType: "create_event",
      submittedBy: "admin@example.com",
      originalRegionId: fixture.regionId,
      originalAoId: fixture.stayingAoId,
      originalLocationId: fixture.venueId,
      eventName: "Requested series",
      eventDayOfWeek: "monday",
      eventStartTime: "0530",
      eventEndTime: "0615",
      eventTypeIds: [fixture.eventTypeId],
    }),
  "a backblast that creates its workout": async (fixture) =>
    utils.createTestClient().eventInstance.saveBackblast({
      orgId: fixture.stayingAoId,
      locationId: fixture.venueId,
      startDate: UPCOMING,
      name: "Backblast",
      eventTypeId: fixture.eventTypeId,
      backblast: "",
      backblastRich: [],
      backblastTs: null,
      paxCount: null,
      fngCount: null,
      meta: {},
      qUserId: one(await db.select().from(schema.users).limit(1)).id,
      coQUserIds: [],
      paxUserIds: [],
    }),
  "a restored workout that keeps its venue": async (fixture) => {
    const orgId = fixture.stayingAoId;
    const where = eq(schema.eventInstances.orgId, orgId);
    const canceled = await db.query.eventInstances.findFirst({ where });
    return utils.createTestClient().eventInstance.crupdate({
      id: canceled?.id,
      orgId,
      startDate: UPCOMING,
      isActive: true,
    });
  },
};

describe("guardVenueWrite", () => {
  beforeEach(async () => {
    await utils.mockAuthWithSession(await utils.createAdminSession());
  });

  afterAll(async () => {
    const { eventInstances, events, locations } = schema;
    for (const table of [eventInstances, events, locations]) {
      await db.delete(table).where(inArray(table.orgId, orgIds));
    }
    for (const id of orgIds.reverse()) await utils.cleanup.org(id);
  });

  it.each(Object.entries(WRITES))(
    "refuses %s when a running move switches the venue off",
    async (_name, write) => {
      const fixture = await createFixture();
      // Canceled, so the move ignores it.
      await createWorkout(fixture, false);
      const result = await writeWhileHeld(
        (tx) => moveAo(tx, fixture),
        () => write(fixture),
      );

      expect(result).toMatchObject(REFUSED);
      expect(await isVenueActive(fixture)).toBe(false);
    },
  );

  it("keeps the venue active when the workout is written first", async () => {
    const fixture = await createFixture();
    let move: Promise<unknown> | undefined;
    // The event type's lock stops the write after it inserts the workout.
    const result = await writeWhileHeld(
      lockRow(schema.eventTypes, fixture.eventTypeId),
      () => addWorkout(fixture, fixture.stayingAoId),
      (_tx, writerPid) => {
        move = moveAo(db, fixture);
        return waitForBlockedBy(writerPid);
      },
    );
    await move;

    expect(result.status).toBe("fulfilled");
    expect(await isVenueActive(fixture)).toBe(true);
  });

  it("does not deadlock with a move that holds the workout's AO", async () => {
    const fixture = await createFixture();
    // The org editor locks the AO FOR UPDATE before it moves the venues.
    const result = await writeWhileHeld(
      lockRow(schema.orgs, fixture.movingAoId),
      () => addWorkout(fixture, fixture.movingAoId),
      (tx) => moveAo(tx, fixture),
    );

    expect(result).toMatchObject(REFUSED);
  });

  it("still edits a workout whose venue was switched off earlier", async () => {
    const fixture = await createFixture();
    const { id, orgId, locationId } = await createWorkout(fixture, true);
    await db
      .update(schema.locations)
      .set({ isActive: false })
      .where(eq(schema.locations.id, fixture.venueId));

    const name = "Renamed";
    const edit = { id, orgId, locationId, startDate: UPCOMING, name };
    const saved = await utils.createTestClient().eventInstance.crupdate(edit);
    expect(saved).toMatchObject({ name, locationId });
  });
});
