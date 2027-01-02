/**
 * Runs `pnpm db:repair:series-drift`'s real queries against the reset test
 * database and asserts the changes it plans and the rows it writes.
 */
import type { DayOfWeek } from "@acme/shared/app/enums";
import { and, asc, eq, inArray, schema, sql } from "@acme/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DriftOptions, RepairPlan } from "../scripts/series-drift-repair";
import {
  AUDIT_SOURCE,
  connectionDeps,
  findDrift,
  formatSummary,
  NO_OPTIONS,
  runRepair,
} from "../scripts/series-drift-repair";
import { createMixedOrgTree, db, uniqueId } from "./test-utils";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is not set");

/** The UTC calendar date `offset` days from today, as the repair counts it. */
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const WEEKDAYS: DayOfWeek[] = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];
const weekday = (offset: number) =>
  WEEKDAYS[new Date(`${day(offset)}T00:00:00Z`).getUTCDay()]!;

describe("series drift repair against Postgres", () => {
  const client = postgres(testDatabaseUrl, { max: 1 });
  const orgIds: number[] = [];
  const locationIds: number[] = [];
  const seriesIds: number[] = [];
  const requestIds: string[] = [];
  const tag = uniqueId();

  let userId: number;
  let region: number;
  let ao1: number;
  let ao2: number;
  let home: number;
  let away: number;
  let eventType: number | undefined;
  // A type an admin gave one exception date in place of the series'.
  let ownType: number | undefined;
  const series = {} as Record<
    "s" | "e" | "f" | "g" | "h" | "m" | "r" | "d" | "p" | "x",
    number
  >;
  const ids = {} as Record<
    | "t0"
    | "a"
    | "b"
    | "c"
    | "d"
    | "clean"
    | "e"
    | "f"
    | "g"
    | "h"
    | "r1"
    | "r2"
    | "r3"
    | "dd0"
    | "dd1"
    | "mv"
    | "p1"
    | "p2",
    number
  >;

  async function insertSeries(
    orgId: number,
    values: Partial<typeof schema.events.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(schema.events)
      .values({
        orgId,
        locationId: home,
        isActive: true,
        highlight: false,
        startDate: day(-28),
        dayOfWeek: weekday(0),
        startTime: "0515",
        endTime: "0600",
        name: `Series ${tag}`,
        ...values,
      })
      .returning({ id: schema.events.id });
    if (!row) throw new Error("Missing series");
    seriesIds.push(row.id);
    return row.id;
  }

  async function insertDate(
    seriesId: number,
    values: Partial<typeof schema.eventInstances.$inferInsert> = {},
    types: number[] = [],
  ) {
    const [row] = await db
      .insert(schema.eventInstances)
      .values({
        seriesId,
        orgId: ao1,
        locationId: home,
        isActive: true,
        highlight: false,
        startDate: day(0),
        startTime: "0515",
        endTime: "0600",
        name: `Series ${tag}`,
        ...values,
      })
      .returning({ id: schema.eventInstances.id });
    if (!row) throw new Error("Missing date");
    for (const eventTypeId of types) {
      await db
        .insert(schema.eventInstancesXEventTypes)
        .values({ eventInstanceId: row.id, eventTypeId });
    }
    return row.id;
  }

  async function approve(
    target: { eventId?: number; aoId?: number },
    requestType:
      | "edit_event"
      | "create_event"
      | "delete_event"
      | "move_ao_to_new_location" = "edit_event",
  ) {
    const [row] = await db
      .insert(schema.updateRequests)
      .values({
        regionId: region,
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

  const typesOf = async (id: number) =>
    (
      await db
        .select({ id: schema.eventInstancesXEventTypes.eventTypeId })
        .from(schema.eventInstancesXEventTypes)
        .where(eq(schema.eventInstancesXEventTypes.eventInstanceId, id))
    ).map((row) => row.id);

  /** A series' active dates, earliest first. */
  const datesOf = (seriesId: number) =>
    db
      .select({
        id: schema.eventInstances.id,
        startDate: schema.eventInstances.startDate,
      })
      .from(schema.eventInstances)
      .where(
        and(
          eq(schema.eventInstances.seriesId, seriesId),
          eq(schema.eventInstances.isActive, true),
        ),
      )
      .orderBy(asc(schema.eventInstances.startDate));

  /** The plan, limited to this suite's series. */
  const mine = async (
    options: Partial<DriftOptions> = {},
  ): Promise<RepairPlan> => {
    const all = Object.values(series);
    const plan = await findDrift(client, { ...NO_OPTIONS, ...options });
    const keep = <T extends { seriesId: number }>(rows: T[]) =>
      rows.filter((row) => all.includes(row.seriesId));
    return {
      drifted: keep(plan.drifted),
      missing: keep(plan.missing),
      offSchedule: keep(plan.offSchedule),
      deleted: keep(plan.deleted),
      held: keep(plan.held),
    };
  };

  const sorted = (values: number[]) => [...values].sort((x, y) => x - y);
  const driftedIds = (plan: RepairPlan) =>
    sorted(plan.drifted.map(({ id }) => id));

  beforeAll(async () => {
    const [user] = await db
      .insert(schema.users)
      .values({ email: `drift-${tag}@example.com` })
      .returning({ id: schema.users.id });
    if (!user) throw new Error("Missing synthetic member");
    userId = user.id;
    const tree = await createMixedOrgTree(orgIds);
    region = tree.territoryBranch.region.id;
    ao1 = tree.territoryBranch.ao.id;
    ao2 = tree.directBranch.ao.id;
    const otherAo = tree.unrelatedBranch.ao.id;
    const locations = await db
      .insert(schema.locations)
      .values([
        { orgId: region, name: `Home ${tag}`, isActive: true },
        { orgId: region, name: `Away ${tag}`, isActive: true },
      ])
      .returning({ id: schema.locations.id });
    [home, away] = locations.map(({ id }) => id) as [number, number];
    locationIds.push(home, away);
    const [type] = await db
      .insert(schema.eventTypes)
      .values({ name: `Repair ${tag}`, eventCategory: "first_f" })
      .returning({ id: schema.eventTypes.id });
    if (!type) throw new Error("Missing event type");
    eventType = type.id;
    const [own] = await db
      .insert(schema.eventTypes)
      .values({ name: `Repair own ${tag}`, eventCategory: "first_f" })
      .returning({ id: schema.eventTypes.id });
    if (!own) throw new Error("Missing event type");
    ownType = own.id;

    // A weekly series named by an approved event request, which also records
    // its AO, with a date every week from today through four weeks out.
    series.s = await insertSeries(ao1);
    await db
      .insert(schema.eventsXEventTypes)
      .values({ eventId: series.s, eventTypeId: eventType });
    await approve({ eventId: series.s, aoId: ao1 });
    ids.t0 = await insertDate(series.s, {}, [eventType]);
    ids.a = await insertDate(series.s, {
      startDate: day(7),
      startTime: "0530",
      endTime: "0615",
      locationId: away,
      name: "Q title",
      description: "custom",
    });
    ids.b = await insertDate(
      series.s,
      {
        startDate: day(14),
        seriesException: "different-time",
        startTime: "0600",
        endTime: "0645",
        orgId: ao2,
        description: "own",
      },
      [own.id],
    );
    ids.c = await insertDate(series.s, {
      startDate: day(-7),
      startTime: "0530",
    });
    ids.d = await insertDate(series.s, {
      startDate: day(21),
      isActive: false,
      startTime: "0530",
    });
    ids.clean = await insertDate(series.s, { startDate: day(28) }, [eventType]);

    // A date an admin moved to another day without an exception.
    ids.mv = await insertDate(series.s, { startDate: day(9) }, [eventType]);

    // An inactive series whose request didn't delete it.
    series.e = await insertSeries(ao1, { isActive: false });
    await approve({ eventId: series.e });
    ids.e = await insertDate(series.e, { startTime: "0530" });

    // An active series with no request on it or its AO.
    series.f = await insertSeries(otherAo);
    ids.f = await insertDate(series.f, { orgId: otherAo, startTime: "0530" });

    // A series in scope only through an AO-level request.
    series.g = await insertSeries(ao2);
    await approve({ aoId: ao2 }, "move_ao_to_new_location");
    ids.g = await insertDate(series.g, { orgId: ao2, startTime: "0530" });

    // Another series at series s's AO: the event request doesn't bring it in.
    series.h = await insertSeries(ao1);
    ids.h = await insertDate(series.h, { startTime: "0530" });

    // A series created through a map request, with no dates at all.
    series.m = await insertSeries(ao1, { startDate: day(0), endDate: day(21) });
    await db
      .insert(schema.eventsXEventTypes)
      .values({ eventId: series.m, eventTypeId: eventType });
    await approve({ eventId: series.m }, "create_event");

    // A series moved to the next weekday whose dates stayed on the old one.
    series.r = await insertSeries(ao1, {
      dayOfWeek: weekday(1),
      startDate: day(-27),
    });
    await approve({ eventId: series.r });
    ids.r1 = await insertDate(series.r);
    ids.r2 = await insertDate(series.r, { startDate: day(7) });
    ids.r3 = await insertDate(series.r, {
      startDate: day(14),
      seriesException: "closed",
    });

    // A workout deleted through a map request whose dates stayed active.
    series.d = await insertSeries(ao1, { isActive: false });
    await approve({ eventId: series.d }, "delete_event");
    ids.dd0 = await insertDate(series.d, { startDate: day(-7) });
    ids.dd1 = await insertDate(series.d, { startDate: day(7) });

    // A series postponed to start after its latest date.
    series.p = await insertSeries(ao1, {
      startDate: day(35),
      endDate: day(49),
    });
    await approve({ eventId: series.p });
    ids.p1 = await insertDate(series.p);
    ids.p2 = await insertDate(series.p, { startDate: day(7) });

    // A series whose end date moved later than its dates.
    series.x = await insertSeries(ao1, { endDate: day(21) });
    await approve({ eventId: series.x });
    await insertDate(series.x);
    await insertDate(series.x, { startDate: day(7) });
  });

  afterAll(async () => {
    await client.end();
    if (requestIds.length > 0) {
      await db
        .delete(schema.updateRequests)
        .where(inArray(schema.updateRequests.id, requestIds));
    }
    if (seriesIds.length > 0) {
      const dates = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(inArray(schema.eventInstances.seriesId, seriesIds));
      const dateIds = dates.map(({ id }) => id);
      if (dateIds.length > 0) {
        await db
          .delete(schema.eventInstancesXEventTypes)
          .where(
            inArray(schema.eventInstancesXEventTypes.eventInstanceId, dateIds),
          );
        await db
          .delete(schema.eventInstances)
          .where(inArray(schema.eventInstances.id, dateIds));
      }
      await db
        .delete(schema.eventsXEventTypes)
        .where(inArray(schema.eventsXEventTypes.eventId, seriesIds));
      await db
        .delete(schema.events)
        .where(inArray(schema.events.id, seriesIds));
    }
    await db.delete(schema.users).where(eq(schema.users.id, userId));
    for (const id of [eventType, ownType]) {
      if (id === undefined) continue;
      await db.delete(schema.eventTypes).where(eq(schema.eventTypes.id, id));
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

  it("plans every kind of change by the cascade's rules", async () => {
    const plan = await mine();
    expect(plan.drifted.find(({ id }) => id === ids.a)).toEqual({
      id: ids.a,
      startDate: day(7),
      sourceAo: ao1,
      targetAo: ao1,
      seriesId: series.s,
      time: true,
      location: true,
      name: true,
      description: true,
      eventTypes: true,
    });
    expect(plan.drifted.some(({ id }) => id === ids.b)).toBe(false);
    expect(plan.held).toContainEqual({
      id: ids.b,
      seriesId: series.s,
      action: "update",
      reason: "exception",
    });
    expect(driftedIds(plan)).toEqual(sorted([ids.a, ids.g]));
    expect(
      plan.missing.map(({ seriesId, startDate }) => [seriesId, startDate]),
    ).toEqual([
      [series.m, day(0)],
      [series.m, day(7)],
      [series.m, day(14)],
      [series.m, day(21)],
      [series.r, day(1)],
      [series.r, day(8)],
      [series.p, day(35)],
      [series.p, day(42)],
      [series.p, day(49)],
      [series.x, day(14)],
      [series.x, day(21)],
    ]);
    // Series s's moved date is left alone: most of its dates are on schedule.
    expect(plan.offSchedule.map(({ id }) => id)).toEqual([
      ids.r1,
      ids.r2,
      ids.p1,
      ids.p2,
    ]);
    expect(plan.deleted.map(({ id }) => id)).toEqual([ids.dd1]);
  });

  it("widens to every series with allSeries", async () => {
    const plan = await mine({ allSeries: true });
    expect(driftedIds(plan)).toEqual(sorted([ids.a, ids.f, ids.g, ids.h]));
    expect(sorted(plan.deleted.map(({ id }) => id))).toEqual(
      sorted([ids.e, ids.dd1]),
    );
  });

  it("leaves each skipped field and the schedule alone", async () => {
    const plan = await mine({
      skipLocation: true,
      skipName: true,
      skipAo: true,
      skipDescription: true,
      skipEventTypes: true,
      skipSchedule: true,
    });
    expect(driftedIds(plan)).toEqual(sorted([ids.a, ids.g]));
    expect(plan.drifted.find(({ id }) => id === ids.a)).toMatchObject({
      time: true,
      location: false,
      name: false,
      description: false,
      eventTypes: false,
    });
    expect(plan.missing).toEqual([]);
    expect(plan.offSchedule).toEqual([]);
    expect(plan.deleted.map(({ id }) => id)).toEqual([ids.dd1]);
  });

  it("turns off only the field each skip flag names", async () => {
    // The default plan's drifted dates, written out from the fixtures.
    const fields = {
      time: false,
      location: false,
      name: false,
      description: false,
      eventTypes: false,
    };
    const drifted = () => [
      {
        ...fields,
        id: ids.a,
        startDate: day(7),
        sourceAo: ao1,
        targetAo: ao1,
        seriesId: series.s,
        time: true,
        location: true,
        name: true,
        description: true,
        eventTypes: true,
      },

      {
        ...fields,
        startDate: day(0),
        sourceAo: ao2,
        targetAo: ao2,
        id: ids.g,
        seriesId: series.g,
        time: true,
      },
    ];
    const schedule = {
      missing: [
        [series.m, day(0)],
        [series.m, day(7)],
        [series.m, day(14)],
        [series.m, day(21)],
        [series.r, day(1)],
        [series.r, day(8)],
        [series.p, day(35)],
        [series.p, day(42)],
        [series.p, day(49)],
        [series.x, day(14)],
        [series.x, day(21)],
      ],
      offSchedule: [ids.r1, ids.r2, ids.p1, ids.p2],
      deleted: [ids.dd1],
    };
    const shape = (plan: RepairPlan) => ({
      drifted: [...plan.drifted].sort((x, y) => x.id - y.id),
      missing: plan.missing.map(({ seriesId, startDate }) => [
        seriesId,
        startDate,
      ]),
      offSchedule: plan.offSchedule.map(({ id }) => id),
      deleted: plan.deleted.map(({ id }) => id),
    });
    const cases = [
      ["skipLocation", "location"],
      ["skipName", "name"],
      ["skipDescription", "description"],
      ["skipEventTypes", "eventTypes"],
    ] as const;
    for (const [option, field] of cases) {
      // The flag clears its own field on every date and nothing else; a date
      // left with no drifted field drops out.
      const expected = drifted()
        .map((row) => ({ ...row, [field]: false }))
        .filter((row) =>
          Object.keys(fields).some((f) => row[f as keyof typeof fields]),
        );
      expect({ option, plan: shape(await mine({ [option]: true })) }).toEqual({
        option,
        plan: { ...schedule, drifted: expected },
      });
    }

    expect(shape(await mine({ skipSchedule: true }))).toEqual({
      drifted: drifted(),
      missing: [],
      offSchedule: [],
      deleted: [ids.dd1],
    });
  });

  it.each([
    ["q", true],
    ["co_q", false],
    ["pax", true],
  ] as const)(
    "rejects %s added on another connection after preview",
    async (attendanceType, isPlanned) => {
      const preview = await findDrift(client, NO_OPTIONS);
      const before = await read(ids.r1);
      await db
        .insert(schema.attendance)
        .values({ userId, eventInstanceId: ids.r1, isPlanned, attendanceType });
      try {
        const changed = await findDrift(client, NO_OPTIONS);
        expect(changed.held.find((d) => d.id === ids.r1)?.reason).toBe(
          attendanceType === "pax" ? "attendance" : "Q or Co-Q",
        );
        await expect(
          connectionDeps(client).inTransaction(async (repair) => {
            await repair(NO_OPTIONS, preview);
          }),
        ).rejects.toThrow(/differ from the dry run/);
        expect(await read(ids.r1)).toEqual(before);
        expect(await datesOf(series.m)).toEqual([]);
        expect([
          ...(await client`SELECT attendance_type FROM attendance WHERE event_instance_id=${ids.r1}`),
        ]).toEqual([{ attendance_type: attendanceType }]);
      } finally {
        await db
          .delete(schema.attendance)
          .where(eq(schema.attendance.eventInstanceId, ids.r1));
      }
    },
  );

  it("reports an AO-only difference as a hold unless skipped", async () => {
    await client`UPDATE event_instances SET org_id=${ao2} WHERE id=${ids.t0}`;
    try {
      const preview = await mine();
      expect(preview.held).toContainEqual({
        id: ids.t0,
        seriesId: series.s,
        reason: "different AO",
        action: "update",
      });
      expect(driftedIds(preview)).not.toContain(ids.t0);
      const skipped = await mine({ skipAo: true });
      expect(skipped.held.map((d) => d.id)).not.toContain(ids.t0);
      expect(driftedIds(skipped)).not.toContain(ids.t0);
    } finally {
      await client`UPDATE event_instances SET org_id=${ao1} WHERE id=${ids.t0}`;
    }
  });

  it("holds a different host without an exception even when AO drift is skipped", async () => {
    await client`UPDATE event_instances SET org_id=${ao1} WHERE id=${ids.g}`;
    try {
      const plan = await mine({ skipAo: true });
      expect(plan.held).toEqual([
        {
          id: ids.g,
          seriesId: series.g,
          action: "update",
          reason: "different AO",
        },
      ]);
      expect(driftedIds(plan)).not.toContain(ids.g);
    } finally {
      await client`UPDATE event_instances SET org_id=${ao2} WHERE id=${ids.g}`;
    }
  });

  it("does not hold a workout for JSON null in rich blast fields", async () => {
    await client`UPDATE event_instances
      SET preblast_rich='null'::jsonb, backblast_rich='null'::jsonb
      WHERE id=${ids.g}`;
    try {
      const plan = await mine();
      expect(driftedIds(plan)).toContain(ids.g);
      expect(plan.held.map(({ id }) => id)).not.toContain(ids.g);
    } finally {
      await client`UPDATE event_instances
        SET preblast_rich=NULL, backblast_rich=NULL WHERE id=${ids.g}`;
    }
  });

  it("rejects a preblast added to a field repair after preview", async () => {
    const preview = await findDrift(client, NO_OPTIONS);
    await client`UPDATE event_instances SET preblast='notice' WHERE id=${ids.g}`;
    try {
      await expect(
        connectionDeps(client).inTransaction(async (repair) => {
          await repair(NO_OPTIONS, preview);
        }),
      ).rejects.toThrow(/differ from the dry run/);
      expect(await read(ids.g)).toMatchObject({
        preblast: "notice",
        startTime: "0530",
      });
    } finally {
      await client`UPDATE event_instances SET preblast=NULL WHERE id=${ids.g}`;
    }
  });

  it("rechecks a Q signup committed while the repair waits for the workout lock", async () => {
    const preview = await findDrift(client, NO_OPTIONS);
    const writer = postgres(testDatabaseUrl, { max: 1 });
    const observer = postgres(testDatabaseUrl, { max: 1 });

    let result: Promise<unknown> | undefined;
    try {
      const [repairSession] = await client<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      await writer.begin(async (tx) => {
        await tx`INSERT INTO attendance (user_id,event_instance_id,is_planned,attendance_type)
          VALUES (${userId},${ids.r1},true,'q')`;
        const [signup] = await tx<
          { pid: number }[]
        >`SELECT pg_backend_pid() AS pid`;
        result = connectionDeps(client)
          .inTransaction(async (repair) => {
            await repair(NO_OPTIONS, preview);
            throw new Error("Accepted a stale preview");
          })
          .catch((error: unknown) => error);
        await vi.waitFor(
          async () => {
            const waiting = await observer`SELECT 1 FROM pg_stat_activity
            WHERE pid = ${repairSession!.pid} AND wait_event_type = 'Lock'
              AND ${signup!.pid} = ANY(pg_blocking_pids(pid))`;
            expect(waiting).toHaveLength(1);
          },
          { timeout: 3000 },
        );
      });
      expect(await result).toHaveProperty(
        "message",
        expect.stringMatching(/differ from the dry run/),
      );
      expect((await read(ids.r1))?.isActive).toBe(true);
    } finally {
      await result;
      await Promise.all([writer.end(), observer.end()]);
      await client`DELETE FROM attendance WHERE user_id=${userId} AND event_instance_id=${ids.r1}`;
    }
  });

  it("blocks concurrent attendance and series AO changes until the repair transaction ends", async () => {
    const preview = await findDrift(client, NO_OPTIONS);
    const writer = postgres(testDatabaseUrl, { max: 1 });
    try {
      await expect(
        connectionDeps(client).inTransaction(async (repair) => {
          await repair(NO_OPTIONS, preview);
          await expect(
            writer.begin(async (tx) => {
              await tx`SET LOCAL lock_timeout = '150ms'`;
              await tx`INSERT INTO attendance (user_id,event_instance_id,is_planned) VALUES (${userId},${ids.r1},true)`;
            }),
          ).rejects.toMatchObject({ code: "55P03" });
          await expect(
            writer.begin(async (tx) => {
              await tx`SET LOCAL lock_timeout = '150ms'`;
              await tx`UPDATE events SET org_id = ${ao2} WHERE id = ${series.m}`;
              throw new Error("Series AO was not locked");
            }),
          ).rejects.toMatchObject({ code: "55P03" });
          throw new Error("Rollback lock probe");
        }),
      ).rejects.toThrow("Rollback lock probe");
      expect((await read(ids.r1))?.isActive).toBe(true);
    } finally {
      await writer.end();
    }
  });

  it("rejects a changed workout date even when the same fields still drift", async () => {
    const options = { ...NO_OPTIONS, skipSchedule: true };
    const preview = await findDrift(client, options);
    await client`UPDATE event_instances SET start_date=${day(8)} WHERE id=${ids.g}`;
    try {
      await expect(
        connectionDeps(client).inTransaction(async (repair) => {
          await repair(options, preview);
          throw new Error("Accepted a moved date");
        }),
      ).rejects.toThrow(/differ from the dry run/);
      expect((await read(ids.g))?.startDate).toBe(day(8));
    } finally {
      await client`UPDATE event_instances SET start_date=${day(0)} WHERE id=${ids.g}`;
    }
  });

  it("rejects a coordinated host and series move before deactivation", async () => {
    const preview = await findDrift(client, NO_OPTIONS);
    const move = async (ao: number) => {
      await client`UPDATE events SET org_id=${ao} WHERE id=${series.d}`;
      await client`UPDATE event_instances SET org_id=${ao} WHERE id=${ids.dd1}`;
    };
    await move(ao2);
    try {
      await expect(
        connectionDeps(client).inTransaction(async (repair) => {
          await repair(NO_OPTIONS, preview);
          throw new Error("Accepted a new host");
        }),
      ).rejects.toThrow(/differ from the dry run/);
      expect(await read(ids.dd1)).toMatchObject({ orgId: ao2, isActive: true });
    } finally {
      await move(ao1);
    }
  });

  it("rejects a new destination AO even when the missing dates are identical", async () => {
    const preview = await findDrift(client, NO_OPTIONS);
    await client`UPDATE events SET org_id=${ao2} WHERE id=${series.m}`;
    try {
      await expect(
        connectionDeps(client).inTransaction(async (repair) => {
          await repair(NO_OPTIONS, preview);
          throw new Error("Accepted a stale destination");
        }),
      ).rejects.toThrow(/differ from the dry run/);
      expect(await datesOf(series.m)).toEqual([]);
    } finally {
      await client`UPDATE events SET org_id=${ao1} WHERE id=${series.m}`;
    }
  });

  it("rolls back without writing when the plan changed since the dry run", async () => {
    const planned = await findDrift(client, NO_OPTIONS);
    // Fix one drifted date by hand after the dry run.
    await db
      .update(schema.eventInstances)
      .set({ startTime: "0515" })
      .where(eq(schema.eventInstances.id, ids.g));
    const keys = Object.keys(ids) as (keyof typeof ids)[];
    const before = await Promise.all(keys.map((key) => read(ids[key])));
    try {
      await expect(
        connectionDeps(client).inTransaction(async (repair) => {
          await repair(NO_OPTIONS, planned);
        }),
      ).rejects.toThrow(/differ from the dry run/);

      expect(await Promise.all(keys.map((key) => read(ids[key])))).toEqual(
        before,
      );
      expect(await datesOf(series.m)).toEqual([]);
      const history = await db.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM public_history.event_instances
        WHERE changed_via = ${AUDIT_SOURCE}
          AND row_id IN ${keys.map((key) => String(ids[key]))}`);
      expect([...history][0]?.n).toBe(0);
    } finally {
      await db
        .update(schema.eventInstances)
        .set({ startTime: "0530" })
        .where(eq(schema.eventInstances.id, ids.g));
    }
  });

  it("writes the planned changes and records the audit source", async () => {
    const weekly = {
      dayOfWeek: weekday(1),
      startDate: day(-27),
      endDate: day(15),
    };
    const withQ = await insertSeries(ao1, weekly);
    const changedHost = await insertSeries(ao2, weekly);
    const withException = await insertSeries(ao1, weekly);
    const blocked = [withQ, changedHost, withException];
    for (const id of blocked) {
      await approve({ eventId: id });
      for (const offset of [0, 7, 14]) {
        await insertDate(id, {
          startDate: day(offset),
          startTime: id === withException && offset === 7 ? "0545" : "0515",
          seriesException:
            id === withException && offset === 0 ? "different-time" : null,
        });
      }
    }
    const onNewSchedule = await insertDate(withException, {
      startDate: day(8),
      startTime: "0545",
    });
    const originals = await Promise.all(blocked.map(datesOf));
    const deferredId = originals[2]![1]!.id;
    const deferredBefore = await read(deferredId);
    await db.insert(schema.attendance).values({
      eventInstanceId: originals[0]![0]!.id,
      userId,
      isPlanned: true,
      attendanceType: "q",
    });
    const mixed = await insertSeries(ao1, { endDate: day(21) });
    await approve({ eventId: mixed });
    const recorded = await insertDate(mixed, {
      startDate: day(1),
      seriesSlotDate: day(0),
      startTime: "0600",
    });
    for (const offset of [9, 14, 21]) {
      await insertDate(mixed, { startDate: day(offset) });
    }
    const mixedBefore = await datesOf(mixed);
    const shortened = await insertSeries(ao1, { endDate: day(0) });
    await approve({ eventId: shortened });
    await insertDate(shortened);
    const beyond = await insertDate(shortened, { startDate: day(7) });
    const movedSeries = await insertSeries(ao1, { endDate: day(21) });
    await approve({ eventId: movedSeries });
    await insertDate(movedSeries, {
      startDate: day(-1),
      seriesSlotDate: day(0),
    });
    await insertDate(movedSeries, {
      startDate: day(-2),
      seriesSlotDate: day(7),
      isPrivate: true,
    });
    await insertDate(movedSeries, {
      startDate: day(-3),
      seriesSlotDate: day(14),
      isActive: false,
    });
    const protectedDates = [
      {
        id: await insertDate(shortened, {
          startDate: day(14),
          startTime: "0600",
        }),
        reason: "attendance",
      },
      {
        id: await insertDate(series.d, { startDate: day(21) }),
        reason: "Q or Co-Q",
      },
      {
        id: await insertDate(series.d, {
          startDate: day(28),
          seriesException: "closed",
        }),
        reason: "exception",
      },
      {
        id: await insertDate(shortened, { startDate: day(35), orgId: ao2 }),
        reason: "different AO",
      },
      {
        id: await insertDate(series.d, {
          startDate: day(42),
          seriesException: "miscellaneous",
        }),
        reason: "exception",
      },
    ];
    await db.insert(schema.attendance).values([
      { eventInstanceId: protectedDates[0]!.id, userId, isPlanned: false },
      {
        eventInstanceId: protectedDates[1]!.id,
        userId,
        isPlanned: true,
        attendanceType: "q",
      },
    ]);
    protectedDates.push(
      { id: recorded, reason: "moved" },
      {
        id: await insertDate(shortened, {
          startDate: day(15),
          seriesSlotDate: day(16),
        }),
        reason: "moved",
      },
      {
        id: await insertDate(shortened, { startDate: day(17), paxCount: 1 }),
        reason: "attendance",
      },
      {
        id: await insertDate(shortened, { startDate: day(18), fngCount: 1 }),
        reason: "attendance",
      },
    );
    for (const [i, blast] of [
      { preblast: "notice" },
      { backblast: "report" },
      { preblastRich: {} },
      { backblastRich: {} },
      { preblastTs: 1 },
      { backblastTs: 1 },
    ].entries()) {
      protectedDates.push({
        id: await insertDate(shortened, {
          startDate: day(49 + i * 7),
          ...blast,
        }),
        reason: "blast",
      });
    }
    const snapshot = () =>
      Promise.all(protectedDates.map(({ id }) => read(id)));
    const original = await snapshot();
    const preview = await findDrift(client, NO_OPTIONS);
    expect(driftedIds(preview)).toContain(onNewSchedule);
    expect(
      preview.missing
        .filter((d) => d.seriesId === movedSeries)
        .map((d) => d.startDate),
    ).toEqual([day(21)]);
    expect(formatSummary(preview, "would change")).toContain(
      "reschedule skipped (update) 1",
    );
    expect(preview.held.filter((d) => d.seriesId === withException)).toEqual([
      {
        id: originals[2]![0]!.id,
        seriesId: withException,
        action: "reschedule",
        reason: "exception",
      },
      {
        id: deferredId,
        seriesId: withException,
        action: "update",
        reason: "reschedule skipped",
      },
    ]);
    expect(preview.held.filter((d) => d.seriesId === withQ)).toEqual([
      {
        id: originals[0]![0]!.id,
        seriesId: withQ,
        action: "reschedule",
        reason: "Q or Co-Q",
      },
    ]);
    expect(preview.held.filter((d) => d.seriesId === changedHost)).toEqual(
      originals[1]!.map(({ id }) => ({
        id,
        seriesId: changedHost,
        action: "reschedule",
        reason: "different AO",
      })),
    );
    expect(
      preview.held.find((d) => d.id === protectedDates[0]!.id)?.action,
    ).toBe("off-schedule deactivation");
    expect(
      preview.held.find((d) => d.id === protectedDates[1]!.id)?.action,
    ).toBe("deleted-workout deactivation");
    for (const id of blocked) {
      expect(preview.missing.filter((d) => d.seriesId === id)).toEqual([]);
      expect(preview.offSchedule.filter((d) => d.seriesId === id)).toEqual([]);
      expect(formatSummary(preview, "would change")).toContain(
        `series ${id}: reschedule skipped; review manually`,
      );
    }
    expect(preview.offSchedule.filter((d) => d.seriesId === mixed)).toEqual([]);
    expect(preview.missing.filter((d) => d.seriesId === mixed)).toEqual([]);
    for (const { id, reason } of protectedDates) {
      expect(preview.held.find((d) => d.id === id)?.reason).toBe(reason);
    }
    const untouched = [
      "b",
      "c",
      "d",
      "e",
      "f",
      "h",
      "dd0",
      "r3",
      "mv",
    ] as const;
    const before = await Promise.all(untouched.map((key) => read(ids[key])));

    const outcome = await runRepair(
      { ...NO_OPTIONS, apply: true, skipName: true },
      {
        database: "f3_test",
        isTTY: true,
        ...connectionDeps(client),
        confirm: () => Promise.resolve("f3_test"),
        print: () => undefined,
      },
    );
    expect(outcome).toBe("applied");
    expect(await snapshot()).toEqual(original);
    expect(await read(onNewSchedule)).toMatchObject({ startTime: "0515" });
    expect(await read(deferredId)).toEqual(deferredBefore);
    expect(await Promise.all(blocked.map(datesOf))).toEqual(originals);
    expect(await datesOf(mixed)).toEqual(mixedBefore);
    expect((await datesOf(movedSeries)).map((d) => d.startDate)).toEqual([
      day(-2),
      day(-1),
      day(21),
    ]);
    const historyRows =
      await client`SELECT row_id FROM public_history.event_instances WHERE changed_via=${AUDIT_SOURCE} AND row_id=ANY(${protectedDates.map((d) => String(d.id))}::text[])`;
    expect([...historyRows]).toEqual([]);

    expect(await read(ids.a)).toMatchObject({
      startTime: "0515",
      endTime: "0600",
      locationId: home,
      orgId: ao1,
      name: "Q title",
      description: null,
    });
    expect(await typesOf(ids.a)).toEqual([eventType]);
    expect(await read(ids.b)).toMatchObject({
      seriesException: "different-time",
      startTime: "0600",
      endTime: "0645",
      orgId: ao2,
      description: "own",
    });
    // The exception date keeps the type an admin gave it.
    expect(await typesOf(ids.b)).toEqual([ownType]);
    expect(await read(ids.g)).toMatchObject({ startTime: "0515" });

    // Missing dates get the series' values and event types.
    const created = await datesOf(series.m);
    expect(created.map(({ startDate }) => startDate)).toEqual([
      day(0),
      day(7),
      day(14),
      day(21),
    ]);
    expect(await read(created[0]!.id)).toMatchObject({
      orgId: ao1,
      locationId: home,
      startTime: "0515",
      name: `Series ${tag}`,
      isActive: true,
    });
    expect(await typesOf(created[0]!.id)).toEqual([eventType]);

    // The rescheduled series moves to its new weekday; its closed date stays.
    expect((await datesOf(series.r)).map(({ startDate }) => startDate)).toEqual(
      [day(1), day(8), day(14)],
    );
    expect(await read(beyond)).toMatchObject({
      isActive: false,
      deactivatedBySeriesEnd: true,
    });
    expect(await read(ids.r1)).toMatchObject({
      isActive: false,
      deactivatedBySeriesEnd: false,
    });
    expect((await datesOf(series.p)).map(({ startDate }) => startDate)).toEqual(
      [day(35), day(42), day(49)],
    );
    expect((await datesOf(series.x)).map(({ startDate }) => startDate)).toEqual(
      [day(0), day(7), day(14), day(21)],
    );
    expect(await read(ids.dd1)).toMatchObject({ isActive: false });

    expect(await Promise.all(untouched.map((key) => read(ids[key])))).toEqual(
      before,
    );

    const history = await db.execute<{ changed_via: string | null }>(sql`
      SELECT changed_via FROM public_history.event_instances
      WHERE row_id = ${String(ids.a)} AND op = 'U'`);
    expect([...history].map((row) => row.changed_via)).toEqual([AUDIT_SOURCE]);

    expect(await mine({ skipName: true })).toEqual({
      held: preview.held.filter((d) =>
        Object.values(series).includes(d.seriesId),
      ),
      drifted: [],
      missing: [],
      offSchedule: [],
      deleted: [],
    });
  });
});
