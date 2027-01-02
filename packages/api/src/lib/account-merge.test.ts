import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  authSchema,
  betterAuthSchema,
  eq,
  inArray,
  RETIRED_EMAIL_SQLSTATE,
  schema,
  sql,
} from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { db } from "@acme/db/client";
import { reminderDeliveries, userPreferences } from "@acme/db/schema/schema";

import type { MergeAccountRef, MergeParams, MergeTx } from "./account-merge";
import {
  executeMerge,
  planAttendance,
  planItems,
  previewMerge,
  resolveMergeAccounts,
} from "./account-merge";
import { getPgError } from "./user";

const KEPT = 1;
type Attendance = Parameters<typeof planAttendance>[0][number];

const record = (
  id: number,
  userId: number,
  attendanceType: Attendance["attendanceType"],
  slot: Partial<Attendance> = {},
): Attendance => ({
  id,
  userId,
  attendanceType,
  eventInstanceId: 10,
  isPlanned: false,
  ...slot,
});

const planIds = (rows: Attendance[]) => {
  const plan = planAttendance(rows, KEPT);
  const ids = (list: Attendance[]) => list.map((row) => row.id).sort();
  return {
    kept: ids(plan.kept),
    moving: ids(plan.moving),
    deleted: ids(plan.deleted),
    upgrades: plan.upgrades,
  };
};

describe("planAttendance", () => {
  it("moves a record for a workout the kept account has none for", () => {
    expect(
      planIds([
        record(1, KEPT, "pax", { eventInstanceId: 11 }),
        record(2, 2, "q"),
      ]),
    ).toEqual({ kept: [1], moving: [2], deleted: [], upgrades: [] });
  });

  it.each([
    ["pax", "pax", undefined],
    ["pax", "co_q", "co_q"],
    ["pax", "q", "q"],
    ["co_q", "q", "q"],
    ["q", "co_q", undefined],
    ["q", "pax", undefined],
  ] as const)(
    "keeps the higher credit when kept is %s and old is %s",
    (own, old, upgrade) => {
      expect(planIds([record(1, KEPT, own), record(2, 2, old)])).toEqual({
        kept: [1],
        moving: [],
        deleted: [2],
        upgrades: upgrade ? [{ id: 1, attendanceType: upgrade }] : [],
      });
    },
  );

  it("treats planned and attended records of one workout separately", () => {
    expect(
      planIds([
        record(1, KEPT, "pax", { isPlanned: true }),
        record(2, 2, "q", { isPlanned: false }),
      ]),
    ).toEqual({ kept: [1], moving: [2], deleted: [], upgrades: [] });
  });

  it("moves one record per workout when several old accounts attended", () => {
    expect(
      planIds([record(1, 2, "pax"), record(2, 3, "q"), record(3, 4, "co_q")]),
    ).toEqual({ kept: [], moving: [2], deleted: [1, 3], upgrades: [] });
  });

  it("moves the lowest id when old records tie", () => {
    expect(planIds([record(8, 3, "q"), record(7, 2, "q")])).toMatchObject({
      moving: [7],
      deleted: [8],
    });
  });

  it("takes the best credit of several old accounts for the kept record", () => {
    expect(
      planIds([
        record(1, KEPT, "pax"),
        record(2, 2, "co_q"),
        record(3, 3, "q"),
      ]),
    ).toEqual({
      kept: [1],
      moving: [],
      deleted: [2, 3],
      upgrades: [{ id: 1, attendanceType: "q" }],
    });
  });
});

describe("planItems", () => {
  const rows = [
    { userId: 2, label: "early", key: "a" },
    { userId: 3, label: "late", key: "a" },
    { userId: 2, label: "dup", key: "b" },
    { userId: KEPT, label: "own", key: "b" },
  ];
  const labels = (rule: Parameters<typeof planItems>[2]) => {
    const plan = planItems(rows, KEPT, rule);
    return {
      kept: plan.kept.map((item) => item.label),
      moving: plan.moving.map((item) => item.label),
      deleted: plan.deleted.map((item) => item.label),
    };
  };

  it("moves the first old copy of an item the kept account lacks", () => {
    expect(labels("dedupe")).toEqual({
      kept: ["own"],
      moving: ["early"],
      deleted: ["late", "dup"],
    });
  });

  it("moves or deletes every old item under the other rules", () => {
    expect(labels("move").moving).toEqual(["early", "late", "dup"]);
    expect(labels("delete").deleted).toEqual(["early", "late", "dup"]);
  });
});

// AC-18 and AC-19 of docs/specs/account-merge.md, against the database. Each
// test runs in a transaction that is rolled back.
const rollback = new Error("rollback account merge fixture");

async function fixture(run: (tx: MergeTx) => Promise<void>) {
  try {
    await db.transaction(async (tx) => {
      await run(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

const one = <T>(rows: T[]): T => {
  const [row] = rows;
  if (!row) throw new Error("expected one row");
  return row;
};

const addUser = async (
  tx: MergeTx,
  name: string,
  profile: Partial<typeof schema.users.$inferInsert> = {},
) => {
  const email = `${name}-${randomUUID()}@example.test`;
  const { userId } = one(
    await tx
      .insert(schema.users)
      .values({ email, ...profile })
      .returning({ userId: schema.users.id }),
  );
  return { userId, email };
};

/** Stands in for a row older than the trigger that trims emails. */
const pad = async (
  tx: MergeTx,
  { userId, email }: MergeAccountRef,
  padding: string,
) => {
  await tx.execute(sql`SET LOCAL session_replication_role = replica`);
  await tx
    .update(schema.users)
    .set({ email: `${padding}${email}${padding}` })
    .where(eq(schema.users.id, userId));
  await tx.execute(sql`SET LOCAL session_replication_role = origin`);
};

const addAccounts = async (tx: MergeTx) => {
  const kept = await addUser(tx, "Kept");
  const first = await addUser(tx, "Old-First");
  const second = await addUser(tx, "Old-Second");
  const params: MergeParams = { kept, olds: [first, second] };
  return { kept, first, second, params };
};

const addOrg = async (tx: MergeTx) =>
  one(
    await tx
      .insert(schema.orgs)
      .values({ name: "Merge Region", orgType: "region", isActive: true })
      .returning({ id: schema.orgs.id }),
  ).id;

const addWorkout = async (tx: MergeTx, orgId: number) =>
  one(
    await tx
      .insert(schema.eventInstances)
      .values({
        name: "Merge Workout",
        orgId,
        isActive: true,
        highlight: false,
        startDate: "2026-01-01",
      })
      .returning({ id: schema.eventInstances.id }),
  ).id;

const refusal = async (tx: MergeTx, params: MergeParams) => {
  try {
    await tx.transaction((inner) => executeMerge(inner, params));
  } catch (error) {
    return error;
  }
  return undefined;
};

const addRequest = async (
  tx: MergeTx,
  keptUserId: number,
  values: Partial<typeof schema.accountMergeRequests.$inferInsert> = {},
) =>
  one(
    await tx
      .insert(schema.accountMergeRequests)
      .values({ keptUserId, expiresAt: "2999-01-01", ...values })
      .returning({ id: schema.accountMergeRequests.id }),
  ).id;

describe("executeMerge", () => {
  it("knows every column that references a user", async () => {
    // A column missing here is one the merge doesn't handle: rows in a new
    // table would block the merge, or be deleted with the old account. User ids
    // inside JSON have no foreign key: META_USER_REFERENCES lists those.
    const rows = await db.execute<{ reference: string }>(sql`
      SELECT c.conrelid::regclass || '.' || a.attname AS reference
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.contype = 'f' AND c.confrelid = 'public.users'::regclass
      ORDER BY 1`);
    expect(rows.map((row) => row.reference).sort()).toEqual([
      "account_merge_request_emails.decline_cleared_by_user_id",
      "account_merge_request_emails.old_user_id",
      "account_merge_request_emails.override_by_user_id",
      "account_merge_requests.kept_user_id",
      "achievements_x_users.user_id",
      "api_keys.owner_id",
      "attendance.user_id",
      "auth.better_auth_user.f3_user_id",
      "auth.oauth_access_tokens.user_id",
      "auth.oauth_authorization_codes.user_id",
      "auth.oauth_refresh_tokens.user_id",
      "auth_accounts.user_id",
      "auth_sessions.user_id",
      "expansions_x_users.user_id",
      "identity.account.user_id",
      "identity.oauth_access_token.user_id",
      "identity.oauth_client.user_id",
      "identity.oauth_consent.user_id",
      "identity.oauth_refresh_token.user_id",
      "identity.session.user_id",
      "positions_x_orgs_x_users.user_id",
      "reminder_deliveries.recipient_user_id",
      "retired_emails.lifted_by_user_id",
      "retired_emails.retired_into_user_id",
      "roles_x_users_x_org.user_id",
      "slack_users.user_id",
      "user_preferences.user_id",
      "user_strava_credentials.user_id",
    ]);
  });

  it("moves attendance and copies the highest credit", async () => {
    await fixture(async (tx) => {
      const { kept, first, second, params } = await addAccounts(tx);
      const orgId = await addOrg(tx);
      const shared = await addWorkout(tx, orgId);
      const planned = await addWorkout(tx, orgId);
      const oldOnly = await addWorkout(tx, orgId);
      const add = (
        userId: number,
        eventInstanceId: number,
        attendanceType: "pax" | "co_q" | "q",
        isPlanned = false,
      ) =>
        tx
          .insert(schema.attendance)
          .values({ userId, eventInstanceId, attendanceType, isPlanned });
      await add(kept.userId, shared, "pax");
      await add(first.userId, shared, "co_q");
      // A workout has at most one planned Q, so the old one must be deleted
      // before the kept record becomes one.
      await add(kept.userId, planned, "pax", true);
      await add(first.userId, planned, "q", true);
      await add(first.userId, oldOnly, "pax");
      await add(second.userId, oldOnly, "q");

      const summary = await executeMerge(tx, params);

      expect(summary.attendance).toEqual({
        kept: { attended: 1, planned: 1, q: 0, coQ: 0 },
        moving: { attended: 1, planned: 0, q: 1, coQ: 0 },
        deleted: { attended: 2, planned: 1, q: 1, coQ: 1 },
        upgraded: 2,
      });
      const rows = await tx
        .select({
          userId: schema.attendance.userId,
          workout: schema.attendance.eventInstanceId,
          type: schema.attendance.attendanceType,
          isPlanned: schema.attendance.isPlanned,
        })
        .from(schema.attendance)
        .where(
          inArray(schema.attendance.eventInstanceId, [
            shared,
            planned,
            oldOnly,
          ]),
        )
        .orderBy(schema.attendance.eventInstanceId);
      expect(rows).toEqual([
        {
          userId: kept.userId,
          workout: shared,
          type: "co_q",
          isPlanned: false,
        },
        { userId: kept.userId, workout: planned, type: "q", isPlanned: true },
        { userId: kept.userId, workout: oldOnly, type: "q", isPlanned: false },
      ]);
    });
  });

  it("moves one copy of each role, position, award and expansion request", async () => {
    await fixture(async (tx) => {
      const { kept, first, second, params } = await addAccounts(tx);
      const orgId = await addOrg(tx);
      const otherOrgId = await addOrg(tx);
      const role = one(
        await tx
          .select({ id: schema.roles.id })
          .from(schema.roles)
          .where(eq(schema.roles.name, "editor")),
      );
      const position = one(
        await tx
          .insert(schema.positions)
          .values({ name: "Weasel Shaker", orgId })
          .returning({ id: schema.positions.id }),
      );
      const award = one(
        await tx
          .insert(schema.achievements)
          .values({ name: "The Six Pack" })
          .returning({ id: schema.achievements.id }),
      );
      const area = one(
        await tx
          .insert(schema.expansions)
          .values({
            area: "Nowhere",
            pinnedLat: 0,
            pinnedLon: 0,
            userLat: 0,
            userLon: 0,
            interestedInOrganizing: true,
          })
          .returning({ id: schema.expansions.id }),
      );
      // The kept account and both old ones share `orgId`; only the old ones
      // hold `otherOrgId`, so exactly one of those copies has to move.
      const holders = [
        [kept.userId, orgId],
        [first.userId, orgId],
        [first.userId, otherOrgId],
        [second.userId, otherOrgId],
      ] as const;
      await tx.insert(schema.rolesXUsersXOrg).values(
        holders.map(([userId, org]) => ({
          userId,
          orgId: org,
          roleId: role.id,
        })),
      );
      await tx.insert(schema.positionsXOrgsXUsers).values(
        holders.map(([userId, org]) => ({
          userId,
          orgId: org,
          positionId: position.id,
        })),
      );
      const awarded = (userId: number, awardYear: number, day: string) => ({
        userId,
        achievementId: award.id,
        awardYear,
        dateAwarded: `2026-01-${day} 00:00:00`,
      });
      await tx
        .insert(schema.achievementsXUsers)
        .values([
          awarded(kept.userId, 2025, "09"),
          awarded(first.userId, 2025, "01"),
          awarded(first.userId, 2026, "05"),
          awarded(second.userId, 2026, "02"),
        ]);
      await tx.insert(schema.expansionsXUsers).values([
        {
          userId: first.userId,
          expansionId: area.id,
          requestDate: "2026-01-05 00:00:00",
          notes: "late",
        },
        {
          userId: second.userId,
          expansionId: area.id,
          requestDate: "2026-01-02 00:00:00",
          notes: "early",
        },
      ]);

      const summary = await executeMerge(tx, params);

      const outcome = (
        category: "roles" | "positions" | "achievements" | "expansionRequests",
      ) => {
        const { kept, moving, deleted } = summary[category];
        return [kept.length, moving.length, deleted.length];
      };
      expect(outcome("roles")).toEqual([1, 1, 2]);
      expect(outcome("positions")).toEqual([1, 1, 2]);
      expect(outcome("achievements")).toEqual([1, 1, 2]);
      expect(outcome("expansionRequests")).toEqual([0, 1, 1]);
      expect(summary.roles.moving).toEqual([
        { userId: first.userId, label: "Merge Region: editor", count: 1 },
      ]);
      expect(summary.achievements.moving).toEqual([
        { userId: second.userId, label: "The Six Pack 2026", count: 1 },
      ]);

      const orgsOf = async (
        table:
          typeof schema.rolesXUsersXOrg | typeof schema.positionsXOrgsXUsers,
      ) =>
        (
          await tx
            .select({ userId: table.userId, orgId: table.orgId })
            .from(table)
            .where(inArray(table.orgId, [orgId, otherOrgId]))
            .orderBy(table.orgId)
        ).map((row) => [row.userId, row.orgId]);
      const both = [
        [kept.userId, orgId],
        [kept.userId, otherOrgId],
      ];
      expect(await orgsOf(schema.rolesXUsersXOrg)).toEqual(both);
      expect(await orgsOf(schema.positionsXOrgsXUsers)).toEqual(both);
      // The kept account's own award stays, and the earlier old one moves.
      expect(
        await tx
          .select({
            userId: schema.achievementsXUsers.userId,
            year: schema.achievementsXUsers.awardYear,
            date: schema.achievementsXUsers.dateAwarded,
          })
          .from(schema.achievementsXUsers)
          .where(eq(schema.achievementsXUsers.achievementId, award.id))
          .orderBy(schema.achievementsXUsers.awardYear),
      ).toEqual([
        { userId: kept.userId, year: 2025, date: "2026-01-09 00:00:00" },
        { userId: kept.userId, year: 2026, date: "2026-01-02 00:00:00" },
      ]);
      expect(
        await tx
          .select({
            userId: schema.expansionsXUsers.userId,
            notes: schema.expansionsXUsers.notes,
          })
          .from(schema.expansionsXUsers)
          .where(eq(schema.expansionsXUsers.expansionId, area.id)),
      ).toEqual([{ userId: kept.userId, notes: "early" }]);
    });
  });

  it("keeps the kept account's preferences, then the newest old ones", async () => {
    await fixture(async (tx) => {
      const { kept, first, second, params } = await addAccounts(tx);
      const preference = (userId: number, key: string, value: string) => ({
        userId,
        key,
        value,
        updated: value === "newer" ? "2026-02-01" : "2026-01-01",
      });
      await tx
        .insert(userPreferences)
        .values([
          preference(kept.userId, "both", "kept"),
          preference(first.userId, "both", "newer"),
          preference(first.userId, "olds", "newer"),
          preference(second.userId, "olds", "older"),
          preference(second.userId, "one", "only"),
        ]);

      await executeMerge(tx, params);

      const rows = await tx
        .select({
          key: userPreferences.key,
          value: userPreferences.value,
        })
        .from(userPreferences)
        .where(eq(userPreferences.userId, kept.userId))
        .orderBy(userPreferences.key);
      expect(rows).toEqual([
        { key: "both", value: "kept" },
        { key: "olds", value: "newer" },
        { key: "one", value: "only" },
      ]);
    });
  });

  it("moves sent reminders, with one active copy of each", async () => {
    await fixture(async (tx) => {
      const { kept, first, second, params } = await addAccounts(tx);
      const subjectId = (await addUser(tx, "Subject")).userId;
      const reminder = (
        recipientUserId: number,
        step: number,
        releasedAt: string | null = null,
      ) => ({
        reminderKey: "merge_test",
        subjectId,
        recipientUserId,
        step,
        releasedAt,
      });
      const ids = (
        await tx
          .insert(reminderDeliveries)
          .values([
            reminder(first.userId, 1),
            reminder(kept.userId, 1),
            reminder(first.userId, 1, "2026-01-01"),
            reminder(first.userId, 2),
            reminder(second.userId, 2),
            reminder(second.userId, 3),
          ])
          .returning({ id: reminderDeliveries.id })
      ).map((row) => row.id);

      await executeMerge(tx, params);

      const rows = await tx
        .select({ id: reminderDeliveries.id })
        .from(reminderDeliveries)
        .where(eq(reminderDeliveries.recipientUserId, kept.userId))
        .orderBy(reminderDeliveries.id);
      expect(rows.map((row) => row.id)).toEqual([
        ids[1],
        ids[2],
        ids[3],
        ids[5],
      ]);
    });
  });

  it("moves reminders about an old account, with one active copy of each", async () => {
    await fixture(async (tx) => {
      const { kept, first, second, params } = await addAccounts(tx);
      const buddy = (await addUser(tx, "Buddy")).userId;
      const add = async (
        subjectId: number,
        recipientUserId: number,
        step: number,
        reminderKey = "fng_followup",
      ) =>
        one(
          await tx
            .insert(reminderDeliveries)
            .values({ reminderKey, subjectId, recipientUserId, step })
            .returning({ id: reminderDeliveries.id }),
        ).id;
      await add(first.userId, buddy, 1);
      const keptFirst = await add(kept.userId, buddy, 1);
      const moved = await add(first.userId, buddy, 2);
      await add(second.userId, buddy, 2);
      // Both the subject and the recipient are old accounts.
      const both = await add(first.userId, second.userId, 3);
      await add(second.userId, first.userId, 3);
      // This kind isn't about a user, so its subject only looks like one.
      const unrelated = await add(first.userId, buddy, 1, "merge_test");

      await executeMerge(tx, params);

      const rows = await tx
        .select({
          id: reminderDeliveries.id,
          subjectId: reminderDeliveries.subjectId,
          recipientUserId: reminderDeliveries.recipientUserId,
        })
        .from(reminderDeliveries)
        .where(
          inArray(reminderDeliveries.recipientUserId, [buddy, kept.userId]),
        )
        .orderBy(reminderDeliveries.id);
      const about = { subjectId: kept.userId, recipientUserId: buddy };
      expect(rows).toEqual([
        { id: keptFirst, ...about },
        { id: moved, ...about },
        { id: both, ...about, recipientUserId: kept.userId },
        { id: unrelated, ...about, subjectId: first.userId },
      ]);
    });
  });

  it("moves API keys and Slack accounts", async () => {
    await fixture(async (tx) => {
      const { kept, first, params } = await addAccounts(tx);
      const key = one(
        await tx
          .insert(schema.apiKeys)
          .values({ key: randomUUID(), name: "Old key", ownerId: first.userId })
          .returning({ id: schema.apiKeys.id }),
      );
      const slack = one(
        await tx
          .insert(schema.slackUsers)
          .values({
            slackId: `U${randomUUID()}`,
            slackTeamId: "T-MERGE",
            userName: "oldie",
            email: "elsewhere@example.test",
            isAdmin: false,
            isOwner: false,
            isBot: false,
            userId: first.userId,
          })
          .returning({ id: schema.slackUsers.id }),
      );

      const summary = await executeMerge(tx, params);

      expect(summary.apiKeys.moving).toEqual([
        { userId: first.userId, label: "Old key", count: 1 },
      ]);
      expect(summary.slackIdentities.moving).toEqual([
        { userId: first.userId, label: "oldie in T-MERGE", count: 1 },
      ]);
      expect(
        await tx
          .select({ ownerId: schema.apiKeys.ownerId })
          .from(schema.apiKeys)
          .where(eq(schema.apiKeys.id, key.id)),
      ).toEqual([{ ownerId: kept.userId }]);
      expect(
        await tx
          .select({ userId: schema.slackUsers.userId })
          .from(schema.slackUsers)
          .where(eq(schema.slackUsers.id, slack.id)),
      ).toEqual([{ userId: kept.userId }]);
    });
  });

  it("deletes the old accounts' sign-ins and leaves the kept one's", async () => {
    await fixture(async (tx) => {
      const { kept, first, params } = await addAccounts(tx);
      const client = one(
        await tx
          .insert(authSchema.oauthClients)
          .values({
            id: randomUUID(),
            name: "Client",
            clientSecretHash: "hash",
            redirectUris: "[]",
            allowedOrigin: "https://example.test",
          })
          .returning({ id: authSchema.oauthClients.id }),
      );
      const expiresAt = "2999-01-01";
      const clientId = randomUUID();
      await tx.insert(betterAuthSchema.oauthClient).values({
        clientId,
        redirectUris: ["https://example.test"],
        userId: first.userId,
      });
      for (const { userId, email } of [kept, first]) {
        await tx.insert(authSchema.betterAuthUser).values({
          id: String(userId),
          name: "Name",
          email,
        });
        await tx.insert(authSchema.betterAuthSession).values({
          id: randomUUID(),
          token: randomUUID(),
          userId: String(userId),
          expiresAt: new Date(expiresAt),
        });
        await tx
          .insert(schema.authSessions)
          .values({ sessionToken: randomUUID(), userId, expires: expiresAt });
        await tx.insert(schema.authAccounts).values({
          userId,
          type: "email",
          provider: "email",
          providerAccountId: randomUUID(),
        });
        const token = { clientId: client.id, userId, expiresAt };
        await tx.insert(authSchema.oauthAuthorizationCodes).values({
          ...token,
          code: randomUUID(),
          redirectUri: "https://example.test",
        });
        await tx
          .insert(authSchema.oauthAccessTokens)
          .values({ ...token, token: randomUUID() });
        await tx
          .insert(authSchema.oauthRefreshTokens)
          .values({ ...token, token: randomUUID() });
        await tx.insert(schema.userStravaCredentials).values({
          userId,
          athleteId: userId,
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: 1,
        });
        await tx.insert(betterAuthSchema.session).values({
          userId,
          token: randomUUID(),
          expiresAt: new Date(expiresAt),
        });
        await tx.insert(betterAuthSchema.account).values({
          userId,
          accountId: randomUUID(),
          providerId: "test",
        });
        const grant = {
          userId,
          clientId,
          scopes: ["openid"],
          createdAt: new Date(),
        };
        const issued = {
          ...grant,
          token: randomUUID(),
          expiresAt: new Date(expiresAt),
        };
        await tx.insert(betterAuthSchema.oauthAccessToken).values(issued);
        await tx.insert(betterAuthSchema.oauthRefreshToken).values(issued);
        await tx
          .insert(betterAuthSchema.oauthConsent)
          .values({ ...grant, updatedAt: new Date() });
      }

      const summary = await executeMerge(tx, params);

      const labels = [
        "Sign-in account",
        "App session",
        "Legacy sign-in account",
        "OAuth authorization code",
        "OAuth access token",
        "OAuth refresh token",
        "Sign-in session",
        "Linked sign-in account",
        "App access token",
        "App refresh token",
        "App consent",
        "Strava connection",
      ];
      const items = (userId: number) =>
        labels.map((label) => ({ label, userId, count: 1 }));
      expect(summary.connections).toEqual({
        kept: items(kept.userId),
        moving: [],
        deleted: items(first.userId),
      });
      const holders = await tx.execute<{ source: string; user_id: string }>(sql`
        SELECT * FROM (
          SELECT 'better_auth_user' AS source, f3_user_id::text AS user_id FROM auth.better_auth_user
          UNION ALL SELECT 'better_auth_session', user_id FROM auth.better_auth_session
          UNION ALL SELECT 'auth_sessions', user_id::text FROM auth_sessions
          UNION ALL SELECT 'auth_accounts', user_id::text FROM auth_accounts
          UNION ALL SELECT 'oauth_authorization_codes', user_id::text FROM auth.oauth_authorization_codes
          UNION ALL SELECT 'oauth_access_tokens', user_id::text FROM auth.oauth_access_tokens
          UNION ALL SELECT 'oauth_refresh_tokens', user_id::text FROM auth.oauth_refresh_tokens
          UNION ALL SELECT 'strava', user_id::text FROM user_strava_credentials
          UNION ALL SELECT 'identity.session', user_id::text FROM identity.session
          UNION ALL SELECT 'identity.account', user_id::text FROM identity.account
          UNION ALL SELECT 'identity.oauth_access_token', user_id::text FROM identity.oauth_access_token
          UNION ALL SELECT 'identity.oauth_refresh_token', user_id::text FROM identity.oauth_refresh_token
          UNION ALL SELECT 'identity.oauth_consent', user_id::text FROM identity.oauth_consent
        ) s
        WHERE user_id IN (${String(kept.userId)}, ${String(first.userId)})`);
      expect(holders).toHaveLength(13);
      expect(new Set(holders.map((row) => row.user_id))).toEqual(
        new Set([String(kept.userId)]),
      );
      // A client is an app others sign in through, so it moves instead.
      expect(
        await tx
          .select({ userId: betterAuthSchema.oauthClient.userId })
          .from(betterAuthSchema.oauthClient)
          .where(eq(betterAuthSchema.oauthClient.clientId, clientId)),
      ).toEqual([{ userId: kept.userId }]);
    });
  });

  it.each([
    [true, ""],
    [false, ""],
    [false, "  "],
  ])(
    "moves clients in the first registry (kept account has a sign-in: %s, padding: %j)",
    async (hasSignIn, padding) => {
      await fixture(async (tx) => {
        const { kept, first, params } = await addAccounts(tx);
        if (padding) await pad(tx, kept, padding);
        const signIn = ({ userId, email }: MergeAccountRef) => ({
          id: String(userId),
          name: "Signed in",
          email: email.toLowerCase(),
        });
        await tx
          .insert(authSchema.betterAuthUser)
          .values([signIn(first), ...(hasSignIn ? [signIn(kept)] : [])]);
        const id = randomUUID();
        await tx.insert(authSchema.betterAuthOauthClient).values({
          id,
          clientId: id,
          redirectUris: ["https://example.test"],
          userId: String(first.userId),
        });

        await executeMerge(tx, {
          ...params,
          kept: { ...kept, email: `${padding}${kept.email}${padding}` },
        });

        const { betterAuthOauthClient: client, betterAuthUser: signIns } =
          authSchema;
        expect(
          await tx
            .select({ owner: client.userId, email: signIns.email })
            .from(client)
            .innerJoin(signIns, eq(signIns.id, client.userId))
            .where(eq(client.id, id)),
        ).toEqual([
          { owner: String(kept.userId), email: kept.email.toLowerCase() },
        ]);
      });
    },
  );

  it("moves nothing when another sign-in has the kept account's email", async () => {
    await fixture(async (tx) => {
      const { kept, first, params } = await addAccounts(tx);
      const other = await addUser(tx, "Other");
      const { betterAuthOauthClient: client, betterAuthUser: signIns } =
        authSchema;
      await tx.insert(signIns).values([
        { id: String(first.userId), name: "First", email: first.email },
        {
          id: String(other.userId),
          name: "Other",
          email: kept.email.toLowerCase(),
        },
      ]);
      const id = randomUUID();
      await tx.insert(client).values({
        id,
        clientId: id,
        redirectUris: ["https://example.test"],
        userId: String(first.userId),
      });

      const error = await tx
        .transaction((inner) => executeMerge(inner, params))
        .catch((thrown: unknown) => thrown);

      expect(getPgError(error)).toMatchObject({
        code: "23505",
        constraint_name: "better_auth_user_email_key",
      });
      expect(
        await tx
          .select({ owner: client.userId })
          .from(client)
          .where(eq(client.id, id)),
      ).toEqual([{ owner: String(first.userId) }]);
    });
  });

  it("copies no profile field, and names those only an old account has", async () => {
    await fixture(async (tx) => {
      const kept = await addUser(tx, "Kept", {
        f3Name: "Tackle",
        phone: " ",
        meta: { f3_name_origin: "Fishing" },
      });
      const old = await addUser(tx, "Old", {
        f3Name: "Other",
        phone: "555-0100",
        emergencyContact: "Mom",
        lastName: "",
        meta: {
          start_date_override: "2015-01-01",
          brought_by: 1,
          f3_name_origin: "Football",
          my_f3_why: " ",
        },
      });

      const summary = await executeMerge(tx, { kept, olds: [old] });

      expect(summary.oldAccounts).toEqual([
        {
          ...old,
          f3Name: "Other",
          lostProfileFields: [
            "phone",
            "emergencyContact",
            "start_date_override",
            "brought_by",
          ],
        },
      ]);
      expect(
        await tx
          .select({
            f3Name: schema.users.f3Name,
            phone: schema.users.phone,
            emergencyContact: schema.users.emergencyContact,
          })
          .from(schema.users)
          .where(inArray(schema.users.id, [kept.userId, old.userId])),
      ).toEqual([{ f3Name: "Tackle", phone: " ", emergencyContact: null }]);
    });
  });

  it("points other profiles at the kept account", async () => {
    await fixture(async (tx) => {
      const { kept, first, second, params } = await addAccounts(tx);
      const fng = await addUser(tx, "Fng", {
        meta: { brought_by: first.userId, battle_buddy: `${second.userId}` },
      });
      const other = await addUser(tx, "Other", {
        meta: { brought_by: fng.userId, my_f3_why: `${first.userId}` },
      });
      await tx
        .update(schema.users)
        .set({ meta: { brought_by: first.userId, my_f3_why: "Health" } })
        .where(eq(schema.users.id, kept.userId));
      await tx
        .update(schema.users)
        .set({ meta: { brought_by: other.userId } })
        .where(eq(schema.users.id, second.userId));

      const summary = await executeMerge(tx, params);

      // The kept account's own value goes, so the old account's is lost too.
      expect(summary.oldAccounts.map((old) => old.lostProfileFields)).toEqual([
        [],
        ["brought_by"],
      ]);

      const rows = await tx
        .select({ id: schema.users.id, meta: schema.users.meta })
        .from(schema.users)
        .where(
          inArray(schema.users.id, [kept.userId, fng.userId, other.userId]),
        )
        .orderBy(schema.users.id);
      expect(rows).toEqual([
        // Nobody brought himself.
        { id: kept.userId, meta: { my_f3_why: "Health" } },
        {
          id: fng.userId,
          meta: { brought_by: kept.userId, battle_buddy: kept.userId },
        },
        {
          id: other.userId,
          meta: { brought_by: fng.userId, my_f3_why: `${first.userId}` },
        },
      ]);
    });
  });

  it("retires every old email, including one that was lifted before", async () => {
    await fixture(async (tx) => {
      const { kept, first, second, params } = await addAccounts(tx);
      await tx.insert(schema.retiredEmails).values({
        email: first.email,
        retiredAt: "2020-01-01",
        liftedAt: "2020-02-01",
        liftReason: "asked",
        liftedByUserId: kept.userId,
      });
      const requestId = await addRequest(tx, kept.userId);

      await executeMerge(tx, { ...params, requestId });

      const retired = await tx
        .select()
        .from(schema.retiredEmails)
        .where(inArray(schema.retiredEmails.email, [first.email, second.email]))
        .orderBy(schema.retiredEmails.email);
      expect(retired).toEqual(
        [first, second].map(({ email }) => ({
          email,
          retiredIntoUserId: kept.userId,
          requestId,
          retiredAt: expect.not.stringMatching(/^2020/) as string,
          liftedByUserId: null,
          liftedAt: null,
          liftReason: null,
        })),
      );
      const reuse = tx.transaction((inner) =>
        inner.insert(schema.users).values({ email: first.email.toUpperCase() }),
      );
      await expect(reuse.catch(getPgError)).resolves.toMatchObject({
        code: RETIRED_EMAIL_SQLSTATE,
      });
    });
  });

  it("merges an account stored with a padded email and retires it trimmed", async () => {
    await fixture(async (tx) => {
      const { kept, first, second } = await addAccounts(tx);
      const twin = await addUser(tx, "Twin");
      const pad = (userId: number, email: string) =>
        tx
          .update(schema.users)
          .set({ email: `  ${email} ` })
          .where(eq(schema.users.id, userId));
      // Stands in for rows older than the trigger that trims emails.
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await pad(first.userId, first.email);
      // `second` has this email itself, so it's the one to choose.
      await pad(twin.userId, second.email);
      await tx.execute(sql`SET LOCAL session_replication_role = origin`);

      const params = await resolveMergeAccounts(tx, {
        keptEmail: kept.email,
        oldEmails: [first.email, second.email],
      });
      expect(params).toEqual({
        kept,
        olds: [{ ...first, email: `  ${first.email} ` }, second],
      });

      // A request pins the trimmed email, which still names the same account.
      await executeMerge(tx, { kept, olds: [first, second] });

      expect(
        await tx
          .select({
            email: sql<string>`${schema.retiredEmails.email}::text`,
          })
          .from(schema.retiredEmails)
          .where(eq(schema.retiredEmails.retiredIntoUserId, kept.userId))
          .orderBy(schema.retiredEmails.email),
      ).toEqual([{ email: first.email }, { email: second.email }]);
    });
  });

  it("stores the kept account's padded email trimmed, as sign-in looks it up", async () => {
    await fixture(async (tx) => {
      const { kept, first } = await addAccounts(tx);
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx
        .update(schema.users)
        .set({ email: `  ${kept.email} ` })
        .where(eq(schema.users.id, kept.userId));
      await tx.execute(sql`SET LOCAL session_replication_role = origin`);

      await executeMerge(
        tx,
        await resolveMergeAccounts(tx, {
          keptEmail: kept.email,
          oldEmails: [first.email],
        }),
      );

      expect(
        await tx
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.email, kept.email.toLowerCase())),
      ).toEqual([{ id: kept.userId }]);
    });
  });

  it("refuses when the kept account's trimmed email belongs to another account", async () => {
    await fixture(async (tx) => {
      const { kept, first } = await addAccounts(tx);
      const twin = await addUser(tx, "Twin");
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx
        .update(schema.users)
        .set({ email: ` ${kept.email} ` })
        .where(eq(schema.users.id, twin.userId));
      await tx.execute(sql`SET LOCAL session_replication_role = origin`);

      expect(
        await refusal(tx, {
          kept: { userId: twin.userId, email: ` ${kept.email} ` },
          olds: [first],
        }),
      ).toMatchObject({
        code: "CONFLICT",
        data: { reason: "account_changed" },
      });
    });
  });

  it("never goes on to an account with the same email but padded", async () => {
    await fixture(async (tx) => {
      const { kept, first } = await addAccounts(tx);
      const twin = await addUser(tx, "Twin");
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx
        .update(schema.users)
        .set({ email: ` ${first.email} ` })
        .where(eq(schema.users.id, twin.userId));
      await tx.execute(sql`SET LOCAL session_replication_role = origin`);
      const input = { keptEmail: kept.email, oldEmails: [first.email] };
      const requestId = await addRequest(tx, kept.userId, {
        status: "completed",
      });
      await executeMerge(tx, {
        ...(await resolveMergeAccounts(tx, input)),
        requestId,
      });

      // The same call again, as after a lost response.
      await expect(resolveMergeAccounts(tx, input)).rejects.toMatchObject({
        data: {
          reason: "email_not_found",
          emails: [first.email.toLowerCase()],
        },
      });
      // Chosen just before the other merge finished.
      expect(
        await refusal(tx, {
          kept,
          olds: [{ userId: twin.userId, email: first.email }],
        }),
      ).toMatchObject({
        code: "CONFLICT",
        data: { reason: "account_changed" },
      });

      expect(
        await tx
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.id, twin.userId)),
      ).toHaveLength(1);
      expect(
        await tx
          .select({ requestId: schema.retiredEmails.requestId })
          .from(schema.retiredEmails)
          .where(eq(schema.retiredEmails.email, first.email)),
      ).toEqual([{ requestId }]);

      await tx
        .update(schema.retiredEmails)
        .set({
          liftedAt: "2026-01-01",
          liftReason: "Wrong account",
          liftedByUserId: kept.userId,
        })
        .where(eq(schema.retiredEmails.email, first.email));
      expect(await resolveMergeAccounts(tx, input)).toMatchObject({
        olds: [{ userId: twin.userId }],
      });
    });
  });

  it.each(["kept", "first"] as const)(
    "refuses while a proven email of an open request now belongs to the %s account",
    async (holder) => {
      await fixture(async (tx) => {
        const { params, ...accounts } = await addAccounts(tx);
        const other = await addUser(tx, "Other");
        const former = await addUser(tx, "Former");
        const requestId = await addRequest(tx, other.userId);
        await tx.insert(schema.accountMergeRequestEmails).values({
          requestId,
          oldUserId: former.userId,
          oldEmail: accounts[holder].email.toUpperCase(),
          status: "verified",
          verifiedAt: "2026-01-01",
        });
        const refused = {
          code: "CONFLICT",
          data: { reason: "open_request", requestId },
        };
        expect(await refusal(tx, params)).toMatchObject(refused);
        await expect(
          previewMerge(tx as unknown as AppDb, params),
        ).rejects.toMatchObject(refused);

        const requests = schema.accountMergeRequests;
        const setExpiry = (expiresAt: string) =>
          tx
            .update(requests)
            .set({ expiresAt })
            .where(eq(requests.id, requestId));
        await setExpiry("2020-01-01");
        expect(await refusal(tx, params)).toBeUndefined();
      });
    },
  );

  it.each(["kept", "first"] as const)(
    "refuses while an open request has proven the %s account by an email nobody has now",
    async (listed) => {
      await fixture(async (tx) => {
        const { params, ...accounts } = await addAccounts(tx);
        const other = await addUser(tx, "Other");
        const requestId = await addRequest(tx, other.userId);
        await tx.insert(schema.accountMergeRequestEmails).values({
          requestId,
          oldUserId: accounts[listed].userId,
          oldEmail: `former-${randomUUID()}@example.test`,
          status: "verified",
          verifiedAt: "2026-01-01",
        });
        const refused = {
          code: "CONFLICT",
          data: { reason: "open_request", requestId },
        };
        expect(await refusal(tx, params)).toMatchObject(refused);
        await expect(
          previewMerge(tx as unknown as AppDb, params),
        ).rejects.toMatchObject(refused);

        await tx
          .update(schema.accountMergeRequests)
          .set({ expiresAt: "2020-01-01" })
          .where(eq(schema.accountMergeRequests.id, requestId));
        expect(await refusal(tx, params)).toBeUndefined();
      });
    },
  );

  it("ignores an unproven email of an open request that now belongs to an account", async () => {
    await fixture(async (tx) => {
      const { params, first } = await addAccounts(tx);
      const other = await addUser(tx, "Other");
      const former = await addUser(tx, "Former");
      await tx.insert(schema.accountMergeRequestEmails).values({
        requestId: await addRequest(tx, other.userId),
        oldUserId: former.userId,
        oldEmail: first.email,
      });
      expect(await refusal(tx, params)).toBeUndefined();
    });
  });

  it("names a battle buddy that only an old account keeps", async () => {
    await fixture(async (tx) => {
      const other = await addUser(tx, "Other");
      const old = await addUser(tx, "Old", {
        meta: { battle_buddy: other.userId },
      });
      const without = await addUser(tx, "Without");
      const pointsAtOld = await addUser(tx, "Points-At-Old", {
        meta: { battle_buddy: old.userId },
      });
      const withBuddy = await addUser(tx, "With-Buddy", {
        meta: { battle_buddy: other.userId },
      });
      const lost = async (kept: MergeParams["kept"]) =>
        (await previewMerge(tx as unknown as AppDb, { kept, olds: [old] }))
          .oldAccounts[0]?.lostProfileFields;

      expect(await lost(without)).toEqual(["battle_buddy"]);
      expect(await lost(pointsAtOld)).toEqual(["battle_buddy"]);
      expect(await lost(withBuddy)).toEqual([]);
      const summary = await executeMerge(tx, {
        kept: pointsAtOld,
        olds: [old],
      });
      expect(summary.oldAccounts[0]?.lostProfileFields).toEqual([
        "battle_buddy",
      ]);
    });
  });

  it("keeps earlier merges and admin actions on the kept account", async () => {
    await fixture(async (tx) => {
      const { kept, first, params } = await addAccounts(tx);
      const other = await addUser(tx, "Other");
      const at = "2026-01-01 00:00:00";
      const completed = await addRequest(tx, first.userId, {
        status: "completed",
      });
      const stale = await addRequest(tx, first.userId, {
        expiresAt: "2020-01-01",
      });
      await tx.insert(schema.accountMergeRequestEmails).values({
        requestId: await addRequest(tx, other.userId),
        oldEmail: "elsewhere@example.test",
        overrideByUserId: first.userId,
        overrideReason: "asked",
        overrideAt: at,
        overrideHoldUntil: at,
        declineClearedByUserId: first.userId,
        declineClearedReason: "asked",
        declineClearedAt: at,
      });
      await tx.insert(schema.retiredEmails).values({
        email: `chain-${randomUUID()}@example.test`,
        retiredIntoUserId: first.userId,
        liftedByUserId: first.userId,
        liftedAt: at,
        liftReason: "asked",
      });

      await executeMerge(tx, params);

      expect(
        await tx
          .select({
            id: schema.accountMergeRequests.id,
            status: schema.accountMergeRequests.status,
          })
          .from(schema.accountMergeRequests)
          .where(eq(schema.accountMergeRequests.keptUserId, kept.userId))
          .orderBy(schema.accountMergeRequests.id),
      ).toEqual([
        { id: completed, status: "completed" },
        { id: stale, status: "expired" },
      ]);
      expect(
        await tx
          .select({
            override: schema.accountMergeRequestEmails.overrideByUserId,
            cleared: schema.accountMergeRequestEmails.declineClearedByUserId,
          })
          .from(schema.accountMergeRequestEmails)
          .where(
            eq(
              schema.accountMergeRequestEmails.oldEmail,
              "elsewhere@example.test",
            ),
          ),
      ).toEqual([{ override: kept.userId, cleared: kept.userId }]);
      expect(
        await tx
          .select({ into: schema.retiredEmails.retiredIntoUserId })
          .from(schema.retiredEmails)
          .where(eq(schema.retiredEmails.liftedByUserId, kept.userId)),
      ).toEqual([{ into: kept.userId }]);
    });
  });

  it.each([
    ["an old account is the kept one", "first", undefined],
    ["an old account is proven", "other", "first"],
    ["the kept account is proven", "other", "kept"],
  ] as const)(
    "refuses while %s in someone's open request",
    async (_name, requester, listed) => {
      await fixture(async (tx) => {
        const { params, ...accounts } = await addAccounts(tx);
        const users = { ...accounts, other: await addUser(tx, "Other") };
        const requestId = await addRequest(tx, users[requester].userId);
        if (listed)
          await tx.insert(schema.accountMergeRequestEmails).values({
            requestId,
            oldUserId: users[listed].userId,
            oldEmail: users[listed].email,
            status: "verified",
            verifiedAt: "2026-01-01",
          });

        expect(await refusal(tx, params)).toMatchObject({
          code: "CONFLICT",
          data: { reason: "open_request", requestId },
        });

        await tx
          .update(schema.accountMergeRequests)
          .set({ expiresAt: "2020-01-01" })
          .where(eq(schema.accountMergeRequests.id, requestId));
        expect(await refusal(tx, params)).toBeUndefined();
      });
    },
  );

  it.each([
    ["is only listed", { status: "awaiting_code" }, false],
    ["has an override on hold", { overrideHoldUntil: "2999-01-01" }, false],
    [
      "has an override whose hold ended",
      { overrideHoldUntil: "2020-01-01" },
      true,
    ],
  ] as const)(
    "decides by proof when an account in another request %s",
    async (_name, values, refused) => {
      await fixture(async (tx) => {
        const { kept, first, params } = await addAccounts(tx);
        const other = await addUser(tx, "Other");
        const requestId = await addRequest(tx, other.userId);
        await tx.insert(schema.accountMergeRequestEmails).values(
          [kept, first].map((account) => ({
            requestId,
            oldUserId: account.userId,
            oldEmail: account.email,
            ...("overrideHoldUntil" in values && {
              status: "override_hold" as const,
              overrideByUserId: other.userId,
              overrideAt: "2020-01-01",
              overrideReason: "test",
            }),
            ...values,
          })),
        );

        const result = await refusal(tx, params);
        if (refused)
          expect(result).toMatchObject({ data: { reason: "open_request" } });
        else expect(result).toBeUndefined();
      });
    },
  );

  it("isn't blocked by the request it completes", async () => {
    await fixture(async (tx) => {
      const { kept, first, params } = await addAccounts(tx);
      const requestId = await addRequest(tx, kept.userId);
      await tx.insert(schema.accountMergeRequestEmails).values({
        requestId,
        oldUserId: first.userId,
        oldEmail: first.email,
        status: "verified",
        verifiedAt: "2026-01-01",
      });
      expect(await refusal(tx, params)).toMatchObject({ code: "CONFLICT" });

      expect(await refusal(tx, { ...params, requestId })).toBeUndefined();
    });
  });

  it.each(["kept", "first"] as const)(
    "refuses when the %s account's email changed since it was chosen",
    async (changed) => {
      await fixture(async (tx) => {
        const { params, ...accounts } = await addAccounts(tx);
        const { userId } = accounts[changed];
        await tx
          .update(schema.users)
          .set({ email: `moved-${randomUUID()}@example.test` })
          .where(eq(schema.users.id, userId));

        expect(await refusal(tx, params)).toMatchObject({
          code: "CONFLICT",
          data: { reason: "account_changed", userId },
        });
      });
    },
  );

  it("refuses when the kept account doesn't end up as the summary says", async () => {
    await fixture(async (tx) => {
      const { first, params } = await addAccounts(tx);
      await tx
        .insert(schema.apiKeys)
        .values({ key: randomUUID(), name: "Old key", ownerId: first.userId });
      // Silently drops the move, as a write the engine doesn't expect would.
      await tx.execute(sql`
        CREATE FUNCTION pg_temp.skip_row() RETURNS trigger LANGUAGE plpgsql
        AS 'BEGIN RETURN NULL; END'`);
      await tx.execute(sql`
        CREATE TRIGGER skip_move BEFORE UPDATE ON api_keys
        FOR EACH ROW EXECUTE FUNCTION pg_temp.skip_row()`);

      expect(await refusal(tx, params)).toMatchObject({
        code: "CONFLICT",
        data: { reason: "data_changed", categories: ["apiKeys"] },
      });
    });
  });
});
