# `/last-reviewed` — annual data review

Shows progress toward the review deadline, weekly maintenance activity and
changes made during review above the list of active records due. Anyone can
open it; there is no sign-in.

See
[`docs/specs/last-reviewed-deactivation.md`](../../../../../docs/specs/last-reviewed-deactivation.md)
for what counts as due, who may do what, and the acceptance criteria.

## How it fits the static export

The homepage is a static export (`output: "export"`). This route's shell is
prerendered, and the list is fetched in the browser on every visit, so it
reflects current data without a redeploy. The view (org, sub-org toggle, sort and
page) lives in the URL: `_lib/use-view-state.ts` reads it with
`useSyncExternalStore` and writes it with `history.replaceState`.

## Data

`_lib/api.ts` makes public reads, with no credential:

- `GET /v1/last-reviewed`: one page of due rows for the view in the URL
- `GET /v1/last-reviewed/progress`: active and qualifying counts by type
- `GET /v1/last-reviewed/activity`: weekly edits and campaign counts
- `GET /v1/org?searchTerm=…`: the org picker's search. Signed-out, it returns
  only active orgs in active branches, so only those can be picked.
- `GET /v1/org/id/{id}`: the name of the org a shared link names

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
│   └── org-picker.tsx          # Debounced org search, as a combobox
└── _lib/
    ├── api.ts                  # Browser fetch helpers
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
