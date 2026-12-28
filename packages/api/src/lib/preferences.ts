import { ORPCError } from "@orpc/server";
import { z } from "zod";

import { eq, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { userPreferences } from "@acme/db/schema/schema";

import { logError, logWarn } from "../logger";
import { isForeignKeyViolationError } from "./user";

/**
 * Every preference a person can set, and what applies until they do. Give a new shape a new key: a saved value that no
 * longer fits its schema is read as the default. The staging refresh copies `user_preferences` unscrubbed because every
 * value here is a yes/no choice; a preference that can hold text or contact details needs an obfuscation rule in
 * `tooling/scripts/src/obfuscate-db.ts` and `docs/STAGING_REFRESH.md`.
 */
const PREFERENCES = {
  home_region_nudge: {
    schema: z
      .boolean()
      .describe(
        "Whether the person may be nudged about changing their home region",
      ),
    default: true,
  },
} as const;

type PreferenceKey = keyof typeof PREFERENCES;
type Preferences = {
  [K in PreferenceKey]: z.infer<(typeof PREFERENCES)[K]["schema"]>;
};

const PREFERENCE_KEYS = Object.keys(PREFERENCES) as [
  PreferenceKey,
  ...PreferenceKey[],
];

export const preferencesSchema = z.object({
  home_region_nudge: PREFERENCES.home_region_nudge.schema,
}) satisfies z.ZodType<Preferences>;

type PreferenceInput = {
  [K in PreferenceKey]: { key: K; value: Preferences[K] };
}[PreferenceKey];

/** Its type fails to compile if `value` allows a shape that one of the keys doesn't. */
export const preferenceInputSchema = z.object({
  key: z.enum(PREFERENCE_KEYS).describe("The preference to set"),
  value: PREFERENCES.home_region_nudge.schema,
}) satisfies z.ZodType<PreferenceInput>;

/** Fills in the default for each preference that has no row, or one that doesn't fit its schema. Logs the misfit. */
export const resolvePreferences = (
  userId: number,
  rows: { key: string; value: unknown }[],
): Preferences => {
  const saved = new Map(rows.map(({ key, value }) => [key, value]));
  return Object.fromEntries(
    PREFERENCE_KEYS.map((key) => {
      const { schema, default: fallback } = PREFERENCES[key];
      if (!saved.has(key)) return [key, fallback];
      const parsed = schema.safeParse(saved.get(key));
      if (parsed.success) return [key, parsed.data];
      logWarn("api.preference.invalid_saved_value", { userId, key });
      return [key, fallback];
    }),
  ) as Preferences;
};

export const readPreferences = async (
  db: AppDb,
  userId: number,
): Promise<Preferences> =>
  resolvePreferences(
    userId,
    await db
      .select({ key: userPreferences.key, value: userPreferences.value })
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId)),
  );

export const savePreference = async (
  db: AppDb,
  userId: number,
  { key, value }: PreferenceInput,
): Promise<void> => {
  const updated = sql`timezone('utc'::text, now())`;
  try {
    await db
      .insert(userPreferences)
      .values({ userId, key, value })
      .onConflictDoUpdate({
        target: [userPreferences.userId, userPreferences.key],
        set: { value: sql`excluded.value`, updated },
      });
  } catch (error) {
    if (isForeignKeyViolationError(error)) {
      throw new ORPCError("NOT_FOUND", { message: "User not found" });
    }
    logError("api.preference.save_failed", { userId, key }, error);
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "Unable to save the preference",
    });
  }
};
