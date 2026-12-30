import { ORPCError } from "@orpc/server";
import { z } from "zod";

import type { InferInsertModel } from "@acme/db";
import { and, asc, eq, inArray, isNull, or, schema } from "@acme/db";
import { AchievementCadence, EventCategory } from "@acme/shared/app/enums";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import { queryBooleanSchema } from "@acme/shared/app/functions";
import { Permission } from "@acme/shared/app/permissions";

import { actingUserNotAllowed } from "../acting-user";
import { getDescendantOrgIds } from "../get-descendant-org-ids";
import { getAwardPeriod } from "../lib/achievement-period";
import type { Context } from "../shared";
import { permissionProcedure } from "../shared";

/** The metrics the automatic award job can count. */
const THRESHOLD_TYPES = ["posts", "qs", "unique_aos", "posts_at_ao"] as const;

const NAME_MAX = 100;
const DESCRIPTION_MAX = 500;
const FILTER_IDS_MAX = 100;
const FILTER_CLAUSES_MAX = 20;
const AWARD_USERS_MAX = 500;
const EARNED_ON_MIN = "2000-01-01";

const idSchema = z.number().int().min(1).max(2147483647);
const idListSchema = z.array(idSchema).max(FILTER_IDS_MAX);
const flagSchema = z.union([z.literal(0), z.literal(1)]);

const filterClauseSchema = z
  .strictObject({
    event_category: z
      .array(z.enum(EventCategory))
      .max(EventCategory.length)
      .optional()
      .describe(`Event categories: ${EventCategory.join(", ")}`),
    event_type_id: idListSchema.optional().describe("Event type ids"),
    event_tag_id: idListSchema.optional().describe("Event tag ids"),
    first_f_ind: flagSchema.optional().describe("1st F indicator: 1 or 0"),
    second_f_ind: flagSchema.optional().describe("2nd F indicator: 1 or 0"),
    third_f_ind: flagSchema.optional().describe("3rd F indicator: 1 or 0"),
    ao_org_id: idSchema.optional().describe("AO org id"),
  })
  .describe("One filter clause; unknown keys are rejected");

const autoFiltersSchema = z
  .strictObject({
    include: z
      .array(filterClauseSchema)
      .max(FILTER_CLAUSES_MAX)
      .optional()
      .describe("Clauses describing events to count"),
    exclude: z
      .array(filterClauseSchema)
      .max(FILTER_CLAUSES_MAX)
      .optional()
      .describe("Clauses describing events to leave out"),
  })
  .describe(
    "Event filters stored for the automatic award job, which decides how each key applies",
  );

type AutoFilters = z.infer<typeof autoFiltersSchema>;

/** Trimmed; an empty string becomes null. */
const optionalTextSchema = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => value || null)
    .nullable()
    .optional();

const isHttpUrl = (value: string) => {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

const imageUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .transform((value) => value || null)
  .nullable()
  .optional();

const achievementOutputSchema = z.object({
  id: z.number().describe("Achievement id"),
  name: z.string().describe("Achievement name"),
  description: z.string().nullable().describe("Achievement description"),
  imageUrl: z.string().nullable().describe("URL of the achievement's image"),
  specificOrgId: z
    .number()
    .nullable()
    .describe("Region the achievement belongs to; null for nation-wide"),
  isActive: z.boolean().describe("False once the achievement is deleted"),
  autoAward: z
    .boolean()
    .describe("Whether the daily job awards it automatically"),
  autoCadence: z
    .enum(AchievementCadence)
    .nullable()
    .describe(`Award period: ${AchievementCadence.join(", ")}`),
  autoThresholdType: z
    .string()
    .nullable()
    .describe(`Metric counted: ${THRESHOLD_TYPES.join(", ")}`),
  autoThreshold: z
    .number()
    .nullable()
    .describe("Metric value needed in one period to earn it"),
  autoFilters: z
    .unknown()
    .nullable()
    .describe("Event filters stored for the automatic award job"),
  created: z.string().describe("When the achievement was created"),
  updated: z.string().describe("When the achievement was last changed"),
});

const achievementColumns = {
  id: schema.achievements.id,
  name: schema.achievements.name,
  description: schema.achievements.description,
  imageUrl: schema.achievements.imageUrl,
  specificOrgId: schema.achievements.specificOrgId,
  isActive: schema.achievements.isActive,
  autoAward: schema.achievements.autoAward,
  autoCadence: schema.achievements.autoCadence,
  autoThresholdType: schema.achievements.autoThresholdType,
  autoThreshold: schema.achievements.autoThreshold,
  autoFilters: schema.achievements.autoFilters,
  created: schema.achievements.created,
  updated: schema.achievements.updated,
};

const getNationOrgId = async (ctx: Context): Promise<number> => {
  const [nation] = await ctx.db
    .select({ id: schema.orgs.id })
    .from(schema.orgs)
    .where(eq(schema.orgs.orgType, "nation"));
  if (!nation) {
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "Nation organization not found",
    });
  }
  return nation.id;
};

const badRequest = (message: string) =>
  new ORPCError("BAD_REQUEST", { message });

/**
 * Require http(s) for changed image URLs, while allowing stored URLs to be
 * resubmitted unchanged so unrelated edits remain possible.
 */
const assertImageUrl = (
  imageUrl: string | null | undefined,
  storedImageUrl: string | null | undefined,
) => {
  if (imageUrl && imageUrl !== storedImageUrl?.trim() && !isHttpUrl(imageUrl)) {
    throw badRequest("The image URL must be an http(s) URL");
  }
};

type FilterKind = "include" | "exclude";

/**
 * A clause as a comparable string: keys sorted, and a true/false F indicator
 * read as the 1/0 the API takes, so a stored clause matches its resubmission.
 */
const clauseKey = (clause: Record<string, unknown>) =>
  JSON.stringify(
    Object.keys(clause)
      .sort()
      .map((key) => {
        const value = clause[key];
        return [key, typeof value === "boolean" ? Number(value) : value];
      }),
  );

/** The stored filters' clauses on one list, as clause keys. */
const storedClauseKeys = (
  storedFilters: unknown,
  kind: FilterKind,
): Set<string> => {
  if (!storedFilters || typeof storedFilters !== "object") return new Set();
  const list = (storedFilters as Record<string, unknown>)[kind];
  if (!Array.isArray(list)) return new Set();
  return new Set(
    (list as unknown[])
      .filter(
        (clause): clause is Record<string, unknown> =>
          !!clause && typeof clause === "object" && !Array.isArray(clause),
      )
      .map(clauseKey),
  );
};

type FilterClause = NonNullable<AutoFilters[FilterKind]>[number];

/** A submitted clause allowed only because it is already stored on its list. */
interface StoredClauseUse {
  kind: FilterKind;
  clause: FilterClause;
}

const inactiveAoMessage = "A filter names an AO this achievement can't use";

/**
 * Event types and tags must be active and nation-wide or the achievement's
 * region's own; an AO must be active and, for a region's achievement, somewhere
 * below that region. A nation-wide achievement may use only nation-wide types
 * and tags. A clause already stored on the same list may be resubmitted
 * unchanged while a type, tag or AO it names is inactive, so unrelated edits
 * remain possible after one is deactivated; each must still be in range.
 * Returns the clauses that relied on that exception, to check again against
 * the locked row.
 */
const assertFilterReferences = async (
  ctx: Context,
  filters: AutoFilters,
  orgId: number | null,
  storedFilters: unknown,
): Promise<StoredClauseUse[]> => {
  const clauses = [...(filters.include ?? []), ...(filters.exclude ?? [])];
  const typeIds = [...new Set(clauses.flatMap((c) => c.event_type_id ?? []))];
  const tagIds = [...new Set(clauses.flatMap((c) => c.event_tag_id ?? []))];
  const aoIds = [
    ...new Set(clauses.flatMap((c) => (c.ao_org_id ? [c.ao_org_id] : []))),
  ];
  // Each in-range id mapped to whether it is active.
  const inRange = (
    rows: { id: number; specificOrgId: number | null; isActive: boolean }[],
  ) =>
    new Map(
      rows
        .filter((r) => r.specificOrgId === null || r.specificOrgId === orgId)
        .map((r) => [r.id, r.isActive]),
    );

  const typeRange = typeIds.length
    ? inRange(
        await ctx.db
          .select({
            id: schema.eventTypes.id,
            specificOrgId: schema.eventTypes.specificOrgId,
            isActive: schema.eventTypes.isActive,
          })
          .from(schema.eventTypes)
          .where(inArray(schema.eventTypes.id, typeIds)),
      )
    : new Map<number, boolean>();

  const tagRange = tagIds.length
    ? inRange(
        await ctx.db
          .select({
            id: schema.eventTags.id,
            specificOrgId: schema.eventTags.specificOrgId,
            isActive: schema.eventTags.isActive,
          })
          .from(schema.eventTags)
          .where(inArray(schema.eventTags.id, tagIds)),
      )
    : new Map<number, boolean>();

  let aoRange = new Map<number, boolean>();
  if (aoIds.length) {
    const regionOrgIds =
      orgId === null ? null : await getDescendantOrgIds(ctx.db, [orgId]);
    const rows = await ctx.db
      .select({ id: schema.orgs.id, isActive: schema.orgs.isActive })
      .from(schema.orgs)
      .where(
        and(
          inArray(schema.orgs.id, aoIds),
          eq(schema.orgs.orgType, "ao"),
          regionOrgIds === null
            ? undefined
            : inArray(schema.orgs.id, regionOrgIds),
        ),
      );
    aoRange = new Map(rows.map((r) => [r.id, r.isActive]));
  }

  const checks = [
    {
      range: typeRange,
      ids: (c: FilterClause) => c.event_type_id ?? [],
      message: "A filter names an event type this achievement can't use",
    },
    {
      range: tagRange,
      ids: (c: FilterClause) => c.event_tag_id ?? [],
      message: "A filter names an event tag this achievement can't use",
    },
    {
      range: aoRange,
      ids: (c: FilterClause) => (c.ao_org_id ? [c.ao_org_id] : []),
      message: inactiveAoMessage,
    },
  ];
  const storedUses = new Map<FilterClause, StoredClauseUse>();
  for (const { range, ids, message } of checks) {
    for (const kind of ["include", "exclude"] as const) {
      const storedKeys = storedClauseKeys(storedFilters, kind);
      for (const clause of filters[kind] ?? []) {
        for (const id of ids(clause)) {
          const isActive = range.get(id);
          if (
            isActive === undefined ||
            (!isActive && !storedKeys.has(clauseKey(clause)))
          ) {
            throw badRequest(message);
          }
          if (!isActive) storedUses.set(clause, { kind, clause });
        }
      }
    }
  }
  return [...storedUses.values()];
};

/** Each clause must still be stored on its list in the locked row. */
const assertClausesStillStored = (
  storedUses: StoredClauseUse[],
  storedFilters: unknown,
) => {
  for (const { kind, clause } of storedUses) {
    if (!storedClauseKeys(storedFilters, kind).has(clauseKey(clause))) {
      throw new ORPCError("CONFLICT", {
        message:
          "This achievement's filters changed while saving. Reopen it and try again.",
      });
    }
  }
};

const crupdateInputSchema = z.object({
  id: idSchema.optional().describe("Achievement to update; omit to create"),
  name: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX)
    .optional()
    .describe("Achievement name; required to create"),
  description: optionalTextSchema(DESCRIPTION_MAX).describe(
    "Achievement description",
  ),
  imageUrl: imageUrlSchema.describe(
    "URL of the achievement's image; a new or changed one must be http(s)",
  ),
  specificOrgId: idSchema
    .nullable()
    .optional()
    .describe(
      "Active region the achievement belongs to, or null for nation-wide. Set on create only",
    ),
  autoAward: z
    .boolean()
    .optional()
    .describe("Whether the daily job awards it automatically"),
  autoCadence: z
    .enum(AchievementCadence)
    .nullable()
    .optional()
    .describe("Award period"),
  autoThresholdType: z
    .enum(THRESHOLD_TYPES)
    .nullable()
    .optional()
    .describe("Metric counted"),
  autoThreshold: z
    .number()
    .int()
    .min(1)
    .max(2147483647)
    .nullable()
    .optional()
    .describe("Metric value needed in one period to earn it"),
  autoFilters: autoFiltersSchema.optional(),
});

/** Today's date (YYYY-MM-DD) in US Central time, the date stored on a new award. */
const todayCentral = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

const earnedOnSchema = z.iso.date().refine((date) => date >= EARNED_ON_MIN, {
  error: `Must be ${EARNED_ON_MIN} or later`,
});

/** Where a bulk award came from, stored in its `meta`. */
const AWARD_SOURCES = ["auto", "backfill"] as const;

const awardOutputSchema = z.object({
  achievementId: z.number().describe("The achievement that was awarded"),
  awardYear: z
    .number()
    .describe(
      "Year the awards count toward: the ISO year for weekly, -1 for lifetime, otherwise the calendar year",
    ),
  awardPeriod: z
    .number()
    .describe(
      "Period of that year the awards count toward: ISO week, month or quarter number, 1 for yearly, -1 for lifetime or with no cadence",
    ),
  awardedUserIds: z
    .array(z.number())
    .describe("Users this call gave the award to, in ascending order"),
  alreadyAwardedUserIds: z
    .array(z.number())
    .describe(
      "Users who already held the award for the period, left unchanged, in ascending order",
    ),
});

type Tx = Parameters<Parameters<Context["db"]["transaction"]>[0]>[0];

/**
 * The active users among `userIds`, locked until `tx` ends. Ascending, so two
 * calls awarding the same users insert in the same order and can't deadlock on
 * the award key.
 */
const lockActiveUserIds = async (
  tx: Tx,
  userIds: number[],
): Promise<number[]> => {
  const users = await tx
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(
      and(inArray(schema.users.id, userIds), eq(schema.users.status, "active")),
    )
    .orderBy(asc(schema.users.id))
    .for("share");
  return users.map((user) => user.id);
};

/**
 * Gives `award` to each user and returns those who got it; one who already
 * holds it for the period keeps theirs unchanged and is left out.
 */
const insertAwards = async (
  tx: Tx,
  userIds: number[],
  award: Omit<InferInsertModel<typeof schema.achievementsXUsers>, "userId">,
): Promise<Set<number>> => {
  if (userIds.length === 0) return new Set();
  const inserted = await tx
    .insert(schema.achievementsXUsers)
    .values(userIds.map((userId) => ({ ...award, userId })))
    .onConflictDoNothing()
    .returning({ userId: schema.achievementsXUsers.userId });
  return new Set(inserted.map((row) => row.userId));
};

/**
 * The award job calls these as itself. A signed-in member and a call that
 * names an acting user are refused, even if that person holds the role.
 */
const awardJobProcedure = permissionProcedure(
  Permission.AchievementsAwardBulk,
).use(({ context, next }) => {
  if (context.session?.delegation) {
    throw actingUserNotAllowed(
      "Automatic award endpoints don't accept calls made on behalf of a user",
    );
  }
  if (!context.session?.apiKey) {
    throw new ORPCError("UNAUTHORIZED", {
      message: "Only an API key can use the automatic award endpoints",
    });
  }
  return next({ context });
});

export const achievementRouter = {
  byOrgId: permissionProcedure(Permission.EntitiesManage)
    .input(
      z.object({
        orgId: z.coerce.number().int().min(1).max(2147483647),
        ignoreNationAchievements: queryBooleanSchema.optional(),
      }),
    )
    .route({
      method: "GET",
      path: "/org/{orgId}",
      tags: ["achievement"],
      summary: "List an org's achievements",
      description:
        "Active achievements of the org, plus nation-wide ones unless ignoreNationAchievements is true, ordered by name",
    })
    .output(
      z.object({
        achievements: z
          .array(achievementOutputSchema)
          .describe("The org's achievements"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const [org] = await ctx.db
        .select({ id: schema.orgs.id })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, input.orgId));
      if (!org) {
        throw new ORPCError("NOT_FOUND", { message: "Organization not found" });
      }
      await ctx.assertPermissionsOnOrg(org.id);
      const achievements = await ctx.db
        .select(achievementColumns)
        .from(schema.achievements)
        .where(
          and(
            eq(schema.achievements.isActive, true),
            input.ignoreNationAchievements
              ? eq(schema.achievements.specificOrgId, input.orgId)
              : or(
                  eq(schema.achievements.specificOrgId, input.orgId),
                  isNull(schema.achievements.specificOrgId),
                ),
          ),
        )
        .orderBy(asc(schema.achievements.name), asc(schema.achievements.id));
      return { achievements };
    }),

  byId: permissionProcedure(Permission.EntitiesManage)
    .input(z.object({ id: z.coerce.number().int().min(1).max(2147483647) }))
    .route({
      method: "GET",
      path: "/id/{id}",
      tags: ["achievement"],
      summary: "Get an achievement",
      description:
        "One achievement, active or deleted. For a nation-wide achievement, the permission on any org is enough",
    })
    .output(z.object({ achievement: achievementOutputSchema }))
    .handler(async ({ context: ctx, input }) => {
      const [achievement] = await ctx.db
        .select(achievementColumns)
        .from(schema.achievements)
        .where(eq(schema.achievements.id, input.id));
      if (!achievement) {
        throw new ORPCError("NOT_FOUND", { message: "Achievement not found" });
      }
      // A nation-wide achievement is in every org's list, so the procedure's
      // check (the permission on some org) is enough to read one.
      if (achievement.specificOrgId !== null) {
        await ctx.assertPermissionsOnOrg(achievement.specificOrgId);
      }
      return { achievement };
    }),

  crupdate: permissionProcedure(Permission.EntitiesManage)
    .input(crupdateInputSchema)
    .route({
      method: "POST",
      path: "/",
      tags: ["achievement"],
      summary: "Create or update an achievement",
      description:
        "Creates an achievement, or with id updates one: fields left out are unchanged, null clears description, imageUrl, autoCadence, autoThresholdType or autoThreshold, and {} clears autoFilters. Its org can't change. With auto-award on, the saved achievement needs a cadence, a threshold type and a threshold of at least 1. A new or changed imageUrl must be an http(s) URL",
    })
    .output(z.object({ achievement: achievementOutputSchema }))
    .handler(async ({ context: ctx, input }) => {
      const { id, specificOrgId, ...fields } = input;
      const nationOrgId = await getNationOrgId(ctx);

      // Permission and filter checks query outside the transaction below, so a
      // save never waits for a second pool connection while holding one. They
      // need no lock: an achievement's org can't change, and a filter clause
      // allowed only because it is stored is checked again on the locked row.
      let orgId: number | null;
      let storedFilters: unknown = null;
      if (id) {
        const [stored] = await ctx.db
          .select({
            specificOrgId: schema.achievements.specificOrgId,
            autoFilters: schema.achievements.autoFilters,
          })
          .from(schema.achievements)
          .where(eq(schema.achievements.id, id));
        if (!stored) {
          throw new ORPCError("NOT_FOUND", {
            message: "Achievement not found",
          });
        }
        orgId = stored.specificOrgId;
        storedFilters = stored.autoFilters;
        if (specificOrgId !== undefined && specificOrgId !== orgId) {
          throw badRequest("An achievement's org can't be changed");
        }
        await ctx.assertPermissionsOnOrg(orgId ?? nationOrgId);
      } else {
        orgId = specificOrgId ?? null;
        if (orgId !== null) {
          const [org] = await ctx.db
            .select({ id: schema.orgs.id })
            .from(schema.orgs)
            .where(eq(schema.orgs.id, orgId));
          if (!org) {
            throw new ORPCError("NOT_FOUND", {
              message: "Organization not found",
            });
          }
        }
        await ctx.assertPermissionsOnOrg(orgId ?? nationOrgId);
        if (fields.name === undefined) {
          throw badRequest("Name is required");
        }
      }
      let storedUses: StoredClauseUse[] = [];
      if (fields.autoFilters) {
        storedUses = await assertFilterReferences(
          ctx,
          fields.autoFilters,
          orgId,
          storedFilters,
        );
      }

      // The achievement row (or, for a create, its region) stays locked until
      // the write, so the rules are checked against the version it changes.
      const achievement = await ctx.db.transaction(async (tx) => {
        const [existing] = id
          ? await tx
              .select()
              .from(schema.achievements)
              .where(eq(schema.achievements.id, id))
              .for("update")
          : [];
        if (id && !existing) {
          throw new ORPCError("NOT_FOUND", {
            message: "Achievement not found",
          });
        }
        if (!existing && orgId !== null) {
          const [org] = await tx
            .select({
              orgType: schema.orgs.orgType,
              isActive: schema.orgs.isActive,
            })
            .from(schema.orgs)
            .where(eq(schema.orgs.id, orgId))
            .for("share");
          if (org?.orgType !== "region" || !org.isActive) {
            throw badRequest("An achievement belongs to an active region");
          }
        }

        const changes = stripUndefined(fields);
        if (existing && Object.keys(changes).length === 0) {
          const [unchanged] = await tx
            .select(achievementColumns)
            .from(schema.achievements)
            .where(eq(schema.achievements.id, existing.id));
          return unchanged;
        }

        const merged = { ...existing, ...changes };
        if (
          merged.autoAward &&
          (!merged.autoCadence ||
            !merged.autoThresholdType ||
            !(THRESHOLD_TYPES as readonly string[]).includes(
              merged.autoThresholdType,
            ) ||
            !merged.autoThreshold ||
            merged.autoThreshold < 1)
        ) {
          throw badRequest(
            "An automatic achievement needs a period, a metric and a threshold of at least 1",
          );
        }

        assertImageUrl(fields.imageUrl, existing?.imageUrl);
        // The stored-clause exception was checked before the lock; a save
        // committed since may have removed the clause.
        assertClausesStillStored(storedUses, existing?.autoFilters);

        const [saved] = existing
          ? await tx
              .update(schema.achievements)
              .set(changes)
              .where(eq(schema.achievements.id, existing.id))
              .returning(achievementColumns)
          : await tx
              .insert(schema.achievements)
              .values({
                autoFilters: {},
                ...changes,
                name: fields.name ?? "",
                specificOrgId: orgId,
              } satisfies InferInsertModel<typeof schema.achievements>)
              .returning(achievementColumns);
        return saved;
      });
      if (!achievement) {
        throw new ORPCError("INTERNAL_SERVER_ERROR", {
          message: "Achievement was not saved",
        });
      }
      return { achievement };
    }),

  award: permissionProcedure(Permission.EntitiesManage)
    .input(
      z.object({
        id: z.coerce.number().int().min(1).max(2147483647),
        orgId: idSchema.describe(
          "Active region giving the award; a region's own achievement can be awarded only by that region",
        ),
        userIds: z
          .array(idSchema)
          .min(1)
          .max(AWARD_USERS_MAX)
          .describe(
            "Active users to award, from any region; repeats are ignored",
          ),
        earnedOn: earnedOnSchema.describe(
          `Date the achievement was earned (YYYY-MM-DD), ${EARNED_ON_MIN} or later, which sets the period`,
        ),
      }),
    )
    .route({
      method: "POST",
      path: "/id/{id}/award",
      tags: ["achievement"],
      summary: "Award an achievement by hand",
      description:
        "Gives one achievement to a list of users for the period containing earnedOn, all or nothing. A user who already holds it for that period is reported in alreadyAwardedUserIds and doesn't fail the call. The award date stored is today in US Central time",
    })
    .output(awardOutputSchema)
    .handler(async ({ context: ctx, input }) => {
      const [org] = await ctx.db
        .select({ id: schema.orgs.id })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, input.orgId));
      if (!org) {
        throw new ORPCError("NOT_FOUND", { message: "Organization not found" });
      }
      await ctx.assertPermissionsOnOrg(org.id);

      // Sorted, so two calls awarding the same users insert in the same order
      // and can't deadlock on the award key.
      const userIds = [...new Set(input.userIds)].sort((a, b) => a - b);

      // The region, achievement and users stay locked until the awards are
      // written, so none can be deactivated or deleted after its check.
      return ctx.db.transaction(async (tx) => {
        const [region] = await tx
          .select({
            orgType: schema.orgs.orgType,
            isActive: schema.orgs.isActive,
          })
          .from(schema.orgs)
          .where(eq(schema.orgs.id, org.id))
          .for("share");
        if (region?.orgType !== "region" || !region.isActive) {
          throw badRequest("Only an active region can award an achievement");
        }

        const [achievement] = await tx
          .select({
            specificOrgId: schema.achievements.specificOrgId,
            isActive: schema.achievements.isActive,
            autoCadence: schema.achievements.autoCadence,
          })
          .from(schema.achievements)
          .where(eq(schema.achievements.id, input.id))
          .for("share");
        if (!achievement) {
          throw new ORPCError("NOT_FOUND", {
            message: "Achievement not found",
          });
        }
        if (
          !achievement.isActive ||
          (achievement.specificOrgId !== null &&
            achievement.specificOrgId !== org.id)
        ) {
          throw badRequest("This region can't award this achievement");
        }

        const activeIds = new Set(await lockActiveUserIds(tx, userIds));
        const refused = userIds.filter((id) => !activeIds.has(id));
        if (refused.length > 0) {
          throw badRequest(
            `Every awarded user must be active; refused user ids: ${refused.join(", ")}`,
          );
        }

        const period = getAwardPeriod(achievement.autoCadence, input.earnedOn);
        const awarded = await insertAwards(tx, userIds, {
          achievementId: input.id,
          ...period,
          dateAwarded: todayCentral(),
        });

        return {
          achievementId: input.id,
          ...period,
          awardedUserIds: userIds.filter((id) => awarded.has(id)),
          alreadyAwardedUserIds: userIds.filter((id) => !awarded.has(id)),
        };
      });
    }),

  auto: awardJobProcedure
    .route({
      method: "GET",
      path: "/auto",
      tags: ["achievement"],
      summary: "List automatic achievement rules",
      description:
        "Every active nation-wide achievement that is awarded automatically, with its rule, ordered by name. Region achievements are left out. A rule is returned as stored, so an old one can lack a cadence, metric or threshold",
    })
    .output(
      z.object({
        achievements: z
          .array(achievementOutputSchema)
          .describe("The automatic achievements"),
      }),
    )
    .handler(async ({ context: ctx }) => {
      await ctx.assertPermissionsOnOrg(F3_NATION_ORG_ID);
      const achievements = await ctx.db
        .select(achievementColumns)
        .from(schema.achievements)
        .where(
          and(
            eq(schema.achievements.isActive, true),
            eq(schema.achievements.autoAward, true),
            isNull(schema.achievements.specificOrgId),
          ),
        )
        .orderBy(asc(schema.achievements.name), asc(schema.achievements.id));
      return { achievements };
    }),

  awardBulk: awardJobProcedure
    .input(
      z.object({
        id: z.coerce.number().int().min(1).max(2147483647),
        userIds: z
          .array(idSchema)
          .min(1)
          .max(AWARD_USERS_MAX)
          .describe("Users who earned it; repeats are ignored"),
        earnedOn: earnedOnSchema.describe(
          `A date inside the period it was earned in (YYYY-MM-DD), from ${EARNED_ON_MIN} to today in US Central time`,
        ),
        source: z
          .enum(AWARD_SOURCES)
          .describe(
            "Stored on each new award: auto for the scheduled job, backfill for past periods filled in later, so that whatever announces awards can leave them out",
          ),
      }),
    )
    .route({
      method: "POST",
      path: "/id/{id}/award-bulk",
      tags: ["achievement"],
      summary: "Save automatic awards",
      description:
        "Gives one active, nation-wide, automatic achievement to the users the caller found had earned it in the period containing earnedOn. The API doesn't check that they met the threshold. A user who already holds it for that period is left unchanged, and a missing or inactive user is skipped, so repeating a call adds nothing. The award date stored is today in US Central time",
    })
    .output(
      awardOutputSchema.extend({
        skippedUserIds: z
          .array(z.number())
          .describe(
            "Users not awarded because they don't exist or are inactive, in ascending order. An inactive user who already holds the award is listed only here",
          ),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      await ctx.assertPermissionsOnOrg(F3_NATION_ORG_ID);
      if (input.earnedOn > todayCentral()) {
        throw badRequest("The date earned can't be in the future");
      }

      // Ascending, the order skippedUserIds is returned in.
      const requestedIds = [...new Set(input.userIds)].sort((a, b) => a - b);

      // The achievement and users stay locked until the awards are written, so
      // none can be deactivated or deleted after its check.
      return ctx.db.transaction(async (tx) => {
        const [achievement] = await tx
          .select({
            specificOrgId: schema.achievements.specificOrgId,
            isActive: schema.achievements.isActive,
            autoAward: schema.achievements.autoAward,
            autoCadence: schema.achievements.autoCadence,
          })
          .from(schema.achievements)
          .where(eq(schema.achievements.id, input.id))
          .for("share");
        if (!achievement) {
          throw new ORPCError("NOT_FOUND", {
            message: "Achievement not found",
          });
        }
        if (
          !achievement.isActive ||
          !achievement.autoAward ||
          achievement.specificOrgId !== null
        ) {
          throw badRequest(
            "Only an active, nation-wide, automatic achievement can be awarded in bulk",
          );
        }
        if (achievement.autoCadence === null) {
          throw badRequest("This achievement has no award period");
        }

        const activeIds = await lockActiveUserIds(tx, requestedIds);
        const active = new Set(activeIds);
        const period = getAwardPeriod(achievement.autoCadence, input.earnedOn);
        const awarded = await insertAwards(tx, activeIds, {
          achievementId: input.id,
          ...period,
          // Read again: the locks may have been waited for past midnight.
          dateAwarded: todayCentral(),
          meta: { source: input.source },
        });

        return {
          achievementId: input.id,
          ...period,
          awardedUserIds: activeIds.filter((id) => awarded.has(id)),
          alreadyAwardedUserIds: activeIds.filter((id) => !awarded.has(id)),
          skippedUserIds: requestedIds.filter((id) => !active.has(id)),
        };
      });
    }),

  delete: permissionProcedure(Permission.EntitiesManage)
    .input(z.object({ id: z.coerce.number().int().min(1).max(2147483647) }))
    .route({
      method: "DELETE",
      path: "/id/{id}",
      tags: ["achievement"],
      summary: "Delete an achievement",
      description:
        "Soft delete: marks the achievement inactive and keeps the awards already given",
    })
    .output(
      z.object({
        achievementId: z.number().describe("The achievement that was deleted"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const [existing] = await ctx.db
        .select({ specificOrgId: schema.achievements.specificOrgId })
        .from(schema.achievements)
        .where(eq(schema.achievements.id, input.id));
      if (!existing) {
        throw new ORPCError("NOT_FOUND", { message: "Achievement not found" });
      }
      await ctx.assertPermissionsOnOrg(
        existing.specificOrgId ?? (await getNationOrgId(ctx)),
      );

      await ctx.db
        .update(schema.achievements)
        .set({ isActive: false })
        .where(eq(schema.achievements.id, input.id));

      return { achievementId: input.id };
    }),
};

const stripUndefined = <T extends Record<string, unknown>>(value: T) =>
  Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as { [K in keyof T]?: Exclude<T[K], undefined> };
