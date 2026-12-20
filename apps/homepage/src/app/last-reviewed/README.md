# `/last-reviewed` — rows due for annual review

Lists the active orgs, locations and events that haven't been reviewed since
the current cycle's threshold date, with the date they're due to be
deactivated. Anyone can open it; there is no sign-in.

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

`_lib/api.ts` makes three public reads, with no credential:

- `GET /v1/last-reviewed`: one page of due rows for the view in the URL
- `GET /v1/org?searchTerm=…`: the org picker's search. Signed-out, it returns
  only active orgs in active branches, so only those can be picked.
- `GET /v1/org/id/{id}`: the name of the org a shared link names

The API base comes from `NEXT_PUBLIC_API_URL`, falling back to localhost in
local dev, else `https://api.f3nation.com`. Row links go to admin
(`localhost:3002` when `NEXT_PUBLIC_LOCAL_DEV=true`).

## Layout

```text
last-reviewed/
├── page.tsx                    # Route entry: metadata + <LastReviewedPage/>
├── _components/
│   ├── last-reviewed-page.tsx  # Heading, filters, table and paging
│   └── org-picker.tsx          # Debounced org search, as a combobox
└── _lib/
    ├── api.ts                  # Browser fetch helpers
    ├── display.ts              # Heading text, dates, type labels, admin links
    ├── types.ts                # Response shapes
    ├── url-state.ts            # Parse and write the URL's view
    └── use-view-state.ts       # The URL's view as React state
```

## Tests

`_lib` and component tests sit next to their files. Run them with:

```bash
pnpm test --filter f3-homepage
```
