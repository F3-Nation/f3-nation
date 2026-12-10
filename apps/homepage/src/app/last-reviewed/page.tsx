import type { Metadata } from "next";

import { LastReviewedPage } from "./_components/last-reviewed-page";

export const metadata: Metadata = {
  title: "Last Reviewed | F3 Nation",
  description:
    "Orgs, locations and workouts not reviewed this cycle, and when they're due to be deactivated.",
};

export default function LastReviewedRoute() {
  return (
    <main className="min-h-screen bg-background px-4 py-12">
      <div className="mx-auto max-w-6xl">
        <LastReviewedPage />
      </div>
    </main>
  );
}
