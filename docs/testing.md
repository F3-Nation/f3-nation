# Testing & Coverage

How unit/integration tests and coverage are set up across the monorepo. The
per-app `vitest.config.ts` files are intentionally declarative — the rationale
behind the coverage settings lives here so it stays in one place instead of
drifting across config comments.

## Running tests

- All packages: `pnpm test`
- A single app/package: `pnpm -C apps/map test` (append `--run` for a one-shot,
  non-watch run)
- CI runs these under the `test-coverage` check (one of the five required checks
  enforced by the `main` branch ruleset — see [AGENTS.md](../AGENTS.md)).

The Python task wrapper and Turbo cache regression run with
`bash scripts/python-task.test.sh` (shell assertions plus Vitest). They run
under CI's `lint` check through `pnpm lint`, separately from `pnpm test`.

Use Vitest for unit and integration tests. Name test files `*.test.ts[x]` and
place them next to the source or under `__tests__`. `packages/api`'s suite, and
the characterization suite with its default target, reset their own test
database; run `pnpm reset-test-db` before any other suite that mutates data.

## Writing tests that can fail

A test exists to fail when the behavior it pins breaks. If it would still pass
with the fix or guard line deleted, it isn't doing its job.

- Assert values, identity and persisted DB state, not `200`, `toBeDefined()` or
  `toHaveBeenCalled()`. Assert call content (SQL, params, payload).
- Assert the specific error code (`rejects.toMatchObject({ code })`), never a
  bare `rejects.toThrow()`, and after a rejection assert the DB is unchanged.
- Cover both sides of every guard: allowed and denied, source and destination
  org, wrong and missing claim, each boundary value. Authorization tests include
  a cross-org case (editor on org A, rejected on org B).
- Anonymous paths really run signed out. In `packages/api` tests the default
  session is an admin; use `mockAuthWithSession(null)`.
- Don't build the expected value from the code under test, mock the unit under
  test, or use stubs that ignore `where()` (they can't verify a filter).
- Order and tiebreak tests use fixtures whose insertion order differs from the
  expected order, across more than one page.
- Test schema-facing code against the real Drizzle schema and DB, not a mocked
  parser.

### Isolation and flakiness

- Never `if (!fixture) return`; throw or assert instead.
- DB-backed tests isolate data with unique per-test prefixes and clean up in
  `finally`, `afterEach` or `onTestFinished`, registering each fixture for
  cleanup as soon as it's created.
- Generate dates relative to now or from the DB clock, and freeze time for
  midnight and timezone cases.
- Use `vi.hoisted` for anything a `vi.mock` factory references. Restore stubs
  (`vi.unstubAllGlobals`, `vi.unstubAllEnvs`, `vi.restoreAllMocks`) in
  `afterEach`, and prefer `resetAllMocks` to `clearAllMocks` when
  implementations are set. `resetAllMocks` also clears defaults a `vi.mock`
  factory set with `mockResolvedValue` (`packages/api`'s admin session), so
  re-apply them in `beforeEach`.
- Create a fresh `Response` per mocked `fetch` call; a body can be read once.
- Wait on a deterministic signal for fire-and-forget work, never a fixed sleep,
  and leave wall-clock budgets room for a loaded CI runner.
- Env-schema tests run in the `node` environment (`// @vitest-environment node`
  in jsdom apps); under jsdom they pass vacuously.
- Keep the shared whole-`src` coverage include; never narrow `coverage.include`
  to a per-file allowlist.

## Shared Vitest config

Every workspace's `vitest.config.*` extends `vitestBaseConfig` from
[`tooling/vitest/config.ts`](../tooling/vitest/config.ts) (the
`@acme/vitest-config` package) and states only what differs: environment,
plugins, setup files, test globs, coverage excludes and its thresholds.

```ts
import { vitestBaseConfig } from "@acme/vitest-config";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  vitestBaseConfig,
  defineConfig({
    test: {
      include: ["src/**/*.test.ts"],
      coverage: {
        thresholds: {
          autoUpdate: true,
          statements: 0,
          branches: 0,
          functions: 0,
          lines: 0,
        },
      },
    },
  }),
);
```

- Keep this shape. `autoUpdate` rewrites the config file, and Vitest finds the
  thresholds only when they are written literally inside `defineConfig` (bare,
  or as an argument of `mergeConfig`). A helper function that builds the config
  makes every full-suite coverage run fail with "Configuration file is too
  complex".
- `mergeConfig` concatenates arrays, so a workspace's `coverage.include` adds to
  the shared glob. Setting `test.exclude` replaces Vitest's defaults, so spread
  `configDefaults.exclude` into it.
- Change a setting every workspace shares in `config.ts`, not in each config.

## Coverage measurement

The base config sets `coverage.include` to the whole `src` tree. Without it,
the v8 provider measures only the files a test imports, so an untested file
drops out of the denominator and coverage answers "how much of what we imported
is tested" instead of "how much of the workspace is tested".

## Thresholds

Coverage thresholds live in each workspace's `vitest.config.*` under
`test.coverage.thresholds`, with **`autoUpdate: true`**, so Vitest ratchets the
numbers up automatically as coverage improves — guarding against regressions
without manual bookkeeping. The numbers in each config are the source of truth —
this doc deliberately doesn't repeat them.

Write all four numbers. Vitest raises only the ones a config states, so a
`thresholds` block holding only `autoUpdate: true` never sets a floor.
Thresholds are checked and raised only when coverage runs, so the workspace's
`test` script passes `--coverage` (`"test": "vitest --run --coverage"`). A new
workspace starts each threshold at `0`; its first `pnpm test` raises them to the
measured coverage, which you commit.

### `autoUpdate` is not optional

A side effect of `autoUpdate: true` is that **`pnpm test` rewrites
`vitest.config.ts`** whenever coverage has improved. That is working as
intended: commit the updated numbers along with your tests. Do not "fix" the
dirty config by setting `autoUpdate: false` or deleting the key — that silently
converts the ratchet into a fixed floor that never rises, which is the exact
regression guard it exists to provide.

[`scripts/check-vitest-thresholds.mjs`](../scripts/check-vitest-thresholds.mjs)
enforces these rules. It fails a workspace's `vitest.config.*` when the config
has no `thresholds` block, when the block lacks a number for any of
`statements`, `branches`, `functions` or `lines`, when it lacks
`autoUpdate: true`, or when the workspace's `test` script doesn't pass
`--coverage`. For missing numbers its message gives the fix: restore any number
removed from an existing config (`git log -p --` that file); for a new
workspace, or a metric that never had a number, set it to `0`, make sure the
block has `autoUpdate: true`, run that workspace's `pnpm test` once, and commit
the raised numbers. Its regression tests are
[`scripts/check-vitest-thresholds.test.sh`](../scripts/check-vitest-thresholds.test.sh).
The checker runs as a `pre-commit` job, scoped to staged `vitest.config.*` and
`package.json` files. `pnpm lint` runs the checker and those regression tests,
and that is what the `lint` CI check executes. The pre-commit job is fast local
feedback; the `lint` job is the backstop that `--no-verify` cannot skip.

## Characterization suite (apps/api)

`apps/api/characterization/` is a behavior-pinning suite separate from the unit
tests. It pins the behavior of the code with the largest blast radius — auth
resolution and the HTTP wire layer — end to end, which unit tests don't. The
suite dispatches real `Request` objects into the real app with the auth,
codec, and CORS stack unmocked, so a change to the server layer can be proven
behavior-identical instead of argued to be. The `live` target issues real HTTP
over a socket; `hono` dispatches in-process.

The framework decision itself is recorded in
[ADR 0001](adr/0001-api-server-framework.md).

### Running it

```bash
pnpm docker:up
pnpm test:characterization
```

With the default `hono` target, the suite's global setup
(`characterization/global-setup.ts`) resets and seeds the database at
`TEST_DATABASE_URL` before any test runs. It reads that address from
`apps/api/.env`, the same file the tests connect with, unless
`TEST_DATABASE_URL` is exported in the shell, which wins over the file for both
the reset and the tests. Either way a run from the repo
root and `pnpm -C apps/api test:characterization` both start from a fresh seed
of the database they test. A `live` run leaves the database alone, because
resetting it would wipe tables under a server that is already connected. When
that server shares this database (`CHAR_TEST_SHARED_DB=1`, as CI's bundle leg
does), reset it before booting the server. `pnpm -C packages/db reset-test-db`
reads `packages/db/.env` and the server reads its own `.env`, so export one
`TEST_DATABASE_URL` for both steps; an exported variable wins over every
`.env` file. Run the live suite with `pnpm -C apps/api test:characterization`:
the repo-root `pnpm test:characterization` first runs every workspace's `test`
task, and `@acme/api`'s resets the database under the booted server.

```bash
export TEST_DATABASE_URL=<the shared test database URL>
pnpm -C packages/db reset-test-db
# then boot the server, and from this same shell:
CHAR_TEST_TARGET=live CHAR_TEST_SHARED_DB=1 CHAR_TEST_BASE_URL=<the server's URL> \
  pnpm -C apps/api test:characterization
```

CI runs it in the `test-suites` job (part of the `test-coverage` check),
sequentially after `pnpm test` — both
suites mutate the shared `f3_test` database and must never run concurrently.

### The transport seam

Every test is written against `type Invoke = (req: Request) => Promise<Response>`,
selected by `CHAR_TEST_TARGET`:

| Value            | Dispatch                                  | Used by                                    |
| ---------------- | ----------------------------------------- | ------------------------------------------ |
| `hono` (default) | the Hono app's `fetch`, in-process        | local runs and CI                          |
| `live`           | real `fetch` against `CHAR_TEST_BASE_URL` | CI's built-bundle leg and the Staging gate |

Cases needing DB fixtures or in-process module state are gated behind
`describe.runIf(target.inProcess)`, so the `live` target runs the black-box
subset without any test rewrites. Cases that only need fixtures the server can
see use `target.sharesDatabase` instead: CI's bundle leg sets
`CHAR_TEST_SHARED_DB=1` because the booted bundle and the test process share
`f3_test`, which lets it exercise `cascade-service`'s dynamic import. Staging
leaves it unset and skips those cases.

### The auth-provider live target

`auth/provider-live.char.test.ts` points at the token **producer**, the deployed
sign-in server whose exact issuer URL is in `CHAR_TEST_AUTH_ISSUER`, rather than at
apps/api. It checks the contract the API and `packages/sso-old` rely on today,
which auth2 serves; `apps/identity`'s own contract is tested in
`apps/identity/__tests__`.
It is configured separately from `CHAR_TEST_TARGET`, and the whole file is
skipped unless `CHAR_TEST_AUTH_ISSUER` is set, so default and CI runs skip it.
It can't check that an app works with `apps/identity`: that provider's access
tokens don't carry `token_use` or `email`, which this contract requires.

| Variable                                                      | Enables                                                                                                        |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `CHAR_TEST_AUTH_ISSUER`                                       | discovery, JWKS shape and location, token-endpoint errors, forged-token reject                                 |
| `CHAR_TEST_AUTH_CLIENT_ID` + `CHAR_TEST_AUTH_CLIENT_SECRET`   | a `client_credentials` token (neither auth2 nor `apps/identity` offers this grant), verified and claim-checked |
| `CHAR_TEST_AUTH_USER_TOKEN` + `CHAR_TEST_AUTH_USER_CLIENT_ID` | a user access token from a real sign-in, verified and claim-checked                                            |
| `CHAR_TEST_AUTH_PROVIDER_URL` (optional)                      | the relying parties' `AUTH_PROVIDER_URL` for the apps' call; defaults to the issuer's origin                   |

`CHAR_TEST_AUTH_ISSUER` is the issuer exactly as tokens state it in `iss`: the
origin for the hand-rolled server, `<origin>/api/auth` for the Better Auth
instance. A user token expires after an hour, so mint it just before the run.
The file's header comment lists what it can't cover headlessly (the
email-OTP sign-in itself, among others). Claim checks read the frozen lists in
`auth/access-token-contract.ts`, which the in-process fixture test also pins.

Like every `hono` run, it resets and seeds the local test database first, so
local Postgres must be running:

```bash
pnpm docker:up
CHAR_TEST_AUTH_ISSUER=https://auth2.example.com \
  pnpm -C apps/api test:characterization auth/provider-live
```

### Golden files are frozen

`characterization/__snapshots__/` holds one committed golden per case. **They are
frozen for Phases 0a–4 of #644.** A golden diff in #645–#650 means one of two
things: a migration bug, or a deliberate behavior change that must be called out
and signed off in that PR's description. Never regenerate goldens with `-u` to
make a red build green.

One narrow exception: `errors-validation-openapi.golden.json` and
`errors-validation-rpc.golden.json` embed Zod's own issue-message text (e.g.
`"Invalid input: expected number, received NaN"`), which is library wording,
not application behavior. A Zod version bump is the one sanctioned reason to
regenerate those two goldens outside of #645–#650, and the regeneration must
still be called out in that PR's description.

### It has no coverage thresholds, by design

The suite characterizes behavior; it does not chase a coverage number.
`apps/api`'s thresholds live in `vitest.config.ts`, which excludes this
directory. Do not add a `coverage` block to `vitest.characterization.config.ts`.

## Driving auth-bounded flows

Tests and QA flows that require sign-in use email codes against a local mail
backend (no real inbox). [Driving auth-bounded flows](../AGENTS.md#driving-auth-bounded-flows-in-local-dev)
in `AGENTS.md` links the recipe for signing in to an app and the one for testing
`apps/identity` itself.
