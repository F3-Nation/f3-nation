# Request-scoped database audit attribution

> Human designer: Crash (@BigGillyStyle)

## 1. Summary

Database history identifies the person responsible for an API write when known,
and records the normalized client header as caller-supplied source context. Shared
request middleware and the database client propagate actor and source to the
existing history triggers, so individual handlers
need no audit calls. Existing authorization and oRPC response contracts remain
unchanged.

## 2. Context & links

- Apps affected: API procedures, including consumers that invoke the router
  in process.
- Key code: [audit context and client hook](../../packages/db/src/utils/audit-context.ts),
  [database client creation](../../packages/db/src/utils/functions.ts),
  [procedure middleware](../../packages/api/src/shared.ts), and
  [sign-in provenance](../../packages/auth/src/config.ts).
- History capture and field parsing: [database audit-history foundation](database-audit-history.md).

## 3. User stories

- As an authorized history reader, I can identify the signed-in person who
  changed a tracked row.
- As an API maintainer, I can add an authorized write without adding
  per-handler attribution code.
- As a caller, I retain transaction results, rollback behavior and transaction
  options when attribution is active.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN an authenticated personal session not excluded by AC-2 WHEN
  a real API procedure writes a tracked row THEN history records that session's
  positive integer user id, including when the session carries it as a numeric string.
- **AC-2** — GIVEN an API-key (other than a delegated call, AC-22), anonymous, Development Mode, development-mock
  or invalid-identity request WHEN it writes a tracked row THEN history records
  NULL actor and the normalized source from AC-19. Accepted API actors are integers in `1..2147483647`; zero,
  negative, fractional, nonfinite and out-of-range values are not actors.
  Session ids must be numbers or numeric strings; booleans, arrays and other
  input shapes are not actors.
  Development Mode provenance comes from trusted sign-in processing. A legacy
  user-1 cookie whose provider cannot be distinguished records NULL until the
  user signs in again. Its existing authentication and permissions are unchanged.
- **AC-3** — GIVEN active context WHEN Drizzle performs an insert, update,
  delete or a raw `execute` write recognized by the SQL heuristic THEN history
  records the actor and the write's returned rows and values remain unchanged.
- **AC-4** — GIVEN active context WHEN an explicit transaction or nested
  savepoint writes THEN its history inherits the transaction's attribution.
- **AC-5** — GIVEN active context WHEN a transaction requests serializable
  isolation and deferrability THEN both options take effect and its committed
  write records the actor.
- **AC-6** — GIVEN an attributed transaction WHEN it rolls back THEN neither
  its source changes nor its history changes persist.
- **AC-7** — GIVEN a connection reused after attributed commit or rollback
  WHEN a later write has no active context THEN its attribution is NULL.
- **AC-8** — GIVEN concurrent writes by many actors through a small pool
  WHEN every write completes THEN every expected history row has the exact
  actor/source for its write, using NULL-safe comparisons and exact row counts.
- **AC-9** — GIVEN a read in valid request context that does not match the
  write heuristic WHEN it executes outside an explicit transaction THEN the
  hook sends no BEGIN or attribution statement. A WITH read containing a
  write keyword may match and enter a native transaction.
- **AC-10** — GIVEN no context or a context with both fields NULL WHEN a
  query or transaction executes THEN the original client functions receive it
  without added statements or a new transaction.
- **AC-11** — GIVEN an active context WHEN settings SQL is built THEN it
  accepts only a positive integer actor within the database integer range or
  NULL, and a source containing only lowercase ASCII letters, digits and
  hyphens or NULL. Any other value fails before a statement, including BEGIN,
  is sent, including for reads. `unsafe` throws synchronously; native `begin`
  returns a rejected Promise containing the validation error so `.catch()`
  consumers retain native error delivery. NULL becomes an empty setting value.
- **AC-12** — GIVEN active context WHEN attribution is initialized THEN one
  `unsafe()` call sends both validated `SET LOCAL` statements without bind
  parameters. No session-level setting or attribution SELECT is used.
- **AC-13** — GIVEN a lazy write query WHEN it is constructed or values mode
  is selected THEN it has not executed. Repeated consumption executes it once
  and resolves only after its transaction completes.
- **AC-14** — GIVEN native transaction options or an immediate array returned
  by a transaction callback WHEN the hook executes it THEN native option and
  result behavior is preserved.
- **AC-15** — GIVEN the installed Drizzle adapter WHEN statement and
  transaction paths run THEN regression coverage detects changes to the
  `unsafe`, `begin` and savepoint boundaries the hook relies on.
- **AC-16** — GIVEN work created within a request WHEN its asynchronous write
  executes after the procedure returns THEN it retains that request's actor and source.
  A new write through the shared client in `auditContext.exit(...)` has no
  inherited attribution.
- **AC-17** — GIVEN the full change WHEN existing router and transport
  characterization suites run THEN existing procedure and response contracts
  remain unchanged, and the client dispatch additions satisfy AC-20.
- **AC-18** — GIVEN the approved Staging environment WHEN a user signs in
  through real email/OTP and edits a tracked entity through the UI THEN its
  history records that user and the normalized source from AC-19. A Development
  Mode sign-in records NULL actor while retaining the normalized source.
  Interactive Map/Admin clients record `f3-map`/`f3-admin`; generic `orpc`
  requests record `orpc`.
- **AC-19** — GIVEN an API request WHEN its `client` header is processed by
  [the source normalizer](../../packages/api/src/audit-source.ts) THEN its writes
  record the lowercase value with characters outside ASCII `a-z`, `0-9` and
  hyphen removed, truncated to the first 128 remaining characters, independently
  of actor eligibility. Custom names and generic `orpc` are recorded like any
  other value. Missing headers and values empty after normalization record
  NULL source. The header does not authenticate a caller or authorize a write.
  History can contain the short source aliases `map`, `admin`, `me`,
  `region-pages`, `slackbot` and `map-ssg` for the headers `f3-map`, `f3-admin`,
  `f3-me`, `f3-region-pages`, `f3-nation-slack-bot` and `orpc-ssg`, respectively.
  History queries that group by application must account for both forms; stored
  source values are not rewritten. Normalization can collapse distinct input
  values to the same informational source. A delegated call (AC-22) ignores the
  header and records NULL source.
- **AC-20** — GIVEN a request with `client: f3-map` or `client: f3-admin` WHEN the
  API selects its transport THEN it dispatches to RPC while keeping the Slackbot
  and Scalar identifiers on REST. Generic `orpc` remains RPC-compatible and records
  `orpc` source; static generation retains its existing session-resolution behavior.
  A client must not begin sending a new identifier until every API revision it
  can reach, including rollback targets, accepts that identifier as RPC.
- **AC-21** — GIVEN a Map or Admin proxy request WHEN it reaches the API THEN
  the proxy overwrites any caller-supplied client header with `f3-map` or
  `f3-admin`, respectively. Admin browser and direct server clients send
  `f3-admin` while retaining their cookie and bearer authentication behavior.
  Map static generation retains `orpc-ssg`.

- **AC-22** — GIVEN an API key holding the act-for-users role that names an
  acting F3 user in the `acting-user-id` header WHEN the call writes a tracked
  row THEN history records the acting user as actor and NULL source, whatever
  the `client` header says: the calling app is taken only from the key's own
  record, which records no app. A call from the same key without the header
  records NULL actor (AC-2), never the key's owner.

## 5. Roles & authorization (RBAC)

Existing procedure tiers and resource checks authorize source writes. Audit
context supplies informational attribution; it grants no permission and does
not make a supplied user id proof of authentication. Any caller can send a
client header, so the recorded source is a claim, not proof. History
access continues to follow the database audit-history foundation's grants.

| Action                            | Allowed                                                                                                                               | Explicitly denied                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Change a source row               | Callers authorized by the existing procedure and resource checks                                                                      | Callers rejected by those checks                                                                                              |
| Attribute a personal API write    | Resolved personal sessions with a positive integer actor and no attribution exclusion; a delegated API-key call's acting user (AC-22) | API-key calls without an acting user, anonymous, Development Mode/mock, invalid and ambiguous legacy user-1 cookie identities |
| Record a claimed app              | Nonempty normalized client header, with or without an eligible actor, except on a delegated call (AC-22), which records NULL source   | Missing or empty normalized header as a claimed app; any source as authority to grant access                                  |
| Read history                      | Roles with existing explicit history grants                                                                                           | Roles without the required history grants                                                                                     |
| Establish context outside the API | Trusted server code using the helper and a hooked client                                                                              | Client input as an independent authority to choose an actor                                                                   |

## 6. Out of scope / non-goals

- Database migrations, trigger changes, history backfill, new history endpoints
  or UI, and changes to authorization or oRPC response contracts.
- Automatic attribution for Python or scripts that write directly to the
  database, manual SQL, or independently constructed clients. Such callers must establish context and use a
  hooked client; exporting the helper does not modify other clients.
- Complete SQL parsing. The detector recognizes the declared leading write
  forms: INSERT, UPDATE, DELETE and MERGE, optionally after WITH. Hidden writes
  through functions invoked by a SELECT, and other SQL forms the pattern misses,
  remain unattributed. A WITH read containing a write keyword can be a false
  positive and enter a native transaction without a client-side pool-wait limit.

## 7. Critical-path test cases

Use SQL/Vitest assertions against the API suite's reset test database for
attribution and transaction behavior. These directly observe history and native
query boundaries without adding a history UI or test endpoint.

- Real client writes and RETURNING, raw execute, explicit transactions,
  savepoints, serializable/deferrable options and rollback.
- Exact actor/source isolation under concurrent load and subsequent pooled
  connection reuse, including NULL attribution after commit and rollback.
- Observed read statements, lazy once-only execution, native callback results,
  and invalid settings rejected before any statement.
- Client-header normalization for known, custom, generic, mixed-case,
  punctuation-only and oversized values; RPC/REST dispatch for recognized apps.
  Map/Admin proxies overwrite caller-supplied identifiers with their app's
  identifier, and Admin direct clients send `f3-admin` while retaining their
  authentication behavior.
- Real procedure middleware identity cases, an existing production-router
  mutation, overlapping contexts and detached work.
- Approved Staging UI verification for the application acceptance criterion.

Real-database tests live in
[`audit-context.test.ts`](../../packages/api/src/__tests__/audit-context.test.ts)
and [`audit-attribution.test.ts`](../../packages/api/src/__tests__/audit-attribution.test.ts),
next to the audit-history tests. Run them through `pnpm -C packages/api test`
with the documented local test environment. The API suite's global setup resets,
migrates and seeds `TEST_DATABASE_URL` once per run, and its test files run
serially. Build application clients with `createDbClient()` from
`@acme/db/testing`; use raw postgres.js clients only for assertions requiring
statement capture, pool control or native query behavior. Scope every source and
history assertion to rows created by its test so other files' history cannot
affect the result. Do not run these tests against staging or production databases.

Database-package unit tests in
[`audit-context.test.ts`](../../packages/db/src/utils/audit-context.test.ts)
use mocked postgres.js clients and need no database. Real Drizzle over those
mocks pins the adapter's `unsafe`, `begin`, `values()` and savepoint boundaries,
so adapter routing changes fail the contract tests. Run them with
`pnpm -C packages/db test`.

Sign-in provenance, client-update resistance and encrypted-cookie propagation
are covered in [`jwt-update-roles.test.ts`](../../apps/map/__tests__/jwt-update-roles.test.ts).
Verified bearer attribution is covered in [`jwt-issuers.test.ts`](../../packages/api/src/jwt-issuers.test.ts).

## 8. Observability

Existing database and API failure paths handle rejected writes; the hook adds
no logging of context, SQL parameters, source rows or history snapshots.
Attribution SQL validation errors do not echo rejected input.

The hook depends on Drizzle's postgres-js execution boundaries: statements
reach `unsafe`, top-level transactions reach `begin`, and nested transactions
use savepoints. Its regression tests enforce that dependency. It is installed
after the query-timeout wrapper so ordinary reads retain their existing
behavior when they do not match the write heuristic. Attributed standalone
writes and false positives run inside native transactions: BEGIN's `onexecute`
path and transaction-scoped statements bypass the client timeout. Their wait in
the client pool is unbounded. A configured server `statement_timeout` can
bound server execution; it cannot bound that pool wait. Installing the timeout
after the audit hook could reject a begin-backed write while it later commits,
so that installation order is unsafe.

Source-only contexts also activate the hook, including API-key,
anonymous, Development Mode, mock, ambiguous legacy and static-generation
requests with any nonempty normalized client header, including custom and generic
identifiers. Their standalone writes use native transactions and explicit
transactions receive the settings round trip. Requests with neither actor nor source retain the original client
path.

Production rollout requires verification of the API role's effective
`statement_timeout` and codeowner acceptance of its execution-timeout policy.
Pool-pressure and API mutation p99 latency alert coverage must also be qualified
before rollout. Local tests do not establish those production conditions.

The attributed native query result deliberately exposes only `then` and
`values()`, the two lazy shapes consumed by Drizzle; it does not implement the
full postgres-js PendingQuery surface.

Lazy Drizzle builders must be consumed within `runWithAuditContext`'s callback.
An async callback may return a builder because Promise adoption consumes it
inside that context. A synchronous callback that returns a builder for later
consumption loses context. Background work inherits context when its asynchronous
resource is created; use `auditContext.exit(...)` when that attribution is inappropriate.
An already-open transaction keeps the attribution set at its entry, including
through savepoints; changing ambient context does not retag that transaction.
