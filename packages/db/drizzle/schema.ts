import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSchema,
  pgTable,
  primaryKey,
  real,
  serial,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

import {
  AccountMergeEmailStatus,
  AccountMergeRequestStatus,
  AchievementCadence,
  AttendanceType,
  DayOfWeek,
  EventCadence,
  EventCategory,
  OrgType,
  RequestType,
  SeriesException,
  UpdateRequestStatus,
  UserRole,
  UserStatus,
} from "@acme/shared/app/enums";
import type {
  AchievementAwardMeta,
  AttendanceMeta,
  EventMeta,
  LocationMeta,
  OrgMeta,
  SlackSpacesMeta,
  SlackUserMeta,
  UpdateRequestMeta,
  UserMeta,
} from "@acme/shared/app/types";

export const userRole = pgEnum("user_role", UserRole);
export const dayOfWeek = pgEnum("day_of_week", DayOfWeek);
export const eventCadence = pgEnum("event_cadence", EventCadence);
export const eventCategory = pgEnum("event_category", EventCategory);
export const seriesException = pgEnum("series_exception", SeriesException);
export const orgType = pgEnum("org_type", OrgType);
export const updateRequestStatus = pgEnum(
  "update_request_status",
  UpdateRequestStatus,
);
export const userStatus = pgEnum("user_status", UserStatus);
export const requestType = pgEnum("request_type", RequestType);
export const achievementCadence = pgEnum(
  "achievement_cadence",
  AchievementCadence,
);
export const attendanceType = pgEnum("attendance_type", AttendanceType);
export const accountMergeRequestStatus = pgEnum(
  "account_merge_request_status",
  AccountMergeRequestStatus,
);
export const accountMergeEmailStatus = pgEnum(
  "account_merge_email_status",
  AccountMergeEmailStatus,
);

export const citext = customType<{ data: string }>({
  fromDriver(value) {
    return value as string;
  },
  toDriver(value) {
    return value;
  },
  dataType() {
    return "citext";
  },
});

export const alembicVersion = pgTable("alembic_version", {
  versionNum: varchar("version_num", { length: 32 }).primaryKey().notNull(),
});

export const eventInstances = pgTable(
  "event_instances",
  {
    id: serial().primaryKey().notNull(),
    orgId: integer("org_id").notNull(),
    locationId: integer("location_id"),
    seriesId: integer("series_id"),
    isActive: boolean("is_active").notNull(),
    highlight: boolean().notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date"),
    startTime: varchar("start_time"),
    endTime: varchar("end_time"),
    name: varchar().notNull(),
    description: varchar(),
    email: varchar(),
    paxCount: integer("pax_count"),
    fngCount: integer("fng_count"),
    preblast: varchar(),
    backblast: varchar(),
    preblastRich: jsonb("preblast_rich"),
    backblastRich: jsonb("backblast_rich"),
    preblastTs: doublePrecision("preblast_ts"),
    backblastTs: doublePrecision("backblast_ts"),
    isPrivate: boolean("is_private").default(false).notNull(),
    seriesException: seriesException("series_exception"),
    seriesSlotDate: date("series_slot_date"),
    deactivatedBySeriesEnd: boolean("deactivated_by_series_end")
      .default(false)
      .notNull(),
    meta: jsonb(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    index("idx_event_instances_is_active").using(
      "btree",
      table.isActive.asc().nullsLast().op("bool_ops"),
    ),
    index("idx_event_instances_location_id").using(
      "btree",
      table.locationId.asc().nullsLast().op("int4_ops"),
    ),
    index("idx_event_instances_org_id").using(
      "btree",
      table.orgId.asc().nullsLast().op("int4_ops"),
    ),
    index("idx_event_instances_start_date").using(
      "btree",
      table.startDate.asc().nullsLast().op("date_ops"),
    ),
    index("idx_event_instances_start_date_active")
      .using("btree", table.startDate.asc().nullsLast().op("date_ops"))
      .where(sql`is_active`),
    index("idx_event_instances_public_series_date")
      .using(
        "btree",
        table.seriesId,
        table.startDate,
        table.startTime,
        table.id,
      )
      .where(sql`is_active AND NOT is_private`),
    foreignKey({
      columns: [table.locationId],
      foreignColumns: [locations.id],
      name: "event_instances_location_id_fkey",
    }),
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [orgs.id],
      name: "event_instances_org_id_fkey",
    }),
    foreignKey({
      columns: [table.seriesId],
      foreignColumns: [events.id],
      name: "event_instances_series_id_fkey",
    }).onDelete("cascade"),
  ],
);

/**
 * One way a workout's missing backblast is no longer chased. `already_posted`: its Q said the backblast was already
 * posted, so scheduled reminders stop. `removed_from_list`: it was taken off the region's Missing Backblasts list. A
 * workout can have both, and neither implies the other.
 */
export const backblastDismissals = pgTable(
  "backblast_dismissals",
  {
    eventInstanceId: integer("event_instance_id").notNull(),
    kind: text({ enum: ["already_posted", "removed_from_list"] }).notNull(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    primaryKey({
      name: "backblast_dismissals_pkey",
      columns: [table.eventInstanceId, table.kind],
    }),
    foreignKey({
      columns: [table.eventInstanceId],
      foreignColumns: [eventInstances.id],
      name: "backblast_dismissals_event_instance_id_fkey",
    }).onDelete("cascade"),
    check(
      "backblast_dismissals_kind_check",
      sql`${table.kind} IN ('already_posted', 'removed_from_list')`,
    ),
  ],
);

export const permissions = pgTable("permissions", {
  id: serial().primaryKey().notNull(),
  name: varchar().notNull(),
  description: varchar(),
  created: timestamp({ mode: "string" })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
  updated: timestamp({ mode: "string" })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
});

export const slackSpaces = pgTable(
  "slack_spaces",
  {
    id: serial().primaryKey().notNull(),
    teamId: varchar("team_id").notNull(),
    workspaceName: varchar("workspace_name"),
    botToken: varchar("bot_token"),
    botId: varchar("bot_id"),
    botUserId: varchar("bot_user_id"),
    botScopes: varchar("bot_scopes"),
    botTokenExpiresAt: timestamp("bot_token_expires_at", {
      withTimezone: true,
      mode: "string",
    }),
    botRefreshBlockedAt: timestamp("bot_refresh_blocked_at", {
      withTimezone: true,
      mode: "string",
    }),
    botRefreshError: varchar("bot_refresh_error"),
    botRefreshTokenEncrypted: text("bot_refresh_token_encrypted"),
    settings: jsonb().$type<SlackSpacesMeta>(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [unique("slack_spaces_team_id_key").on(table.teamId)],
);

export const slackbotSchema = pgSchema("slackbot");

export const f3versaryDeliveryRuns = slackbotSchema.table(
  "f3versary_delivery_runs",
  {
    id: serial().primaryKey().notNull(),
    slackSpaceId: integer("slack_space_id").notNull(),
    orgId: integer("org_id").notNull(),
    processingDate: date("processing_date").notNull(),
    targetDate: date("target_date").notNull(),
    channel: text().notNull(),
    leadDays: integer("lead_days").notNull(),
    status: varchar({ length: 16 }).default("planned").notNull(),
    pageCount: integer("page_count").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("f3versary_delivery_runs_space_org_date_key").on(
      table.slackSpaceId,
      table.orgId,
      table.processingDate,
    ),
    index("idx_f3versary_delivery_runs_space_org_status").on(
      table.slackSpaceId,
      table.orgId,
      table.status,
      table.processingDate,
    ),
    foreignKey({
      columns: [table.slackSpaceId],
      foreignColumns: [slackSpaces.id],
      name: "f3versary_delivery_runs_slack_space_id_fkey",
    }),
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [orgs.id],
      name: "f3versary_delivery_runs_org_id_fkey",
    }),
    check(
      "f3versary_delivery_runs_status_check",
      sql`${table.status} IN ('planned', 'complete', 'abandoned')`,
    ),
    check(
      "f3versary_delivery_runs_lead_days_check",
      sql`${table.leadDays} BETWEEN 0 AND 30`,
    ),
    check(
      "f3versary_delivery_runs_page_count_check",
      sql`${table.pageCount} >= 0`,
    ),
  ],
);

export const f3versaryDeliveryPages = slackbotSchema.table(
  "f3versary_delivery_pages",
  {
    id: serial().primaryKey().notNull(),
    runId: integer("run_id").notNull(),
    pageNumber: integer("page_number").notNull(),
    text: text().notNull(),
    blocks: jsonb().$type<Record<string, unknown>[]>().notNull(),
    clientMsgId: uuid("client_msg_id").notNull(),
    status: varchar({ length: 16 }).default("pending").notNull(),
    claimToken: uuid("claim_token"),
    claimExpiresAt: timestamp("claim_expires_at", {
      withTimezone: true,
      mode: "string",
    }),
    slackTs: varchar("slack_ts", { length: 32 }),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("f3versary_delivery_pages_run_page_key").on(
      table.runId,
      table.pageNumber,
    ),
    unique("f3versary_delivery_pages_client_msg_id_key").on(table.clientMsgId),
    index("idx_f3versary_delivery_pages_run_status_page").on(
      table.runId,
      table.status,
      table.pageNumber,
    ),
    foreignKey({
      columns: [table.runId],
      foreignColumns: [f3versaryDeliveryRuns.id],
      name: "f3versary_delivery_pages_run_id_fkey",
    }),
    check(
      "f3versary_delivery_pages_page_number_check",
      sql`${table.pageNumber} >= 1`,
    ),
    check(
      "f3versary_delivery_pages_status_check",
      sql`${table.status} IN ('pending', 'claimed', 'sent')`,
    ),
  ],
);

/**
 * The copy of an event's backblast posted in another workspace. An edited backblast updates that message instead of
 * posting a second copy.
 */
export const backblastCrossPosts = slackbotSchema.table(
  "backblast_cross_posts",
  {
    eventInstanceId: integer("event_instance_id").notNull(),
    slackSpaceId: integer("slack_space_id").notNull(),
    channelId: text("channel_id").notNull(),
    slackTs: varchar("slack_ts", { length: 32 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      name: "backblast_cross_posts_pkey",
      columns: [table.eventInstanceId, table.slackSpaceId],
    }),
    index("idx_backblast_cross_posts_slack_space_id").on(table.slackSpaceId),
    foreignKey({
      columns: [table.eventInstanceId],
      foreignColumns: [eventInstances.id],
      name: "backblast_cross_posts_event_instance_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.slackSpaceId],
      foreignColumns: [slackSpaces.id],
      name: "backblast_cross_posts_slack_space_id_fkey",
    }).onDelete("cascade"),
  ],
);

/** A posted Q lineup message and the dates it covers. A message whose save failed has no row. */
export const qLineupPosts = slackbotSchema.table(
  "q_lineup_posts",
  {
    id: serial().primaryKey().notNull(),
    // The AO the lineup is for, or the region when one lineup covers all its AOs.
    orgId: integer("org_id").notNull(),
    slackSpaceId: integer("slack_space_id").notNull(),
    channelId: text("channel_id").notNull(),
    slackTs: varchar("slack_ts", { length: 32 }).notNull(),
    startDate: date("start_date").notNull(),
    // Included in the lineup.
    endDate: date("end_date").notNull(),
    sendMethod: varchar("send_method", { length: 16 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("q_lineup_posts_message_key").on(
      table.slackSpaceId,
      table.channelId,
      table.slackTs,
    ),
    index("idx_q_lineup_posts_org_id_end_date").on(table.orgId, table.endDate),
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [orgs.id],
      name: "q_lineup_posts_org_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.slackSpaceId],
      foreignColumns: [slackSpaces.id],
      name: "q_lineup_posts_slack_space_id_fkey",
    }).onDelete("cascade"),
    check(
      "q_lineup_posts_send_method_check",
      sql`${table.sendMethod} IN ('yes_per_ao', 'yes_for_all')`,
    ),
    check(
      "q_lineup_posts_date_range_check",
      sql`${table.startDate} <= ${table.endDate}`,
    ),
  ],
);

/** What each person chose. A key without a row has its default; the API lists the keys, their shapes and defaults. */
export const userPreferences = pgTable(
  "user_preferences",
  {
    userId: integer("user_id").notNull(),
    key: text().notNull(),
    value: jsonb().notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    primaryKey({
      name: "user_preferences_pkey",
      columns: [table.userId, table.key],
    }),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "user_preferences_user_id_fkey",
    }).onDelete("cascade"),
  ],
);

/** One row per reminder claimed for a recipient, saved before it is sent. */
export const reminderDeliveries = pgTable(
  "reminder_deliveries",
  {
    id: bigserial({ mode: "number" }).primaryKey().notNull(),
    reminderKey: text("reminder_key").notNull(),
    // Who or what the reminder is about. The kind depends on the reminder, so it has no foreign key.
    subjectId: integer("subject_id").notNull(),
    recipientUserId: integer("recipient_user_id").notNull(),
    // Which reminder in the series this is, counting from 1.
    step: smallint().notNull(),
    claimedAt: timestamp("claimed_at", { mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    // Set when the message wasn't delivered, so the step can be claimed again.
    releasedAt: timestamp("released_at", { mode: "string" }),
  },
  (table) => [
    foreignKey({
      columns: [table.recipientUserId],
      foreignColumns: [users.id],
      name: "reminder_deliveries_recipient_user_id_fkey",
    }).onDelete("cascade"),
    uniqueIndex("reminder_deliveries_active_key")
      .on(table.reminderKey, table.subjectId, table.recipientUserId, table.step)
      .where(sql`released_at IS NULL`),
    index("idx_reminder_deliveries_reminder_key_claimed_at").on(
      table.reminderKey,
      table.claimedAt,
    ),
    index("idx_reminder_deliveries_recipient_user_id").on(
      table.recipientUserId,
    ),
  ],
);

export const expansions = pgTable("expansions", {
  id: serial().primaryKey().notNull(),
  area: varchar().notNull(),
  pinnedLat: doublePrecision("pinned_lat").notNull(),
  pinnedLon: doublePrecision("pinned_lon").notNull(),
  userLat: doublePrecision("user_lat").notNull(),
  userLon: doublePrecision("user_lon").notNull(),
  interestedInOrganizing: boolean("interested_in_organizing").notNull(),
  created: timestamp({ mode: "string" })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
  updated: timestamp({ mode: "string" })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
});

export const slackUsers = pgTable(
  "slack_users",
  {
    id: serial().primaryKey().notNull(),
    slackId: varchar("slack_id").notNull(),
    userName: varchar("user_name").notNull(),
    email: varchar().notNull(),
    isAdmin: boolean("is_admin").notNull(),
    isOwner: boolean("is_owner").notNull(),
    isBot: boolean("is_bot").notNull(),
    userId: integer("user_id"),
    avatarUrl: varchar("avatar_url"),
    slackTeamId: varchar("slack_team_id").notNull(),
    stravaAccessToken: varchar("strava_access_token"),
    stravaRefreshToken: varchar("strava_refresh_token"),
    stravaExpiresAt: timestamp("strava_expires_at", { mode: "string" }),
    stravaAthleteId: integer("strava_athlete_id"),
    meta: jsonb().$type<SlackUserMeta>(),
    slackUpdated: integer("slack_updated"),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    index("idx_slack_users_user_team_id").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.slackTeamId.asc().nullsLast(),
    ),
    unique("uq_slack_users_slack_id_team_id").on(
      table.slackId,
      table.slackTeamId,
    ),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "slack_users_user_id_fkey",
    }),
  ],
);

export const attendance = pgTable(
  "attendance",
  {
    id: serial().primaryKey().notNull(),
    userId: integer("user_id").notNull(),
    isPlanned: boolean("is_planned").notNull(),
    meta: jsonb().$type<AttendanceMeta>(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    eventInstanceId: integer("event_instance_id").notNull(),
    attendanceType: attendanceType("attendance_type").default("pax").notNull(),
  },
  (table) => [
    index("idx_attendance_event_instance_id").using(
      "btree",
      table.eventInstanceId.asc().nullsLast().op("int4_ops"),
    ),
    foreignKey({
      columns: [table.eventInstanceId],
      foreignColumns: [eventInstances.id],
      name: "event_instance_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "attendance_user_id_fkey",
    }),
    unique("attendance_event_instance_id_user_id_is_planned_key").on(
      table.userId,
      table.isPlanned,
      table.eventInstanceId,
    ),
    // One planned Q per event instance. Actual (backblast) attendance may
    // record several Qs.
    uniqueIndex("attendance_planned_q_event_instance_id_key")
      .on(table.eventInstanceId)
      .where(sql`is_planned AND attendance_type = 'q'::attendance_type`),
  ],
);

export const locations = pgTable(
  "locations",
  {
    id: serial().primaryKey().notNull(),
    orgId: integer("org_id").notNull(),
    name: varchar().notNull(),
    description: varchar(),
    isActive: boolean("is_active").notNull(),
    latitude: doublePrecision(),
    longitude: doublePrecision(),
    addressStreet: varchar("address_street"),
    addressCity: varchar("address_city"),
    addressState: varchar("address_state"),
    addressZip: varchar("address_zip"),
    addressCountry: varchar("address_country"),
    meta: jsonb().$type<LocationMeta>(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    email: varchar(),
    addressStreet2: varchar("address_street2"),
    // A new row counts as reviewed on the UTC day it is created.
    lastAnnualReview: date("last_annual_review").default(
      sql`(timezone('utc'::text, now()))::date`,
    ),
  },
  (table) => [
    index("idx_locations_is_active").using(
      "btree",
      table.isActive.asc().nullsLast().op("bool_ops"),
    ),
    index("idx_locations_name").using(
      "btree",
      table.name.asc().nullsLast().op("text_ops"),
    ),
    index("idx_locations_org_id").using(
      "btree",
      table.orgId.asc().nullsLast().op("int4_ops"),
    ),
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [orgs.id],
      name: "locations_org_id_fkey",
    }),
  ],
);

export const eventTags = pgTable(
  "event_tags",
  {
    id: serial().primaryKey().notNull(),
    name: varchar().notNull(),
    description: varchar(),
    color: varchar(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    specificOrgId: integer("specific_org_id"),
    isActive: boolean("is_active").default(true).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.specificOrgId],
      foreignColumns: [orgs.id],
      name: "event_tags_specific_org_id_fkey",
    }),
  ],
);

export const roles = pgTable("roles", {
  id: serial().primaryKey().notNull(),
  name: userRole().notNull(),
  description: varchar(),
  created: timestamp({ mode: "string" })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
  updated: timestamp({ mode: "string" })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
});

export const users = pgTable(
  "users",
  {
    id: serial().primaryKey().notNull(),
    f3Name: varchar("f3_name"),
    firstName: varchar("first_name"),
    lastName: varchar("last_name"),
    email: citext("email").notNull(),
    phone: varchar(),
    homeRegionId: integer("home_region_id"),
    avatarUrl: varchar("avatar_url"),
    meta: jsonb().$type<UserMeta>(),
    // Date mode: Better Auth writes Date objects here.
    created: timestamp({ mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    emergencyContact: varchar("emergency_contact"),
    emergencyPhone: varchar("emergency_phone"),
    emergencyNotes: varchar("emergency_notes"),
    emailVerified: timestamp("email_verified", { mode: "string" }),
    // Better Auth's `emailVerified` (ADR 0009): true once the OpenID Connect
    // provider has verified the current email. auth2 sign-ins set only
    // `email_verified`, so false doesn't mean the address was never verified.
    isEmailVerified: boolean("is_email_verified").default(false).notNull(),
    status: userStatus().default("active").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.homeRegionId],
      foreignColumns: [orgs.id],
      name: "users_home_region_id_fkey",
    }),
    unique("users_email_key").on(table.email),
  ],
);

export const userStravaCredentials = pgTable(
  "user_strava_credentials",
  {
    userId: integer("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    athleteId: bigint("athlete_id", { mode: "number" }).notNull(),
    accessToken: text("access_token").notNull(),
    refreshToken: text("refresh_token").notNull(),
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
  },
  (table) => [
    unique("user_strava_credentials_athlete_id_key").on(table.athleteId),
    check(
      "user_strava_credentials_complete",
      sql`${table.athleteId} > 0 AND ${table.expiresAt} > 0 AND length(${table.accessToken}) > 0 AND length(${table.refreshToken}) > 0`,
    ),
  ],
);

// ─── Self-service account merge (docs/specs/account-merge.md) ───────────────

/** A signed-in user's request to merge their other accounts into theirs. */
export const accountMergeRequests = pgTable(
  "account_merge_requests",
  {
    id: serial().primaryKey().notNull(),
    keptUserId: integer("kept_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: accountMergeRequestStatus().default("open").notNull(),
    expiresAt: timestamp("expires_at", { mode: "string" }).notNull(),
    slackCheckedAt: timestamp("slack_checked_at", { mode: "string" }),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    // The open-request partial index can't serve the foreign key's cascade.
    index("idx_account_merge_requests_kept_user_id").on(table.keptUserId),
    uniqueIndex("account_merge_requests_one_open_per_user")
      .on(table.keptUserId)
      .where(sql`${table.status} = 'open'`),
  ],
);

/**
 * One old email of a merge request, pinned to the user that held it when the
 * request was made. Codes and decline tokens are stored only as hashes.
 */
export const accountMergeRequestEmails = pgTable(
  "account_merge_request_emails",
  {
    id: serial().primaryKey().notNull(),
    requestId: integer("request_id")
      .notNull()
      .references(() => accountMergeRequests.id, { onDelete: "cascade" }),
    // Set to NULL when the merge deletes the old account; old_email stays.
    oldUserId: integer("old_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    oldEmail: citext("old_email").notNull(),
    status: accountMergeEmailStatus().default("awaiting_code").notNull(),
    codeHash: text("code_hash"),
    codeExpiresAt: timestamp("code_expires_at", { mode: "string" }),
    wrongCodeCount: integer("wrong_code_count").default(0).notNull(),
    // When each code was sent.
    codeSentAt: timestamp("code_sent_at", { mode: "string" })
      .array()
      .default(sql`'{}'::timestamp[]`)
      .notNull(),
    verifiedAt: timestamp("verified_at", { mode: "string" }),
    declineTokenHash: text("decline_token_hash"),
    declinedAt: timestamp("declined_at", { mode: "string" }),
    declineClearedByUserId: integer("decline_cleared_by_user_id").references(
      () => users.id,
      { onDelete: "set null" },
    ),
    declineClearedReason: text("decline_cleared_reason"),
    declineClearedAt: timestamp("decline_cleared_at", { mode: "string" }),
    overrideByUserId: integer("override_by_user_id").references(
      () => users.id,
      { onDelete: "set null" },
    ),
    overrideReason: text("override_reason"),
    overrideAt: timestamp("override_at", { mode: "string" }),
    overrideHoldUntil: timestamp("override_hold_until", { mode: "string" }),
    slackResult: jsonb("slack_result"),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    unique("account_merge_request_emails_request_email_key").on(
      table.requestId,
      table.oldEmail,
    ),
    unique("account_merge_request_emails_decline_token_hash_key").on(
      table.declineTokenHash,
    ),
    index("idx_account_merge_request_emails_old_user_id").on(table.oldUserId),
    index("idx_account_merge_request_emails_old_email").on(table.oldEmail),
    // The unique key compares spaces, so it needs one spelling per address.
    check(
      "account_merge_request_emails_old_email_trimmed",
      sql`${table.oldEmail}::text = btrim(${table.oldEmail}::text)`,
    ),
    check(
      "account_merge_request_emails_wrong_code_count",
      sql`${table.wrongCodeCount} >= 0`,
    ),
    check(
      "account_merge_request_emails_code_complete",
      sql`(${table.codeHash} IS NULL) = (${table.codeExpiresAt} IS NULL)`,
    ),
    check(
      "account_merge_request_emails_override_complete",
      sql`(${table.overrideAt} IS NULL) = (${table.overrideReason} IS NULL) AND (${table.overrideAt} IS NULL) = (${table.overrideHoldUntil} IS NULL) AND (${table.overrideReason} IS NULL OR ${table.overrideReason} ~ '[^[:space:]]')`,
    ),
    check(
      "account_merge_request_emails_override_hold",
      sql`${table.status} <> 'override_hold' OR ${table.overrideHoldUntil} IS NOT NULL`,
    ),
    check(
      "account_merge_request_emails_decline_cleared_complete",
      sql`(${table.declineClearedAt} IS NULL) = (${table.declineClearedReason} IS NULL) AND (${table.declineClearedReason} IS NULL OR ${table.declineClearedReason} ~ '[^[:space:]]')`,
    ),
  ],
);

/**
 * Emails merged away. A trigger on `users` refuses to insert a user with, or
 * change a user's email to, one that is retired and not lifted.
 */
export const retiredEmails = pgTable(
  "retired_emails",
  {
    email: citext("email").primaryKey().notNull(),
    retiredIntoUserId: integer("retired_into_user_id").references(
      () => users.id,
      { onDelete: "set null" },
    ),
    // NULL if there was no merge request or the request was deleted.
    requestId: integer("request_id").references(() => accountMergeRequests.id, {
      onDelete: "set null",
    }),
    retiredAt: timestamp("retired_at", { mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    liftedByUserId: integer("lifted_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    liftedAt: timestamp("lifted_at", { mode: "string" }),
    liftReason: text("lift_reason"),
  },
  (table) => [
    index("idx_retired_emails_retired_into_user_id").on(
      table.retiredIntoUserId,
    ),
    // users.email is stored trimmed, so a padded key would never match one.
    check(
      "retired_emails_email_trimmed",
      sql`${table.email}::text = btrim(${table.email}::text)`,
    ),
    check(
      "retired_emails_lift_complete",
      sql`(${table.liftedAt} IS NULL) = (${table.liftReason} IS NULL) AND (${table.liftReason} IS NULL OR ${table.liftReason} ~ '[^[:space:]]')`,
    ),
  ],
);

export const achievements = pgTable(
  "achievements",
  {
    id: serial().primaryKey().notNull(),
    name: varchar().notNull(),
    description: varchar(),
    imageUrl: varchar("image_url"),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    specificOrgId: integer("specific_org_id"),
    isActive: boolean("is_active").default(true).notNull(),
    autoAward: boolean("auto_award").default(false).notNull(),
    autoCadence: achievementCadence("auto_cadence"),
    autoThresholdType: varchar("auto_threshold_type"),
    autoThreshold: integer("auto_threshold"),
    autoFilters: jsonb("auto_filters"),
    meta: jsonb(),
  },
  (table) => [
    foreignKey({
      columns: [table.specificOrgId],
      foreignColumns: [orgs.id],
      name: "achievements_specific_org_id_fkey",
    }),
  ],
);

export const eventTypes = pgTable(
  "event_types",
  {
    id: serial().primaryKey().notNull(),
    name: varchar().notNull(),
    description: varchar(),
    acronym: varchar(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    specificOrgId: integer("specific_org_id"),
    eventCategory: eventCategory("event_category").notNull(),
    isActive: boolean("is_active").default(true).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.specificOrgId],
      foreignColumns: [orgs.id],
      name: "event_types_specific_org_id_fkey",
    }),
  ],
);

export const orgs = pgTable(
  "orgs",
  {
    id: serial().primaryKey().notNull(),
    parentId: integer("parent_id"),
    defaultLocationId: integer("default_location_id"),
    name: varchar().notNull(),
    description: varchar(),
    isActive: boolean("is_active").notNull(),
    logoUrl: varchar("logo_url"),
    website: varchar(),
    email: varchar(),
    phone: varchar(),
    twitter: varchar(),
    facebook: varchar(),
    instagram: varchar(),
    // A new row counts as reviewed on the UTC day it is created.
    lastAnnualReview: date("last_annual_review").default(
      sql`(timezone('utc'::text, now()))::date`,
    ),
    aoCount: integer("ao_count").default(0),
    meta: jsonb().$type<OrgMeta>(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    orgType: orgType("org_type").notNull(),
  },
  (table) => [
    index("idx_orgs_is_active").using(
      "btree",
      table.isActive.asc().nullsLast().op("bool_ops"),
    ),
    index("idx_orgs_org_type").using(
      "btree",
      table.orgType.asc().nullsLast().op("enum_ops"),
    ),
    index("idx_orgs_parent_id").using(
      "btree",
      table.parentId.asc().nullsLast().op("int4_ops"),
    ),
    foreignKey({
      columns: [table.parentId],
      foreignColumns: [table.id],
      name: "orgs_parent_id_fkey",
    }),
  ],
);

export const positions = pgTable(
  "positions",
  {
    id: serial().primaryKey().notNull(),
    name: varchar().notNull(),
    description: varchar(),
    orgId: integer("org_id"),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    orgType: orgType("org_type"),
    isActive: boolean("is_active").default(true).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [orgs.id],
      name: "positions_org_id_fkey",
    }),
  ],
);

export const events = pgTable(
  "events",
  {
    id: serial().primaryKey().notNull(),
    orgId: integer("org_id").notNull(),
    locationId: integer("location_id"),
    seriesId: integer("series_id"),
    isActive: boolean("is_active").notNull(),
    highlight: boolean().notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date"),
    startTime: varchar("start_time"),
    endTime: varchar("end_time"),
    dayOfWeek: dayOfWeek("day_of_week"),
    name: varchar().notNull(),
    description: varchar(),
    recurrencePattern: eventCadence("recurrence_pattern"),
    recurrenceInterval: integer("recurrence_interval"),
    indexWithinInterval: integer("index_within_interval"),
    meta: jsonb().$type<EventMeta>(),
    isPrivate: boolean("is_private").default(false).notNull(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    email: varchar(),
    // A new row counts as reviewed on the UTC day it is created.
    lastAnnualReview: date("last_annual_review").default(
      sql`(timezone('utc'::text, now()))::date`,
    ),
  },
  (table) => [
    index("idx_events_is_active").using(
      "btree",
      table.isActive.asc().nullsLast().op("bool_ops"),
    ),
    index("idx_events_location_id").using(
      "btree",
      table.locationId.asc().nullsLast().op("int4_ops"),
    ),
    index("idx_events_org_id").using(
      "btree",
      table.orgId.asc().nullsLast().op("int4_ops"),
    ),
    foreignKey({
      columns: [table.locationId],
      foreignColumns: [locations.id],
      name: "events_location_id_fkey",
    }),
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [orgs.id],
      name: "events_org_id_fkey",
    }),
    foreignKey({
      columns: [table.seriesId],
      foreignColumns: [table.id],
      name: "events_series_id_fkey",
    }),
  ],
);

export const updateRequests = pgTable(
  "update_requests",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    token: uuid().defaultRandom().notNull(),
    regionId: integer("region_id").notNull(),
    eventId: integer("event_id"),
    eventTypeIds: integer("event_type_ids").array(),
    eventTag: varchar("event_tag"),
    eventSeriesId: integer("event_series_id"),
    eventIsSeries: boolean("event_is_series"),
    eventIsActive: boolean("event_is_active"),
    eventHighlight: boolean("event_highlight"),
    eventStartDate: date("event_start_date"),
    eventEndDate: date("event_end_date"),
    eventStartTime: varchar("event_start_time"),
    eventEndTime: varchar("event_end_time"),
    eventDayOfWeek: dayOfWeek("event_day_of_week"),
    eventName: varchar("event_name"),
    eventDescription: varchar("event_description"),
    eventRecurrencePattern: eventCadence("event_recurrence_pattern"),
    eventRecurrenceInterval: integer("event_recurrence_interval"),
    eventIndexWithinInterval: integer("event_index_within_interval"),
    eventMeta: jsonb("event_meta").$type<EventMeta>(),
    eventContactEmail: varchar("event_contact_email"),
    locationName: varchar("location_name"),
    locationDescription: varchar("location_description"),
    locationAddress: varchar("location_address"),
    locationAddress2: varchar("location_address2"),
    locationCity: varchar("location_city"),
    locationState: varchar("location_state"),
    locationZip: varchar("location_zip"),
    locationCountry: varchar("location_country"),
    locationLat: real("location_lat"),
    locationLng: real("location_lng"),
    locationId: integer("location_id"),
    locationContactEmail: varchar("location_contact_email"),
    aoId: integer("ao_id"),
    aoName: varchar("ao_name"),
    aoLogo: varchar("ao_logo"),
    aoWebsite: varchar("ao_website"),
    submittedBy: varchar("submitted_by").notNull(),
    submitterValidated: boolean("submitter_validated"),
    reviewedBy: varchar("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { mode: "string" }),
    status: updateRequestStatus().default("pending").notNull(),
    meta: jsonb().$type<UpdateRequestMeta>(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    requestType: requestType("request_type").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.eventId],
      foreignColumns: [events.id],
      name: "update_requests_event_id_fkey",
    }).onDelete("no action"),
    foreignKey({
      columns: [table.locationId],
      foreignColumns: [locations.id],
      name: "update_requests_location_id_fkey",
    }).onDelete("no action"),
    foreignKey({
      columns: [table.regionId],
      foreignColumns: [orgs.id],
      name: "update_requests_region_id_fkey",
    }).onDelete("no action"),
  ],
);

export const eventInstancesXEventTypes = pgTable(
  "event_instances_x_event_types",
  {
    eventInstanceId: integer("event_instance_id").notNull(),
    eventTypeId: integer("event_type_id").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.eventInstanceId],
      foreignColumns: [eventInstances.id],
      name: "event_instances_x_event_types_event_instance_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.eventTypeId],
      foreignColumns: [eventTypes.id],
      name: "event_instances_x_event_types_event_type_id_fkey",
    }),
    primaryKey({
      columns: [table.eventInstanceId, table.eventTypeId],
      name: "event_instances_x_event_types_pkey",
    }),
  ],
);

export const eventTagsXEventInstances = pgTable(
  "event_tags_x_event_instances",
  {
    eventInstanceId: integer("event_instance_id").notNull(),
    eventTagId: integer("event_tag_id").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.eventInstanceId],
      foreignColumns: [eventInstances.id],
      name: "event_tags_x_event_instances_event_instance_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.eventTagId],
      foreignColumns: [eventTags.id],
      name: "event_tags_x_event_instances_event_tag_id_fkey",
    }),
    primaryKey({
      columns: [table.eventInstanceId, table.eventTagId],
      name: "event_tags_x_event_instances_pkey",
    }),
  ],
);

export const rolesXPermissions = pgTable(
  "roles_x_permissions",
  {
    roleId: integer("role_id").notNull(),
    permissionId: integer("permission_id").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.permissionId],
      foreignColumns: [permissions.id],
      name: "roles_x_permissions_permission_id_fkey",
    }),
    foreignKey({
      columns: [table.roleId],
      foreignColumns: [roles.id],
      name: "roles_x_permissions_role_id_fkey",
    }),
    primaryKey({
      columns: [table.roleId, table.permissionId],
      name: "roles_x_permissions_pkey",
    }),
  ],
);

export const eventTagsXEvents = pgTable(
  "event_tags_x_events",
  {
    eventId: integer("event_id").notNull(),
    eventTagId: integer("event_tag_id").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.eventId],
      foreignColumns: [events.id],
      name: "event_tags_x_events_event_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.eventTagId],
      foreignColumns: [eventTags.id],
      name: "event_tags_x_events_event_tag_id_fkey",
    }),
    primaryKey({
      columns: [table.eventId, table.eventTagId],
      name: "event_tags_x_events_pkey",
    }),
  ],
);

export const eventsXEventTypes = pgTable(
  "events_x_event_types",
  {
    eventId: integer("event_id").notNull(),
    eventTypeId: integer("event_type_id").notNull(),
  },
  (table) => [
    index("idx_events_x_event_types_event_id").using(
      "btree",
      table.eventId.asc().nullsLast().op("int4_ops"),
    ),
    index("idx_events_x_event_types_event_type_id").using(
      "btree",
      table.eventTypeId.asc().nullsLast().op("int4_ops"),
    ),
    foreignKey({
      columns: [table.eventId],
      foreignColumns: [events.id],
      name: "events_x_event_types_event_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.eventTypeId],
      foreignColumns: [eventTypes.id],
      name: "events_x_event_types_event_type_id_fkey",
    }),
    primaryKey({
      columns: [table.eventId, table.eventTypeId],
      name: "events_x_event_types_pkey",
    }),
  ],
);

export const orgsXSlackSpaces = pgTable(
  "orgs_x_slack_spaces",
  {
    orgId: integer("org_id").notNull(),
    slackSpaceId: integer("slack_space_id").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [orgs.id],
      name: "orgs_x_slack_spaces_org_id_fkey",
    }),
    foreignKey({
      columns: [table.slackSpaceId],
      foreignColumns: [slackSpaces.id],
      name: "orgs_x_slack_spaces_slack_space_id_fkey",
    }),
    primaryKey({
      columns: [table.orgId, table.slackSpaceId],
      name: "orgs_x_slack_spaces_pkey",
    }),
  ],
);

export const achievementsXUsers = pgTable(
  "achievements_x_users",
  {
    achievementId: integer("achievement_id").notNull(),
    userId: integer("user_id").notNull(),
    awardYear: integer("award_year").notNull().default(-1),
    awardPeriod: integer("award_period").notNull().default(-1),
    dateAwarded: timestamp("date_awarded", { mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    meta: jsonb().$type<AchievementAwardMeta>(),
  },
  (table) => [
    foreignKey({
      columns: [table.achievementId],
      foreignColumns: [achievements.id],
      name: "achievements_x_users_achievement_id_fkey",
    }),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "achievements_x_users_user_id_fkey",
    }),
    primaryKey({
      columns: [
        table.achievementId,
        table.userId,
        table.awardYear,
        table.awardPeriod,
      ],
      name: "achievements_x_users_pkey",
    }),
  ],
);

export const positionsXOrgsXUsers = pgTable(
  "positions_x_orgs_x_users",
  {
    positionId: integer("position_id").notNull(),
    orgId: integer("org_id").notNull(),
    userId: integer("user_id").notNull(),
  },
  (table) => [
    // The PK leads with position_id, so lookups by user (me.profile,
    // position.getUserAssignments) or by org (position.getOrgAssignments)
    // need their own indexes.
    index("idx_positions_x_orgs_x_users_user_id").using(
      "btree",
      table.userId.asc().nullsLast().op("int4_ops"),
    ),
    index("idx_positions_x_orgs_x_users_org_id").using(
      "btree",
      table.orgId.asc().nullsLast().op("int4_ops"),
    ),
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [orgs.id],
      name: "positions_x_orgs_x_users_org_id_fkey",
    }),
    foreignKey({
      columns: [table.positionId],
      foreignColumns: [positions.id],
      name: "positions_x_orgs_x_users_position_id_fkey",
    }),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "positions_x_orgs_x_users_user_id_fkey",
    }),
    primaryKey({
      columns: [table.positionId, table.orgId, table.userId],
      name: "positions_x_orgs_x_users_pkey",
    }),
  ],
);

export const rolesXUsersXOrg = pgTable(
  "roles_x_users_x_org",
  {
    roleId: integer("role_id").notNull(),
    userId: integer("user_id").notNull(),
    orgId: integer("org_id").notNull(),
  },
  (table) => [
    // The PK leads with role_id, but the hot authorization paths filter by
    // user_id (alone, or with org_id) or by org_id alone. The (user_id,
    // org_id) index also serves user_id-only lookups.
    index("idx_roles_x_users_x_org_user_id_org_id").using(
      "btree",
      table.userId.asc().nullsLast().op("int4_ops"),
      table.orgId.asc().nullsLast().op("int4_ops"),
    ),
    // Keep: org_id-only lookups (e.g. map-request-notification) cannot use the
    // (user_id, org_id) index above because it leads with user_id.
    index("idx_roles_x_users_x_org_org_id").using(
      "btree",
      table.orgId.asc().nullsLast().op("int4_ops"),
    ),
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [orgs.id],
      name: "roles_x_users_x_org_org_id_fkey",
    }),
    foreignKey({
      columns: [table.roleId],
      foreignColumns: [roles.id],
      name: "roles_x_users_x_org_role_id_fkey",
    }),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "roles_x_users_x_org_user_id_fkey",
    }),
    primaryKey({
      columns: [table.roleId, table.userId, table.orgId],
      name: "roles_x_users_x_org_pkey",
    }),
  ],
);

export const expansionsXUsers = pgTable(
  "expansions_x_users",
  {
    expansionId: integer("expansion_id").notNull(),
    userId: integer("user_id").notNull(),
    requestDate: timestamp("request_date", { mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    notes: varchar(),
  },
  (table) => [
    foreignKey({
      columns: [table.expansionId],
      foreignColumns: [expansions.id],
      name: "expansions_x_users_expansion_id_fkey",
    }),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "expansions_x_users_user_id_fkey",
    }),
    primaryKey({
      columns: [table.expansionId, table.userId],
      name: "expansions_x_users_pkey",
    }),
  ],
);

export const authAccounts = pgTable(
  "auth_accounts",
  {
    userId: integer("user_id").notNull(),
    type: varchar().notNull(),
    provider: varchar().notNull(),
    providerAccountId: varchar("provider_account_id").notNull(),
    refreshToken: varchar("refresh_token"),
    accessToken: varchar("access_token"),
    expiresAt: timestamp("expires_at", { mode: "string" }),
    tokenType: varchar("token_type"),
    scope: varchar(),
    idToken: varchar("id_token"),
    sessionState: varchar("session_state"),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "auth_accounts_user_id_fkey",
    }),
    primaryKey({
      columns: [table.provider, table.providerAccountId],
      name: "auth_accounts_pkey",
    }),
  ],
);

export const authSessions = pgTable(
  "auth_sessions",
  {
    sessionToken: text("session_token").primaryKey().notNull(),
    userId: integer("user_id").notNull(),
    expires: timestamp({ mode: "string" }).notNull(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "auth_sessions_user_id_fkey",
    }).onDelete("cascade"),
  ],
);

export const authVerificationTokens = pgTable(
  "auth_verification_tokens",
  {
    identifier: varchar().notNull(),
    token: varchar().notNull(),
    expires: timestamp({ mode: "string" }).notNull(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.identifier, table.token],
      name: "auth_verification_tokens_pkey",
    }),
  ],
);

// One row per sign-in email the map's auth adapter allowed. Kept apart from
// auth_verification_tokens, whose rows are deleted on redemption, so
// redeeming a code can't erase its send from the per-address limit.
export const authVerificationSends = pgTable(
  "auth_verification_sends",
  {
    id: serial().primaryKey().notNull(),
    identifier: varchar().notNull(),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    index("idx_auth_verification_sends_identifier_created").using(
      "btree",
      table.identifier.asc().nullsLast().op("text_ops"),
      table.created.asc().nullsLast().op("timestamp_ops"),
    ),
  ],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: serial().primaryKey().notNull(),
    key: varchar().notNull(),
    name: varchar().notNull(),
    description: varchar(),
    ownerId: integer("owner_id"),
    revokedAt: timestamp("revoked_at", { mode: "string" }),
    lastUsedAt: timestamp("last_used_at", { mode: "string" }),
    expiresAt: timestamp("expires_at", { mode: "string" }),
    created: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updated: timestamp({ mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    unique("api_keys_key_key").on(table.key),
    foreignKey({
      columns: [table.ownerId],
      foreignColumns: [users.id],
      name: "api_keys_owner_id_fkey",
    }),
  ],
);

export const rolesXApiKeysXOrg = pgTable(
  "roles_x_api_keys_x_org",
  {
    roleId: integer("role_id").notNull(),
    apiKeyId: integer("api_key_id").notNull(),
    orgId: integer("org_id").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.roleId],
      foreignColumns: [roles.id],
      name: "roles_x_api_keys_x_org_role_id_fkey",
    }),
    foreignKey({
      columns: [table.apiKeyId],
      foreignColumns: [apiKeys.id],
      name: "roles_x_api_keys_x_org_api_key_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.orgId],
      foreignColumns: [orgs.id],
      name: "roles_x_api_keys_x_org_org_id_fkey",
    }),
    primaryKey({
      columns: [table.roleId, table.apiKeyId, table.orgId],
      name: "roles_x_api_keys_x_org_pkey",
    }),
  ],
);

// ---------------------------------------------------------------------------
// Auth schema — OAuth 2.0 / OIDC tables owned by apps/auth
// ---------------------------------------------------------------------------

export const authProviderSchema = pgSchema("auth");

export const oauthClients = authProviderSchema.table("oauth_clients", {
  id: text().primaryKey().notNull(),
  name: text().notNull(),
  clientSecretHash: text("client_secret_hash").notNull(),
  redirectUris: text("redirect_uris").notNull(), // JSON array
  allowedOrigin: text("allowed_origin").notNull(),
  scopes: text().default("openid profile email"),
  createdAt: timestamp("created_at", { mode: "string" })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  // Public clients (RFC 8252 native apps) cannot keep a client_secret
  // confidential; token exchange for them relies on PKCE instead of the
  // secret. Confidential (default) clients still require the secret.
  isPublic: boolean("is_public").default(false).notNull(),
});

export const oauthAuthorizationCodes = authProviderSchema.table(
  "oauth_authorization_codes",
  {
    code: text().primaryKey().notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    redirectUri: text("redirect_uri").notNull(),
    scopes: text(),
    codeChallenge: text("code_challenge"),
    codeChallengeMethod: text("code_challenge_method"),
    // OIDC replay-protection value from the original /authorize request,
    // echoed verbatim into the id_token's own nonce claim at code exchange.
    // Null when the client didn't send one (nonce is optional per spec).
    nonce: text(),
    // When the end user actually authenticated (their NextAuth session's
    // original sign-in, not this authorize request, which can reuse an
    // existing session much later) — becomes the id_token's auth_time
    // claim, and is carried forward onto the refresh token row below so
    // every subsequent refresh can keep reporting the true original login
    // instead of resetting to "now" on each rotation.
    authTime: timestamp("auth_time", { mode: "string" }),
    expiresAt: timestamp("expires_at", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
);

export const oauthAccessTokens = authProviderSchema.table(
  "oauth_access_tokens",
  {
    token: text().primaryKey().notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    scopes: text(),
    expiresAt: timestamp("expires_at", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
);

export const oauthRefreshTokens = authProviderSchema.table(
  "oauth_refresh_tokens",
  {
    token: text().primaryKey().notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    expiresAt: timestamp("expires_at", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    // Set (instead of deleting the row) when this token is consumed by a
    // refresh-token rotation. Kept around, distinct from natural expiry via
    // expiresAt, so a later presentation of this exact token can be told
    // apart from a garbage/never-issued token — see exchangeRefreshToken's
    // reuse-detection path (RFC 9700 §4.14.2).
    rotatedAt: timestamp("rotated_at", { mode: "string" }),
    // The scopes actually granted when this refresh token's lineage was
    // first issued (carried forward on every rotation). Without this,
    // exchangeRefreshToken had no way to recover the real grant and fell
    // back to the client's full registered scope — looser than the
    // authorization_code path, and the reason the refresh grant couldn't
    // enforce the same openid-gating rules that path already had.
    scopes: text(),
    // Carried forward from the authorization code that started this
    // token's lineage (see oauthAuthorizationCodes.authTime) — every
    // rotation reuses the same original value rather than resetting to
    // "now", so a relying party can still tell a 29-day-old login from a
    // fresh one purely from the auth_time claim.
    authTime: timestamp("auth_time", { mode: "string" }),
  },
);

export const emailMfaCodes = authProviderSchema.table("email_mfa_codes", {
  id: text().primaryKey().notNull(), // UUID
  email: text().notNull(),
  codeHash: text("code_hash").notNull(),
  expiresAt: timestamp("expires_at", { mode: "string" }).notNull(),
  consumedAt: timestamp("consumed_at", { mode: "string" }),
  attemptCount: integer("attempt_count").default(0).notNull(),
  createdAt: timestamp("created_at", { mode: "string" })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
});

// ---------------------------------------------------------------------------
// Better Auth tables. The existing oauth_* tables keep serving the
// hand-rolled OAuth server unchanged — these are additive, not a
// replacement, and AUTH_USE_BETTER_AUTH stays the gate for any live traffic
// reaching them.
//
// Field shapes were not hand-derived from docs — they're the literal output
// of `getAuthTables()` (from @better-auth/core/db) run against this app's
// actual plugin stack (emailOTP + jwt + oauthProvider + bearer), so this
// schema matches exactly what the adapter in
// apps/auth/src/lib/better-auth.ts will read and write, not a guess at it.
//
// Timestamps here use `mode: "date"`, unlike the rest of this file: Better
// Auth writes Date objects, which postgres-js rejects in "string" mode. Keep
// it that way if pasting `drizzle-kit pull` output, which emits "string".
// apps/auth/__tests__/lib/better-auth-drizzle-schema.test.ts enforces this.
//
// `betterAuthUser.id` deliberately holds the existing `users.id`, cast to
// text, rather than a separately-generated id. See the
// `databaseHooks.user.create.before` bridge in apps/auth/src/lib/
// better-auth.ts — that's what keeps `sub` on a Better Auth-issued access
// token equal to the same numeric user id every existing verifier
// (packages/sso-old's isAccessTokenPayload, apps/auth's own /userinfo, etc.)
// already expects, instead of minting a second, unrelated identity space
// that nothing downstream knows how to resolve.
// ---------------------------------------------------------------------------

export const betterAuthUser = authProviderSchema.table(
  "better_auth_user",
  {
    id: text().primaryKey().notNull(), // == users.id as a string, see block comment above
    name: text().notNull(),
    email: text().notNull(),
    emailVerified: boolean("email_verified").default(false).notNull(),
    image: text(),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    // Mirrors `id` (text) as an integer purely so Postgres can enforce a real
    // FK to users.id below — Better Auth itself needs `id` to stay text (see
    // block comment above), so this column exists mainly for referential
    // integrity; nothing in application code reads or writes it directly
    // (the email-sync trigger does query it — see the unique-constraint
    // comment below). Without the FK, deleting/merging a `users` row (e.g.
    // an account-merge admin action) leaves a dangling `better_auth_user`
    // row that can sign tokens for a user id that no longer exists, or that
    // gets reassigned to someone else.
    f3UserId: integer("f3_user_id").generatedAlwaysAs(sql`(id)::integer`),
  },
  (table) => [
    unique("better_auth_user_email_key").on(table.email),
    // Unique, not just indexed: this is a 1:1 shadow row per real user, and
    // a plain index wouldn't stop two different `id` text values that cast
    // to the same integer (e.g. "1" and "01") from both pointing at the
    // same `users.id`. The unique constraint also backs the email-sync
    // trigger's `WHERE f3_user_id = NEW.id` lookup (see the email-sync
    // migration's trigger function), so it stays an index scan as this
    // table grows.
    unique("better_auth_user_f3_user_id_key").on(table.f3UserId),
    // The application only ever writes `id` via one code path today, but
    // that's an app-level guarantee, not a database-level one — nothing
    // stops a manual UPDATE/INSERT (e.g. an admin doing incident surgery)
    // from writing a value the cast below can't handle safely. Requiring
    // `id` to already look like a canonical positive integer (no leading
    // zeros, no sign, no whitespace) closes that gap before it ever reaches
    // the `f3_user_id` cast or the unique/FK constraints above.
    check(
      "better_auth_user_id_is_canonical_integer",
      sql`${table.id} ~ '^[1-9][0-9]*$'`,
    ),
    foreignKey({
      columns: [table.f3UserId],
      foreignColumns: [users.id],
      name: "better_auth_user_f3_user_id_fkey",
    }).onDelete("cascade"),
  ],
);

export const betterAuthSession = authProviderSchema.table(
  "better_auth_session",
  {
    id: text().primaryKey().notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    token: text().notNull(),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => betterAuthUser.id, { onDelete: "cascade" }),
  },
  (table) => [unique("better_auth_session_token_key").on(table.token)],
);

// Part of Better Auth's core schema unconditionally (present regardless of
// which plugins are enabled) even though this app's plugin stack — emailOTP
// only, no social login, no email/password — never writes to it today.
export const betterAuthAccount = authProviderSchema.table(
  "better_auth_account",
  {
    id: text().primaryKey().notNull(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => betterAuthUser.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      mode: "date",
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      mode: "date",
    }),
    scope: text(),
    password: text(),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
);

// Backs the emailOTP plugin's one-time codes (this app's Better Auth
// equivalent of the existing email_mfa_codes table above — kept separate
// rather than reusing it, since Better Auth owns this table's shape).
export const betterAuthVerification = authProviderSchema.table(
  "better_auth_verification",
  {
    id: text().primaryKey().notNull(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
);

// Backs the jwt plugin's RS256 signing key. Whether this ends up being the
// live signing key (self-generated here) or a wrapper around the existing
// AUTH_JWT_PRIVATE_KEY / fixed "f3-auth-1" kid the hand-rolled server uses
// today is an open question (JWKS continuity across the two issuers), not
// resolved by this schema.
export const betterAuthJwks = authProviderSchema.table("better_auth_jwks", {
  id: text().primaryKey().notNull(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: timestamp("created_at", { mode: "date" })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
  expiresAt: timestamp("expires_at", { mode: "date" }),
  alg: text(),
  crv: text(),
});

// The oauthProvider plugin's own client registry — deliberately separate
// from oauth_clients above rather than a reshape of it. oauth_clients keeps
// serving the hand-rolled server unmodified; migrating existing client rows
// (admin, me, Digital Weinke) into this table is a one-time data migration
// script, not a schema change — see apps/auth/scripts/migrate-oauth-clients-
// to-better-auth.ts. Confidential clients' secrets are NOT migrated —
// Better Auth's own default secret hashing is preferred over matching
// oauth_clients.client_secret_hash's sha256 scheme, so admin/me need a new
// secret issued at cutover (open question, see that script's file comment).
export const betterAuthOauthClient = authProviderSchema.table(
  "better_auth_oauth_client",
  {
    id: text().primaryKey().notNull(),
    clientId: text("client_id").notNull(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: boolean(),
    skipConsent: boolean("skip_consent"),
    enableEndSession: boolean("enable_end_session"),
    subjectType: text("subject_type"),
    scopes: text().array(),
    clientCredentialsScopes: text("client_credentials_scopes").array(),
    // set null, not cascade: this is the client *owner* reference (who
    // registered the app), not a user-owned auth artifact. Deleting the
    // owning user shouldn't delete a registered OAuth client app out from
    // under whoever's still using it.
    userId: text("user_id").references(() => betterAuthUser.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { mode: "date" }),
    updatedAt: timestamp("updated_at", { mode: "date" }),
    name: text(),
    uri: text(),
    icon: text(),
    contacts: text().array(),
    tos: text(),
    policy: text(),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").array().notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: boolean(
      "backchannel_logout_session_required",
    ),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text(),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types").array(),
    responseTypes: text("response_types").array(),
    // Every client mapped from oauth_clients gets requirePKCE: true
    // regardless of confidential/public, matching the hand-rolled server's
    // current behavior (validateCodeVerifier is enforced unconditionally in
    // apps/auth/src/lib/oauth.ts, stricter than plain OAuth 2.1's
    // public-clients-only baseline) — this column is where that decision is
    // actually recorded per client, not assumed globally.
    requirePKCE: boolean("require_pkce"),
    dpopBoundAccessTokens: boolean("dpop_bound_access_tokens"),
    referenceId: text("reference_id"),
    metadata: jsonb(),
  },
  (table) => [
    unique("better_auth_oauth_client_client_id_key").on(table.clientId),
  ],
);

// The oauthProvider plugin's protected-resource registry. This app registers
// exactly one resource (the auth server's own issuer URL) with
// signingAlgorithm: "RS256" — without a registered resource, oauth-provider
// issues opaque reference access tokens instead of self-contained JWTs (see
// apps/auth/src/lib/better-auth.ts), and the hand-rolled server has always
// issued JWT access tokens.
export const betterAuthOauthResource = authProviderSchema.table(
  "better_auth_oauth_resource",
  {
    id: text().primaryKey().notNull(),
    identifier: text().notNull(),
    name: text().notNull(),
    accessTokenTtl: integer("access_token_ttl"),
    refreshTokenTtl: integer("refresh_token_ttl"),
    signingAlgorithm: text("signing_algorithm"),
    signingKeyId: text("signing_key_id"),
    allowedScopes: text("allowed_scopes").array(),
    customClaims: jsonb("custom_claims"),
    dpopBoundAccessTokensRequired: boolean("dpop_bound_access_tokens_required"),
    disabled: boolean(),
    createdAt: timestamp("created_at", { mode: "date" }),
    updatedAt: timestamp("updated_at", { mode: "date" }),
    policyVersion: integer("policy_version"),
    metadata: jsonb(),
  },
  (table) => [
    unique("better_auth_oauth_resource_identifier_key").on(table.identifier),
  ],
);

export const betterAuthOauthClientResource = authProviderSchema.table(
  "better_auth_oauth_client_resource",
  {
    id: text().primaryKey().notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => betterAuthOauthClient.clientId, {
        onDelete: "cascade",
      }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => betterAuthOauthResource.identifier, {
        onDelete: "cascade",
      }),
    metadata: jsonb(),
    createdAt: timestamp("created_at", { mode: "date" }),
  },
);

export const betterAuthOauthRefreshToken = authProviderSchema.table(
  "better_auth_oauth_refresh_token",
  {
    id: text().primaryKey().notNull(),
    token: text().notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => betterAuthOauthClient.clientId),
    sessionId: text("session_id").references(() => betterAuthSession.id, {
      onDelete: "set null",
    }),
    // cascade: this token is a user-owned artifact — deleting the user
    // should revoke every refresh token they hold, not block the deletion.
    userId: text("user_id")
      .notNull()
      .references(() => betterAuthUser.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text().array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    expiresAt: timestamp("expires_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" }),
    revoked: timestamp({ mode: "date" }),
    rotatedAt: timestamp("rotated_at", { mode: "date" }),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: timestamp("rotation_replay_expires_at", {
      mode: "date",
    }),
    authTime: timestamp("auth_time", { mode: "date" }),
    confirmation: jsonb(),
    scopes: text().array().notNull(),
  },
  (table) => [
    unique("better_auth_oauth_refresh_token_token_key").on(table.token),
  ],
);

export const betterAuthOauthAccessToken = authProviderSchema.table(
  "better_auth_oauth_access_token",
  {
    id: text().primaryKey().notNull(),
    // Nullable: with a registered resource + signingAlgorithm, oauth-provider
    // issues a self-contained JWT access token and this row is bookkeeping
    // (for revocation/introspection), not the token's source of truth — the
    // hand-rolled server's own oauth_access_tokens table is documented as
    // similarly vestigial for the same reason.
    token: text(),
    clientId: text("client_id")
      .notNull()
      .references(() => betterAuthOauthClient.clientId),
    sessionId: text("session_id").references(() => betterAuthSession.id, {
      onDelete: "set null",
    }),
    // cascade: same reasoning as the refresh token table above.
    userId: text("user_id").references(() => betterAuthUser.id, {
      onDelete: "cascade",
    }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text().array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: text("refresh_id").references(
      () => betterAuthOauthRefreshToken.id,
    ),
    expiresAt: timestamp("expires_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" }),
    revoked: timestamp({ mode: "date" }),
    confirmation: jsonb(),
    scopes: text().array().notNull(),
  },
  (table) => [
    unique("better_auth_oauth_access_token_token_key").on(table.token),
  ],
);

export const betterAuthOauthConsent = authProviderSchema.table(
  "better_auth_oauth_consent",
  {
    id: text().primaryKey().notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => betterAuthOauthClient.clientId),
    // cascade: same reasoning as the refresh/access token tables above.
    userId: text("user_id").references(() => betterAuthUser.id, {
      onDelete: "cascade",
    }),
    referenceId: text("reference_id"),
    resources: text().array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text().array().notNull(),
    createdAt: timestamp("created_at", { mode: "date" }),
    updatedAt: timestamp("updated_at", { mode: "date" }),
  },
);

// Backs the private_key_jwt client-authentication method's replay
// protection (RFC 7523). Unused today — every client mapped from
// oauth_clients uses client_secret_basic or none (public/PKCE), never
// private_key_jwt — kept only because oauth-provider's core schema requires
// it unconditionally.
export const betterAuthOauthClientAssertion = authProviderSchema.table(
  "better_auth_oauth_client_assertion",
  {
    id: text().primaryKey().notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
  },
);

// ---------------------------------------------------------------------------
// The OpenID Connect provider's tables (ADR 0009). Columns, types, defaults,
// foreign keys and indexes are what `npx auth@<installed better-auth version>
// generate` emits for the options in
// apps/auth/__tests__/lib/provider-schema.test.ts, except that
// oauth_client.user_id is ON DELETE SET NULL (see that column). `users` is
// Better Auth's user table, so every `user_id` is an integer foreign key to
// `users.id`.
//
// They live in their own `identity` schema, under the generator's own table,
// index and constraint names, so a Better Auth upgrade can be regenerated and
// diffed; keep that exception. The `auth` schema keeps auth2's tables and,
// on prod, legacy tables named `auth.session`, `auth.oauth_client`,
// `auth.oauth_access_token` and `auth.oauth_refresh_token` that predate this
// repo (see tooling/scripts/src/obfuscate-db.ts). The drizzle adapter finds
// each table by its key in `betterAuthSchema` (packages/db/src/index.ts),
// never by schema.
//
// The `better_auth_*` tables above are a separate set that the earlier auth3
// code maps; they don't back these provider tables.
// ---------------------------------------------------------------------------

export const identitySchema = pgSchema("identity");

export const providerSession = identitySchema.table(
  "session",
  {
    id: integer().generatedByDefaultAsIdentity().primaryKey(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    token: text().notNull().unique(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_user_id_idx").on(table.userId)],
);

// Part of Better Auth's core schema; sign-in by emailed code never writes it.
export const providerAccount = identitySchema.table(
  "account",
  {
    id: integer().generatedByDefaultAsIdentity().primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      mode: "date",
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      mode: "date",
    }),
    scope: text(),
    password: text(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("account_user_id_idx").on(table.userId)],
);

// Holds the emailed sign-in codes.
export const providerVerification = identitySchema.table(
  "verification",
  {
    id: integer().generatedByDefaultAsIdentity().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

// The jwt plugin's signing keys. Private keys are encrypted with
// BETTER_AUTH_SECRET.
export const providerJwks = identitySchema.table("jwks", {
  id: integer().generatedByDefaultAsIdentity().primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: timestamp("created_at", { mode: "date" }).notNull(),
  expiresAt: timestamp("expires_at", { mode: "date" }),
  alg: text(),
  crv: text(),
});

export const providerOauthClient = identitySchema.table(
  "oauth_client",
  {
    id: integer().generatedByDefaultAsIdentity().primaryKey(),
    clientId: text("client_id").notNull().unique(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: boolean().default(false),
    skipConsent: boolean("skip_consent"),
    enableEndSession: boolean("enable_end_session"),
    subjectType: text("subject_type"),
    scopes: text().array(),
    clientCredentialsScopes: text("client_credentials_scopes")
      .array()
      .default([]),
    // set null, not Better Auth's cascade: user_id is the admin who
    // registered the client, and deleting that person must not delete an app
    // registration others still sign in through. It also lets the staging
    // refresh keep staging's clients (tooling/scripts/src/staging-refresh.config.ts).
    userId: integer("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { mode: "date" }),
    updatedAt: timestamp("updated_at", { mode: "date" }),
    name: text(),
    uri: text(),
    icon: text(),
    contacts: text().array(),
    tos: text(),
    policy: text(),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").array().notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: boolean(
      "backchannel_logout_session_required",
    ),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text(),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types").array(),
    responseTypes: text("response_types").array(),
    requirePKCE: boolean("require_pkce"),
    dpopBoundAccessTokens: boolean("dpop_bound_access_tokens").default(false),
    referenceId: text("reference_id"),
    metadata: jsonb(),
  },
  (table) => [index("oauth_client_user_id_idx").on(table.userId)],
);

export const providerOauthResource = identitySchema.table("oauth_resource", {
  id: integer().generatedByDefaultAsIdentity().primaryKey(),
  identifier: text().notNull().unique(),
  name: text().notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes").array(),
  customClaims: jsonb("custom_claims"),
  dpopBoundAccessTokensRequired: boolean(
    "dpop_bound_access_tokens_required",
  ).default(false),
  disabled: boolean().default(false),
  createdAt: timestamp("created_at", { mode: "date" }),
  updatedAt: timestamp("updated_at", { mode: "date" }),
  policyVersion: integer("policy_version").default(1),
  metadata: jsonb(),
});

export const providerOauthClientResource = identitySchema.table(
  "oauth_client_resource",
  {
    id: integer().generatedByDefaultAsIdentity().primaryKey(),
    clientId: text("client_id").notNull(),
    resourceId: text("resource_id").notNull(),
    metadata: jsonb(),
    createdAt: timestamp("created_at", { mode: "date" }),
  },
  (table) => [
    foreignKey({
      columns: [table.clientId],
      foreignColumns: [providerOauthClient.clientId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.resourceId],
      foreignColumns: [providerOauthResource.identifier],
    }).onDelete("cascade"),
    uniqueIndex("oauth_client_resource_client_id_resource_id_uidx").on(
      table.clientId,
      table.resourceId,
    ),
    index("oauth_client_resource_client_id_idx").on(table.clientId),
    index("oauth_client_resource_resource_id_idx").on(table.resourceId),
  ],
);

export const providerOauthRefreshToken = identitySchema.table(
  "oauth_refresh_token",
  {
    id: integer().generatedByDefaultAsIdentity().primaryKey(),
    token: text().notNull().unique(),
    clientId: text("client_id").notNull(),
    sessionId: integer("session_id").references(() => providerSession.id, {
      onDelete: "set null",
    }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text().array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull(),
    revoked: timestamp({ mode: "date" }),
    rotatedAt: timestamp("rotated_at", { mode: "date" }),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: timestamp("rotation_replay_expires_at", {
      mode: "date",
    }),
    authTime: timestamp("auth_time", { mode: "date" }),
    confirmation: jsonb(),
    scopes: text().array().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.clientId],
      foreignColumns: [providerOauthClient.clientId],
    }).onDelete("cascade"),
    index("oauth_refresh_token_client_id_idx").on(table.clientId),
    index("oauth_refresh_token_session_id_idx").on(table.sessionId),
    index("oauth_refresh_token_user_id_idx").on(table.userId),
    index("oauth_refresh_token_authorization_code_id_idx").on(
      table.authorizationCodeId,
    ),
  ],
);

export const providerOauthAccessToken = identitySchema.table(
  "oauth_access_token",
  {
    id: integer().generatedByDefaultAsIdentity().primaryKey(),
    token: text().notNull().unique(),
    clientId: text("client_id").notNull(),
    sessionId: integer("session_id").references(() => providerSession.id, {
      onDelete: "set null",
    }),
    userId: integer("user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text().array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: integer("refresh_id"),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull(),
    revoked: timestamp({ mode: "date" }),
    confirmation: jsonb(),
    scopes: text().array().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.clientId],
      foreignColumns: [providerOauthClient.clientId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.refreshId],
      foreignColumns: [providerOauthRefreshToken.id],
    }).onDelete("cascade"),
    index("oauth_access_token_client_id_idx").on(table.clientId),
    index("oauth_access_token_session_id_idx").on(table.sessionId),
    index("oauth_access_token_user_id_idx").on(table.userId),
    index("oauth_access_token_authorization_code_id_idx").on(
      table.authorizationCodeId,
    ),
    index("oauth_access_token_refresh_id_idx").on(table.refreshId),
  ],
);

export const providerOauthConsent = identitySchema.table(
  "oauth_consent",
  {
    id: integer().generatedByDefaultAsIdentity().primaryKey(),
    clientId: text("client_id").notNull(),
    userId: integer("user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    referenceId: text("reference_id"),
    resources: text().array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text().array().notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.clientId],
      foreignColumns: [providerOauthClient.clientId],
    }).onDelete("cascade"),
    index("oauth_consent_client_id_idx").on(table.clientId),
    index("oauth_consent_user_id_idx").on(table.userId),
  ],
);

export const providerOauthClientAssertion = identitySchema.table(
  "oauth_client_assertion",
  {
    id: integer().generatedByDefaultAsIdentity().primaryKey(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
  },
);

export const providerRateLimit = identitySchema.table("rate_limit", {
  id: integer().generatedByDefaultAsIdentity().primaryKey(),
  key: text().notNull().unique(),
  count: integer().notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

// ─── codex schema ────────────────────────────────────────────────────────────
// Mirrors the standalone Codex database's `codex` schema, plus a primary key
// on every table: audit history's `audit.enable_tracking` derives row_id from
// pg_constraint and refuses a table without one. Migration 0046 bootstraps the
// schema on a fresh database; where it already exists it adds only missing keys
// and indexes and drops the redundant unique_entry_tag, since the tables are
// owned by the Codex app's role. The camelCase
// columns on `tags` and the `references` table name are reproduced as-is.
// Note: `serial` names the references sequence `references_id_seq` rather
// than the dump's `codex_references_id_seq` — a cosmetic difference.

export const codexSchema = pgSchema("codex");

export const codexAdmins = codexSchema.table("admins", {
  id: serial("id").primaryKey().notNull(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  createdAt: timestamp("created_at", { mode: "string" }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).defaultNow().notNull(),
});

// `references` is a reserved word; kept as the literal table name from the dump.
// Legacy table: its integer from/to ids cannot join to `codexEntries.id`
// (text), so the live relationship table is `codexEntryReferences` below.
export const codexReferences = codexSchema.table("references", {
  id: serial("id").primaryKey().notNull(),
  fromEntryId: integer("from_entry_id").notNull(),
  toEntryId: integer("to_entry_id").notNull(),
  context: varchar("context"),
  created: timestamp("created", { mode: "string" }).notNull(),
  updated: timestamp("updated", { mode: "string" }).notNull(),
});

export const codexEntries = codexSchema.table("entries", {
  id: text("id").primaryKey().notNull(),
  title: text("title").notNull(),
  definition: text("definition").notNull(),
  type: text("type").notNull(),
  aliases: jsonb("aliases"),
  videoLink: text("video_link"),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
  mentionedEntries: jsonb("mentioned_entries"),
});

export const codexEntryReferences = codexSchema.table(
  "entry_references",
  {
    id: integer("id").primaryKey().notNull(),
    sourceEntryId: text("source_entry_id").notNull(),
    targetEntryId: text("target_entry_id").notNull(),
    context: text("context"),
    createdAt: timestamp("created_at", { mode: "string" }),
    updatedAt: timestamp("updated_at", { mode: "string" }),
  },
  (t) => [
    unique("unique_source_target").on(t.sourceEntryId, t.targetEntryId),
    index("idx_entry_references_target_entry_id").on(t.targetEntryId),
  ],
);

export const codexEntryTags = codexSchema.table(
  "entry_tags",
  {
    entryId: text("entry_id").notNull(),
    tagId: text("tag_id").notNull(),
  },
  (t) => [
    // No UNIQUE (entry_id, tag_id) beside this PK: it would only add a second,
    // identical index to maintain, and the app's ON CONFLICT (entry_id, tag_id)
    // is satisfied by the primary key index alone.
    primaryKey({ name: "entry_tags_pkey", columns: [t.entryId, t.tagId] }),
    index("idx_entry_tags_tag_id").on(t.tagId),
  ],
);

export const codexTags = codexSchema.table("tags", {
  // The app upserts tags with ON CONFLICT (name).
  name: text("name").notNull().unique("tags_name_unique"),
  // The app keys tags by this uuid/slug string and entry_tags.tag_id points at
  // it, so it is the PK (not `name`, which can be edited).
  id: varchar("id").primaryKey(),
  createdAt: timestamp("createdAt", {
    withTimezone: true,
    mode: "string",
  }).defaultNow(),
  updatedAt: timestamp("updatedAt", {
    withTimezone: true,
    mode: "string",
  }).defaultNow(),
});

export const codexUserSubmissions = codexSchema.table("user_submissions", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  submissionType: text("submission_type").notNull(),
  data: jsonb("data").notNull(),
  submitterName: text("submitter_name"),
  submitterEmail: text("submitter_email"),
  status: text("status").notNull(),
  timestamp: timestamp("timestamp", {
    withTimezone: true,
    mode: "string",
  }).notNull(),
  createdAt: timestamp("created_at", {
    withTimezone: true,
    mode: "string",
  }).notNull(),
  updatedAt: timestamp("updated_at", {
    withTimezone: true,
    mode: "string",
  }).notNull(),
  rejectionReason: text("rejection_reason"),
  adminNotes: text("admin_notes"),
});
