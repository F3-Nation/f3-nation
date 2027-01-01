import { z } from "zod";

import { orgAndAncestorsAreActive } from "@acme/api/org-activity";
import { and, eq, exists, sql } from "@acme/db";
import { orgs, users } from "@acme/db/schema/schema";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { CrupdateUserSchema } from "@acme/validators";

type Db = PostgresJsDatabase<Record<string, unknown>>;

const optionalText = (schema: z.ZodType<string | null | undefined>) =>
  z.preprocess(
    (value) =>
      typeof value === "string" && value.trim() === "" ? null : value,
    schema,
  );

/**
 * The onboarding fields, validated with the matching fields of the API's
 * CrupdateUserSchema. First and last name are required; everything else is
 * optional, so someone new can sign up before their first workout.
 */
const onboardingSchema = CrupdateUserSchema.pick({
  firstName: true,
  lastName: true,
  f3Name: true,
  phone: true,
  emergencyContact: true,
  emergencyPhone: true,
  emergencyNotes: true,
  homeRegionId: true,
}).extend({
  firstName: z.string().trim().min(1, { error: "Enter your first name." }),
  lastName: z.string().trim().min(1, { error: "Enter your last name." }),
  f3Name: optionalText(z.string().trim().nullish()),
  phone: optionalText(CrupdateUserSchema.shape.phone),
  emergencyContact: optionalText(CrupdateUserSchema.shape.emergencyContact),
  emergencyPhone: optionalText(CrupdateUserSchema.shape.emergencyPhone),
  emergencyNotes: optionalText(CrupdateUserSchema.shape.emergencyNotes),
  // The picker submits "" for no region; anything else must be a region id.
  homeRegionId: z.preprocess(
    (value) => (value === "" ? null : value),
    z.coerce
      .number({ error: "Choose a region from the list." })
      .int({ error: "Choose a region from the list." })
      .positive({ error: "Choose a region from the list." })
      .max(2_147_483_647, { error: "Choose a region from the list." })
      .nullish(),
  ),
});

export interface OnboardingProfile {
  f3Name: string;
  firstName: string;
  lastName: string;
  phone: string;
  emergencyContact: string;
  emergencyPhone: string;
  emergencyNotes: string;
  homeRegionId: number | null;
}

/** The user's current values, to prefill the page. */
export async function readOnboardingProfile(
  db: Db,
  userId: number,
): Promise<OnboardingProfile | null> {
  const [row] = await db
    .select({
      f3Name: users.f3Name,
      firstName: users.firstName,
      lastName: users.lastName,
      phone: users.phone,
      emergencyContact: users.emergencyContact,
      emergencyPhone: users.emergencyPhone,
      emergencyNotes: users.emergencyNotes,
      homeRegionId: users.homeRegionId,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!row) return null;
  return {
    f3Name: row.f3Name ?? "",
    firstName: row.firstName ?? "",
    lastName: row.lastName ?? "",
    phone: row.phone ?? "",
    emergencyContact: row.emergencyContact ?? "",
    emergencyPhone: row.emergencyPhone ?? "",
    emergencyNotes: row.emergencyNotes ?? "",
    homeRegionId: row.homeRegionId,
  };
}

/** Active regions whose ancestors are all active, by name. */
export function listActiveRegions(db: Db) {
  return db
    .select({ id: orgs.id, name: orgs.name })
    .from(orgs)
    .where(and(eq(orgs.orgType, "region"), orgAndAncestorsAreActive(orgs.id)))
    .orderBy(orgs.name);
}

export type SaveOnboardingResult =
  { ok: true } | { ok: false; error: string; field?: string };

/**
 * Saves the fields to the user's row and sets `meta.onboarding_completed`,
 * keeping the rest of `meta`.
 */
export async function saveOnboarding(
  db: Db,
  userId: number,
  input: unknown,
): Promise<SaveOnboardingResult> {
  const parsed = onboardingSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      error: issue?.message ?? "Check the form and try again.",
      field: issue?.path[0]?.toString(),
    };
  }
  const { homeRegionId, ...fields } = parsed.data;
  // Checked inside the update itself, so a region retired between reading
  // the form and saving it is never stored.
  const regionIsAvailable =
    homeRegionId == null
      ? undefined
      : exists(
          db
            .select({ id: orgs.id })
            .from(orgs)
            .where(
              and(
                eq(orgs.id, homeRegionId),
                eq(orgs.orgType, "region"),
                orgAndAncestorsAreActive(orgs.id),
              ),
            ),
        );
  const completedAt = new Date().toISOString();
  const updated = await db
    .update(users)
    .set({
      firstName: fields.firstName,
      lastName: fields.lastName,
      f3Name: fields.f3Name ?? null,
      phone: fields.phone ?? null,
      emergencyContact: fields.emergencyContact ?? null,
      emergencyPhone: fields.emergencyPhone ?? null,
      emergencyNotes: fields.emergencyNotes ?? null,
      // Left empty, an existing region stays: the picker lists only active
      // regions, so a member of a retired one would otherwise lose it.
      ...(homeRegionId != null && { homeRegionId }),
      meta: sql`COALESCE(${users.meta}, '{}'::jsonb) || jsonb_build_object('onboarding_completed', ${completedAt}::text)`,
    })
    // An inactive user's session ends at the next authorization; nothing of
    // theirs is saved in the meantime.
    .where(
      and(eq(users.id, userId), eq(users.status, "active"), regionIsAvailable),
    )
    .returning({ id: users.id });
  if (updated.length > 0) return { ok: true };
  const [user] = await db
    .select({ status: users.status })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) {
    return { ok: false, error: "Your account wasn't found. Sign in again." };
  }
  if (user.status !== "active") {
    return { ok: false, error: "This account is inactive." };
  }
  return {
    ok: false,
    error: "That region is no longer available. Choose another.",
    field: "homeRegionId",
  };
}
