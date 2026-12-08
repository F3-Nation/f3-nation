# `/org` — F3 Geographic Directory

An interactive Leaflet map of F3 Nation's org hierarchy (sectors → areas →
regions → AOs). It is a single client-rendered route inside the otherwise-static
homepage export: the page shell is prerendered at build time, and all data is
fetched in the browser from the public API.

See [`docs/specs/org-directory-map.md`](../../../../../docs/specs/org-directory-map.md) for
the product spec (what it does, who may do it, how it's verified).

## How it fits the static export

The homepage uses `output: "export"`. That still supports Server Components and
build-time data fetching; what it rules out are request-time server features —
API routes, Server Actions, ISR, middleware, and runtime-only server APIs. This
route is nonetheless a **Client Component**, for two reasons specific to it:

- `page.tsx` renders `OrgMapLoader`, which `dynamic()`-imports the map with
  `ssr: false` — Leaflet touches `window`, so it must never run during the
  static build.
- The directory is fetched **live in the browser** via `_lib/api.ts` (not at
  build time), so it reflects current data without a redeploy.

## Data fetching & auth

`_lib/api.ts` calls the org-chart endpoints, which are `publicReadProcedure`
reads that need no credential. Requests carry a `client` header, plus a Bearer
key only when `NEXT_PUBLIC_ORG_MAP_API_KEY` is set at build time. The main ones:

- `GET /v1/org-chart` — the Map's directory: orgs with active locations
  (`fetchOrgChart`)
- `GET /v1/org-chart/:id` — one org's detail (`fetchOrgById`)
- `GET /v1/org-chart/leadership` — the Table view: every active org, Nation
  to region, with or without locations, every position those orgs can hold
  (for the Position filter and open positions), and the position and role
  holders (`fetchLeadership`)
- `GET /v1/org-chart/leadership/aos?regionIds=…` — the same for the AOs of
  the regions checked in the Table, fetched only once a region is checked
  (`fetchLeadershipAos`)

The API base resolves from `NEXT_PUBLIC_API_URL` (falling back to localhost in dev, else
`https://api.f3nation.com`). See the repo-root
[`apps/homepage/README.md`](../../../README.md#environment-variables) for the env
var table.

## Layout

```text
org/
├── page.tsx            # Route entry: metadata + <OrgMapLoader/>
├── _components/
│   ├── org-map-loader.tsx  # Client wrapper, dynamic ssr:false import of the map
│   ├── org-map.tsx         # The Leaflet map, layer navigation, and overlays
│   ├── org-info-panel.tsx  # Detail panel for a selected org
│   └── search-box.tsx      # Fuzzy org search
└── _lib/
    ├── api.ts          # Browser fetch helpers + auth headers
    ├── types.ts        # OrgChartItem / OrgDetail / Org shapes (OrgType re-exported)
    ├── org-chart.ts    # Build the hierarchy; org-type ordering & ranks
    ├── navigation.ts   # Level/descendant traversal, path helpers
    ├── url-state.ts    # Read/write ?level=&org= query state (shareable links)
    └── geo-utils.ts    # Convex hulls, buffers, fuzzy scoring, area math
```

Underscore-prefixed folders are Next.js "private folders" — they are not routable,
so `_lib` and `_components` never become URL segments.

## Conventions worth knowing

- **Org types are data-driven.** The tier order comes from
  `@acme/shared/app/enums`; `org-chart.ts` derives `LAYER_TYPES` and
  `orgTypeRank` from it, so adding a tier upstream (e.g. "territory") flows
  through navigation and level buttons without edits here.
- **`normalizeOrgType` returns `null` for unknown values** rather than a
  fallback — unrecognized types must not be silently coerced into a valid-looking
  one.
- **URL state is shareable.** `url-state.ts` keeps `?level=&org=` in sync via
  `history.replaceState`; the top level (`sector`) is omitted from the URL as the
  default.

## Tests

`_lib` and component tests are co-located as `*.test.ts` and `*.test.tsx`
files. Run them with:

```bash
pnpm test --filter f3-homepage
```
