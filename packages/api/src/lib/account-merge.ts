import { ORPCError } from "@orpc/server";
import { z } from "zod";

import type { AnyColumn, SQL } from "@acme/db";
import {
  aliasedTable,
  and,
  asc,
  authSchema,
  betterAuthSchema,
  count,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  lte,
  ne,
  notExists,
  notInArray,
  or,
  RETIRED_EMAIL_SQLSTATE,
  schema,
  sql,
} from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { reminderDeliveries, userPreferences } from "@acme/db/schema/schema";

import { REMINDER_KEYS } from "./reminders";
import { getPgError } from "./user";

const UNIQUE_VIOLATION_SQLSTATE = "23505";

export type MergeTx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];

/** Machine-readable reasons a merge is refused, in the error's `data.reason`. */
export const AccountMergeRefusal = {
  accountChanged: "account_changed",
  busy: "busy",
  dataChanged: "data_changed",
  emailNotFound: "email_not_found",
  keptEmailListedAsOld: "kept_email_listed_as_old",
  openRequest: "open_request",
  ownAccount: "own_account",
  slackIdentityLinked: "slack_identity_linked",
  stillReferenced: "still_referenced",
} as const;
type AccountMergeRefusal =
  (typeof AccountMergeRefusal)[keyof typeof AccountMergeRefusal];

export const refuseMerge = (
  code: "BAD_REQUEST" | "CONFLICT" | "PRECONDITION_FAILED",
  reason: AccountMergeRefusal,
  message: string,
  details: Record<string, unknown> = {},
) => new ORPCError(code, { message, data: { reason, ...details } });

/**
 * The email as the merge tables store it. They refuse surrounding spaces, but an
 * account whose email hasn't changed since the `users` trigger that trims it
 * was added can still hold them.
 */
export const withoutPadding = (email: string) => email.replace(/^ +| +$/g, "");

const comparableEmail = (email: string) => withoutPadding(email).toLowerCase();

/** An account pinned by both its id and the email it held when it was chosen. */
export interface MergeAccountRef {
  userId: number;
  email: string;
}

export interface MergeParams {
  kept: MergeAccountRef;
  olds: MergeAccountRef[];
  /** The merge request being completed, which doesn't block its own merge. */
  requestId?: number;
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

const PROFILE_FIELDS = [
  "f3Name",
  "firstName",
  "lastName",
  "phone",
  "homeRegionId",
  "avatarUrl",
  "emergencyContact",
  "emergencyPhone",
  "emergencyNotes",
] as const;

/** Profile fields the apps keep in `users.meta`. */
const META_PROFILE_FIELDS = [
  "start_date_override",
  "brought_by",
  "battle_buddy",
  "f3_name_origin",
  "my_f3_why",
] as const;

/** Keys of `users.meta` that hold another user's id, with no foreign key. */
const META_USER_REFERENCES = ["brought_by", "battle_buddy"] as const;

const itemSchema = z.object({
  userId: z.number().describe("The account that holds the item today."),
  label: z.string().describe("Human-readable name of the item."),
  count: z.number().describe("How many records the item stands for."),
});

const categorySchema = z.object({
  kept: z
    .array(itemSchema)
    .describe("Already on the kept account, and unchanged."),
  moving: z
    .array(itemSchema)
    .describe("Moves from an old account to the kept account."),
  deleted: z
    .array(itemSchema)
    .describe(
      "Deleted with the old account: a duplicate of an item that is kept or moves, or a record that never moves.",
    ),
});
type MergeCategory = z.infer<typeof categorySchema>;

const attendanceCountsSchema = z.object({
  attended: z.number().describe("Attendance records for past workouts."),
  planned: z.number().describe("Planned (pre-workout sign-up) records."),
  q: z.number().describe("How many of the records are as Q."),
  coQ: z.number().describe("How many of the records are as Co-Q."),
});

const accountSchema = z.object({
  userId: z.number().describe("F3 user ID."),
  email: z.string().describe("The account's email."),
  f3Name: z.string().nullable().describe("F3 name, or null if unset."),
});

export const mergeSummarySchema = z.object({
  keptAccount: accountSchema.describe("The account that stays."),
  oldAccounts: z
    .array(
      accountSchema.extend({
        lostProfileFields: z
          .array(z.enum([...PROFILE_FIELDS, ...META_PROFILE_FIELDS]))
          .describe(
            "Profile fields set on this account and empty on the kept one. They are not copied, so their values are lost.",
          ),
      }),
    )
    .describe("The accounts that are merged in and then deleted."),
  attendance: z
    .object({
      kept: attendanceCountsSchema.describe(
        "Already on the kept account, before any credit is copied.",
      ),
      moving: attendanceCountsSchema.describe("Moves to the kept account."),
      deleted: attendanceCountsSchema.describe(
        "Duplicates for a workout that is already covered. Their credit is not lost.",
      ),
      upgraded: z
        .number()
        .describe(
          "Records on the kept account that get higher Q or Co-Q credit from a duplicate.",
        ),
    })
    .describe("Attendance records per outcome."),
  roles: categorySchema.describe("Roles on regions, AOs and other orgs."),
  positions: categorySchema.describe("Positions held in orgs."),
  achievements: categorySchema.describe("Achievements awarded."),
  expansionRequests: categorySchema.describe("Requests to start a new region."),
  apiKeys: categorySchema.describe("API keys owned. They always move."),
  slackIdentities: categorySchema.describe(
    "Slack accounts linked to the user. They always move.",
  ),
  connections: categorySchema.describe(
    "Sign-in accounts, sessions, OAuth codes and tokens, and Strava connections. An old account's are always deleted.",
  ),
});
export type MergeSummary = z.infer<typeof mergeSummarySchema>;

interface RawItem {
  userId: number;
  label: string;
  /** Items with the same key are the same thing on two accounts. */
  key?: string;
  count?: number;
}

/**
 * Sorts items into what stays, moves and is deleted. For "dedupe", `rows` must
 * be in the order that decides which of several old copies moves.
 */
export const planItems = (
  rows: RawItem[],
  keptUserId: number,
  rule: "dedupe" | "move" | "delete",
): MergeCategory => {
  const plan: MergeCategory = { kept: [], moving: [], deleted: [] };
  const covered = new Set(
    rows.filter((row) => row.userId === keptUserId).map((row) => row.key),
  );
  for (const { userId, label, key, count: n = 1 } of rows) {
    const item = { userId, label, count: n };
    if (userId === keptUserId) plan.kept.push(item);
    else if (rule === "delete") plan.deleted.push(item);
    else if (rule === "move") plan.moving.push(item);
    else if (covered.has(key)) plan.deleted.push(item);
    else {
      covered.add(key);
      plan.moving.push(item);
    }
  }
  return plan;
};

// ---------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------

const attendanceColumns = {
  id: schema.attendance.id,
  userId: schema.attendance.userId,
  eventInstanceId: schema.attendance.eventInstanceId,
  isPlanned: schema.attendance.isPlanned,
  attendanceType: schema.attendance.attendanceType,
};
type AttendanceRow = Pick<
  typeof schema.attendance.$inferSelect,
  keyof typeof attendanceColumns
>;

const CREDIT = { pax: 0, co_q: 1, q: 2 } as const;
const credit = (row: AttendanceRow) => CREDIT[row.attendanceType];

const attendanceSlot = (row: AttendanceRow) =>
  `${row.eventInstanceId}:${row.isPlanned}`;

export interface AttendancePlan {
  kept: AttendanceRow[];
  moving: AttendanceRow[];
  deleted: AttendanceRow[];
  /** Kept records that take over a duplicate's higher credit. */
  upgrades: { id: number; attendanceType: AttendanceRow["attendanceType"] }[];
}

/**
 * A slot is one workout plus the planned/attended flag, and an account holds at
 * most one record in it. Each slot ends with one record carrying the highest
 * credit any of the accounts had there: the kept account's own if it has one,
 * otherwise the old record with the most credit (lowest id on a tie).
 */
export const planAttendance = (
  rows: AttendanceRow[],
  keptUserId: number,
): AttendancePlan => {
  const plan: AttendancePlan = {
    kept: [],
    moving: [],
    deleted: [],
    upgrades: [],
  };
  const slots = new Map<string, AttendanceRow[]>();
  for (const row of rows) {
    const slot = slots.get(attendanceSlot(row));
    if (slot) slot.push(row);
    else slots.set(attendanceSlot(row), [row]);
  }
  for (const slot of slots.values()) {
    const own = slot.find((row) => row.userId === keptUserId);
    const [best, ...rest] = slot
      .filter((row) => row !== own)
      .sort((a, b) => credit(b) - credit(a) || a.id - b.id);
    if (own) plan.kept.push(own);
    if (!best) continue;
    if (own) {
      plan.deleted.push(best);
      if (credit(best) > credit(own))
        plan.upgrades.push({ id: own.id, attendanceType: best.attendanceType });
    } else {
      plan.moving.push(best);
    }
    plan.deleted.push(...rest);
  }
  return plan;
};

const countAttendance = (rows: AttendanceRow[]) => ({
  attended: rows.filter((row) => !row.isPlanned).length,
  planned: rows.filter((row) => row.isPlanned).length,
  q: rows.filter((row) => row.attendanceType === "q").length,
  coQ: rows.filter((row) => row.attendanceType === "co_q").length,
});

// Postgres refuses a statement with more than 65,535 bound parameters.
const ID_CHUNK = 5000;
const inChunks = async (
  ids: number[],
  run: (chunk: number[]) => Promise<unknown>,
) => {
  for (let i = 0; i < ids.length; i += ID_CHUNK)
    await run(ids.slice(i, i + ID_CHUNK));
};

// ---------------------------------------------------------------------------
// Reading the accounts
// ---------------------------------------------------------------------------

const parentOrg = aliasedTable(schema.orgs, "parent_org");
const orgLabel = sql<string>`CASE
  WHEN ${schema.orgs.orgType} = 'ao' AND ${parentOrg.name} IS NOT NULL
    THEN ${parentOrg.name} || ' > ' || ${schema.orgs.name}
  ELSE ${schema.orgs.name}
END`;

/** Finds the accounts by email, refusing a list that can't be merged. */
export const resolveMergeAccounts = async (
  db: AppDb | MergeTx,
  { keptEmail, oldEmails }: { keptEmail: string; oldEmails: string[] },
): Promise<{ kept: MergeAccountRef; olds: MergeAccountRef[] }> => {
  const uniqueOldEmails = [...new Set(oldEmails.map((e) => e.toLowerCase()))];
  if (uniqueOldEmails.map(comparableEmail).includes(comparableEmail(keptEmail)))
    throw refuseMerge(
      "BAD_REQUEST",
      AccountMergeRefusal.keptEmailListedAsOld,
      "The email to keep is also listed as an old email.",
    );

  const emails = [keptEmail.toLowerCase(), ...uniqueOldEmails];
  const users = await db
    .select({ userId: schema.users.id, email: schema.users.email })
    .from(schema.users)
    .where(inArray(schema.users.email, emails));
  const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), u]));

  // An account stored with a padded email is used only when no account has the
  // email itself, and the email isn't retired: after a merge of the account that
  // had it, the same call must not go on to delete the padded one too. This
  // can't use the index on `email`, so it runs on a miss.
  const missing = emails.filter((email) => !byEmail.has(email));
  if (missing.length > 0) {
    const padded = await db
      .select({ userId: schema.users.id, email: schema.users.email })
      .from(schema.users)
      .where(
        and(
          inArray(sql`lower(btrim(${schema.users.email}::text))`, missing),
          notExists(
            db
              .select({ one: sql`1` })
              .from(schema.retiredEmails)
              .where(
                and(
                  eq(
                    schema.retiredEmails.email,
                    sql`btrim(${schema.users.email}::text)::citext`,
                  ),
                  isNull(schema.retiredEmails.liftedAt),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(schema.users.id));
    for (const user of padded) {
      const email = comparableEmail(user.email);
      if (!byEmail.has(email)) byEmail.set(email, user);
    }
  }

  const found = emails.flatMap((email) => byEmail.get(email) ?? []);
  const [kept, ...olds] = found;
  if (!kept || found.length !== emails.length)
    throw refuseMerge(
      "BAD_REQUEST",
      AccountMergeRefusal.emailNotFound,
      "No F3 account has one or more of these emails.",
      { emails: emails.filter((email) => !byEmail.has(email)) },
    );
  return { kept, olds };
};

const loadAccounts = async (
  tx: MergeTx,
  { kept, olds }: MergeParams,
  { lock }: { lock: boolean },
) => {
  const refs = [kept, ...olds];
  const query = tx
    .select()
    .from(schema.users)
    .where(
      inArray(
        schema.users.id,
        refs.map((ref) => ref.userId),
      ),
    )
    // One lock order for every merge, so two that share accounts can't deadlock.
    .orderBy(asc(schema.users.id));
  // FOR UPDATE also makes any new row that references these users wait, so
  // nothing can be added to an old account while it is being emptied.
  const users = await (lock ? query.for("update") : query);
  const byId = new Map(users.map((user) => [user.id, user]));

  const [keptUser, ...oldUsers] = refs.map((ref) => {
    const user = byId.get(ref.userId);
    if (!user || comparableEmail(user.email) !== comparableEmail(ref.email))
      throw refuseMerge(
        "CONFLICT",
        AccountMergeRefusal.accountChanged,
        "One of the accounts no longer has the email it was chosen by.",
        { userId: ref.userId },
      );
    return user;
  });
  if (!keptUser)
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "The kept account could not be read.",
    });
  return { keptUser, oldUsers };
};

/**
 * Locks the accounts for the rest of the transaction. A caller that writes rows
 * referencing them before `executeMerge` calls this first: such a write takes a
 * weaker lock on its own, and two merges upgrading it would deadlock.
 */
export const lockMergeAccounts = async (tx: MergeTx, params: MergeParams) => {
  await loadAccounts(tx, params, { lock: true });
};

const loadAttendance = async (
  tx: MergeTx,
  userIds: number[],
  { lock }: { lock: boolean },
) => {
  const query = tx
    .select(attendanceColumns)
    .from(schema.attendance)
    .where(inArray(schema.attendance.userId, userIds))
    .orderBy(asc(schema.attendance.id));
  return lock ? query.for("update") : query;
};

const loadRoles = (tx: MergeTx, userIds: number[]) =>
  tx
    .select({
      userId: schema.rolesXUsersXOrg.userId,
      key: sql<string>`concat_ws(':', ${schema.rolesXUsersXOrg.roleId}, ${schema.rolesXUsersXOrg.orgId})`,
      label: sql<string>`${orgLabel} || ': ' || ${schema.roles.name}`,
    })
    .from(schema.rolesXUsersXOrg)
    .innerJoin(schema.orgs, eq(schema.orgs.id, schema.rolesXUsersXOrg.orgId))
    .leftJoin(parentOrg, eq(parentOrg.id, schema.orgs.parentId))
    .innerJoin(schema.roles, eq(schema.roles.id, schema.rolesXUsersXOrg.roleId))
    .where(inArray(schema.rolesXUsersXOrg.userId, userIds))
    .orderBy(asc(schema.rolesXUsersXOrg.userId));

const loadPositions = (tx: MergeTx, userIds: number[]) =>
  tx
    .select({
      userId: schema.positionsXOrgsXUsers.userId,
      key: sql<string>`concat_ws(':', ${schema.positionsXOrgsXUsers.positionId}, ${schema.positionsXOrgsXUsers.orgId})`,
      label: sql<string>`${orgLabel} || ': ' || ${schema.positions.name}`,
    })
    .from(schema.positionsXOrgsXUsers)
    .innerJoin(
      schema.orgs,
      eq(schema.orgs.id, schema.positionsXOrgsXUsers.orgId),
    )
    .leftJoin(parentOrg, eq(parentOrg.id, schema.orgs.parentId))
    .innerJoin(
      schema.positions,
      eq(schema.positions.id, schema.positionsXOrgsXUsers.positionId),
    )
    .where(inArray(schema.positionsXOrgsXUsers.userId, userIds))
    .orderBy(asc(schema.positionsXOrgsXUsers.userId));

const loadAchievements = (tx: MergeTx, userIds: number[]) => {
  const t = schema.achievementsXUsers;
  return (
    tx
      .select({
        userId: t.userId,
        key: sql<string>`concat_ws(':', ${t.achievementId}, ${t.awardYear}, ${t.awardPeriod})`,
        // -1 marks an award that has no year or no period within the year.
        label: sql<string>`${schema.achievements.name}
          || CASE WHEN ${t.awardYear} = -1 THEN '' ELSE ' ' || ${t.awardYear} END
          || CASE WHEN ${t.awardPeriod} = -1 THEN '' ELSE ' period ' || ${t.awardPeriod} END`,
      })
      .from(t)
      .innerJoin(
        schema.achievements,
        eq(schema.achievements.id, t.achievementId),
      )
      .where(inArray(t.userId, userIds))
      // The earliest award moves.
      .orderBy(asc(t.dateAwarded), asc(t.userId))
  );
};

const loadExpansionRequests = (tx: MergeTx, userIds: number[]) => {
  const t = schema.expansionsXUsers;
  return (
    tx
      .select({
        userId: t.userId,
        key: sql<string>`${t.expansionId}::text`,
        label: sql<string>`${schema.expansions.area} || ', requested ' || to_char(${t.requestDate}, 'YYYY-MM-DD')`,
      })
      .from(t)
      .innerJoin(schema.expansions, eq(schema.expansions.id, t.expansionId))
      .where(inArray(t.userId, userIds))
      // The earliest request moves.
      .orderBy(asc(t.requestDate), asc(t.userId))
  );
};

const loadApiKeys = (tx: MergeTx, userIds: number[]) =>
  tx
    .select({
      userId: sql<number>`${schema.apiKeys.ownerId}`,
      label: schema.apiKeys.name,
    })
    .from(schema.apiKeys)
    .where(inArray(schema.apiKeys.ownerId, userIds))
    .orderBy(asc(schema.apiKeys.id));

const loadSlackIdentities = (tx: MergeTx, userIds: number[]) =>
  tx
    .select({
      userId: sql<number>`${schema.slackUsers.userId}`,
      label: sql<string>`${schema.slackUsers.userName} || ' in ' || COALESCE(${schema.slackSpaces.workspaceName}, ${schema.slackUsers.slackTeamId})`,
    })
    .from(schema.slackUsers)
    .leftJoin(
      schema.slackSpaces,
      eq(schema.slackSpaces.teamId, schema.slackUsers.slackTeamId),
    )
    .where(inArray(schema.slackUsers.userId, userIds))
    .orderBy(asc(schema.slackUsers.id));

/** Everything a merge deletes instead of moving, per account and kind. */
const loadConnections = async (tx: MergeTx, userIds: number[]) => {
  const sources = [
    [
      "Sign-in account",
      authSchema.betterAuthUser,
      authSchema.betterAuthUser.f3UserId,
    ],
    ["App session", schema.authSessions, schema.authSessions.userId],
    ["Legacy sign-in account", schema.authAccounts, schema.authAccounts.userId],
    [
      "OAuth authorization code",
      authSchema.oauthAuthorizationCodes,
      authSchema.oauthAuthorizationCodes.userId,
    ],
    [
      "OAuth access token",
      authSchema.oauthAccessTokens,
      authSchema.oauthAccessTokens.userId,
    ],
    [
      "OAuth refresh token",
      authSchema.oauthRefreshTokens,
      authSchema.oauthRefreshTokens.userId,
    ],
    [
      "Sign-in session",
      betterAuthSchema.session,
      betterAuthSchema.session.userId,
    ],
    [
      "Linked sign-in account",
      betterAuthSchema.account,
      betterAuthSchema.account.userId,
    ],
    [
      "App access token",
      betterAuthSchema.oauthAccessToken,
      betterAuthSchema.oauthAccessToken.userId,
    ],
    [
      "App refresh token",
      betterAuthSchema.oauthRefreshToken,
      betterAuthSchema.oauthRefreshToken.userId,
    ],
    [
      "App consent",
      betterAuthSchema.oauthConsent,
      betterAuthSchema.oauthConsent.userId,
    ],
    [
      "Strava connection",
      schema.userStravaCredentials,
      schema.userStravaCredentials.userId,
    ],
  ] as const;
  const items: RawItem[] = [];
  for (const [label, table, userId] of sources) {
    const rows = await tx
      .select({ userId: sql<number>`${userId}`, count: count() })
      .from(table)
      .where(inArray(userId, userIds))
      .groupBy(userId)
      .orderBy(asc(userId));
    items.push(...rows.map((row) => ({ label, ...row })));
  }
  return items;
};

const hasValue = (value: unknown) =>
  typeof value === "string" ? value.trim() !== "" : value != null;

type User = typeof schema.users.$inferSelect;
const lostProfileFields = (old: User, kept: User, oldIds: number[]) => [
  ...PROFILE_FIELDS.filter(
    (field) => hasValue(old[field]) && !hasValue(kept[field]),
  ),
  ...META_PROFILE_FIELDS.filter(
    (field) =>
      hasValue(old.meta?.[field]) &&
      (!hasValue(kept.meta?.[field]) ||
        // The merge clears a reference from the kept account to itself.
        ((META_USER_REFERENCES as readonly string[]).includes(field) &&
          oldIds.includes(Number(kept.meta?.[field])))),
  ),
];

const readMerge = async (
  tx: MergeTx,
  params: MergeParams,
  options: { lock: boolean },
) => {
  const { keptUser, oldUsers } = await loadAccounts(tx, params, options);
  const keptId = keptUser.id;
  const userIds = [keptId, ...oldUsers.map((user) => user.id)];

  const attendance = planAttendance(
    await loadAttendance(tx, userIds, options),
    keptId,
  );
  const summary: MergeSummary = {
    keptAccount: {
      userId: keptId,
      email: keptUser.email,
      f3Name: keptUser.f3Name,
    },
    oldAccounts: oldUsers.map((user) => ({
      userId: user.id,
      email: user.email,
      f3Name: user.f3Name,
      lostProfileFields: lostProfileFields(
        user,
        keptUser,
        oldUsers.map((old) => old.id),
      ),
    })),
    attendance: {
      kept: countAttendance(attendance.kept),
      moving: countAttendance(attendance.moving),
      deleted: countAttendance(attendance.deleted),
      upgraded: attendance.upgrades.length,
    },
    roles: planItems(await loadRoles(tx, userIds), keptId, "dedupe"),
    positions: planItems(await loadPositions(tx, userIds), keptId, "dedupe"),
    achievements: planItems(
      await loadAchievements(tx, userIds),
      keptId,
      "dedupe",
    ),
    expansionRequests: planItems(
      await loadExpansionRequests(tx, userIds),
      keptId,
      "dedupe",
    ),
    apiKeys: planItems(await loadApiKeys(tx, userIds), keptId, "move"),
    slackIdentities: planItems(
      await loadSlackIdentities(tx, userIds),
      keptId,
      "move",
    ),
    connections: planItems(
      await loadConnections(tx, userIds),
      keptId,
      "delete",
    ),
  };
  return { summary, attendance };
};

// ---------------------------------------------------------------------------
// Merging
// ---------------------------------------------------------------------------

/**
 * An email is proven once verified, or once its override hold ends. Until then
 * it blocks nobody, because anyone can list anyone's email.
 */
export const emailIsProven = () => {
  const emails = schema.accountMergeRequestEmails;
  return or(
    eq(emails.status, "verified"),
    and(
      eq(emails.status, "override_hold"),
      lte(emails.overrideHoldUntil, sql`timezone('utc'::text, now())`),
    ),
  );
};

/**
 * Refuses a merge that would pull an account out from under someone's open
 * request: an old account that is the kept account or a proven old account of
 * one, or a kept account that another request has proven and is about to
 * delete. A proven email counts for whoever has it now, because it can move to
 * another account while the request is open.
 */
const refuseOpenRequests = async (tx: MergeTx, params: MergeParams) => {
  const requests = schema.accountMergeRequests;
  const emails = schema.accountMergeRequestEmails;
  const oldIds = params.olds.map((old) => old.userId);
  const [open] = await tx
    .select({ id: requests.id })
    .from(requests)
    .leftJoin(emails, eq(emails.requestId, requests.id))
    .where(
      and(
        eq(requests.status, "open"),
        gt(requests.expiresAt, sql`timezone('utc'::text, now())`),
        params.requestId === undefined
          ? undefined
          : ne(requests.id, params.requestId),
        or(
          inArray(requests.keptUserId, oldIds),
          and(
            or(
              inArray(emails.oldUserId, [params.kept.userId, ...oldIds]),
              inArray(
                emails.oldEmail,
                [params.kept, ...params.olds].map((account) =>
                  withoutPadding(account.email),
                ),
              ),
            ),
            emailIsProven(),
          ),
        ),
      ),
    )
    .limit(1);
  if (open)
    throw refuseMerge(
      "CONFLICT",
      AccountMergeRefusal.openRequest,
      "One of these accounts is part of an open merge request. Cancel that request first.",
      { requestId: open.id },
    );
};

/**
 * What a merge would do, refused for the same reasons the merge would be. Reads
 * one consistent snapshot and changes nothing.
 */
export const previewMerge = (
  db: AppDb,
  params: MergeParams,
): Promise<MergeSummary> =>
  db.transaction(
    async (tx) => {
      const { summary } = await readMerge(tx, params, { lock: false });
      await refuseOpenRequests(tx, params);
      return summary;
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );

const dedupeAndMove = async (tx: MergeTx, keptId: number, oldIds: number[]) => {
  /** Matches a duplicate that is kept instead of the row being deleted. */
  const winner = (otherUserId: AnyColumn, isEarlier: SQL) =>
    or(eq(otherUserId, keptId), and(inArray(otherUserId, oldIds), isEarlier));
  const one = { one: sql`1` };

  const roles = schema.rolesXUsersXOrg;
  const otherRole = aliasedTable(roles, "other");
  await tx.delete(roles).where(
    and(
      inArray(roles.userId, oldIds),
      exists(
        tx
          .select(one)
          .from(otherRole)
          .where(
            and(
              eq(otherRole.roleId, roles.roleId),
              eq(otherRole.orgId, roles.orgId),
              winner(
                otherRole.userId,
                sql`${otherRole.userId} < ${roles.userId}`,
              ),
            ),
          ),
      ),
    ),
  );
  await tx
    .update(roles)
    .set({ userId: keptId })
    .where(inArray(roles.userId, oldIds));

  const positions = schema.positionsXOrgsXUsers;
  const otherPosition = aliasedTable(positions, "other");
  await tx.delete(positions).where(
    and(
      inArray(positions.userId, oldIds),
      exists(
        tx
          .select(one)
          .from(otherPosition)
          .where(
            and(
              eq(otherPosition.positionId, positions.positionId),
              eq(otherPosition.orgId, positions.orgId),
              winner(
                otherPosition.userId,
                sql`${otherPosition.userId} < ${positions.userId}`,
              ),
            ),
          ),
      ),
    ),
  );
  await tx
    .update(positions)
    .set({ userId: keptId })
    .where(inArray(positions.userId, oldIds));

  const awards = schema.achievementsXUsers;
  const otherAward = aliasedTable(awards, "other");
  await tx.delete(awards).where(
    and(
      inArray(awards.userId, oldIds),
      exists(
        tx
          .select(one)
          .from(otherAward)
          .where(
            and(
              eq(otherAward.achievementId, awards.achievementId),
              eq(otherAward.awardYear, awards.awardYear),
              eq(otherAward.awardPeriod, awards.awardPeriod),
              winner(
                otherAward.userId,
                sql`(${otherAward.dateAwarded}, ${otherAward.userId}) < (${awards.dateAwarded}, ${awards.userId})`,
              ),
            ),
          ),
      ),
    ),
  );
  await tx
    .update(awards)
    .set({ userId: keptId })
    .where(inArray(awards.userId, oldIds));

  const expansions = schema.expansionsXUsers;
  const otherExpansion = aliasedTable(expansions, "other");
  await tx.delete(expansions).where(
    and(
      inArray(expansions.userId, oldIds),
      exists(
        tx
          .select(one)
          .from(otherExpansion)
          .where(
            and(
              eq(otherExpansion.expansionId, expansions.expansionId),
              winner(
                otherExpansion.userId,
                sql`(${otherExpansion.requestDate}, ${otherExpansion.userId}) < (${expansions.requestDate}, ${expansions.userId})`,
              ),
            ),
          ),
      ),
    ),
  );
  await tx
    .update(expansions)
    .set({ userId: keptId })
    .where(inArray(expansions.userId, oldIds));

  const preferences = userPreferences;
  const otherPreference = aliasedTable(preferences, "other");
  await tx.delete(preferences).where(
    and(
      inArray(preferences.userId, oldIds),
      exists(
        tx
          .select(one)
          .from(otherPreference)
          .where(
            and(
              eq(otherPreference.key, preferences.key),
              winner(
                otherPreference.userId,
                sql`(${otherPreference.updated}, ${otherPreference.userId}) > (${preferences.updated}, ${preferences.userId})`,
              ),
            ),
          ),
      ),
    ),
  );
  await tx
    .update(preferences)
    .set({ userId: keptId })
    .where(inArray(preferences.userId, oldIds));

  // Moved so that a reminder already sent to an old account, or about it, isn't
  // sent again. A key that isn't in REMINDER_KEYS can be about something else.
  const reminders = reminderDeliveries;
  const isAboutOld = (row: typeof reminders) =>
    and(
      inArray(row.reminderKey, REMINDER_KEYS),
      inArray(row.subjectId, oldIds),
    );
  const isToOld = (row: typeof reminders) =>
    inArray(row.recipientUserId, oldIds);
  const afterMerge = (row: typeof reminders) => ({
    subject: sql`CASE WHEN ${isAboutOld(row)} THEN ${keptId}::int ELSE ${row.subjectId} END`,
    recipient: sql`CASE WHEN ${isToOld(row)} THEN ${keptId}::int ELSE ${row.recipientUserId} END`,
    // Rows the merge doesn't change come first, then the oldest.
    rank: sql`((${isAboutOld(row)}) OR (${isToOld(row)}), ${row.id})`,
  });
  const otherReminder = aliasedTable(reminders, "other");
  const other = afterMerge(otherReminder);
  const mine = afterMerge(reminders);
  await tx.delete(reminders).where(
    and(
      or(isAboutOld(reminders), isToOld(reminders)),
      isNull(reminders.releasedAt),
      exists(
        tx
          .select(one)
          .from(otherReminder)
          .where(
            and(
              eq(otherReminder.reminderKey, reminders.reminderKey),
              eq(otherReminder.step, reminders.step),
              isNull(otherReminder.releasedAt),
              sql`${other.subject} = ${mine.subject}`,
              sql`${other.recipient} = ${mine.recipient}`,
              sql`${other.rank} < ${mine.rank}`,
            ),
          ),
      ),
    ),
  );
  await tx
    .update(reminders)
    .set({ subjectId: keptId })
    .where(isAboutOld(reminders));
  await tx
    .update(reminders)
    .set({ recipientUserId: keptId })
    .where(isToOld(reminders));
};

const applyAttendance = async (
  tx: MergeTx,
  plan: AttendancePlan,
  keptId: number,
) => {
  const { attendance } = schema;
  // Deleting comes first: a workout has at most one planned Q, so an old
  // planned Q has to be gone before the kept record becomes one.
  await inChunks(
    plan.deleted.map((row) => row.id),
    (ids) => tx.delete(attendance).where(inArray(attendance.id, ids)),
  );
  for (const attendanceType of ["q", "co_q"] as const)
    await inChunks(
      plan.upgrades
        .filter((upgrade) => upgrade.attendanceType === attendanceType)
        .map((upgrade) => upgrade.id),
      (ids) =>
        tx
          .update(attendance)
          .set({ attendanceType })
          .where(inArray(attendance.id, ids)),
    );
  await inChunks(
    plan.moving.map((row) => row.id),
    (ids) =>
      tx
        .update(attendance)
        .set({ userId: keptId })
        .where(inArray(attendance.id, ids)),
  );
};

/**
 * Deletes the sign-ins that wouldn't go with the users on their own: the Better
 * Auth user (which takes its sessions, accounts and tokens with it), app
 * sessions, legacy sign-in accounts, and OAuth codes and tokens. The `identity`
 * schema's rows are deleted with the user, by their foreign keys.
 */
const deleteSignIns = async (tx: MergeTx, userIds: number[]) => {
  await tx
    .delete(authSchema.betterAuthUser)
    .where(inArray(authSchema.betterAuthUser.f3UserId, userIds));
  await tx
    .delete(schema.authSessions)
    .where(inArray(schema.authSessions.userId, userIds));
  await tx
    .delete(schema.authAccounts)
    .where(inArray(schema.authAccounts.userId, userIds));
  await tx
    .delete(authSchema.oauthAuthorizationCodes)
    .where(inArray(authSchema.oauthAuthorizationCodes.userId, userIds));
  await tx
    .delete(authSchema.oauthAccessTokens)
    .where(inArray(authSchema.oauthAccessTokens.userId, userIds));
  await tx
    .delete(authSchema.oauthRefreshTokens)
    .where(inArray(authSchema.oauthRefreshTokens.userId, userIds));
};

/**
 * The clients the old accounts own in Better Auth's first registry. Locking the
 * sign-in rows makes a new client wait, because its foreign key needs them.
 * Locking the clients waits for one that is being given to someone else, which
 * then isn't returned.
 */
const lockOwnedClients = async (tx: MergeTx, oldIds: number[]) => {
  await tx
    .select({ id: authSchema.betterAuthUser.id })
    .from(authSchema.betterAuthUser)
    .where(inArray(authSchema.betterAuthUser.f3UserId, oldIds))
    .orderBy(asc(authSchema.betterAuthUser.id))
    .for("update");
  return tx
    .select({ id: authSchema.betterAuthOauthClient.id })
    .from(authSchema.betterAuthOauthClient)
    .where(inArray(authSchema.betterAuthOauthClient.userId, oldIds.map(String)))
    .orderBy(asc(authSchema.betterAuthOauthClient.id))
    .for("update");
};

/**
 * Gives the kept account the clients the old accounts own in Better Auth's
 * first registry. An owner there is a sign-in row, which the kept account may
 * not have yet, so one is added, only when there is a client to own.
 */
const giveOwnedClients = async (
  tx: MergeTx,
  kept: MergeAccountRef,
  clientIds: string[],
) => {
  if (clientIds.length === 0) return;
  const id = String(kept.userId);
  const email = comparableEmail(kept.email);
  await tx
    .insert(authSchema.betterAuthUser)
    .values({ id, name: email, email })
    .onConflictDoNothing({ target: authSchema.betterAuthUser.id });
  await tx
    .update(authSchema.betterAuthOauthClient)
    .set({ userId: id })
    .where(inArray(authSchema.betterAuthOauthClient.id, clientIds));
};

/** Points other users' profiles at the kept account instead of an old one. */
const moveMetaReferences = async (
  tx: MergeTx,
  keptId: number,
  oldIds: number[],
) => {
  const { users } = schema;
  for (const key of META_USER_REFERENCES)
    await tx
      .update(users)
      .set({
        // The kept account can't refer to itself, so it loses the reference.
        meta: sql`CASE WHEN ${users.id} = ${keptId}
          THEN ${users.meta} - ${key}::text
          ELSE ${users.meta} || jsonb_build_object(${key}::text, ${keptId}::int)
        END`,
      })
      .where(
        and(
          // As text, because the id can be stored as a number or a string.
          inArray(sql`${users.meta} ->> ${key}::text`, oldIds.map(String)),
          notInArray(users.id, oldIds),
        ),
      );
};

/** Keeps merge history and admin attribution pointing at the same person. */
const moveMergeHistory = async (
  tx: MergeTx,
  keptId: number,
  oldIds: number[],
) => {
  const requests = schema.accountMergeRequests;
  const emails = schema.accountMergeRequestEmails;
  const retired = schema.retiredEmails;
  // A user has at most one open request, so an old account's stale one is
  // closed before it moves. Requests that are still live were refused already.
  await tx
    .update(requests)
    .set({ status: "expired" })
    .where(
      and(
        inArray(requests.keptUserId, oldIds),
        eq(requests.status, "open"),
        lte(requests.expiresAt, sql`timezone('utc'::text, now())`),
      ),
    );
  await tx
    .update(requests)
    .set({ keptUserId: keptId })
    .where(inArray(requests.keptUserId, oldIds));
  await tx
    .update(emails)
    .set({ declineClearedByUserId: keptId })
    .where(inArray(emails.declineClearedByUserId, oldIds));
  await tx
    .update(emails)
    .set({ overrideByUserId: keptId })
    .where(inArray(emails.overrideByUserId, oldIds));
  await tx
    .update(retired)
    .set({ liftedByUserId: keptId })
    .where(inArray(retired.liftedByUserId, oldIds));
  await tx
    .update(retired)
    .set({ retiredIntoUserId: keptId })
    .where(inArray(retired.retiredIntoUserId, oldIds));
};

/**
 * Gives each account stored with a padded email the trimmed one. The kept
 * account needs it to be found at sign-in. For an old account, the unique key
 * then makes anyone registering that email wait for this merge, after which the
 * retired-email trigger refuses them. The merge stops if another account
 * already has the trimmed email, or it was retired since the account was chosen.
 */
const claimTrimmedEmails = async (tx: MergeTx, userIds: number[]) => {
  const { users } = schema;
  try {
    await tx
      .update(users)
      .set({ email: sql`btrim(${users.email}::text)::citext` })
      .where(
        and(
          inArray(users.id, userIds),
          sql`${users.email}::text <> btrim(${users.email}::text)`,
        ),
      );
  } catch (error) {
    const code = getPgError(error)?.code;
    if (code !== UNIQUE_VIOLATION_SQLSTATE && code !== RETIRED_EMAIL_SQLSTATE)
      throw error;
    throw refuseMerge(
      "CONFLICT",
      AccountMergeRefusal.accountChanged,
      "Another account now has the email of one of these accounts, or it was merged away.",
    );
  }
};

const retireEmails = async (
  tx: MergeTx,
  { kept, olds, requestId }: MergeParams,
) => {
  const retirement = {
    retiredIntoUserId: kept.userId,
    requestId: requestId ?? null,
    retiredAt: sql`timezone('utc'::text, now())`,
    // An email that was lifted and used again is retired afresh.
    liftedByUserId: null,
    liftedAt: null,
    liftReason: null,
  };
  await tx
    .insert(schema.retiredEmails)
    .values(
      olds.map((old) => ({
        email: withoutPadding(old.email),
        ...retirement,
      })),
    )
    .onConflictDoUpdate({
      target: schema.retiredEmails.email,
      set: retirement,
    });
};

const sameItems = (actual: MergeCategory, planned: MergeCategory) => {
  const labels = (items: MergeCategory["kept"]) =>
    items.map((item) => item.label).sort();
  return (
    JSON.stringify(labels(actual.kept)) ===
    JSON.stringify(labels([...planned.kept, ...planned.moving]))
  );
};

/** Compares the kept account with what the summary promised it would hold. */
const checkResult = async (
  tx: MergeTx,
  { summary, attendance }: Awaited<ReturnType<typeof readMerge>>,
) => {
  const keptId = summary.keptAccount.userId;
  const upgraded = new Map(
    attendance.upgrades.map((u) => [u.id, u.attendanceType]),
  );
  const expected = new Map(
    [...attendance.kept, ...attendance.moving].map((row) => [
      row.id,
      upgraded.get(row.id) ?? row.attendanceType,
    ]),
  );
  const after = await loadAttendance(tx, [keptId], { lock: false });
  const attendanceMatches =
    after.length === expected.size &&
    after.every((row) => expected.get(row.id) === row.attendanceType);

  const loaders = {
    roles: loadRoles,
    positions: loadPositions,
    achievements: loadAchievements,
    expansionRequests: loadExpansionRequests,
    apiKeys: loadApiKeys,
    slackIdentities: loadSlackIdentities,
  } as const;
  const mismatched: string[] = attendanceMatches ? [] : ["attendance"];
  for (const category of Object.keys(loaders) as (keyof typeof loaders)[]) {
    const actual = planItems(
      await loaders[category](tx, [keptId]),
      keptId,
      "move",
    );
    if (!sameItems(actual, summary[category])) mismatched.push(category);
  }
  if (mismatched.length > 0)
    throw refuseMerge(
      "CONFLICT",
      AccountMergeRefusal.dataChanged,
      "The accounts changed while they were being merged. Nothing was merged; try again.",
      { categories: mismatched },
    );
};

/**
 * Moves everything from the old accounts to the kept one, deletes the old
 * accounts and retires their emails. The caller owns the transaction, so a
 * throw from here or from the caller's own writes leaves nothing changed.
 */
export const executeMerge = async (
  tx: MergeTx,
  params: MergeParams,
): Promise<MergeSummary> => {
  const keptId = params.kept.userId;
  const oldIds = params.olds.map((old) => old.userId);

  const plan = await readMerge(tx, params, { lock: true });
  await refuseOpenRequests(tx, params);
  await claimTrimmedEmails(tx, [keptId, ...oldIds]);

  await applyAttendance(tx, plan.attendance, keptId);
  await dedupeAndMove(tx, keptId, oldIds);
  await tx
    .update(schema.apiKeys)
    .set({ ownerId: keptId })
    .where(inArray(schema.apiKeys.ownerId, oldIds));
  await tx
    .update(schema.slackUsers)
    .set({ userId: keptId })
    .where(inArray(schema.slackUsers.userId, oldIds));
  // Set to null on delete, so an old account's clients would lose their owner.
  await tx
    .update(betterAuthSchema.oauthClient)
    .set({ userId: keptId })
    .where(inArray(betterAuthSchema.oauthClient.userId, oldIds));
  const ownedClients = await lockOwnedClients(tx, oldIds);
  await deleteSignIns(tx, oldIds);
  await moveMergeHistory(tx, keptId, oldIds);
  await moveMetaReferences(tx, keptId, oldIds);
  await checkResult(tx, plan);
  // After the check: it can add a sign-in row the summary doesn't list.
  await giveOwnedClients(
    tx,
    params.kept,
    ownedClients.map((client) => client.id),
  );

  // Strava connections and the `identity` schema's sessions, accounts, tokens
  // and consents are deleted with the user, by their foreign keys.
  // A foreign key this merge doesn't know about stops the delete, which rolls
  // the whole merge back, unless the key cascades or sets null.
  await tx.delete(schema.users).where(inArray(schema.users.id, oldIds));
  await retireEmails(tx, params);
  return plan.summary;
};
