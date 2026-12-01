/**
 * Runs `pnpm db:repair:series-drift`'s real queries against the reset test
 * database and asserts the rows it finds and writes. It lives here because
 * this suite's global setup resets the test database before every run.
 */
import { eq, inArray, schema, sql } from "@acme/db";
import type { DriftOptions } from "@acme/db/repair-series-drift";
import {
  AUDIT_SOURCE,
  connectionDeps,
  findDrift,
  runRepair,
} from "@acme/db/repair-series-drift";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMixedOrgTree, db, uniqueId } from "./test-utils";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is not set");

const isoDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

const defaults: DriftOptions = {
  allSeries: false,
  skipLocation: false,
  skipName: false,
  skipAo: false,
};

describe("series drift repair against Postgres", () => {
  const client = postgres(testDatabaseUrl, { max: 1 });
  const orgIds: number[] = [];
  const locationIds: number[] = [];
  const seriesIds: number[] = [];
  const requestIds: string[] = [];
  const tag = uniqueId();

  let ao1: number;
  let ao2: number;
  let otherAo: number;
  let home: number;
  let away: number;
  const ids = {} as Record<
    "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "clean",
    number
  >;

  async function insertSeries(orgId: number, isActive = true) {
    const [row] = await db
      .insert(schema.events)
      .values({
        orgId,
        locationId: home,
        isActive,
        highlight: false,
        startDate: isoDay(-30),
        dayOfWeek: "monday",
        startTime: "0515",
        endTime: "0600",
        name: `Series ${tag}`,
      })
      .returning({ id: schema.events.id });
    if (!row) throw new Error("Missing series");
    seriesIds.push(row.id);
    return row.id;
  }

  async function insertDate(
    seriesId: number,
    values: Partial<typeof schema.eventInstances.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(schema.eventInstances)
      .values({
        seriesId,
        orgId: ao1,
        locationId: home,
        isActive: true,
        highlight: false,
        startDate: isoDay(7),
        startTime: "0515",
        endTime: "0600",
        name: `Series ${tag}`,
        ...values,
      })
      .returning({ id: schema.eventInstances.id });
    if (!row) throw new Error("Missing date");
    return row.id;
  }

  async function approve(
    regionId: number,
    target: { eventId?: number; aoId?: number },
    requestType: "edit_event" | "move_ao_to_new_location" = "edit_event",
  ) {
    const [row] = await db
      .insert(schema.updateRequests)
      .values({
        regionId,
        ...target,
        submittedBy: "repair-test",
        requestType,
        status: "approved",
      })
      .returning({ id: schema.updateRequests.id });
    if (!row) throw new Error("Missing update request");
    requestIds.push(row.id);
  }

  const read = (id: number) =>
    db
      .select()
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, id))
      .then(([row]) => row);

  const mine = async (options: Partial<DriftOptions> = {}) => {
    const all = Object.values(ids);
    const rows = await findDrift(client, { ...defaults, ...options });
    return rows.filter((row) => all.includes(row.id));
  };

  beforeAll(async () => {
    const tree = await createMixedOrgTree(orgIds);
    const region = tree.territoryBranch.region.id;
    ao1 = tree.territoryBranch.ao.id;
    ao2 = tree.directBranch.ao.id;
    otherAo = tree.unrelatedBranch.ao.id;
    const locations = await db
      .insert(schema.locations)
      .values([
        { orgId: region, name: `Home ${tag}`, isActive: true },
        { orgId: region, name: `Away ${tag}`, isActive: true },
      ])
      .returning({ id: schema.locations.id });
    [home, away] = locations.map(({ id }) => id) as [number, number];
    locationIds.push(home, away);

    // A series named by an approved event request, which also records its AO.
    const series = await insertSeries(ao1);
    await approve(region, { eventId: series, aoId: ao1 });
    ids.a = await insertDate(series, {
      startTime: "0530",
      endTime: "0615",
      locationId: away,
      name: "Q title",
    });
    ids.b = await insertDate(series, {
      seriesException: "different-time",
      startTime: "0600",
      endTime: "0645",
      orgId: ao2,
    });
    ids.c = await insertDate(series, {
      startDate: isoDay(-7),
      startTime: "0530",
    });
    ids.d = await insertDate(series, { isActive: false, startTime: "0530" });
    ids.clean = await insertDate(series, { startDate: isoDay(14) });

    // An inactive series with an approved request.
    const inactive = await insertSeries(ao1, false);
    await approve(region, { eventId: inactive });
    ids.e = await insertDate(inactive, { startTime: "0530" });

    // An active series with no request on it or its AO.
    const unrequested = await insertSeries(otherAo);
    ids.f = await insertDate(unrequested, {
      orgId: otherAo,
      startTime: "0530",
    });

    // Another series at that AO: the event request doesn't bring it in.
    const sibling = await insertSeries(ao1);
    ids.h = await insertDate(sibling, { startTime: "0530" });

    // A series in scope only through an AO-level request.
    const aoLevel = await insertSeries(ao2);
    await approve(region, { aoId: ao2 }, "move_ao_to_new_location");
    ids.g = await insertDate(aoLevel, { orgId: ao2, startTime: "0530" });
  });

  afterAll(async () => {
    await client.end();
    if (requestIds.length > 0) {
      await db
        .delete(schema.updateRequests)
        .where(inArray(schema.updateRequests.id, requestIds));
    }
    if (seriesIds.length > 0) {
      await db
        .delete(schema.eventInstances)
        .where(inArray(schema.eventInstances.seriesId, seriesIds));
      await db
        .delete(schema.events)
        .where(inArray(schema.events.id, seriesIds));
    }
    if (locationIds.length > 0) {
      await db
        .delete(schema.locations)
        .where(inArray(schema.locations.id, locationIds));
    }
    for (const id of orgIds.reverse()) {
      await db.delete(schema.orgs).where(eq(schema.orgs.id, id));
    }
  });

  it("finds future active dates of requested series, by the cascade's rules", async () => {
    const rows = await mine();
    expect(rows.sort((x, y) => x.id - y.id)).toEqual(
      [
        {
          id: ids.a,
          seriesId: expect.any(Number) as number,
          time: true,
          location: true,
          org: false,
          name: true,
        },
        // An exception date keeps its own time but follows the series' AO.
        {
          id: ids.b,
          seriesId: expect.any(Number) as number,
          time: false,
          location: false,
          org: true,
          name: false,
        },
        {
          id: ids.g,
          seriesId: expect.any(Number) as number,
          time: true,
          location: false,
          org: false,
          name: false,
        },
      ].sort((x, y) => x.id - y.id),
    );
  });

  it("widens to unrequested series with allSeries", async () => {
    const found = (await mine({ allSeries: true })).map(({ id }) => id);
    expect(found.sort()).toEqual([ids.a, ids.b, ids.f, ids.g, ids.h].sort());
  });

  it("leaves each skipped field out of the drift", async () => {
    const rows = await mine({
      skipLocation: true,
      skipName: true,
      skipAo: true,
    });
    expect(rows.map(({ id }) => id).sort()).toEqual([ids.a, ids.g].sort());
    expect(rows.find(({ id }) => id === ids.a)).toMatchObject({
      time: true,
      location: false,
      name: false,
    });
  });

  it("writes only the drifted fields and records the audit source", async () => {
    const before = {
      c: await read(ids.c),
      d: await read(ids.d),
      e: await read(ids.e),
      f: await read(ids.f),
      h: await read(ids.h),
    };

    const outcome = await runRepair(
      { ...defaults, apply: true, skipName: true },
      {
        database: "f3_test",
        isTTY: true,
        ...connectionDeps(client),
        confirm: () => Promise.resolve("f3_test"),
        print: () => undefined,
      },
    );
    expect(outcome).toBe("applied");

    expect(await read(ids.a)).toMatchObject({
      startTime: "0515",
      endTime: "0600",
      locationId: home,
      orgId: ao1,
      name: "Q title",
    });
    expect(await read(ids.b)).toMatchObject({
      seriesException: "different-time",
      startTime: "0600",
      endTime: "0645",
      orgId: ao1,
    });
    expect(await read(ids.g)).toMatchObject({ startTime: "0515" });
    expect(await read(ids.c)).toEqual(before.c);
    expect(await read(ids.d)).toEqual(before.d);
    expect(await read(ids.e)).toEqual(before.e);
    expect(await read(ids.f)).toEqual(before.f);
    expect(await read(ids.h)).toEqual(before.h);

    const history = await db.execute<{ changed_via: string | null }>(sql`
      SELECT changed_via FROM public_history.event_instances
      WHERE row_id = ${String(ids.a)} AND op = 'U'`);
    expect([...history].map((row) => row.changed_via)).toEqual([AUDIT_SOURCE]);

    expect(await mine({ skipName: true })).toEqual([]);
  });
});
