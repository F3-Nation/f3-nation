# `/last-reviewed` — Annual Map Review

Shows progress toward the review deadline, weekly maintenance activity and
changes made during review above the list of active records due. Anyone can
open it; there is no sign-in.

See
[`docs/specs/last-reviewed-deactivation.md`](../../../../../docs/specs/last-reviewed-deactivation.md)
for what counts as due, who may do what, and the acceptance criteria.

## How it fits the static export

The homepage is a static export (`output: "export"`). This route's shell is
prerendered, and the list is fetched in the browser on every visit, so it
reflects current data without a redeploy. The URL preserves the org, sub-org toggle,
annual list sort and page, comparison view, grouping and cutoff. Standings
search, sort, incomplete filter and pagination stay local to the view.
`_lib/use-view-state.ts` reads the URL with
`useSyncExternalStore` and writes it with `history.replaceState`.

## Data

`_lib/api.ts` makes public reads, with no credential:

- `GET /v1/last-reviewed`: one page of due rows for the view in the URL
- `GET /v1/last-reviewed/progress`: active and qualifying counts by type
- `GET /v1/last-reviewed/activity`: weekly edits and campaign counts
- `GET /v1/org?searchTerm=…`: the org picker's search. Signed-out, it returns
  only active orgs in active branches, so only those can be picked.
- `GET /v1/org/id/{id}`: the name of the org a shared link names

By organization reads paged `GET /v1/org` results for the hierarchy and
review dates. It requests AOs only when grouping by AO or when a region is
selected. For a selected AO, it reads the record itself, with its parent and
review date, from `GET /v1/org/id/{id}`, and its public workout list from
`GET /v1/event?aoIds=…`.

The page reuses the national hierarchy across drill-downs until refresh or
retry. Pages are separate reads, not a single database snapshot. A replacement
between reads can go undetected if the count stays the same and IDs remain
distinct. Refresh standings to reload the hierarchy and selected data. The comparison cutoff never changes the annual list.

The dashboard refreshes independently of the list so unavailable history
does not block review. Both summaries follow the org and sub-org selection,
not the current page or sort. Missing history is not counted as zero.

The API base comes from `NEXT_PUBLIC_API_URL`, falling back to localhost in
local dev, else `https://api.f3nation.com`. Row links go to admin
(`localhost:3002` when `NEXT_PUBLIC_LOCAL_DEV=true`).

## Layout

```text
last-reviewed/
├── page.tsx                    # Route entry: metadata + <LastReviewedPage/>
├── _components/
│   ├── last-reviewed-page.tsx  # Heading, filters, table and paging
│   ├── review-dashboard.tsx    # Progress, weekly activity and campaign figures
│   ├── organization-progress.tsx # Comparison controls, rows and AO details
│   └── org-picker.tsx          # Debounced org search, as a combobox
└── _lib/
    ├── api.ts                  # Browser fetch helpers
    ├── comparison.ts          # Parent paths and qualifying counts
    ├── display.ts              # Deadline, dates, type labels, admin links
    ├── types.ts                # Response shapes
    ├── url-state.ts            # Parse and write the URL's view
    └── use-view-state.ts       # The URL's view as React state
```

## Tests

`_lib` and component tests sit next to their files. Run them with:

```bash
pnpm test --filter f3-homepage
```
