# Testing

`vitest.global-setup.ts` resets and re-seeds the database at `TEST_DATABASE_URL`
(`f3nation_test` locally, `f3_test` in CI) before the suite runs. This covers
`pnpm --filter @acme/api test`, `pnpm -C packages/api test`, and `turbo run
test` — all of which load `.env` via `with-env` — so no external reset step is
needed. A bare `vitest` invocation or most editor test runners bypass
`with-env`; without `TEST_DATABASE_URL` set, the suite stops with
`DATABASE_URL is not defined`. `apps/api`'s characterization suite resets and
seeds its own database from `apps/api/characterization/global-setup.ts` with its
default `hono` target; a `live` run skips the reset (see
[`docs/testing.md`](../../docs/testing.md) for resetting a database the live
server shares).

Session resolution (`src/shared.ts`) follows
[`apps/auth/AGENTS.md` § Security rules](../../apps/auth/AGENTS.md#security-rules).

## Error Handling

Full rationale, the code-selection table, and the `catch`-block pattern:
[`docs/AI_DEVELOPMENT_GUIDE.md`](../../docs/AI_DEVELOPMENT_GUIDE.md#error-handling).

- Throw `new ORPCError(code, { message })`, never a raw `Error` — oRPC masks
  untyped throws as an opaque 500 and drops the message. Enforced by ESLint over
  `src/router` and `src/lib` (see `eslint.config.js`); the router delegates its
  apply path to `src/lib`, so a raw throw there is masked the same way.
- 4xx for client errors, `INTERNAL_SERVER_ERROR`/`BAD_GATEWAY` only for genuinely
  unexpected server or upstream failures.
- **`UNAUTHORIZED` covers both unauthenticated and insufficient-role** in this
  codebase; `FORBIDDEN` is the rare exception. Use `UNAUTHORIZED` for
  permission checks, and do not file existing ones as miscoded — it is not a
  finding.
- **Never bare-rethrow in a `catch`.** No lint rule can catch `throw error`.
  Guard on `error instanceof ORPCError`, `logError` the original, then wrap in a
  generic `INTERNAL_SERVER_ERROR`.
- A missing row is only `NOT_FOUND` if the caller could have caused it. If the
  lookup key is boundary-constrained (a `z.enum`, a literal, session-derived), a
  miss means our data is wrong — that is `INTERNAL_SERVER_ERROR`.
- Map an FK violation to `CONFLICT`. Read the SQLSTATE with `getPgError` /
  `isForeignKeyViolationError` (`src/lib/user.ts`), which also checks
  `.cause`.
- Log ids and `Object.keys(changes)`, never request bodies or emails. Drizzle
  errors embed SQL and bound parameters, so don't log one raw when the query
  binds PII.

## Authorization

A procedure tier is not authorization. `protectedProcedure` proves a session;
`editorProcedure` and `adminProcedure` prove a role, and `permissionProcedure`
a permission, on _some_ org. More in
[`docs/AI_DEVELOPMENT_GUIDE.md`](../../docs/AI_DEVELOPMENT_GUIDE.md#api-authorization).

- Every read or write of a specific resource calls `checkHasRoleOnOrg` (or an
  equivalent) against the org of the **fetched DB row**, never an org id from
  input.
- `org.claimFirstAdmin` is the one write that grants a role without checking
  one. Instead it checks the delegation's scope, that the caller's Slack
  workspace is connected to the region, and that the region has no admin
  ([ADR 0012](../../docs/adr/0012-first-admin-of-a-region.md)). Don't copy the
  pattern for another grant.
- Declare a permission-checked endpoint's permissions once, in
  `permissionProcedure(...)`, and check the org with
  `ctx.assertPermissionsOnOrg`. The procedure writes them into the API docs;
  don't repeat them, or name roles, in that endpoint's route `description`.
- A mutation that moves a record (`orgId`, `parentId`, `aoId`, `locationId`,
  `seriesId`, any foreign id) authorizes the caller on **both** source and
  destination. Use `requireEditorOnRescope`, which returns `NOT_FOUND` for a
  missing target before the permission check. The narrow
  [home-region correction exception](../../docs/specs/admin-user-home-region.md)
  permits an administrator of an existing member's stored, non-null home region
  to select another active region with active ancestors without destination
  editing rights. API keys
  must hold that administrator access themselves. Profile, PII and role-grant
  checks still apply; a stale source home region returns `CONFLICT`.
- Verify every foreign id in input exists and is active before writing. Also
  verify it belongs to an org the caller can edit; only this permission check
  is waived for the home-region correction destination described above. An
  unchanged home region is not revalidated, so profiles remain editable when
  their existing region becomes inactive. An achievement filter clause
  resubmitted unchanged on the same list is not revalidated for AO, event type
  or tag activity, so the achievement stays editable after one is deactivated;
  it must still be in the achievement's range.
- Anonymous or `publicReadProcedure` paths:
  - Force `isActive` on the row, its series and its full ancestor org chain
    (`orgAndAncestorsAreActive` / `ancestorOrgsAreActive`), and `!isPrivate`
    on the event or series, whatever filters the caller sends.
  - Select an explicit column allowlist (no emails, phones, `meta` or tokens).
  - Bound the page size.
  - The exception for returning private rows is `lastReviewed.all`, the list of
    rows due for annual review. It lists active private events and active
    locations with no active public event in an active branch, flagged by
    `isPrivate`, and returns only names, ids, the owning org and review
    dates. It leaves out every row under an inactive org. Count the same
    active population in `lastReviewed.progress` and `lastReviewed.activity`
    without the due filter; return only aggregates and dates, never snapshots.
- Put a joined table's active/private predicate in the `LEFT JOIN`, not in
  `WHERE`, which drops the base row.
- An API key acts only through its own role grants, never as its owner: its
  session's `id` is `API_KEY_SESSION_USER_ID` and it has no email. Never
  authorize a key's request from `session.apiKey.ownerId`; self-edit and
  "is owner" shortcuts exclude keys.
  - The one exception is a delegated call
    ([ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md)): a
    key holding the act-for-users grant names an acting user on a procedure
    with `meta({ actsForUser: true })`. Its session carries that user's `id`,
    email and scope-narrowed roles, and still has `apiKey` and `delegation`
    set. Never set `actsForUser` on key-management or nation-admin
    procedures, and tell delegated calls apart by `session.delegation`, never
    by `id`.
- No identity-based overrides (hard-coded emails, dev backdoors) in an
  authorization path.
- A refused write throws `ORPCError("UNAUTHORIZED")`. Never drop the refused
  fields and return success.

## Data correctness

- Every offset-paginated query ends its `ORDER BY` with a unique tiebreaker
  (`asc(table.id)`), including caller-supplied sorts and an empty sort array.
  `getSortingColumns` silently drops unknown sort ids.
- Partial updates (`crupdate`): omitted keys leave columns untouched, so give
  optional booleans no Zod `.default()`. `undefined` preserves a value and
  `[]` clears it. Apply insert defaults only in the insert branch.
- Related writes go in one `db.transaction`: entity plus join rows, audit
  record plus mutation, cascade plus instance regeneration.
- Claim one-time work (a "notified" marker) with one conditional
  `UPDATE … WHERE … RETURNING`, never read-then-write. Claim before sending,
  and release the claim only when the send definitely failed. For an
  ambiguous outcome (a timeout after the provider may have accepted it), keep
  the claim or use an idempotency key.
- Fire notifications, webhooks and cache revalidation only after every write
  commits.
- Org-tree logic is depth- and type-agnostic: use the shared walkers bounded
  by `ORG_TREE_MAX_DEPTH`, with a cycle guard, never fixed hops
  (`parent.parent`, aliased self-joins, region → area → sector). Compute a
  recursive set once and anti-join it; never put `WITH RECURSIVE` inside a
  per-row `EXISTS`.
- Never `exists(select count() …)`: an aggregate always returns a row, so the
  `EXISTS` is always true.
- Chunk any `IN` list built from client input: Postgres caps a query at
  65,535 bind parameters.
- Pin `orgType` in org self-joins. Keep active/status filters and returned
  fields the same across sibling procedures (`all`, `byId`, `byLocation`). A
  column added to a grouped select also goes in `groupBy`.
- Optional contact and URL fields `.trim()` and normalize empty to `null`.

## Contracts and callers

- Changing what an endpoint accepts, returns, defaults or paginates breaks
  callers. Grep for them and update or stay compatible in the same PR: the
  Slack bot's Python client (`apps/slackbot/infrastructure/api_client`, which
  sends `True`/`False`), the map, admin and me hooks, and `apps/homepage`.
  State any new 4xx in the PR.
- REST query parameters: use `queryBooleanSchema`, never
  `z.coerce.boolean()` (`"false"` becomes `true`) or a bare
  `z.coerce.number()` (`""` becomes `0`). Bound integer ids to
  `1..2147483647`. Validate date strings with `z.iso.date()` before comparing. `queryBooleanSchema` rejects `"True"`/`"False"`, which the Slack bot's
  Python client sends when it passes `True`/`False` in `params`; switching an
  endpoint the bot calls also changes the bot to send `"true"`/`"false"` in
  the same PR.
- Every new or changed procedure has an `.output()` schema with `.describe()`
  on each field. Output schemas strip unknown keys, so diff the returned
  fields. Derive enum lists and limits in descriptions from the shared
  constant. A delete returns `{ <entity>Id }`, not `z.void()`.
- A change to input or output schemas, descriptions, tags or security updates
  `apps/api/characterization/__snapshots__/openapi.golden.json` deliberately;
  call out the diff in the PR. Add a wire test when REST and RPC behavior can
  diverge.
- App-specific shapes (Slack, map) go in `router/slack.ts` or `router/map/`;
  core CRUD routers stay app-neutral.

## External calls

- Set an `AbortSignal` timeout that also covers reading the body, and check
  `res.ok` before parsing. Fan-outs use `Promise.allSettled`, so one failed
  target can't 500 the aggregate.
