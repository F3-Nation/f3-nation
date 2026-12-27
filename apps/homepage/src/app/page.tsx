import Image from "next/image";
import { appVersion } from "@/lib/app-version";

/** App with a production URL — renders as a clickable card. */
interface NavigableApp {
  name: string;
  description: string;
  href: string;
  /** Local dev URL override; falls back to `href` when absent. */
  localHref?: string;
  /** Link button label. Defaults to "Open". */
  linkLabel?: string;
}

/** App with no link — renders as a non-clickable informational card in both dev and prod. */
interface InformationalApp {
  name: string;
  description: string;
  href?: never;
  linkLabel?: never;
}

type App = NavigableApp | InformationalApp;

interface AppGroup {
  title: string;
  description: string;
  /** At least one app is required — an empty group renders a heading with no cards. */
  apps: [App, ...App[]];
}

const isLocal = process.env.NEXT_PUBLIC_LOCAL_DEV === "true";

const APP_GROUPS: AppGroup[] = [
  {
    title: "Everyday Use",
    description:
      "Apps built for every PAX — find workouts, manage your profile, and explore the F3 ecosystem.",
    apps: [
      {
        name: "F3 Map",
        description:
          "Find F3 workouts near you. Browse every workout group across the nation on an interactive map.",
        href: "https://map.f3nation.com",
        localHref: "http://localhost:3000",
      },
      {
        name: "F3 Near Me",
        description:
          "Lightweight, fast map for discovering F3 workout locations near you — no account needed.",
        href: "https://f3near.me",
      },
      {
        name: "F3 Me",
        description:
          "Your personal F3 profile. Update your avatar, manage emergency contacts, and control your info.",
        href: "https://me.f3nation.com",
        localHref: "http://localhost:3003",
      },
      {
        name: "PAX Vault",
        description:
          "Analytics and reporting for F3 regions. Participation, leadership load, attendance trends — data over vibes.",
        href: "https://pax-vault.f3nation.com",
      },
      {
        name: "The Codex",
        description:
          "The F3 Exicon and Lexicon — a living, searchable repository of exercises and F3 terminology built by the community.",
        href: "https://codex.f3nation.com",
      },
      {
        name: "Org Chart",
        description:
          "Geographic digital directory visualizing F3's organizational structure — Sectors, Areas, and Regions on a map.",
        href: "https://apps.f3nation.com/org",
        localHref: "http://localhost:3005/org",
        linkLabel: "Open",
      },
    ],
  },
  {
    title: "Region Admins",
    description:
      "Tools for ITQs, region leaders, and anyone responsible for keeping a local F3 community running.",
    apps: [
      {
        name: "Admin",
        description:
          "Administrative portal for region and group leadership. Manage locations, events, and organization settings.",
        href: "https://admin.f3nation.com",
        localHref: "http://localhost:3002",
      },
      {
        name: "Last Reviewed",
        description:
          "Orgs, locations and workouts not reviewed this cycle, and when they're due to be deactivated. Filter by org and jump to each one's list in Admin.",
        href: "https://apps.f3nation.com/last-reviewed/",
        // Same origin, so the link works from any local slot's port.
        localHref: "/last-reviewed/",
      },
      {
        name: "Region Pages",
        description:
          "Dedicated pages for F3 regions — workout calendars, member directories, event info, and contact details for each local community.",
        href: "https://regions.f3nation.com",
      },
      {
        name: "Slack Bot",
        description:
          "The primary way most PAX interact with F3 tech. Scheduling, attendance tracking, and region management — installed on 300+ workspaces.",
        href: "https://docs.google.com/document/d/1e7tmuY3irKDt9oy1URQVcxPwxyet1ZY_bVZhGvhESEw",
        linkLabel: "Learn More",
      },
      {
        name: "SyncBot",
        description:
          "Slack app for syncing channels and messages across multiple workspaces (threads, reactions, and media).",
        href: "https://github.com/F3-Nation/syncbot/blob/main/docs/USER_GUIDE.md",
        linkLabel: "Learn More",
      },
    ],
  },
  {
    title: "Developers",
    description:
      "Infrastructure and APIs for contributors building on or integrating with the F3 Nation platform.",
    apps: [
      {
        name: "Auth",
        description:
          "Shared SSO authentication powering F3 Nation apps. Secure, centralized sign-in for PAX across the ecosystem.",
      },
      {
        name: "API",
        description:
          "The F3 Nation data API. Unified backend powering the map, admin, and other apps — the single source of truth for F3 data.",
        href: "https://api.f3nation.com",
        localHref: "http://localhost:3001",
      },
      {
        name: "Status",
        description:
          "Real-time health and status for all F3 Nation services. Check if something's down or having issues.",
        href: "https://apps.f3nation.com/status/",
        localHref: "http://localhost:3005/status",
      },
    ],
  },
];

if (process.env.NODE_ENV === "development") {
  const titles = APP_GROUPS.map((g) => g.title);
  if (new Set(titles).size !== titles.length)
    throw new Error("Duplicate AppGroup title — titles are used as React keys");
  for (const group of APP_GROUPS) {
    const names = group.apps.map((a) => a.name);
    if (new Set(names).size !== names.length)
      throw new Error(
        `Duplicate app name in group "${group.title}" — names are used as React keys`,
      );
  }
}

function ArrowIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
    </svg>
  );
}

function AppCard({ app }: { app: App }) {
  const label = app.linkLabel ?? "Open";
  const resolvedHref = app.href
    ? isLocal
      ? (app.localHref ?? app.href)
      : app.href
    : undefined;
  const inner = (
    <>
      <h3 className="mb-2 text-lg font-semibold text-foreground">{app.name}</h3>
      <p className="mb-4 flex-1 text-sm text-muted-foreground">
        {app.description}
      </p>
      {resolvedHref && (
        <span className="inline-flex items-center gap-1 text-sm font-medium text-primary">
          {label} <ArrowIcon />
        </span>
      )}
    </>
  );

  if (!resolvedHref) {
    return (
      <div className="flex flex-col rounded-lg border border-border bg-card p-6 shadow-xs">
        {inner}
      </div>
    );
  }

  return (
    <a
      href={resolvedHref}
      target="_blank"
      rel="noopener noreferrer"
      className="group flex flex-col rounded-lg border border-border bg-card p-6 shadow-xs transition-shadow hover:shadow-md"
    >
      {inner}
    </a>
  );
}

export default function HomePage() {
  return (
    <div className="min-h-screen bg-background">
      <div className="container mx-auto px-4 py-16">
        <div className="mb-12 text-center">
          <div className="mb-4 inline-flex h-16 w-16 items-center justify-center">
            <Image
              src="/f3_logo.png"
              alt="F3 Nation logo"
              width={64}
              height={64}
              preload
            />
          </div>
          <h1 className="text-4xl font-extrabold tracking-tight text-foreground sm:text-5xl">
            F3 Nation Tech
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-muted-foreground">
            A volunteer group building the digital platform behind{" "}
            <a
              href="https://f3nation.com"
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4 hover:text-foreground"
            >
              F3 Nation
            </a>{" "}
            — free, peer-led outdoor workout groups for men. Modernizing the
            &ldquo;How&rdquo; to support the &ldquo;Why.&rdquo;
          </p>
        </div>

        <div className="space-y-16">
          {APP_GROUPS.map((group) => (
            <section key={group.title}>
              <div className="mb-6">
                <h2 className="text-2xl font-bold tracking-tight text-foreground">
                  {group.title}
                </h2>
                <p className="mt-1 text-muted-foreground">
                  {group.description}
                </p>
              </div>
              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                {group.apps.map((app) => (
                  <AppCard key={app.name} app={app} />
                ))}
              </div>
            </section>
          ))}
        </div>

        <footer className="mt-16 text-center text-xs text-muted-foreground">
          v{appVersion}
        </footer>
      </div>
    </div>
  );
}
