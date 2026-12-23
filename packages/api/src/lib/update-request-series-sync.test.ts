/**
 * An approved map update request writes event rows directly, outside
 * event.crupdate. These tests check that a series' current and future dates
 * follow each request: regenerated on a schedule change, otherwise only the
 * changed fields are rewritten.
 */

import { and, asc, eq, gte, inArray, lt, or, schema, sql } from "@acme/db";
import { afterEach, describe, expect, it } from "vitest";

import { createAdminSession } from "../testing";
import type { Context } from "../shared";
import { db, getOrCreateF3NationOrg, uniqueId } from "../__tests__/test-utils";
import {
  createEventInstancesForSeries,
  loadSeriesSnapshot,
  syncFutureInstancesAfterSeriesEdit,
} from "./cascade-service";
import {
  handleCreateEvent,
  handleCreateLocationAndEvent,
  handleDeleteAO,
  handleDeleteEvent,
  handleEditEvent,
  handleMoveAOToDifferentLocation,
  handleMoveAOToDifferentRegion,
  handleMoveAOToNewLocation,
  handleMoveEventToDifferentAO,
  handleMoveEventToNewAO,
  handleMoveEventToNewLocation,
} from "./update-request-handlers";

const ctx = { db, session: null } as Context;

const today = () => new Date().toISOString().split("T")[0]!;

// Every fixture hangs off a region created here, or is an event type or tag
// created here. Each is recorded as soon as it is inserted; afterEach removes
// it with everything beneath it, including the AOs, locations, events and
// dates the request handlers create inside those regions.
const created = {
  userIds: [] as number[],
  regionIds: [] as number[],
  eventTypeIds: [] as number[],
  eventTagIds: [] as number[],
};

afterEach(async () => {
  const regionIds = created.regionIds.splice(0);
  const eventTypeIds = created.eventTypeIds.splice(0);
  const eventTagIds = created.eventTagIds.splice(0);

  if (regionIds.length > 0) {
    const orgIds = [
      ...regionIds,
      ...(
        await db
          .select({ id: schema.orgs.id })
          .from(schema.orgs)
          .where(inArray(schema.orgs.parentId, regionIds))
      ).map(({ id }) => id),
    ];
    const eventIds = (
      await db
        .select({ id: schema.events.id })
        .from(schema.events)
        .where(inArray(schema.events.orgId, orgIds))
    ).map(({ id }) => id);
    const instanceIds = (
      await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(
          eventIds.length > 0
            ? or(
                inArray(schema.eventInstances.orgId, orgIds),
                inArray(schema.eventInstances.seriesId, eventIds),
              )
            : inArray(schema.eventInstances.orgId, orgIds),
        )
    ).map(({ id }) => id);

    if (instanceIds.length > 0) {
      await db
        .delete(schema.eventInstancesXEventTypes)
        .where(
          inArray(
            schema.eventInstancesXEventTypes.eventInstanceId,
            instanceIds,
          ),
        );
      await db
        .delete(schema.eventTagsXEventInstances)
        .where(
          inArray(schema.eventTagsXEventInstances.eventInstanceId, instanceIds),
        );
      await db
        .delete(schema.eventInstances)
        .where(inArray(schema.eventInstances.id, instanceIds));
    }
    if (eventIds.length > 0) {
      await db
        .delete(schema.eventsXEventTypes)
        .where(inArray(schema.eventsXEventTypes.eventId, eventIds));
      await db
        .delete(schema.eventTagsXEvents)
        .where(inArray(schema.eventTagsXEvents.eventId, eventIds));
      await db.delete(schema.events).where(inArray(schema.events.id, eventIds));
    }
    await db
      .update(schema.orgs)
      .set({ defaultLocationId: null })
      .where(inArray(schema.orgs.id, orgIds));
    await db
      .delete(schema.locations)
      .where(inArray(schema.locations.orgId, orgIds));
    await db
      .delete(schema.orgs)
      .where(inArray(schema.orgs.id, orgIds.slice(regionIds.length)));
    await db.delete(schema.orgs).where(inArray(schema.orgs.id, regionIds));
  }
  const userIds = created.userIds.splice(0);
  if (userIds.length)
    await db.delete(schema.users).where(inArray(schema.users.id, userIds));
  if (eventTypeIds.length > 0) {
    await db
      .delete(schema.eventTypes)
      .where(inArray(schema.eventTypes.id, eventTypeIds));
  }
  if (eventTagIds.length > 0) {
    await db
      .delete(schema.eventTags)
      .where(inArray(schema.eventTags.id, eventTagIds));
  }
});

const createRegionAndAo = async () => {
  const nation = await getOrCreateF3NationOrg();
  const [region] = await db
    .insert(schema.orgs)
    .values({
      name: `Sync Region ${uniqueId()}`,
      orgType: "region",
      parentId: nation.id,
      isActive: true,
    })
    .returning();
  created.regionIds.push(region!.id);
  const [ao] = await db
    .insert(schema.orgs)
    .values({
      name: `Sync AO ${uniqueId()}`,
      orgType: "ao",
      parentId: region!.id,
      isActive: true,
    })
    .returning();
  const [location] = await db
    .insert(schema.locations)
    .values({
      name: `Sync Location ${uniqueId()}`,
      orgId: region!.id,
      isActive: true,
      latitude: 35.5,
      longitude: -80.5,
    })
    .returning();
  return { region: region!, ao: ao!, location: location! };
};

const createEventType = async () => {
  const [eventType] = await db
    .insert(schema.eventTypes)
    .values({
      name: `Sync EventType ${uniqueId()}`,
      eventCategory: "first_f",
      isActive: true,
    })
    .returning();
  created.eventTypeIds.push(eventType!.id);
  return eventType!;
};

/** A weekly Wednesday series with a year of dates from today and one past date. */
const createSeries = async () => {
  const { region, ao, location } = await createRegionAndAo();
  const eventType = await createEventType();
  const [series] = await db
    .insert(schema.events)
    .values({
      name: "The Pony Show",
      orgId: ao.id,
      locationId: location.id,
      dayOfWeek: "wednesday",
      startDate: "2024-04-03",
      startTime: "0530",
      endTime: "0615",
      recurrencePattern: "weekly",
      recurrenceInterval: 1,
      indexWithinInterval: 1,
      isActive: true,
      isPrivate: false,
      highlight: false,
    })
    .returning();
  await db
    .insert(schema.eventsXEventTypes)
    .values({ eventId: series!.id, eventTypeId: eventType.id });
  await createEventInstancesForSeries(
    db,
    {
      ...series!,
      meta: null,
      eventTypeIds: [eventType.id],
    },
    1,
  );
  const [past] = await db
    .insert(schema.eventInstances)
    .values({
      name: series!.name,
      orgId: ao.id,
      locationId: location.id,
      seriesId: series!.id,
      startDate: "2024-04-03",
      startTime: "0530",
      endTime: "0615",
      isActive: true,
      isPrivate: false,
      highlight: false,
    })
    .returning();
  return { series: series!, past: past!, region, ao, location, eventType };
};

const futureInstances = (seriesId: number) =>
  db
    .select()
    .from(schema.eventInstances)
    .where(
      and(
        eq(schema.eventInstances.seriesId, seriesId),
        gte(schema.eventInstances.startDate, today()),
      ),
    )
    .orderBy(asc(schema.eventInstances.startDate));

const editRequest = (
  eventId: number,
  regionId: number,
  overrides: Partial<Parameters<typeof handleEditEvent>[1]> = {},
): Parameters<typeof handleEditEvent>[1] => ({
  id: crypto.randomUUID(),
  requestType: "edit_event",
  submittedBy: "editor@example.com",
  originalRegionId: regionId,
  originalEventId: eventId,
  eventName: "The Pony Show",
  eventDayOfWeek: "wednesday",
  eventStartTime: "0515",
  eventEndTime: "0615",
  eventStartDate: "2024-04-03",
  ...overrides,
});

describe("approved edit_event request", () => {
  it("moves every future date to the new start time and leaves past dates alone", async () => {
    const { series, past, region } = await createSeries();

    await handleEditEvent(ctx, editRequest(series.id, region.id));

    const future = await futureInstances(series.id);
    expect(future.length).toBeGreaterThan(40);
    expect(new Set(future.map((i) => i.startTime))).toEqual(new Set(["0515"]));

    const [pastAfter] = await db
      .select({ startTime: schema.eventInstances.startTime })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, past.id));
    expect(pastAfter?.startTime).toBe("0530");
  });

  it("keeps the time on a date marked different-time", async () => {
    const { series, region } = await createSeries();
    const [, exceptionDate] = await futureInstances(series.id);
    await db
      .update(schema.eventInstances)
      .set({
        startTime: "0600",
        endTime: "0700",
        seriesException: "different-time",
      })
      .where(eq(schema.eventInstances.id, exceptionDate!.id));

    await handleEditEvent(ctx, editRequest(series.id, region.id));

    const future = await futureInstances(series.id);
    const byId = new Map(future.map((i) => [i.id, i]));
    expect(byId.get(exceptionDate!.id)).toMatchObject({
      startTime: "0600",
      endTime: "0700",
    });
    expect(
      future
        .filter((i) => i.id !== exceptionDate!.id)
        .every((i) => i.startTime === "0515"),
    ).toBe(true);
  });

  it("regenerates future dates on the new day when the day of week changes", async () => {
    const { series, region, eventType } = await createSeries();
    const before = await futureInstances(series.id);

    await handleEditEvent(
      ctx,
      editRequest(series.id, region.id, {
        eventDayOfWeek: "friday",
        eventStartTime: "0530",
      }),
    );

    const after = await futureInstances(series.id);
    expect(after.length).toBeGreaterThan(40);
    expect(
      after.every(
        (i) => new Date(`${i.startDate}T12:00:00Z`).getUTCDay() === 5,
      ),
    ).toBe(true);
    const oldIds = before.map((i) => i.id);
    const stillThere = await db
      .select({ id: schema.eventInstances.id })
      .from(schema.eventInstances)
      .where(inArray(schema.eventInstances.id, oldIds));
    expect(stillThere).toEqual([]);

    const types = await db
      .select({ eventTypeId: schema.eventInstancesXEventTypes.eventTypeId })
      .from(schema.eventInstancesXEventTypes)
      .where(
        eq(schema.eventInstancesXEventTypes.eventInstanceId, after[0]!.id),
      );
    expect(types).toEqual([{ eventTypeId: eventType.id }]);
  });

  it("gives future dates the new event types", async () => {
    const { series, past, region, eventType } = await createSeries();
    const newType = await createEventType();

    await handleEditEvent(
      ctx,
      editRequest(series.id, region.id, {
        eventStartTime: "0530",
        eventTypeIds: [newType.id],
      }),
    );

    const future = await futureInstances(series.id);
    const links = await db
      .select()
      .from(schema.eventInstancesXEventTypes)
      .where(
        inArray(schema.eventInstancesXEventTypes.eventInstanceId, [
          ...future.map((i) => i.id),
          past.id,
        ]),
      );
    const futureIds = new Set(future.map((i) => i.id));
    expect(
      links
        .filter((l) => futureIds.has(l.eventInstanceId))
        .every((l) => l.eventTypeId === newType.id),
    ).toBe(true);
    expect(links.filter((l) => futureIds.has(l.eventInstanceId))).toHaveLength(
      future.length,
    );
    // The past date never had a type link and still has none.
    expect(links.filter((l) => l.eventInstanceId === past.id)).toEqual([]);
    expect(eventType.id).not.toBe(newType.id);
  });

  it("rewrites a changed name, description and end time on every future date", async () => {
    const { series, past, region } = await createSeries();

    await handleEditEvent(
      ctx,
      editRequest(series.id, region.id, {
        eventName: "Renamed",
        eventDescription: "New description",
        eventStartTime: "0530",
        eventEndTime: "0645",
      }),
    );

    const future = await futureInstances(series.id);
    expect(future.length).toBeGreaterThan(40);
    expect(
      future.every(
        (i) =>
          i.name === "Renamed" &&
          i.description === "New description" &&
          i.endTime === "0645",
      ),
    ).toBe(true);
    const [pastAfter] = await db
      .select()
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, past.id));
    expect(pastAfter).toMatchObject({
      name: "The Pony Show",
      description: null,
      endTime: "0615",
    });
  });

  it("keeps a hand-edited name on a date without an exception when only the time changes", async () => {
    const { series, region } = await createSeries();
    const [, drifted] = await futureInstances(series.id);
    await db
      .update(schema.eventInstances)
      .set({ name: "Hand Edited" })
      .where(eq(schema.eventInstances.id, drifted!.id));

    await handleEditEvent(ctx, editRequest(series.id, region.id));

    const [after] = await db
      .select()
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, drifted!.id));
    expect(after).toMatchObject({
      name: "Hand Edited",
      startTime: "0515",
      seriesException: null,
    });
  });

  it("keeps the event types on a closed date when the series' types change", async () => {
    const { series, region, eventType } = await createSeries();
    const newType = await createEventType();
    const [open, closed] = await futureInstances(series.id);
    await db
      .update(schema.eventInstances)
      .set({ seriesException: "closed" })
      .where(eq(schema.eventInstances.id, closed!.id));

    await handleEditEvent(
      ctx,
      editRequest(series.id, region.id, {
        eventStartTime: "0530",
        eventTypeIds: [newType.id],
      }),
    );

    const typesOf = async (instanceId: number) =>
      (
        await db
          .select({
            eventTypeId: schema.eventInstancesXEventTypes.eventTypeId,
          })
          .from(schema.eventInstancesXEventTypes)
          .where(
            eq(schema.eventInstancesXEventTypes.eventInstanceId, instanceId),
          )
      ).map(({ eventTypeId }) => eventTypeId);
    expect(await typesOf(closed!.id)).toEqual([eventType.id]);
    expect(await typesOf(open!.id)).toEqual([newType.id]);
  });

  it("leaves future dates alone when an inactive series is edited", async () => {
    const { series, region } = await createSeries();
    await db
      .update(schema.events)
      .set({ isActive: false })
      .where(eq(schema.events.id, series.id));

    await handleEditEvent(ctx, editRequest(series.id, region.id));

    const future = await futureInstances(series.id);
    expect(new Set(future.map((i) => i.startTime))).toEqual(new Set(["0530"]));
  });
});

describe("approved edit_event request on a one-off", () => {
  it("gives a one-off that becomes a series dates from today, even when it started years ago", async () => {
    const { region, ao, location: loc } = await createRegionAndAo();
    const [oneOff] = await db
      .insert(schema.events)
      .values({
        name: "Old One-Off",
        orgId: ao.id,
        locationId: loc.id,
        startDate: "2020-01-01",
        startTime: "0530",
        endTime: "0615",
        isActive: true,
        isPrivate: false,
        highlight: false,
      })
      .returning();

    await handleEditEvent(
      ctx,
      editRequest(oneOff!.id, region.id, {
        eventName: "Old One-Off",
        eventStartDate: "2020-01-01",
      }),
    );

    const dates = await instancesOf(oneOff!.id);
    expect(dates.length).toBeGreaterThan(150);
    expect(dates.every((i) => i.startDate >= today())).toBe(true);
    expect(dates.every((i) => isWednesday(i.startDate))).toBe(true);
  });
});

describe("approved move_event_to_different_ao request", () => {
  it("moves future dates to the new AO and location", async () => {
    const { series, past, region, ao, location } = await createSeries();
    const destination = await createRegionAndAo();

    await handleMoveEventToDifferentAO(ctx, {
      id: crypto.randomUUID(),
      requestType: "move_event_to_different_ao",
      submittedBy: "editor@example.com",
      originalEventId: series.id,
      originalAoId: ao.id,
      originalRegionId: region.id,
      newAoId: destination.ao.id,
      newLocationId: destination.location.id,
    });

    const future = await futureInstances(series.id);
    expect(
      future.every(
        (i) =>
          i.orgId === destination.ao.id &&
          i.locationId === destination.location.id,
      ),
    ).toBe(true);

    const [pastAfter] = await db
      .select()
      .from(schema.eventInstances)
      .where(
        and(
          eq(schema.eventInstances.id, past.id),
          lt(schema.eventInstances.startDate, today()),
        ),
      );
    expect(pastAfter).toMatchObject({ orgId: ao.id, locationId: location.id });
  });
});

const instancesOf = (seriesId: number) =>
  db
    .select()
    .from(schema.eventInstances)
    .where(eq(schema.eventInstances.seriesId, seriesId))
    .orderBy(asc(schema.eventInstances.startDate));

const isWednesday = (date: string) =>
  new Date(`${date}T12:00:00Z`).getUTCDay() === 3;

const location = {
  locationLat: 36.1,
  locationLng: -86.7,
  locationAddress: "100 Main Street",
  locationCity: "Nashville",
  locationState: "TN",
  locationZip: "37201",
  locationCountry: "US",
};

describe("approved create requests", () => {
  it("create_event generates the new series' dates from today with its event types", async () => {
    const { region, ao, location: loc, eventType } = await createSeries();

    const { eventId } = await handleCreateEvent(ctx, {
      id: crypto.randomUUID(),
      requestType: "create_event",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalAoId: ao.id,
      originalLocationId: loc.id,
      eventName: "Brand New Beatdown",
      eventDayOfWeek: "wednesday",
      eventStartTime: "0600",
      eventEndTime: "0645",
      eventTypeIds: [eventType.id],
    });

    const dates = await instancesOf(eventId!);
    expect(dates.length).toBeGreaterThan(150);
    expect(dates[0]!.startDate >= today()).toBe(true);
    expect(dates.every((i) => isWednesday(i.startDate))).toBe(true);
    expect(dates[0]).toMatchObject({
      name: "Brand New Beatdown",
      orgId: ao.id,
      locationId: loc.id,
      startTime: "0600",
      endTime: "0645",
      isActive: true,
    });
    const types = await db
      .select({ eventTypeId: schema.eventInstancesXEventTypes.eventTypeId })
      .from(schema.eventInstancesXEventTypes)
      .where(
        eq(schema.eventInstancesXEventTypes.eventInstanceId, dates[0]!.id),
      );
    expect(types).toEqual([{ eventTypeId: eventType.id }]);
  });

  it("create_ao_and_location_and_event generates the new series' dates", async () => {
    const { region } = await createRegionAndAo();
    const eventType = await createEventType();

    const { eventId, aoId, locationId } = await handleCreateLocationAndEvent(
      ctx,
      {
        id: crypto.randomUUID(),
        requestType: "create_ao_and_location_and_event",
        submittedBy: "editor@example.com",
        originalRegionId: region.id,
        aoName: `New AO ${uniqueId()}`,
        eventName: "Brand New Beatdown",
        eventDayOfWeek: "wednesday",
        eventStartTime: "0600",
        eventEndTime: "0645",
        eventTypeIds: [eventType.id],
        ...location,
      },
    );

    const dates = await instancesOf(eventId!);
    expect(dates.length).toBeGreaterThan(150);
    expect(dates[0]!.startDate >= today()).toBe(true);
    expect(dates[0]).toMatchObject({
      orgId: aoId,
      locationId,
      startTime: "0600",
    });
  });
});

describe("approved delete requests", () => {
  it("delete_event deactivates the series' dates from today on and leaves past dates alone", async () => {
    const { series, past, region } = await createSeries();

    await handleDeleteEvent(ctx, {
      id: crypto.randomUUID(),
      requestType: "delete_event",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalEventId: series.id,
    });

    const future = await futureInstances(series.id);
    expect(future.length).toBeGreaterThan(40);
    expect(future.every((i) => !i.isActive)).toBe(true);
    const [pastAfter] = await db
      .select({ isActive: schema.eventInstances.isActive })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, past.id));
    expect(pastAfter?.isActive).toBe(true);
  });

  it("delete_ao deactivates its series' dates from today on and leaves other AOs alone", async () => {
    const { series, past, region, ao } = await createSeries();
    const other = await createSeries();

    await handleDeleteAO(ctx, {
      id: crypto.randomUUID(),
      requestType: "delete_ao",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalAoId: ao.id,
    });

    const future = await futureInstances(series.id);
    expect(future.every((i) => !i.isActive)).toBe(true);
    const [pastAfter] = await db
      .select({ isActive: schema.eventInstances.isActive })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, past.id));
    expect(pastAfter?.isActive).toBe(true);
    const otherFuture = await futureInstances(other.series.id);
    expect(otherFuture.every((i) => i.isActive)).toBe(true);
  });

  it("delete_ao also deactivates a future date of its series that was moved to another AO", async () => {
    const { series, region, ao } = await createSeries();
    const other = await createRegionAndAo();
    const [, movedDate] = await futureInstances(series.id);
    await db
      .update(schema.eventInstances)
      .set({ orgId: other.ao.id })
      .where(eq(schema.eventInstances.id, movedDate!.id));

    const request = {
      id: crypto.randomUUID(),
      requestType: "delete_ao" as const,
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalAoId: ao.id,
    };
    await expect(handleDeleteAO(ctx, request)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(
      await db
        .select({ active: schema.orgs.isActive })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, ao.id)),
    ).toEqual([{ active: true }]);
    expect((await futureInstances(series.id)).every((i) => i.isActive)).toBe(
      true,
    );

    await handleDeleteAO(
      { ...ctx, session: await createAdminSession() },
      request,
    );

    const [movedAfter] = await db
      .select({ isActive: schema.eventInstances.isActive })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, movedDate!.id));
    expect(movedAfter?.isActive).toBe(false);
  });

  it("delete_ao deactivates a future date of another AO's series that was moved to it", async () => {
    const { region, ao } = await createSeries();
    const other = await createSeries();
    const [, movedIn] = await futureInstances(other.series.id);
    await db
      .update(schema.eventInstances)
      .set({ orgId: ao.id })
      .where(eq(schema.eventInstances.id, movedIn!.id));

    await handleDeleteAO(ctx, {
      id: crypto.randomUUID(),
      requestType: "delete_ao",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalAoId: ao.id,
    });

    const otherFuture = await futureInstances(other.series.id);
    expect(otherFuture.find((i) => i.id === movedIn!.id)?.isActive).toBe(false);
    expect(
      otherFuture.filter((i) => i.id !== movedIn!.id).every((i) => i.isActive),
    ).toBe(true);
  });
});

describe("approved AO location moves", () => {
  it("move_ao_to_new_location moves the AO's future dates to the new location", async () => {
    const { series, past, region, ao, location: oldLoc } = await createSeries();

    const { locationId } = await handleMoveAOToNewLocation(ctx, {
      id: crypto.randomUUID(),
      requestType: "move_ao_to_new_location",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalAoId: ao.id,
      originalLocationId: oldLoc.id,
      ...location,
    });

    const future = await futureInstances(series.id);
    expect(future.length).toBeGreaterThan(40);
    expect(future.every((i) => i.locationId === locationId)).toBe(true);
    const [pastAfter] = await db
      .select({ locationId: schema.eventInstances.locationId })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, past.id));
    expect(pastAfter?.locationId).toBe(oldLoc.id);
  });

  it("move_ao_to_different_location moves future dates but keeps a date marked with an exception", async () => {
    const { series, region, ao, location: oldLoc } = await createSeries();
    const destination = await createRegionAndAo();
    const elsewhere = await createRegionAndAo();
    const [, exceptionDate] = await futureInstances(series.id);
    await db
      .update(schema.eventInstances)
      .set({
        locationId: elsewhere.location.id,
        seriesException: "miscellaneous",
      })
      .where(eq(schema.eventInstances.id, exceptionDate!.id));

    await handleMoveAOToDifferentLocation(ctx, {
      id: crypto.randomUUID(),
      requestType: "move_ao_to_different_location",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalAoId: ao.id,
      originalLocationId: oldLoc.id,
      newLocationId: destination.location.id,
    });

    const future = await futureInstances(series.id);
    const byId = new Map(future.map((i) => [i.id, i]));
    expect(byId.get(exceptionDate!.id)?.locationId).toBe(elsewhere.location.id);
    expect(
      future
        .filter((i) => i.id !== exceptionDate!.id)
        .every((i) => i.locationId === destination.location.id),
    ).toBe(true);
  });
});

describe("approved move_ao_to_different_region request", () => {
  it("moves future dates to the AO's copied location and leaves past dates alone", async () => {
    const { series, past, region, ao, location: oldLoc } = await createSeries();
    const destination = await createRegionAndAo();
    const elsewhere = await createRegionAndAo();
    const [, exceptionDate] = await futureInstances(series.id);
    await db
      .update(schema.eventInstances)
      .set({
        locationId: elsewhere.location.id,
        seriesException: "miscellaneous",
      })
      .where(eq(schema.eventInstances.id, exceptionDate!.id));

    await handleMoveAOToDifferentRegion(ctx, {
      id: crypto.randomUUID(),
      requestType: "move_ao_to_different_region",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalAoId: ao.id,
      newRegionId: destination.region.id,
    });

    const [moved] = await db
      .select({ locationId: schema.events.locationId })
      .from(schema.events)
      .where(eq(schema.events.id, series.id));
    expect(moved?.locationId).not.toBe(oldLoc.id);

    const future = await futureInstances(series.id);
    expect(future.length).toBeGreaterThan(40);
    const byId = new Map(future.map((i) => [i.id, i]));
    expect(byId.get(exceptionDate!.id)?.locationId).toBe(elsewhere.location.id);
    expect(
      future
        .filter((i) => i.id !== exceptionDate!.id)
        .every((i) => i.locationId === moved?.locationId),
    ).toBe(true);
    const [pastAfter] = await db
      .select({ locationId: schema.eventInstances.locationId })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, past.id));
    expect(pastAfter?.locationId).toBe(oldLoc.id);
  });

  it("moves each series' future dates to its own copied location when the AO has two", async () => {
    const {
      series,
      region,
      ao,
      location: oldLoc,
      eventType,
    } = await createSeries();
    const [oldLoc2] = await db
      .insert(schema.locations)
      .values({
        name: `Sync Location ${uniqueId()}`,
        orgId: region.id,
        isActive: true,
        latitude: 35.6,
        longitude: -80.6,
      })
      .returning();
    const [series2] = await db
      .insert(schema.events)
      .values({
        name: "The Other Show",
        orgId: ao.id,
        locationId: oldLoc2!.id,
        dayOfWeek: "friday",
        startDate: "2024-04-05",
        startTime: "0530",
        endTime: "0615",
        recurrencePattern: "weekly",
        recurrenceInterval: 1,
        indexWithinInterval: 1,
        isActive: true,
        isPrivate: false,
        highlight: false,
      })
      .returning();
    await createEventInstancesForSeries(
      db,
      { ...series2!, meta: null, eventTypeIds: [eventType.id] },
      1,
    );
    const destination = await createRegionAndAo();

    await handleMoveAOToDifferentRegion(ctx, {
      id: crypto.randomUUID(),
      requestType: "move_ao_to_different_region",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalAoId: ao.id,
      newRegionId: destination.region.id,
    });

    const moved = await db
      .select({ id: schema.events.id, locationId: schema.events.locationId })
      .from(schema.events)
      .where(inArray(schema.events.id, [series.id, series2!.id]));
    const newLoc = new Map(moved.map((e) => [e.id, e.locationId]));
    const newLoc1 = newLoc.get(series.id);
    const newLoc2 = newLoc.get(series2!.id);
    expect(newLoc1).not.toBe(newLoc2);
    expect([oldLoc.id, oldLoc2!.id]).not.toContain(newLoc1);
    expect([oldLoc.id, oldLoc2!.id]).not.toContain(newLoc2);

    const future1 = await futureInstances(series.id);
    const future2 = await futureInstances(series2!.id);
    expect(future1.length).toBeGreaterThan(0);
    expect(future2.length).toBeGreaterThan(0);
    expect(future1.every((i) => i.locationId === newLoc1)).toBe(true);
    expect(future2.every((i) => i.locationId === newLoc2)).toBe(true);
  });
});

describe("approved move_event_to_new_* requests", () => {
  it("move_event_to_new_ao moves future dates to the new AO and location and leaves past dates alone", async () => {
    const { series, past, region, ao, location: oldLoc } = await createSeries();

    const { aoId, locationId } = await handleMoveEventToNewAO(ctx, {
      id: crypto.randomUUID(),
      requestType: "move_event_to_new_ao",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalEventId: series.id,
      originalAoId: ao.id,
      originalLocationId: oldLoc.id,
      newLocationId: null,
      aoName: `Moved AO ${uniqueId()}`,
      ...location,
    });

    const future = await futureInstances(series.id);
    expect(future.length).toBeGreaterThan(40);
    expect(
      future.every((i) => i.orgId === aoId && i.locationId === locationId),
    ).toBe(true);
    const [pastAfter] = await db
      .select()
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, past.id));
    expect(pastAfter).toMatchObject({ orgId: ao.id, locationId: oldLoc.id });
  });

  it("move_event_to_new_location moves future dates to the new location and leaves past dates alone", async () => {
    const { series, past, region, location: oldLoc } = await createSeries();

    const { locationId } = await handleMoveEventToNewLocation(ctx, {
      id: crypto.randomUUID(),
      requestType: "move_event_to_new_location",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalEventId: series.id,
      originalLocationId: oldLoc.id,
      ...location,
    });

    const future = await futureInstances(series.id);
    expect(future.length).toBeGreaterThan(40);
    expect(future.every((i) => i.locationId === locationId)).toBe(true);
    const [pastAfter] = await db
      .select({ locationId: schema.eventInstances.locationId })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, past.id));
    expect(pastAfter?.locationId).toBe(oldLoc.id);
  });
});

describe("create_event while an AO move holds the AO", () => {
  it("waits for the AO lock before inserting the series", async () => {
    const { region, ao, location: loc, eventType } = await createSeries();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let aoLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      aoLocked = resolve;
    });
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: schema.orgs.id })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, ao.id))
        .for("no key update");
      aoLocked();
      await gate;
    });

    const waitForLock = async () => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const waiting = await db.execute(
          sql`SELECT pid FROM pg_stat_activity
              WHERE datname = current_database()
                AND wait_event_type = 'Lock'
                AND pid <> pg_backend_pid()`,
        );
        if (waiting.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("handleCreateEvent never waited on the AO lock");
    };

    await locked;
    const creating = handleCreateEvent(ctx, {
      id: crypto.randomUUID(),
      requestType: "create_event",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalAoId: ao.id,
      originalLocationId: loc.id,
      eventName: "Locked Beatdown",
      eventDayOfWeek: "wednesday",
      eventStartTime: "0600",
      eventEndTime: "0645",
      eventStartDate: today(),
      eventTypeIds: [eventType.id],
    });

    try {
      await waitForLock();
      release();
      await holder;
      const { eventId } = await creating;
      if (eventId == null) throw new Error("Expected a created event");
      const dates = await instancesOf(eventId);
      expect(dates.length).toBeGreaterThan(0);
      expect(dates.every((date) => date.orgId === ao.id)).toBe(true);
    } finally {
      release();
      await Promise.allSettled([holder, creating]);
    }
  }, 20_000);
});

describe("series that start in the future", () => {
  it("create_event with a later start date schedules four years from that start", async () => {
    const { region, ao, location: loc, eventType } = await createSeries();
    const start = new Date();
    start.setUTCFullYear(start.getUTCFullYear() + 2);
    const startDate = start.toISOString().split("T")[0]!;

    const { eventId } = await handleCreateEvent(ctx, {
      id: crypto.randomUUID(),
      requestType: "create_event",
      submittedBy: "editor@example.com",
      originalRegionId: region.id,
      originalAoId: ao.id,
      originalLocationId: loc.id,
      eventName: "Future Beatdown",
      eventDayOfWeek: "wednesday",
      eventStartTime: "0600",
      eventEndTime: "0645",
      eventStartDate: startDate,
      eventTypeIds: [eventType.id],
    });

    const dates = await instancesOf(eventId!);
    expect(dates[0]!.startDate >= startDate).toBe(true);
    const lastYear = Number(dates.at(-1)!.startDate.slice(0, 4));
    expect(lastYear).toBeGreaterThanOrEqual(start.getUTCFullYear() + 3);
  });
});

describe("syncFutureInstancesAfterSeriesEdit", () => {
  it("preserves history and independent cancellations when clearing a series cutoff", async () => {
    const { series, past } = await createSeries();
    const original = await futureInstances(series.id);
    const [first, canceled, third] = original;
    if (!first || !canceled || !third) throw new Error("Missing dates");
    await db
      .update(schema.eventInstances)
      .set({ isActive: false })
      .where(eq(schema.eventInstances.id, canceled.id));
    await db
      .update(schema.eventInstances)
      .set({
        seriesException: "different-time",
        description: "Local note",
        preblast: "Bring gloves",
        backblast: "Workout notes",
      })
      .where(eq(schema.eventInstances.id, third.id));
    const edit = async (endDate: string | null) => {
      const before = await loadSeriesSnapshot(db, series.id);
      await db
        .update(schema.events)
        .set({ endDate, description: "Series note" })
        .where(eq(schema.events.id, series.id));
      await syncFutureInstancesAfterSeriesEdit(db, before!, ctx.session);
    };
    const [leader] = await db
      .insert(schema.users)
      .values({ email: `leader-${uniqueId()}@example.com` })
      .returning();
    created.userIds.push(leader!.id);
    const [assignment] = await db
      .insert(schema.attendance)
      .values({
        eventInstanceId: third.id,
        userId: leader!.id,
        attendanceType: "q",
        isPlanned: true,
      })
      .returning();
    const readAssignment = () =>
      db
        .select()
        .from(schema.attendance)
        .where(eq(schema.attendance.id, assignment!.id));
    await edit(first.startDate);
    const bounded = await futureInstances(series.id);
    expect(bounded[0]).toMatchObject({ id: first.id, isActive: true });
    expect(bounded[2]).toMatchObject({ id: third.id, isActive: false });
    expect(await readAssignment()).toEqual([assignment]);
    await edit("2024-04-02");
    const shortened = await futureInstances(series.id);
    expect(shortened.map((row) => row.id)).toEqual(
      original.map((row) => row.id),
    );
    expect(shortened.every((row) => !row.isActive)).toBe(true);
    expect(shortened[0]?.description).toBe("Series note");
    await edit(null);
    const expanded = await futureInstances(series.id);
    expect(expanded[0]).toMatchObject({ id: first.id, isActive: true });
    expect(expanded[1]).toMatchObject({ id: canceled.id, isActive: false });
    expect(expanded[2]).toMatchObject({
      id: third.id,
      isActive: true,
      description: "Local note",
      preblast: "Bring gloves",
      backblast: "Workout notes",
    });
    expect(await readAssignment()).toEqual([assignment]);
    expect(expanded.length).toBeGreaterThan(original.length);
    expect(new Set(expanded.map((row) => row.startDate)).size).toBe(
      expanded.length,
    );
    expect(
      await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, past.id)),
    ).toEqual([past]);
  });

  it("gives future dates a changed tag set and meta, and leaves past dates alone", async () => {
    const { series, past } = await createSeries();
    const [tag] = await db
      .insert(schema.eventTags)
      .values({ name: `Sync Tag ${uniqueId()}`, isActive: true })
      .returning();
    created.eventTagIds.push(tag!.id);
    const before = await loadSeriesSnapshot(db, series.id);

    await db
      .update(schema.events)
      .set({ meta: { note: "bring a ruck" } })
      .where(eq(schema.events.id, series.id));
    await db
      .insert(schema.eventTagsXEvents)
      .values({ eventId: series.id, eventTagId: tag!.id });
    await syncFutureInstancesAfterSeriesEdit(db, before!, ctx.session);

    const future = await futureInstances(series.id);
    expect(future.every((i) => isDeepEqualNote(i.meta))).toBe(true);
    const tagLinks = await db
      .select()
      .from(schema.eventTagsXEventInstances)
      .where(
        inArray(schema.eventTagsXEventInstances.eventInstanceId, [
          ...future.map((i) => i.id),
          past.id,
        ]),
      );
    expect(tagLinks).toHaveLength(future.length);
    expect(tagLinks.every((l) => l.eventTagId === tag!.id)).toBe(true);
  });

  it("finds no snapshot for a missing series, and an edit request for it changes nothing", async () => {
    expect(await loadSeriesSnapshot(db, 999999999)).toBeUndefined();
    const { region } = await createRegionAndAo();

    await expect(
      handleEditEvent(ctx, editRequest(999999999, region.id)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

const isDeepEqualNote = (meta: unknown) =>
  (meta as { note?: string } | null)?.note === "bring a ruck";
