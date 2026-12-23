import { ORPCError } from "@orpc/server";
import { z } from "zod";

import {
  aliasedTable,
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  lte,
  ne,
  notExists,
  schema,
  sql,
} from "@acme/db";
import type { SQL } from "@acme/db";
import type { AppDb } from "@acme/db/client";

import { getAncestorIdsByOrg } from "../../check-has-role-on-org";
import {
  BREAKDOWN_MAX_CREW,
  BREAKDOWN_MAX_PLACES,
  BREAKDOWN_MAX_POSTS,
  breakdownThroughDate,
  buildBreakdown,
} from "../../lib/breakdown";
import type {
  Breakdown,
  BreakdownCrewMember,
  BreakdownOrg,
  BreakdownPost,
} from "../../lib/breakdown";

/**
 * Beatdown Breakdown: the signed-in man's own year, in one call.
 * The rules are in docs/specs/me-beatdown-breakdown.md.
 */

/** F3 began in 2011: there is nothing to tell before it. */
export const BREAKDOWN_FIRST_YEAR = 2011;

export const breakdownInputSchema = z.object({
  year: z.coerce
    .number()
    .int()
    .min(BREAKDOWN_FIRST_YEAR)
    .describe(
      `The calendar year to tell, from ${BREAKDOWN_FIRST_YEAR} up to the current year (UTC).`,
    ),
  through: z.iso
    .date()
    .optional()
    .describe(
      "Tell the year as it stood at the end of this date (YYYY-MM-DD, within the year asked for) instead of as it stands today. A date later than today is treated as today.",
    ),
});

/**
 * The moment to tell a year as of: now, or the end of an earlier date in
 * that year when one is asked for. The year's own last day, once it has
 * passed, is the whole year, so it is told as of now and reads as complete.
 * `through` is a real date already: the input schema checks that.
 * @throws {ORPCError} BAD_REQUEST when the date is not a day of that year
 */
export const breakdownAsOf = (
  year: number,
  through: string | undefined,
  now: Date = new Date(),
): Date => {
  if (through === undefined) return now;
  if (!through.startsWith(`${year}-`)) {
    throw new ORPCError("BAD_REQUEST", {
      message: "`through` must be a date in the year asked for.",
    });
  }
  const today = now.toISOString().slice(0, 10);
  if (through >= today || through === `${year}-12-31`) return now;
  return new Date(`${through}T00:00:00Z`);
};

/**
 * The start date a man set on his own profile, when it is a real date. It
 * is free text in `users.meta`, so anything else counts as not set.
 */
export const startDateOverride = (meta: unknown): string | null => {
  if (typeof meta !== "object" || meta === null) return null;
  const raw = (meta as Record<string, unknown>).start_date_override;
  const parsed = z.iso.date().safeParse(raw);
  return parsed.success ? parsed.data : null;
};

const date = (what: string) => z.string().describe(`${what}, as YYYY-MM-DD.`);

const placeSchema = z.object({
  orgId: z.number().int().describe("The org he posted at: an AO, or a region."),
  name: z.string().describe("The org's name."),
  regionId: z
    .number()
    .int()
    .nullable()
    .describe("The region the org sits under, or is; null when it has none."),
  regionName: z.string().nullable().describe("That region's name."),
  posts: z.number().int().describe("His posts here in the year."),
  led: z
    .number()
    .int()
    .describe("His posts here in the year as the Q or a co-Q."),
  latitude: z
    .number()
    .nullable()
    .describe(
      "Latitude of the location most of his posts here met at; null when none had coordinates.",
    ),
  longitude: z.number().nullable().describe("That location's longitude."),
});

export const breakdownSchema = z.object({
  year: z.number().int().describe("The year this is the story of."),
  complete: z
    .boolean()
    .describe(
      "Whether the whole year was counted because it is over (UTC); false when `through` stops at an earlier date. Backblasts saved or edited later can still change the numbers.",
    ),
  throughDate: date(
    "The last date counted: the `through` date when one earlier than today was asked for, otherwise today (UTC), and never after December 31 of the year",
  ),
  user: z
    .object({
      id: z.number().int().describe("The caller's user id."),
      f3Name: z.string().nullable().describe("His F3 name."),
      avatarUrl: z.string().nullable().describe("His avatar, when he has one."),
    })
    .describe("The caller: a Breakdown is only ever his own."),
  totals: z
    .object({
      posts: z.number().int().describe("Workouts he attended in the year."),
      qs: z.number().int().describe("Of those, the ones he was the Q of."),
      coQs: z.number().int().describe("Of those, the ones he co-Q'd."),
      daysPosted: z
        .number()
        .int()
        .describe("Different dates in the year he posted on."),
      aos: z.number().int().describe("Different orgs he posted at."),
      regions: z.number().int().describe("Different regions those sit under."),
      paxMet: z
        .number()
        .int()
        .describe(
          "Different men who attended a non-private workout with him in the year.",
        ),
      minutes: z
        .number()
        .int()
        .describe(
          "Minutes he spent at those workouts: each one's recorded start to end time, or 60 where the times are missing, out of order or more than four hours apart.",
        ),
    })
    .describe("His headline numbers for the year."),
  lifetime: z
    .object({
      postsThroughYear: z
        .number()
        .int()
        .describe("All his posts ever, up to the last date counted."),
      firstPostDate: date("His first post ever")
        .nullable()
        .describe(
          "His first post, as YYYY-MM-DD; null if he had none by the last date counted.",
        ),
      firstPostAoName: z
        .string()
        .nullable()
        .describe("The name of the org that first post was at."),
      yearsIn: z
        .number()
        .int()
        .describe(
          "Which year of his this was, counted from the start date on his profile when he has set one and otherwise from his first post: 1 in the year he started, 0 in a year before it or if he had not started by the last date counted.",
        ),
      isFirstYear: z
        .boolean()
        .describe(
          "Whether this is the year he started: the year of the start date on his profile, or of his first post when he has set none.",
        ),
    })
    .describe("Where the year sits in all his time in F3."),
  previousYear: z
    .object({
      posts: z.number().int().describe("His posts in the year before."),
    })
    .describe("The year before, to set this one against."),
  months: z
    .array(z.number().int())
    .length(12)
    .describe("His posts in each month, January first."),
  weekdays: z
    .array(z.number().int())
    .length(7)
    .describe("His posts on each day of the week, Sunday first."),
  postDates: z
    .array(z.string())
    .describe("Every date he posted on, YYYY-MM-DD, oldest first, no repeats."),
  posts: z
    .array(
      z.object({
        date: z.string().describe("The date of the workout, YYYY-MM-DD."),
        orgId: z
          .number()
          .int()
          .describe(
            "The org the workout belongs to; described in places unless it falls past that list's cap.",
          ),
        attendanceType: z
          .enum(["pax", "q", "co_q"])
          .describe("Whether he attended, led, or co-led."),
        paxCount: z
          .number()
          .int()
          .nullable()
          .describe("The headcount on the backblast, when one was recorded."),
        startTime: z
          .string()
          .nullable()
          .describe(
            "When it started, as HHMM in the workout's own local time; null when not recorded that way.",
          ),
        title: z
          .string()
          .nullable()
          .describe("What the workout was called; null when it had no name."),
      }),
    )
    .describe(
      `Each of his posts in the year, oldest first, capped at ${BREAKDOWN_MAX_POSTS.toLocaleString("en-US")}. Totals count every post.`,
    ),
  streak: z
    .object({
      longestWeeks: z
        .number()
        .int()
        .describe(
          "His longest run of back-to-back Monday-to-Sunday weeks with a post.",
        ),
      bestWeekPosts: z.number().int().describe("The most posts in one week."),
    })
    .describe("How steadily he posted."),
  places: z
    .array(placeSchema)
    .max(BREAKDOWN_MAX_PLACES)
    .describe(
      `Where he posted, most posts first; at most ${BREAKDOWN_MAX_PLACES}.`,
    ),
  home: placeSchema
    .nullable()
    .describe("Where he posted most; null in a year with no posts."),
  crew: z
    .array(
      z.object({
        userId: z.number().int().describe("The other man's user id."),
        f3Name: z.string().nullable().describe("His F3 name."),
        avatarUrl: z.string().nullable().describe("His avatar."),
        together: z
          .number()
          .int()
          .describe(
            "Workouts in the year both attended, leaving out private ones and those of a private series.",
          ),
        dates: z
          .array(date("A workout both attended"))
          .max(BREAKDOWN_MAX_POSTS)
          .describe(
            `The date of each of those workouts as YYYY-MM-DD, oldest first: one entry per workout, so two on one day appear twice. Capped at the first ${BREAKDOWN_MAX_POSTS.toLocaleString("en-US")}, which \`together\` is not.`,
          ),
      }),
    )
    .max(BREAKDOWN_MAX_CREW)
    .describe(
      `The men he posted with most at non-private workouts, most first; at most ${BREAKDOWN_MAX_CREW}. Never includes contact details.`,
    ),
  leading: z
    .object({
      count: z.number().int().describe("Posts in the year as Q or co-Q."),
      firstEverDate: date("The first time he ever led")
        .nullable()
        .describe(
          "The first time he led, as YYYY-MM-DD; null if he had not by the last date counted.",
        ),
      firstThisYear: z
        .boolean()
        .describe("Whether the first time he ever led was in this year."),
      biggestPaxCount: z
        .number()
        .int()
        .nullable()
        .describe(
          "The largest recorded headcount at a workout he led in the year; null when none was recorded.",
        ),
    })
    .describe("His year as a leader."),
}) satisfies z.ZodType<Breakdown>;

/**
 * Read one man's year and work it out. It does no access check: callers must
 * pass the signed-in user's own id, because the result is his private
 * attendance history.
 *
 * The reads share one snapshot, so a backblast saved between two of them
 * cannot give a year whose parts describe different moments.
 */
export const fetchBreakdown = async (
  db: AppDb,
  userId: number,
  year: number,
  now: Date = new Date(),
): Promise<Breakdown> => {
  const today = now.toISOString().slice(0, 10);
  // Refused before anything is read
  if (year > Number(today.slice(0, 4))) {
    throw new ORPCError("BAD_REQUEST", {
      message: "That year hasn't started yet.",
    });
  }
  return db.transaction(
    (tx) => readBreakdown(tx as unknown as AppDb, userId, year, today),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
};

const readBreakdown = async (
  db: AppDb,
  userId: number,
  year: number,
  today: string,
): Promise<Breakdown> => {
  const yearStart = `${year}-01-01`;
  const previousStart = `${year - 1}-01-01`;
  const through = breakdownThroughDate(year, today);

  const [found] = await db
    .select({
      id: schema.users.id,
      f3Name: schema.users.f3Name,
      avatarUrl: schema.users.avatarUrl,
      meta: schema.users.meta,
    })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  if (!found) {
    throw new ORPCError("NOT_FOUND", { message: "User not found" });
  }
  // His meta is read for the start date only and is never returned
  const { meta, ...user } = found;

  const attendance = schema.attendance;
  const instance = schema.eventInstances;
  // A post: actual attendance at a live event, counted unless the event was
  // kept out of the stats on purpose. All up to the last date that has
  // happened, so a backblast dated ahead by mistake doesn't count early.
  const hisPosts = and(
    eq(attendance.userId, userId),
    eq(attendance.isPlanned, false),
    eq(instance.isActive, true),
    sql`(${instance.meta} ->> 'exclude_from_pax_vault') IS DISTINCT FROM 'true'`,
    lte(instance.startDate, through),
  );

  const hisPostsInYear = and(hisPosts, gte(instance.startDate, yearStart));

  const yearRows = await db
    .select({
      eventInstanceId: instance.id,
      date: instance.startDate,
      orgId: instance.orgId,
      attendanceType: attendance.attendanceType,
      paxCount: instance.paxCount,
      title: instance.name,
      startTime: instance.startTime,
      endTime: instance.endTime,
      locationId: instance.locationId,
      latitude: schema.locations.latitude,
      longitude: schema.locations.longitude,
    })
    .from(attendance)
    .innerJoin(instance, eq(instance.id, attendance.eventInstanceId))
    .leftJoin(schema.locations, eq(schema.locations.id, instance.locationId))
    .where(hisPostsInYear);

  const [history] = await db
    .select({
      postsBeforeYear: sql<number>`count(*) filter (where ${instance.startDate} < ${yearStart})::int`,
      previousYearPosts: sql<number>`count(*) filter (where ${instance.startDate} >= ${previousStart} and ${instance.startDate} < ${yearStart})::int`,
      firstLedDate: sql<
        string | null
      >`min(${instance.startDate}) filter (where ${attendance.attendanceType} <> 'pax')::text`,
    })
    .from(attendance)
    .innerJoin(instance, eq(instance.id, attendance.eventInstanceId))
    .where(hisPosts);

  const [first] = await db
    .select({ date: instance.startDate, orgId: instance.orgId })
    .from(attendance)
    .innerJoin(instance, eq(instance.id, attendance.eventInstanceId))
    .where(hisPosts)
    .orderBy(asc(instance.startDate), asc(instance.id))
    .limit(1);

  const posts: BreakdownPost[] = yearRows.map(
    ({ locationId, latitude, longitude, ...post }) => ({
      ...post,
      location:
        locationId !== null && latitude !== null && longitude !== null
          ? { id: locationId, latitude, longitude }
          : null,
    }),
  );

  const orgIds = [...new Set(posts.map((post) => post.orgId))];
  if (first && !orgIds.includes(first.orgId)) orgIds.push(first.orgId);
  const orgs = await fetchOrgsWithRegion(db, orgIds);

  // Who he posted with is only told from workouts that aren't private.
  // Making a series private updates only its current and future instances,
  // so an older one can still read as open: its series is checked too.
  const privateSeries = db
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.id, instance.seriesId),
        eq(schema.events.isPrivate, true),
      ),
    );
  const { crew, paxMet } = await fetchCrew(
    db,
    userId,
    and(
      hisPostsInYear,
      eq(instance.isPrivate, false),
      notExists(privateSeries),
    ),
  );

  return buildBreakdown({
    year,
    today,
    user,
    posts,
    orgs,
    history: {
      postsBeforeYear: history?.postsBeforeYear ?? 0,
      previousYearPosts: history?.previousYearPosts ?? 0,
      startDate: startDateOverride(meta),
      firstPostDate: first?.date ?? null,
      firstPostOrgId: first?.orgId ?? null,
      firstLedDate: history?.firstLedDate ?? null,
    },
    crew,
    paxMet,
  });
};

/**
 * Each org's name and the region it sits under. The region is found by
 * walking up the tree however deep it is: an AO's parent is usually its
 * region, but an event can also belong to a region itself.
 */
const fetchOrgsWithRegion = async (
  db: AppDb,
  orgIds: number[],
): Promise<Map<number, BreakdownOrg>> => {
  const result = new Map<number, BreakdownOrg>();
  if (orgIds.length === 0) return result;

  const ancestorsByOrg = await getAncestorIdsByOrg(db, orgIds);
  const allIds = new Set<number>(orgIds);
  for (const ancestors of ancestorsByOrg.values()) {
    for (const id of ancestors) allIds.add(id);
  }
  const rows = await db
    .select({
      id: schema.orgs.id,
      name: schema.orgs.name,
      orgType: schema.orgs.orgType,
    })
    .from(schema.orgs)
    .where(inArray(schema.orgs.id, [...allIds]));
  const byId = new Map(rows.map((row) => [row.id, row]));

  for (const orgId of orgIds) {
    const org = byId.get(orgId);
    if (!org) continue;
    // The org and its ancestors hold at most one region in a sound tree;
    // the lowest id keeps the answer the same if one ever holds two
    const region = [...(ancestorsByOrg.get(orgId) ?? [])]
      .sort((a, b) => a - b)
      .map((id) => byId.get(id))
      .find((candidate) => candidate?.orgType === "region");
    result.set(orgId, {
      id: org.id,
      name: org.name,
      regionId: region?.id ?? null,
      regionName: region?.name ?? null,
    });
  }
  return result;
};

/**
 * The men at his open workouts in the year, and how many of them there were.
 * One self-join, so the list of his workouts never travels as bind parameters.
 */
const fetchCrew = async (
  db: AppDb,
  userId: number,
  hisOpenPostsInYear: SQL | undefined,
): Promise<{ crew: BreakdownCrewMember[]; paxMet: number }> => {
  const other = aliasedTable(schema.attendance, "other_attendance");
  const together = sql<number>`count(*)::int`;
  const others = await db
    .select({ userId: other.userId, together })
    .from(schema.attendance)
    .innerJoin(
      schema.eventInstances,
      eq(schema.eventInstances.id, schema.attendance.eventInstanceId),
    )
    .innerJoin(
      other,
      and(
        eq(other.eventInstanceId, schema.attendance.eventInstanceId),
        eq(other.isPlanned, false),
        ne(other.userId, userId),
      ),
    )
    .where(hisOpenPostsInYear)
    .groupBy(other.userId)
    .orderBy(desc(together), asc(other.userId));

  const top = others.slice(0, BREAKDOWN_MAX_CREW);
  if (top.length === 0) return { crew: [], paxMet: 0 };
  const names = await db
    .select({
      id: schema.users.id,
      f3Name: schema.users.f3Name,
      avatarUrl: schema.users.avatarUrl,
    })
    .from(schema.users)
    .where(
      inArray(
        schema.users.id,
        top.map((member) => member.userId),
      ),
    );
  const byId = new Map(names.map((name) => [name.id, name]));

  // The days he shared with each of them, from the same workouts counted
  // above, so a man's dates number his count (up to the cap on dates).
  const shared = await db
    .select({
      userId: other.userId,
      date: schema.eventInstances.startDate,
    })
    .from(schema.attendance)
    .innerJoin(
      schema.eventInstances,
      eq(schema.eventInstances.id, schema.attendance.eventInstanceId),
    )
    .innerJoin(
      other,
      and(
        eq(other.eventInstanceId, schema.attendance.eventInstanceId),
        eq(other.isPlanned, false),
        inArray(
          other.userId,
          top.map((member) => member.userId),
        ),
      ),
    )
    .where(hisOpenPostsInYear)
    .orderBy(
      asc(schema.eventInstances.startDate),
      asc(schema.eventInstances.id),
    );
  const datesById = new Map<number, string[]>();
  for (const row of shared) {
    const dates = datesById.get(row.userId) ?? [];
    dates.push(row.date);
    datesById.set(row.userId, dates);
  }

  return {
    paxMet: others.length,
    crew: top.map((member) => ({
      userId: member.userId,
      f3Name: byId.get(member.userId)?.f3Name ?? null,
      avatarUrl: byId.get(member.userId)?.avatarUrl ?? null,
      together: member.together,
      dates: (datesById.get(member.userId) ?? []).slice(0, BREAKDOWN_MAX_POSTS),
    })),
  };
};
