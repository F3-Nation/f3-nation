"use server";

import { headers } from "next/headers";

import { auth } from "~/lib/auth";
import { db } from "~/lib/db";
import { saveOnboarding } from "~/lib/onboarding";
import type { SaveOnboardingResult } from "~/lib/onboarding";

/**
 * Saves the signed-in user's onboarding fields. `accountId` is the user the
 * form was shown to: if someone else has signed in since (in another tab),
 * the form holds the first person's details, so nothing is saved.
 */
export async function saveOnboardingAction(
  accountId: string,
  input: unknown,
): Promise<SaveOnboardingResult> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return { ok: false, error: "Your sign-in expired. Sign in again." };
  }
  if (String(session.user.id) !== accountId) {
    return {
      ok: false,
      error: "You signed in as someone else. Reload this page to continue.",
    };
  }
  return saveOnboarding(db, Number(session.user.id), input);
}
