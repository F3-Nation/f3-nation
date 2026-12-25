"use server";

import { headers } from "next/headers";

import { auth } from "~/lib/auth";
import { db } from "~/lib/db";
import { saveOnboarding } from "~/lib/onboarding";
import type { SaveOnboardingResult } from "~/lib/onboarding";

/** Saves the signed-in user's onboarding fields. */
export async function saveOnboardingAction(
  input: unknown,
): Promise<SaveOnboardingResult> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return { ok: false, error: "Your sign-in expired. Sign in again." };
  }
  return saveOnboarding(db, Number(session.user.id), input);
}
