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
const CONFLICT = { code: "CONFLICT", data: { reason: "location_inactive" } };
const REFUSED = { status: "rejected", reason: CONFLICT };
const PAST = { startDate: "2020-01-04" };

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

const createVenue = async (orgId: number, isActive = true) => {
  const place = { name: "Venue guard", orgId, isActive };
  return one(await db.insert(schema.locations).values(place).returning()).id;
};

/** Two AOs in one region, and a venue only the moving AO's series uses. */
const createFixture = async () => {
  const regionId = await createOrg("region", TEST_SECTOR_ORG_ID);
  const destinationId = await createOrg("region", TEST_SECTOR_ORG_ID);
  const movingAoId = await createOrg("ao", regionId);
  const stayingAoId = await createOrg("ao", regionId);
  const venueId = await createVenue(regionId);
  const series = { ...SCHEDULE, orgId: movingAoId, locationId: venueId };
  const { id } = one(await db.insert(schema.events).values(series).returning());
  const eventType = one(await db.select().from(schema.eventTypes).limit(1));
  const ids = { venueId, eventTypeId: eventType.id, seriesId: id };
  return { regionId, destinationId, movingAoId, stayingAoId, ...ids };
};
type Fixture = Awaited<ReturnType<typeof createFixture>>;

const createWorkout = async (
  fixture: Fixture,
  values: Partial<typeof schema.eventInstances.$inferInsert> = {},
) => {
  const { stayingAoId: orgId, venueId: locationId } = fixture;
  const workout = { ...SCHEDULE, orgId, locationId, ...values };
  return one(
    await db.insert(schema.eventInstances).values(workout).returning(),
  );
};

const closeVenue = ({ venueId }: Fixture) =>
  db
    .update(schema.locations)
    .set({ isActive: false })
    .where(eq(schema.locations.id, venueId));

const editWorkout = (id: number, orgId: number, locationId?: number) => {
  const edit = { id, orgId, locationId, startDate: UPCOMING, name: "Renamed" };
  return utils.createTestClient().eventInstance.crupdate(edit);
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

const WRITES = {
  "a new workout": (fixture) => addWorkout(fixture, fixture.stayingAoId),
  "a new series": (fixture, values) =>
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
      ...values,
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
  "a request to move an AO here": async (fixture) => {
    const { stayingAoId: orgId, regionId, venueId } = fixture;
    const locationId = await createVenue(regionId);
    await db.insert(schema.events).values({ ...SCHEDULE, orgId, locationId });
    const client = utils.createTestClient().request;
    return client.submitMoveAOToDifferentLocationRequest({
      id: crypto.randomUUID(),
      requestType: "move_ao_to_different_location",
      submittedBy: "admin@example.com",
      originalRegionId: regionId,
      originalAoId: orgId,
      originalLocationId: locationId,
      newLocationId: venueId,
    });
  },
  "a past workout made upcoming": async (fixture) => {
    const { id, orgId } = await createWorkout(fixture, PAST);
    return editWorkout(id, orgId);
  },
  "a backblast that makes a past workout upcoming": async (
    fixture,
  ): Promise<unknown> => {
    const { id: eventInstanceId } = await createWorkout(fixture, PAST);
    return WRITES["a new backblast"](fixture, { eventInstanceId });
  },
  "a new backblast": async (fixture, values) =>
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
      ...values,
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
} satisfies Record<
  string,
  (fixture: Fixture, values: object) => Promise<unknown>
>;

describe("guardVenueWrite", () => {
  beforeEach(async () => {
    await utils.mockAuthWithSession(await utils.createAdminSession());
  });

  afterAll(async () => {
    const { eventInstances, events, locations } = schema;
    const requests = schema.updateRequests;
    await db.delete(requests).where(inArray(requests.regionId, orgIds));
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
      await createWorkout(fixture, { isActive: false });
      const result = await writeWhileHeld(
        (tx) => moveAo(tx, fixture),
        () => write(fixture, {}),
      );

      expect(result).toMatchObject(REFUSED);
      expect(await isVenueActive(fixture)).toBe(false);
      const where = eq(schema.events.locationId, fixture.venueId);
      expect(await db.query.events.findFirst({ where })).toBeUndefined();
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

  it.each([
    "a new workout",
    "a new backblast",
    "a restored workout that keeps its venue",
  ] as const)("refuses %s when the move holds its AO", async (name) => {
    const { stayingAoId: _, ...rest } = await createFixture();
    const fixture = { ...rest, stayingAoId: rest.movingAoId };
    await createWorkout(fixture, { isActive: false });
    // The org editor locks the AO FOR UPDATE before it moves the venues.
    const result = await writeWhileHeld(
      lockRow(schema.orgs, fixture.movingAoId),
      () => WRITES[name](fixture, {}),
      (tx) => moveAo(tx, fixture),
    );

    expect(result).toMatchObject(REFUSED);
  });

  it.each([
    ["reactivated", { isActive: false }, {}],
    ["extended", { endDate: UPCOMING }, { endDate: null }],
  ])("refuses a %s series with a date there", async (_n, before, edit) => {
    const fixture = await createFixture();
    const venueId = await createVenue(fixture.regionId);
    const save = (values: object) =>
      WRITES["a new series"]({ ...fixture, venueId }, values);
    const { event } = await save(before);
    const hidden = { isActive: false, deactivatedBySeriesEnd: true };
    const date = { startDate: "2999-01-01", seriesId: event?.id };
    await createWorkout(fixture, { ...date, ...hidden });
    const again = () => save({ id: event?.id, ...edit });
    // It already holds the workouts, so it must not wait for the move.
    await db.transaction(async (tx) => {
      await moveAo(tx, fixture);
      await expect(again()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });
    await expect(again()).rejects.toMatchObject(CONFLICT);
  });

  it("refuses a save based on a venue the workout has left", async () => {
    const fixture = await createFixture();
    const { id, orgId } = await createWorkout(fixture);
    const locationId = await createVenue(fixture.regionId);
    const table = schema.eventInstances;
    const move = (tx: unknown) =>
      (tx as AppDb).update(table).set({ locationId }).where(eq(table.id, id));
    const result = await writeWhileHeld(move, () =>
      editWorkout(id, orgId, fixture.venueId),
    );

    expect(result).toMatchObject({ reason: { code: "CONFLICT" } });
  });

  it("refuses to use a venue switched off earlier", async () => {
    const fixture = await createFixture();
    const { id, orgId } = await createWorkout(fixture);
    const locationId = await createVenue(fixture.regionId, false);
    const moved = editWorkout(id, orgId, locationId);
    await expect(moved).rejects.toMatchObject(CONFLICT);
    await closeVenue(fixture);
    const redated = WRITES["a past workout made upcoming"](fixture);
    await expect(redated).rejects.toMatchObject(CONFLICT);
    const session = { orgId: fixture.destinationId, orgName: "" };
    await utils.mockAuthWithSession(utils.createEditorSession(session));
    const foreign = WRITES["a new series"](fixture, {});
    await expect(foreign).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("still edits what is at a venue switched off earlier", async () => {
    const fixture = await createFixture();
    const { seriesId, movingAoId, stayingAoId, venueId } = fixture;
    const { id, orgId } = await createWorkout(fixture);
    await closeVenue(fixture);
    const saved = { name: "Renamed", locationId: venueId };

    expect(await editWorkout(id, orgId, venueId)).toMatchObject(saved);
    const values = { id: seriesId, name: "Renamed", aoId: movingAoId };
    await WRITES["a new series"](fixture, values);
    await utils.createTestClient().request.submitMoveEventToDifferentAoRequest({
      id: crypto.randomUUID(),
      requestType: "move_event_to_different_ao",
      submittedBy: "admin@example.com",
      originalRegionId: fixture.regionId,
      originalEventId: seriesId,
      originalAoId: movingAoId,
      newAoId: stayingAoId,
      newLocationId: venueId,
    });
    const where = eq(schema.events.id, seriesId);
    const series = await db.query.events.findFirst({ where });
    expect(series).toMatchObject({ ...saved, orgId: stayingAoId });
  });
});
