# AI-Assisted Development Guide

> Guidance for AI coding agents (Claude, Copilot, Cursor, and others) and the
> developers driving them. The goal is to encode the conventions and secure
> patterns of this monorepo so AI-generated code is correct, safe, and consistent
> — and so we stop reintroducing the same classes of bugs.
>
> This is the **deep reference**. The canonical short-form entry point is the
> root [`AGENTS.md`](../AGENTS.md); each tool's pointer file (see
> [§ How AI tools load this guidance](#how-ai-tools-load-this-guidance)) routes
> here.

---

## How AI tools load this guidance

Different developers use different assistants. To keep one source of truth, this
repo uses the **`AGENTS.md` standard** as canonical and adds thin pointer files
so each tool resolves to the same content:

| Tool                     | Entry point it reads                                                    | What it contains                    |
| ------------------------ | ----------------------------------------------------------------------- | ----------------------------------- |
| **All / standard**       | [`AGENTS.md`](../AGENTS.md) (root + per-app)                            | Canonical conventions               |
| **Claude** (Claude Code) | [`AGENTS.md`](../AGENTS.md) (root + per-app)                            | Read directly; no `CLAUDE.md`       |
| **Claude Code Review**   | `REVIEW.md`                                                             | Code-review rules                   |
| **Qodo**                 | `REVIEW.md` via `.pr_agent.toml`                                        | Code-review rules                   |
| **GitHub Copilot**       | `.github/copilot-instructions.md`                                       | Pointer → `AGENTS.md` + `REVIEW.md` |
| **CodeRabbit**           | `AGENTS.md` (root + per-area) + `REVIEW.md` via `.coderabbit.yaml`      | Conventions + code-review rules     |
| **Greptile**             | `AGENTS.md` + per-area files and `REVIEW.md` via `.greptile/files.json` | Conventions + code-review rules     |
| **Cursor**               | `.cursor/rules/*.mdc`                                                   | Pointer → `AGENTS.md` + this guide  |

`.pr_agent.toml` also sets where Qodo posts its findings: inline on the
changed lines, so each can be answered in its own thread, plus a summary.

`.coderabbit.yaml` also holds per-path review instructions and pre-merge
checks, and `.greptile/config.json` holds Greptile's scoped rules. Each names
the `REVIEW.md` `CC-*` or `KP-*` id it applies and restates the rule briefly,
because each bot applies that text to every file in scope and treats
`REVIEW.md` only as background. CodeRabbit's pre-merge custom checks name
their ids the same way. CodeRabbit's `**/*` path instruction, its "Tests would
catch a revert" check and Greptile's `instructions` restate the "How to
review" list. When
a rule changes in `REVIEW.md`, `git grep` its id and update the copies;
`pnpm lint` fails if a bot config names an id `REVIEW.md` doesn't define,
if either config leaves out a `CC-*` check, or if a `docs/specs/` file isn't
listed in `.greptile/files.json`. Rule scopes use globs by kind of code
(`**/*.tsx`, `apps/**`) rather than lists of app names, so a new app is
covered. The `docs/specs/` files are Greptile context, scoped to the code each
spec covers.

**Rule of thumb:** put durable guidance in `AGENTS.md` (or, for deep topics, in
`docs/` and link it). Keep the tool-specific pointer files thin so they never
drift. Per-app specifics live in that app's `AGENTS.md`
(e.g. [`apps/me/AGENTS.md`](../apps/me/AGENTS.md),
[`apps/identity/AGENTS.md`](../apps/identity/AGENTS.md)).

---

## Golden rules

1. **Authorize every endpoint, not just authenticate it.** "Is a user logged in"
   is not authorization. See [API authorization](#api-authorization).
2. **Never trust an ID from the request body.** Scope to the session subject or
   verify a role on the target resource.
3. **Credentials come from a CSPRNG, never `Math.random()`.**
4. **Never log or bake in secrets or PII.** Not to stdout, not into Docker
   layers, not into the repo.
5. **Assume multi-instance.** No in-memory rate limiters/locks/caches as the
   source of truth in production.
6. **Anything `NEXT_PUBLIC_*` is public.** It ships in the browser bundle.
7. **Validate at the boundary, then trust internally.** Zod-validate all
   external input; don't add defensive checks for impossible internal states.
8. **Make the smallest correct change.** Match existing patterns; don't refactor
   or add abstractions beyond what the task needs.

---

## API authorization

The API (`packages/api`, served via oRPC) defines procedure tiers in
[`packages/api/src/shared.ts`](../packages/api/src/shared.ts). Choose the
**most restrictive** tier that fits, and remember what each one actually
guarantees:

| Procedure                   | Guarantee                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `publicProcedure`           | No auth. Rate-limited only, no `ctx.db`. Safe for truly public data that needs no DB access (e.g. `ping`).                                                                                                                                                                                                                                                                              |
| `publicReadProcedure`       | No auth required; session is resolved if present but never asserted, `ctx.db` is available. Safe for public surfaces (e.g. the map's browse/search) whose response — or, for the rare write on this tier, effect — is fine for an anonymous caller. Audit the payload before adding an endpoint here: no user emails, no data scoped to "mine" without a real session to define "mine". |
| `protectedProcedure`        | A valid session/credential exists; an API key with no editor or admin role counts as no credential. **Does _not_ check what that user may touch.**                                                                                                                                                                                                                                      |
| `personalUserProcedure`     | A user session or Auth access token exists; rejects API-key sessions, except a delegated call whose act-for-users grant is on F3 Nation. Personal handlers must still scope resources to that user.                                                                                                                                                                                     |
| `editorProcedure`           | Caller has editor or admin role on **any** org. Resource-scoped auth (`checkHasRoleOnOrg`) is still required for specific resources.                                                                                                                                                                                                                                                    |
| `adminProcedure`            | Caller has admin role on **any** org. Resource-scoped auth still required.                                                                                                                                                                                                                                                                                                              |
| `permissionProcedure(...p)` | For each of `p` (`Permission`s from `@acme/shared/app/permissions`), the caller has some role on **any** org that includes it; different roles and orgs may supply different permissions. The handler must still call `ctx.assertPermissionsOnOrg(orgId)` for the org it acts on, which checks the same list. The API docs list `p` on the endpoint automatically.                      |
| `nationAdminProcedure`      | Caller has the nation-level admin role specifically.                                                                                                                                                                                                                                                                                                                                    |
| `revalidateAuthProcedure`   | Accepts either a valid `SUPER_ADMIN_API_KEY` header or a nation admin session. Used for cache revalidation.                                                                                                                                                                                                                                                                             |
| `apiKeyProcedure`           | Accepts a valid API key (`x-api-key` header), either the super-admin key or a DB-registered key.                                                                                                                                                                                                                                                                                        |

The API docs (`/docs/openapi.json`) take each endpoint's auth from its tier:
`publicProcedure` endpoints show no token, `publicReadProcedure` endpoints show
the bearer token as optional, and every other tier shows it as required. Moving
an endpoint to another tier updates the docs; don't set an endpoint's security by hand in
`apps/api/src/docs.ts`. `apps/api/__tests__/openapi-security.test.ts` checks
every endpoint.

A request carrying the `acting-user-id` header (an API key acting for an F3
user, [ADR 0006](adr/0006-first-party-app-acts-for-a-user.md)) is refused on
every procedure unless it opts in with `.meta({ actsForUser: true })`. Opt in
only where the API itself enforces every rule that governs the action, and
never on API-key management or nation-admin procedures. On a delegated call
`ctx.session` holds the acting user's id and roles, narrowed to the key's
scope, while `ctx.session.apiKey` still names the key, so every check that
refuses API keys keeps refusing it unless it says otherwise:
`personalUserProcedure` admits a delegated call whose grant is on F3 Nation. A check that treats the caller as "self"
accepts a delegated call only when it checks the resource is inside the
scope (`isOrgInDelegationScope`).

### The critical pitfall: `protectedProcedure` ≠ authorized

`protectedProcedure` only proves _someone_ is authenticated. It does **not**
prove the caller may act on the resource named in the input. If a handler takes a
`userId`, `orgId`, `eventId`, etc. from the input and acts on it without an
ownership or role check, **any** authenticated caller can act on **anyone's**
data (IDOR, CWE-639; PII exposure, CWE-200).

```ts
// ❌ WRONG — authenticated but not authorized.
// Any logged-in caller can write attendance for an arbitrary user.
createActual: protectedProcedure
  .input(z.object({ eventInstanceId: z.number(), userId: z.number() }))
  .handler(async ({ context: ctx, input }) => {
    await ctx.db.insert(schema.attendance).values({
      eventInstanceId: input.eventInstanceId,
      userId: input.userId, // <-- caller-supplied target, never verified
    });
  });
```

Fix with one of these, depending on intent:

```ts
// ✅ Self-only: ignore body userId, use the session subject.
const userId = ctx.session!.id;

// ✅ Or require a role on the target resource (resolve the org first).
const { success } = await checkHasRoleOnOrg({
  session: ctx.session,
  orgId: targetOrgId,
  roleName: "editor",
  db: ctx.db,
});
if (!success) throw new ORPCError("UNAUTHORIZED");
```

Use [`checkHasRoleOnOrg`](../packages/api/src/check-has-role-on-org.ts) — it
walks the org hierarchy (AO → region → … → nation) so a region admin is
authorized for its AOs. Never call it in a loop over many orgs (an N+1 on the
auth path): use `checkHasRolesOnOrgs` (per-check results),
`checkHasRoleOnAnyOrg` or `checkHasRoleOnAllOrgs` from the same file, which
return the same decisions with one hierarchy query per chunk of up to 10,000
orgs not already covered by a direct role (no query when direct roles cover
every check).

An endpoint that checks permissions instead of a role declares them in
`permissionProcedure(...)` and calls `ctx.assertPermissionsOnOrg(orgId)` with
the org it acts on, which walks the same hierarchy.

### Reads expose PII too

A `protectedProcedure` that returns `users.email`, `f3Name`, or other personal
data must scope to the session subject or a role on the org — otherwise any
authenticated caller can enumerate everyone's data. Treat read authorization with
the same rigor as writes.

### Public data without a browser credential

If a surface is genuinely public (e.g. the map), prefer making the specific read
endpoints `publicReadProcedure` (or `publicProcedure`, if the handler needs no
`ctx.db`) over shipping an API key to the browser or a server-side proxy. A
shared API key — `NEXT_PUBLIC_*` extractable from the bundle, or injected
server-side by a proxy — grants far more than the public surface intends,
because an API-key session with an editor or admin role passes every `protectedProcedure`
it's handed to, not just the endpoints the public surface actually calls, and a
key with neither grants nothing a keyless request lacks, except what a role only
API keys can hold allows. A public surface sends no key: scope public access at
the endpoint tier, not via a shared credential of any kind.

---

## Error handling

The rule lives in
[`AGENTS.md` § API Error Handling](../AGENTS.md#api-error-handling), which is
the canonical source and where any change to it belongs. This section is the
rationale and code-selection guidance that rule points back at.

Why it matters: oRPC only preserves the code, status, and message of a typed
[`ORPCError`](https://orpc.unnoq.com/docs/error-handling). Any other thrown
value (including a plain `throw new Error("...")`) is masked as an opaque 500
`INTERNAL_SERVER_ERROR`, and the original message is dropped before it reaches
the client. Concretely, this means:

- **Clients can't distinguish their own mistake from a server bug.** A
  missing required field and a database outage both come back as the same
  generic 500, so retry logic can't tell which errors are worth retrying.
- **The HTTP status code is wrong.** A validation failure should be a 4xx,
  not a 500 — 5xx rates are typically used as a server-health signal, and
  masked client errors pollute that signal with noise that isn't actionable.

```ts
// WRONG — becomes an opaque 500, message is dropped.
if (!input.regionId) throw new Error("Region is required");

// Client error — pick the code that matches why the request failed.
if (!input.regionId) {
  throw new ORPCError("BAD_REQUEST", { message: "Region is required" });
}
```

Pick the code by what actually went wrong, not by what's convenient:

| Situation                                             | Code                    | Status |
| ----------------------------------------------------- | ----------------------- | ------ |
| Missing/invalid input                                 | `BAD_REQUEST`           | 400    |
| Not signed in, or signed in without the required role | `UNAUTHORIZED`          | 401    |
| A referenced resource doesn't exist                   | `NOT_FOUND`             | 404    |
| An upstream/external call failed                      | `BAD_GATEWAY`           | 502    |
| Truly unexpected server state (should be unreachable) | `INTERNAL_SERVER_ERROR` | 500    |

Full list of codes and status mappings:
[oRPC error handling](https://orpc.dev/docs/openapi/error-handling).

**A missing row is only `NOT_FOUND` if the caller could have caused it.** Ask
where the lookup key came from. A caller-supplied id that matches nothing is
`NOT_FOUND` (e.g. `updateAO` in `packages/api/src/lib/ao-handlers.ts`). But when
the key is constrained at the boundary — a `z.enum`, a literal, a value derived
from the session — the caller cannot produce a miss, so a miss means our own data
is wrong and it is `INTERNAL_SERVER_ERROR`. The role lookup in
[`packages/api/src/router/api-key.ts`](../packages/api/src/router/api-key.ts) is
the reference case: `roleName` is a `z.enum`, and the handler creates the row of
a role that isn't seeded, so an unresolved role means the `roles` table is
missing its seeded rows, not that the client asked for something that doesn't
exist. Returning 404 there would blame the caller for a seeding failure.

**On `UNAUTHORIZED` vs `FORBIDDEN`.** Strict HTTP semantics reserve 401 for
"unauthenticated" and 403 for "authenticated but not permitted". This codebase
does not split them that way: `UNAUTHORIZED` covers both. Every procedure
wrapper in [`packages/api/src/shared.ts`](../packages/api/src/shared.ts)
(`protectedProcedure`, `editorProcedure`, `adminProcedure`,
`nationAdminProcedure`, `revalidateAuthProcedure`) throws `UNAUTHORIZED` on a
role failure, and handler-level permission checks match — e.g. the region and
approval gates in `packages/api/src/router/request.ts`. Raw `UNAUTHORIZED`
throws outnumber `FORBIDDEN` by more than an order of magnitude.

Follow that convention in new code so clients need only one branch for "you
can't do this". **Matching the surrounding code here is not a finding** — do not
file or "fix" an `UNAUTHORIZED` permission check as a miscoded error. If the
split is ever worth adopting, it is a deliberate repo-wide migration (every
wrapper, plus the clients that branch on the code), not a per-PR cleanup.

A lint failure from the enforcing rule means the error needs a real
`ORPCError` code — not a suppression.

### Never bare-rethrow in a `catch`

`throw error` is an `Identifier`, so no AST rule can see whether the value is an
`ORPCError` — the lint rule cannot catch this one. A raw DB or driver fault
rethrown that way reaches oRPC untyped and is masked as an opaque 500 with its
cause lost. Guard, log, then wrap:

```ts
} catch (error) {
  if (error instanceof ORPCError) throw error; // already typed and client-safe
  logError("api.<area>.<outcome>", { ...safeCtx }, error);
  throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "Generic message" });
}
```

The `instanceof` guard is load-bearing wherever the same `try` block throws its
own `ORPCError`s — without it, wrapping downgrades a typed 4xx into a generic 500. Keep the wrapped message generic (never interpolate the caught error, which
can carry table names, constraint names, or PII) and keep PII out of the log
context. Where classifiable, map the specific cause first: a duplicate-email
violation is a `BAD_REQUEST`, not a 500.

## Authentication & tokens

- **CSPRNG only** for OTPs, verification tokens, session tokens, nonces, API
  keys: `crypto.randomInt`, `crypto.randomBytes`, `crypto.getRandomValues`.
  Never `Math.random()`.
- **Verify JWTs, don't just decode them.** Validate signature with the
  algorithm allow-list (`RS256`), `issuer`, and `audience`/`client_id` against
  the JWKS. Decoding the payload (e.g. `parseAccessTokenPayload`) is for reading
  claims _after_ verification — never as the trust boundary. Avoid designs where
  a single middleware is the _only_ verifier for many handlers; if you rely on
  that, make the coupling explicit and tested.
- **OAuth/OIDC:** enforce PKCE and reject `plain`; validate `state`/`nonce`;
  allow-list redirect URIs (no open redirect); rate-limit `revoke`/`userinfo`.
- **Refresh-token rotation:** refresh tokens are single-use and the server
  has no grace window. A reused rotated token revokes every refresh token for
  that user and client, including the one the winning request just received.
  So concurrent refreshes with the same token force a re-login: clients must
  serialize refresh calls (single-flight). Not clearing cookies on a losing
  non-navigation request (the `me`/`admin` proxies) avoids clobbering the
  winner's cookies but does not prevent the revocation. See
  [`apps/identity/AGENTS.md`](../apps/identity/AGENTS.md).
- **MFA / email codes in local dev** are captured by Mailpit — see
  [Driving auth-bounded flows](../AGENTS.md#driving-auth-bounded-flows-in-local-dev).
  Don't disable verification to make flows pass; drive them properly.

---

## Secrets & sensitive data

- **Never log** tokens, passwords, OTPs, full `Authorization` headers, raw OAuth
  account objects, or PII. On Cloud Run, stdout goes to Cloud Logging (CWE-532).
  Avoid hardcoded `LOG = true` debug flags; gate verbose logging behind an env
  var and keep credentials out of it entirely.
- **Never bake secrets into Docker images.** Don't `COPY` a populated `.env` into
  the runner stage and don't `echo` token values during the build. Use build
  secrets / runtime injection (GCP Secret Manager surfaced via Cloud Run env vars, not baked layers).
- **No real PII in the repo** — seed scripts, fixtures, and tests use synthetic
  data (e.g. `dev-admin@f3local.dev`), never real members' emails. The repo is
  public.
- **Env access:** read configuration through the validated env schema
  (`@acme/env`), not raw `process.env`, so missing/invalid config fails fast.
  Store secrets in per-directory `.env` files; never commit them.

---

## Web / HTTP security

- **Set security headers** in each app's `next.config.*` (or middleware): CSP,
  HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy`,
  `Permissions-Policy`, and framing controls. Use `X-Frame-Options: DENY` /
  `frame-ancestors 'none'` for auth/admin surfaces; the map is intentionally
  embeddable and needs a `frame-ancestors` **allow-list**, not a blanket deny.
  Disable `poweredByHeader`. The baseline (everything except a full CSP) comes
  from `@acme/security-headers`; use it in new apps instead of hand-rolling
  headers. `apps/homepage` is a static export on GitHub Pages, where
  `headers()` does not apply. A full CSP is still a follow-up (ship it as
  `Content-Security-Policy-Report-Only` first).
- **Sanitize untrusted HTML.** `dangerouslySetInnerHTML` must run through
  DOMPurify; escape all user input interpolated into email templates.
- **File uploads:** authenticate the endpoint, enforce a size cap (don't
  `await file.arrayBuffer()` on unbounded input), derive Content-Type/extension
  from a server-side allow-list (not attacker-controlled `file.type`), and encode
  object paths to prevent overwrite/traversal. The admin upload path is the
  reference implementation.

---

## Data layer

- **Connection pooling for Cloud Run.** The shared client lives in
  [`packages/db/src/utils/functions.ts`](../packages/db/src/utils/functions.ts).
  Configure bounded `max`, plus `connect_timeout` and `idle_timeout`, sized so
  `instances × max` stays under the Postgres connection budget. Make SSL
  behavior explicit and environment-aware.
  - **No pooler.** Deployed services connect straight to Cloud SQL through
    Cloud Run's Cloud SQL connector: a Unix socket under `/cloudsql/…`, named
    by a `host=` parameter in `DATABASE_URL` (see `splitSocketHost`). Local
    Postgres, tests and the Cloud SQL proxy connect over TCP. With nothing
    between the clients and Postgres, their own limits are the only cap: sum
    the peak connections of every database client — a service's
    `--max-instances` × its maximum pool connections (overflow included), a
    Cloud Run job's concurrent tasks (overlapping executions included) × its
    maximum pool connections (overflow included) — and keep the total under
    the connection budget in [ADR 0004](adr/0004-retire-pgbouncer.md). Count
    every new database client against it.
  - The shared client's `prepare: false` and `getDbUrl()`'s SSL-off setting
    are not required by anything today. Changing either is a production
    behavior change, so ship it on its own and test it. For `prepare`,
    Drizzle's unnamed queries stay unprepared either way; Drizzle queries
    built with `.prepare(name)` and tagged-template calls on the raw client
    would start preparing, so find and exercise those first.
  - If a transaction-pooling pooler is ever put back in front of Postgres,
    match the driver to it: `prepare: false`, and no session state (`SET`,
    `LISTEN`/`NOTIFY`, advisory locks).
  - Leave `max_lifetime` on the postgres-js default: it is a per-connection
    jittered 30–60 min; a fixed value synchronizes expiry into reconnect
    stampedes against Cloud SQL.
- **Migrations** (Drizzle, `packages/db`): generate and commit migrations; keep
  the journal consistent; run migrations as a **deploy step**, not during
  `docker build`. Use `pnpm db:pull` / `db:push` and `reset-test-db` per
  [`AGENTS.md`](../AGENTS.md).
- **Indexes & N+1:** add indexes for hot lookups and join foreign keys
  (especially role/permission tables). Avoid per-row queries inside `for await`
  loops — batch them.
- **Raw SQL** must be parameterized (Drizzle `sql` tagged templates bind
  params); never string-concatenate user input.

---

## Reliability in a multi-instance world

- Cloud Run autoscales. Anything kept in process memory — rate limiters, caches,
  locks, counters — is **per-instance**. For correctness across instances use a
  shared store (Redis/Upstash) or a DB-backed mechanism. In-memory is acceptable
  only as a best-effort optimization, and must be documented as such.
- Add timeouts to outbound calls; make webhook/handlers idempotent; paginate or
  bound any "return all" query.

---

## Pre-flight checklist for AI-generated changes

Before proposing a diff, confirm:

- [ ] New/!changed endpoints use the correct procedure tier and **authorize the
      specific resource** (no trusting body IDs).
- [ ] No `Math.random()` for anything credential-like.
- [ ] No secrets/PII added to logs, images, fixtures, or the repo.
- [ ] No `NEXT_PUBLIC_*` value grants server privileges.
- [ ] External input is Zod-validated; raw SQL is parameterized.
- [ ] No new in-memory-only state assumed to be global in production.
- [ ] Untrusted HTML sanitized; uploads bounded and typed server-side.
- [ ] Matches existing patterns; smallest reasonable change; no unrequested
      refactors, comments, or abstractions.
- [ ] `pnpm lint`, `pnpm typecheck`, and relevant tests pass; commit message has
      a valid scope.

---

## See also

- [`AGENTS.md`](../AGENTS.md) — canonical repo conventions.
- [`docs/AI_AUDIT_PLAYBOOK.md`](AI_AUDIT_PLAYBOOK.md) — how to audit the repo.
- [`apps/identity/AGENTS.md`](../apps/identity/AGENTS.md) — auth app specifics & local QA.
- [`apps/me/AGENTS.md`](../apps/me/AGENTS.md) — token-scoped client app pattern.
- [`docs/LOCAL_DEV_DOCKER.md`](LOCAL_DEV_DOCKER.md) — local environment setup.
