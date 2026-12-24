import { sql } from "drizzle-orm";
import {
  bigint,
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
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

import {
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
    // Better Auth's `emailVerified` (ADR 0009). Not backfilled: set when
    // someone first signs in with an emailed code.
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
// The OpenID Connect provider's tables (ADR 0009). Columns, types, defaults,
// foreign keys and indexes are what `npx auth@<installed better-auth version>
// generate` emits for apps/auth's config (drizzle, `generateId: "serial"`,
// plugins emailOTP, jwt and oauthProvider, `rateLimit.storage: "database"`),
// with `users` as Better Auth's user table, so every `user_id` is an integer
// foreign key to `users.id`.
//
// Table and index names carry a `provider_` prefix instead of Better Auth's
// defaults (`session`, `oauth_client`, ...): prod's `auth` schema still holds
// legacy tables named `auth.session`, `auth.oauth_client`,
// `auth.oauth_access_token` and `auth.oauth_refresh_token` from an auth setup
// that predates this repo (see tooling/scripts/src/obfuscate-db.ts). Better
// Auth never sees the SQL names: the drizzle adapter finds each table by its
// key in `betterAuthSchema` (packages/db/src/index.ts), which is the default
// model name, so the provider's config needs no `modelName` options.
// ---------------------------------------------------------------------------

export const providerSession = authProviderSchema.table(
  "provider_session",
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
  (table) => [index("provider_session_user_id_idx").on(table.userId)],
);

// Part of Better Auth's core schema; sign-in by emailed code never writes it.
export const providerAccount = authProviderSchema.table(
  "provider_account",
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
  (table) => [index("provider_account_user_id_idx").on(table.userId)],
);

// Holds the emailed sign-in codes.
export const providerVerification = authProviderSchema.table(
  "provider_verification",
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
  (table) => [
    index("provider_verification_identifier_idx").on(table.identifier),
  ],
);

// The jwt plugin's signing keys. Private keys are encrypted with
// BETTER_AUTH_SECRET.
export const providerJwks = authProviderSchema.table("provider_jwks", {
  id: integer().generatedByDefaultAsIdentity().primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: timestamp("created_at", { mode: "date" }).notNull(),
  expiresAt: timestamp("expires_at", { mode: "date" }),
  alg: text(),
  crv: text(),
});

export const providerOauthClient = authProviderSchema.table(
  "provider_oauth_client",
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
  (table) => [index("provider_oauth_client_user_id_idx").on(table.userId)],
);

export const providerOauthResource = authProviderSchema.table(
  "provider_oauth_resource",
  {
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
  },
);

export const providerOauthClientResource = authProviderSchema.table(
  "provider_oauth_client_resource",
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
      name: "provider_oauth_client_resource_client_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.resourceId],
      foreignColumns: [providerOauthResource.identifier],
      name: "provider_oauth_client_resource_resource_id_fkey",
    }).onDelete("cascade"),
    uniqueIndex("provider_oauth_client_resource_client_id_resource_id_uidx").on(
      table.clientId,
      table.resourceId,
    ),
    index("provider_oauth_client_resource_client_id_idx").on(table.clientId),
    index("provider_oauth_client_resource_resource_id_idx").on(
      table.resourceId,
    ),
  ],
);

export const providerOauthRefreshToken = authProviderSchema.table(
  "provider_oauth_refresh_token",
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
      name: "provider_oauth_refresh_token_client_id_fkey",
    }).onDelete("cascade"),
    index("provider_oauth_refresh_token_client_id_idx").on(table.clientId),
    index("provider_oauth_refresh_token_session_id_idx").on(table.sessionId),
    index("provider_oauth_refresh_token_user_id_idx").on(table.userId),
    index("provider_oauth_refresh_token_authorization_code_id_idx").on(
      table.authorizationCodeId,
    ),
  ],
);

export const providerOauthAccessToken = authProviderSchema.table(
  "provider_oauth_access_token",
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
      name: "provider_oauth_access_token_client_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.refreshId],
      foreignColumns: [providerOauthRefreshToken.id],
      name: "provider_oauth_access_token_refresh_id_fkey",
    }).onDelete("cascade"),
    index("provider_oauth_access_token_client_id_idx").on(table.clientId),
    index("provider_oauth_access_token_session_id_idx").on(table.sessionId),
    index("provider_oauth_access_token_user_id_idx").on(table.userId),
    index("provider_oauth_access_token_authorization_code_id_idx").on(
      table.authorizationCodeId,
    ),
    index("provider_oauth_access_token_refresh_id_idx").on(table.refreshId),
  ],
);

export const providerOauthConsent = authProviderSchema.table(
  "provider_oauth_consent",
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
      name: "provider_oauth_consent_client_id_fkey",
    }).onDelete("cascade"),
    index("provider_oauth_consent_client_id_idx").on(table.clientId),
    index("provider_oauth_consent_user_id_idx").on(table.userId),
  ],
);

export const providerOauthClientAssertion = authProviderSchema.table(
  "provider_oauth_client_assertion",
  {
    id: integer().generatedByDefaultAsIdentity().primaryKey(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
  },
);

export const providerRateLimit = authProviderSchema.table(
  "provider_rate_limit",
  {
    id: integer().generatedByDefaultAsIdentity().primaryKey(),
    key: text().notNull().unique(),
    count: integer().notNull(),
    lastRequest: bigint("last_request", { mode: "number" }).notNull(),
  },
);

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
