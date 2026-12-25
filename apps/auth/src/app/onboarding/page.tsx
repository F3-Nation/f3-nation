import type { Metadata } from "next";
import { headers } from "next/headers";

import { AuthCard } from "~/app/components/auth-card";
import { auth } from "~/lib/auth";
import { db } from "~/lib/db";
import { listActiveRegions, readOnboardingProfile } from "~/lib/onboarding";
import { OnboardingForm } from "./onboarding-form";

export const metadata: Metadata = { title: "Welcome | F3 Nation" };
export const dynamic = "force-dynamic";

/**
 * Shown only inside an authorization request, for a signed-in user whose
 * `users.meta` has no `onboarding_completed` timestamp.
 */
export default async function OnboardingPage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return (
      <AuthCard
        title="Sign in first"
        subtitle="Go back to the F3 app you came from and sign in again."
      >
        {null}
      </AuthCard>
    );
  }
  const [profile, regions] = await Promise.all([
    readOnboardingProfile(db, Number(session.user.id)),
    listActiveRegions(db),
  ]);
  return <OnboardingForm initial={profile} regions={regions} />;
}
