# F3 Nation Apps — Homepage

The landing page for the F3 Nation tech ecosystem, served at [apps.f3nation.com](https://apps.f3nation.com).

Provides a directory of all F3 Nation apps with descriptions and links. Built as a static Next.js export deployed to GitHub Pages — no server, no database, no auth.

**Live URL**: [apps.f3nation.com](https://apps.f3nation.com)

## Why This Exists

F3 Nation has multiple apps across different domains. This page is the single front door: a human-readable index of what exists, what each app does, and where to find it.

Future routes (e.g. `/status`) can be added without touching the rest of the ecosystem.

## Tech Stack

| Layer     | Choice                                              |
| --------- | --------------------------------------------------- |
| Framework | Next.js 15 (App Router, static export)              |
| Styling   | TailwindCSS (`@acme/tailwind-config/web`)           |
| Hosting   | GitHub Pages (via GitHub Actions)                   |
| Domain    | `apps.f3nation.com` (CNAME → `f3-nation.github.io`) |
| Node      | Version in [`.nvmrc`](../../.nvmrc)                 |

## Project Structure

```text
apps/homepage/
├── next.config.ts               # output: "export", trailingSlash, images unoptimized
├── tailwind.config.ts
├── .env.example                 # NEXT_PUBLIC_* build-time vars (see Environment Variables)
├── public/
│   ├── CNAME                    # Custom domain declaration for GitHub Pages
│   ├── .nojekyll                # Prevents Jekyll from processing the static output
│   ├── favicon.ico
│   └── f3_logo.png
└── src/
    ├── lib/
    │   ├── app-version.ts        # Release version read from package.json
    │   └── site-url.ts           # Site origin read from public/CNAME
    └── app/
        ├── layout.tsx            # Root layout (Inter font, CSS vars)
        ├── globals.css           # Tailwind directives + CSS custom properties
        ├── page.tsx              # Landing page (Next.js App Router entry)
        ├── robots.ts             # Static crawl rules
        ├── sitemap.ts            # Static sitemap
        ├── status/               # Service status
        ├── org/                  # Interactive geographic org directory (see org/README.md)
        └── last-reviewed/        # Rows due for annual review (see last-reviewed/README.md)
```

## Local Development

```bash
pnpm dev --filter f3-homepage
```

The app runs at [http://localhost:3005](http://localhost:3005).

The landing page is fully static and needs no configuration. The `/org` and
`/last-reviewed` routes fetch from the API in the browser and read a couple of
`NEXT_PUBLIC_*` variables — see [Environment Variables](#environment-variables). Copy
`.env.example` to `.env` to override the defaults locally.

## Building

```bash
pnpm build --filter f3-homepage
```

Output is written to `apps/homepage/out/`. This is what gets deployed to GitHub Pages.

The build also generates `robots.txt` and `sitemap.xml`. Their URLs use the
deployment domain in [public/CNAME](public/CNAME). See the
[crawl metadata spec](../../docs/specs/homepage-crawl-metadata.md) for the pages the sitemap lists.

## Environment Variables

All variables are `NEXT_PUBLIC_*`, so they are **inlined into the static bundle
at build time** (there is no server to read them at runtime) and are visible in
the browser. See [`.env.example`](.env.example).

| Variable                      | Purpose                                                                                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_API_URL`         | Base URL of the API the `/org` and `/last-reviewed` routes fetch from. Defaults to `https://api.f3nation.com`.                                                        |
| `NEXT_PUBLIC_LOCAL_DEV`       | `"true"` points app cards and `/last-reviewed`'s admin links at localhost, enables `localHref` links, and uses the localhost API when `NEXT_PUBLIC_API_URL` is unset. |
| `NEXT_PUBLIC_ORG_MAP_API_KEY` | Optional role-less Bearer key for an API that still requires one on the org-chart reads. Unset sends no credential.                                                   |

The `/org` route calls public read endpoints and sends no API key unless
`NEXT_PUBLIC_ORG_MAP_API_KEY` is set. In CI that variable comes from the
`github-pages` environment. Anything the bundle carries is visible in devtools,
so only ever set it to a key with no roles.

## Deployment

Deployment is tag-based via Release Please. When a `homepage@*` tag is pushed (e.g. `homepage@0.2.0`), `.github/workflows/deploy-homepage.yml`:

1. Waits for CI to pass
2. Runs `next build` (static export)
3. Uploads `apps/homepage/out/` to GitHub Pages
4. Deploys to `apps.f3nation.com`

No staging environment — GitHub Pages has one deployment target. Review changes carefully before merging a Release Please PR for this app.

### First-time GitHub Pages setup

A one-time repo setting is required before the first deploy:

1. Go to **Settings → Pages** on the `F3-Nation/f3-nation` repo
2. Set **Source** to **GitHub Actions**
3. Set the custom domain to `apps.f3nation.com`

The DNS CNAME record for `apps.f3nation.com` must point to `f3-nation.github.io`.

## Adding Content

### Adding a new app to the landing page

Edit the `APP_GROUPS` array in `src/app/page.tsx`. Each group has:

```ts
{
  title: "Group Name",        // rendered as an <h2> section heading
  description: "Who it's for.",
  apps: [
    {
      name: "New App Name",
      description: "What it does.",
      href: "https://newapp.f3nation.com",
      // optional: only shown in local dev (NEXT_PUBLIC_LOCAL_DEV=true)
      localHref: "http://localhost:3000",
      // optional: override the default "Open" link label
      linkLabel: "Learn More",
    },
  ],
}
```

Apps belong to one of three groups: **Everyday Use**, **Region Admins**, or **Developers**.

### Adding a new route

Create a new directory under `src/app/`. Because the site uses `output: "export"`, every page must be fully static — no `getServerSideProps`, no API routes, no dynamic segments without `generateStaticParams`.

It is recommended that you add a dedicated README.md into the new directory.
