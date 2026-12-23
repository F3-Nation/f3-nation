import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ORPCError } from "@orpc/client";
import { isApiUnavailableError } from "@acme/shared/common/api-availability";
import { ApiUnavailable } from "@acme/ui/api-unavailable";
import { BreakdownInvite } from "@/components/breakdown/breakdown-invite";
import { BreakdownStory } from "@/components/breakdown/breakdown-story";
import { env } from "@/env";
import { getMyBreakdown, isNotFoundApiError } from "@/lib/api/client";
import { getSessionUser } from "@/lib/auth/server";
import type { Breakdown } from "@/lib/breakdown/story";
import {
  BREAKDOWN_FIRST_YEAR,
  breakdownCardFor,
  breakdownYearFromPath,
  sameDayLastYear,
} from "@/lib/breakdown/story";
import { logError, logWarn } from "@/lib/logging";

interface PageProps {
  params: Promise<{ year: string }>;
}

/**
 * What the link looks like when it is shared. It is the same for everyone:
 * whoever fetches a preview is not signed in, so it says nothing of any man.
 */
export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const year = breakdownYearFromPath((await params).year, new Date());
  if (year === null) return {};
  const title = `Your ${year} Beatdown Breakdown`;
  const description =
    "Every post, every Q and every man you stood beside, one scene at a time. Sign in to F3 Me to see your year.";
  const card = {
    url: breakdownCardFor(year),
    width: 1200,
    height: 630,
    alt: "Beatdown Breakdown: your year in the gloom",
  };
  return {
    // A preview needs whole addresses; without a usable one, leave Next's default
    metadataBase: URL.canParse(env.NEXT_PUBLIC_SITE_URL)
      ? new URL(env.NEXT_PUBLIC_SITE_URL)
      : undefined,
    title: `${title} — F3 Me`,
    description,
    openGraph: {
      type: "website",
      siteName: "F3 Me",
      url: `/${year}`,
      title,
      description,
      images: [card],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [card],
    },
  };
}

/**
 * A man's Beatdown Breakdown for a year, at `/<year>`. This is the only
 * top-level dynamic route, so any other unknown address lands here too and
 * gets the not-found page.
 *
 * The proxy lets a visitor who is not signed in reach this page, so that a
 * shared link has a preview and he has somewhere to land. He gets the
 * invitation to sign in and nothing else: the API is only ever called with a
 * session.
 */
export default async function BreakdownPage({ params }: PageProps) {
  const year = breakdownYearFromPath((await params).year, new Date());
  if (year === null) notFound();
  const session = await getSessionUser();
  if (!session) return <BreakdownInvite year={year} />;
  const context = {
    sessionUserId: session.userId,
    apiBaseUrl: env.F3_API_BASE_URL,
    year,
  };

  let breakdown: Breakdown;
  try {
    breakdown = await getMyBreakdown(year);
  } catch (err) {
    if (isNotFoundApiError(err)) {
      logWarn("me.breakdown.user_not_found", context);
      redirect("/?error=user_not_found");
    }
    if (isApiUnavailableError(err)) {
      // A well-formed 500 may be the API's own bug: keep it at error level
      if (err instanceof ORPCError && err.code === "INTERNAL_SERVER_ERROR") {
        logError("me.breakdown.api_unavailable", context, err);
      } else {
        logWarn("me.breakdown.api_unavailable", { ...context, err });
      }
      return <BreakdownUnavailable />;
    }
    logError("me.breakdown.load_failed", context, err);
    throw err;
  }

  if (breakdown.totals.posts === 0) {
    return <NothingOnRecord breakdown={breakdown} />;
  }

  // Last year, for the comparison scene: all of it against a finished year,
  // and as it stood on the same day against one still going. The story is
  // told without it if it cannot be had: one scene is not worth an error page.
  let previous: Breakdown | null = null;
  if (breakdown.previousYear.posts > 0 && year > BREAKDOWN_FIRST_YEAR) {
    try {
      previous = await getMyBreakdown(
        year - 1,
        breakdown.complete ? undefined : sameDayLastYear(breakdown.throughDate),
      );
    } catch (err) {
      logWarn("me.breakdown.previous_year_failed", { ...context, err });
    }
  }
  return <BreakdownStory breakdown={breakdown} previous={previous} />;
}

/** A year with no posts recorded: say so plainly, and point somewhere. */
function NothingOnRecord({ breakdown }: { breakdown: Breakdown }) {
  const { year, previousYear, lifetime } = breakdown;
  const lastYear = year - 1;
  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center bg-[hsl(var(--f3-black))] p-4 text-[#f8f4ea]">
      <div className="w-full max-w-md rounded-2xl bg-[hsl(var(--f3-charcoal))] p-6 ring-1 ring-white/10">
        <p className="text-xs font-semibold tracking-[0.3em] text-amber-400 uppercase">
          {`Your ${year}`}
        </p>
        <h1 className="mt-3 text-3xl leading-tight font-black tracking-tight uppercase">
          {`No posts on record for ${year}`}
        </h1>
        <p className="mt-6 text-[#f8f4ea]/75">
          The Breakdown is built from backblasts that list you as attending. If
          your region records them somewhere else, or you were left off, they
          will not show up here.
        </p>
        {lifetime.postsThroughYear > 0 ? (
          <p className="mt-4 text-[#f8f4ea]/75">
            {`You have ${lifetime.postsThroughYear.toLocaleString("en-US")} on record before this.`}
          </p>
        ) : null}
        <div className="mt-8 flex flex-wrap gap-3 text-sm">
          {previousYear.posts > 0 && lastYear >= BREAKDOWN_FIRST_YEAR ? (
            <Link
              href={`/${lastYear}`}
              className="rounded-md bg-[#f8f4ea] px-4 py-2 font-bold text-[hsl(var(--f3-black))] hover:bg-white"
            >
              {`See ${lastYear}`}
            </Link>
          ) : null}
          <Link
            href="/profile"
            className="rounded-md px-3 py-2 font-semibold text-[#f8f4ea]/75 hover:bg-white/10"
          >
            Back to your profile
          </Link>
        </div>
      </div>
    </div>
  );
}

function BreakdownUnavailable() {
  return (
    <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center p-4">
      <ApiUnavailable
        title="F3 Me is temporarily unavailable"
        message="The F3 Nation API is not responding, so your Breakdown cannot load right now."
        logo={
          <Image
            src="/f3_logo.png"
            alt="F3 Nation"
            width={80}
            height={80}
            className="rounded-xl"
          />
        }
      />
    </div>
  );
}
