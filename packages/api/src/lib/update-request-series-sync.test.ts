/**
 * An approved map update request rewrites a series row directly, outside
 * event.crupdate. These tests check that its current and future dates follow
 * the series the same way they do after a crupdate edit.
 */

import { and, asc, eq, gte, inArray, lt, schema } from "@acme/db";
import { describe, expect, it } from "vitest";

import type { Context } from "../shared";
import { db, getOrCreateF3NationOrg, uniqueId } from "../__tests__/test-utils";
import { createEventInstancesForSeries } from "./cascade-service";
import {
  handleEditEvent,
  handleMoveEventToDifferentAO,
} from "./update-request-handlers";

const ctx = { db, session: null } as Context;

const today = () => new Date().toISOString().split("T")[0]!;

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
