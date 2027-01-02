# F3 Nation API

The F3 Nation API server — an [oRPC](https://orpc.unnoq.com/) server exposing both a typed RPC surface and a REST/OpenAPI surface over the same [`packages/api`](../../packages/api) router.

**Live URL**: [api.f3nation.com](https://api.f3nation.com)

## What This Is

apps/api is a pure API service: every route handler returns a raw `Response`, there are no pages, no layouts, and no client-rendered UI. Two consumer surfaces are served from the same router:

- **RPC** (`/v1/*`) — typed procedure calls for first-party clients (the map app, F3 Me, internal tooling), matched by the `Client` header.
- **REST/OpenAPI** (`/v1/*`, spec at `/docs/openapi.json`) — plain HTTP for external/third-party clients and `curl`.

Interactive API docs (via [`@scalar/hono-api-reference`](https://github.com/scalar/scalar)) are served at [`/docs`](https://api.f3nation.com/docs); the root path (`/`) redirects there.

## Tech Stack

| Layer     | Choice                                     |
| --------- | ------------------------------------------ |
| Framework | Hono on @hono/node-server (esbuild bundle) |
| RPC/REST  | oRPC (`@orpc/server`, `@orpc/openapi`)     |
| API Docs  | Scalar (`@scalar/hono-api-reference`)      |
| Database  | Drizzle ORM (via `@acme/db`)               |
| Hosting   | GCP Cloud Run (via GitHub Actions)         |

## Authentication

Operational routes (`/health` and `/live`) and documentation are public. Authentication for `/v1/*` procedures is declared in the [shared router](../../packages/api/src/router) through its public and protected procedure definitions. Protected endpoints accept any of:

- A session cookie, for browser clients signed in through Map's Auth.js session ([`packages/auth`](../../packages/auth))
- A verified JWT bearer token, for first-party clients (F3 Me and Admin). Tokens are RS256 access tokens from a trusted issuer: one of the origins in the comma-separated `AUTH_TRUSTED_ISSUERS`. Unset, no JWT is accepted. Each is verified against `<issuer>/.well-known/jwks.json` for the issuer its `iss` claim names; a token from any other issuer is rejected without a key fetch, and a malformed `AUTH_TRUSTED_ISSUERS` entry fails startup. The token's `client_id` must also be one of the comma-separated `AUTH_TRUSTED_CLIENT_IDS`: a trusted issuer signs access tokens for every OAuth client registered with it, so a token issued to any other client (such as a third-party app the user signed in to) is rejected. Unset, no JWT is accepted.
- A Bearer API key plus a `Client` header identifying the calling app, for third-party/external clients:

```bash
curl -X GET "https://api.f3nation.com/v1/org" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Client: my-app"
```

API keys have their own role assignments, per org: **Editor**, **Admin**, or a role only API keys can hold (each has its own section below, which says how a key gets it). They do not inherit the roles of the user who owns them. The owner is recorded for accountability only. Generate and manage keys at `admin.f3nation.com/api-keys` if you're an admin on a region or the F3 Nation organization. See `/docs` for the full auth contract, error responses, and rate limits.

#### Calls on behalf of an F3 user

A first-party app that another platform signs people in to, such as the Slack bot, can make a call on behalf of one F3 user by adding an `acting-user-id` header with that user's id ([ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md)). The API then authorizes the call with that user's own roles, read for the request, and records them as the actor in audit history; the key's own roles add nothing. The call must pass all of these, or it is refused:

- The key holds the **act-for-users** role (`act_for_users`). The org it is granted on is the delegation's scope: the call reaches only resources at or under that org, and an endpoint acting on the user's own record needs it granted on F3 Nation.
- The endpoint accepts delegated calls. Most don't, and API-key management and nation-admin endpoints never do.
- The acting user exists and is active.

The header with any other credential (a signed-in session, a user access token, a key without the role) is refused with `ACTING_USER_NOT_ALLOWED`; an unknown or inactive user with `ACTING_USER_INVALID`; a malformed id with `BAD_REQUEST`.

Only an F3 Nation admin, signed in with their own account, can grant or remove the role, and never through the key-creation form:

```bash
# Grant: the key may act for users at or under org 1 (F3 Nation)
curl -X POST "https://api.f3nation.com/v1/api-key/KEY_ID/act-for-users" \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN" -H "Content-Type: application/json" \
  -d '{"orgId": 1}'

# Remove the grant on org 1. With no other grant left, the key's next call naming an acting user is refused
curl -X DELETE "https://api.f3nation.com/v1/api-key/KEY_ID/act-for-users/1" \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN"
```

No path that grants roles to people accepts this role.

#### Sending feedback

`POST /v1/feedback/submit` turns a message into a ticket for F3 tech support. A signed-in person sends it as themselves. An API key must also send a `contactEmail`, because a key isn't a person. The rules and error codes are in the [feedback spec](../../docs/specs/feedback-collection.md).

`FEEDBACK_DESTINATION` chooses where tickets go: `github`, or `local`, a stand-in that creates nothing and that the API refuses to start with in production. Unset, the endpoint answers `SERVICE_UNAVAILABLE`. With `github`, the API creates issues as a GitHub App, whose only permission needs to be writing issues, and every `FEEDBACK_GITHUB_*` value in [`.env.example`](.env.example) is required.

To add a destination, implement `FeedbackDestination` in [`packages/api/src/lib/feedback`](../../packages/api/src/lib/feedback/destination.ts) and choose it in [`feedback-config.ts`](../../packages/api/src/feedback-config.ts).

#### Strava connections

Storing and refreshing a member's Strava connection is a separate role, `strava_credentials`. It includes only the permission `strava.credentials`, so `admin` does not imply it. Only an F3 Nation admin, signed in with their own account, can grant or revoke it, and only on F3 Nation (org id 1). Nothing that grants roles to people accepts it. A signed-in session cannot call the endpoints, and neither can a request that names an acting user.

The API uses `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET` for token exchange and refresh. If either is unset, both credential endpoints refuse the request. The bot uses `STRAVA_CLIENT_ID` for its authorize URL and needs an API key with `strava_credentials` on F3 Nation.

```bash
# Grant: the key may store and refresh Strava connections
curl -X POST "https://api.f3nation.com/v1/api-key/KEY_ID/strava-credentials" \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN" -H "Content-Type: application/json" \
  -d '{"orgId": 1}'

# Remove it. The key's next Strava call is refused
curl -X DELETE "https://api.f3nation.com/v1/api-key/KEY_ID/strava-credentials/1" \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN"
```

`POST /v1/strava/connection` takes an F3 user id and a Strava authorization code. `GET /v1/strava/access-token/{userId}` returns a usable access token and refreshes the stored connection when it has expired. Neither response includes a refresh token. An athlete already linked to another F3 user is refused with `strava_ownership_conflict`.

#### Automatic achievement awards

Listing the automatic achievement rules and saving awards in bulk is a separate role, `achievement_awards`. It includes only the permission `achievements.award_bulk`, so `admin` does not imply it. Only an F3 Nation admin signed in with their own account can grant or revoke this role, only for an API key on F3 Nation. They can also create a key with it as its only role. A signed-in session cannot call the endpoints, and neither can a request that names an acting user.

The API trusts the key: it checks that each user is active, not that they earned the award. Give the role only to the award job's own key, and create that key with no other role: granting it to an existing key leaves the key's editor or admin access in place.

```bash
# Create a key that can do nothing else. The response's `secret` is shown only once
curl -X POST "https://api.f3nation.com/v1/api-key" \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "Award job", "roles": [{"orgId": 1, "roleName": "achievement_awards"}]}'

# Or grant it to an existing key
curl -X POST "https://api.f3nation.com/v1/api-key/KEY_ID/achievement-awards" \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN" -H "Content-Type: application/json" \
  -d '{"orgId": 1}'

# Remove it. The key's next call to list the rules or save awards is refused
curl -X DELETE "https://api.f3nation.com/v1/api-key/KEY_ID/achievement-awards/1" \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN"
```

`GET /v1/achievement/auto` returns the rules, and `POST /v1/achievement/id/{id}/award-bulk` saves awards for up to 500 users. The rules for both are in the [achievement awards spec](../../docs/specs/achievement-awards.md).

## Local Development

### Setup

```bash
# From the monorepo root
cd apps/api

# Copy and populate env file
cp .env.example .env
# Edit .env with actual values (get from team via Slack, or use local defaults for Docker dev)

# Install dependencies (from monorepo root)
cd ../..
pnpm install

# Run the dev server
pnpm dev --filter f3-api
# Or from apps/api:
cd apps/api
pnpm dev
```

Open [http://localhost:3001/docs](http://localhost:3001/docs) to browse the interactive API reference.

### Dev mock session

`pnpm dev` lets requests with no credential through endpoints that only need a signed-in user, as a mock "Dev User" (`dev@localhost`). It applies only when all three hold: `NODE_ENV=development`, `NEXT_PUBLIC_CHANNEL=local` (from `.env.example`), and `ALLOW_DEV_MOCK_SESSION=true` (the `dev` script's default; deployed services never set it). Each use logs `api.auth.dev_mock_session_issued`.

- The mock user has **no roles**, so editor, admin and nation-admin endpoints (e.g. `GET /v1/user`) still return 401. For those, send a credential, such as a seeded local API key: `-H "Authorization: Bearer local-slackbot-key" -H "Client: local"` (admin on F3 Nation; see `LOCAL_API_KEYS` in `packages/db/src/local-seed-lib/data.ts`).
- To exercise unauthenticated behavior locally, turn the mock off: `ALLOW_DEV_MOCK_SESSION=false pnpm dev`. Set it in the shell, not in `.env`: the `dev` script defaults it to `true` before `.env` is loaded, and `.env` never overrides a variable that is already set.
- Personal `/v1/me` endpoints (those built on `personalUserProcedure`) refuse the mock user, because they act on the signed-in person.

See [docs/LOCAL_DEV_DOCKER.md](../../docs/LOCAL_DEV_DOCKER.md) for the full local Docker setup (Postgres, GCS emulator, Mailpit).

## Testing

```bash
# Run all tests (coverage always collected)
pnpm test

# Run tests in watch mode (no coverage)
pnpm test:watch

# Run the characterization suite (frozen behavior goldens)
pnpm test:characterization
```

The characterization suite in `characterization/` pins the API's request/response behavior end-to-end (auth, rate limiting, error shapes) against frozen goldens, so a change to the server layer can't silently alter what clients see. See [docs/testing.md](../../docs/testing.md).

## Deployment

Deployed to GCP Cloud Run via tag-based deploys (tag `api@X.Y.Z` on `main` triggers `.github/workflows/deploy-api.yml`), same pattern as [`apps/me`](../me/README.md#deployment). Staging and production deploy the same Cloud Run service (`f3-api`) into separate GCP projects (`f3-api-app-staging`, `f3-api-app`).

The service's env vars, secrets, accounts and image repository, each project's APIs and IAM, and production's log-based alert counters are declared in the OpenTofu stacks in [`infra/staging/`](infra/staging/) and [`infra/production/`](infra/production/). Each release's deploy applies its environment's stack, so a setting changes the way code does: edit the stack in a PR, and the next `api@` release applies it. How the stacks work: [`infra/README.md`](../../infra/README.md#app-stacks-and-releases).

- **A plain env var:** edit `env` in the environment's `main.tf`.
- **A new secret:** takes two releases, because a revision that mounts a secret with no version can't start. The first declares it in `secrets`. After that release has deployed to an environment, add its value there:

  ```bash
  printf '%s' "$VALUE" | gcloud secrets versions add <SECRET> --project=<project> --data-file=-
  ```

  A later release mounts it in `env_secrets`.

- **Rotating a secret:** the `gcloud secrets versions add` command alone. Each instance reads the latest version when it starts, so new instances get the new value at once and running ones keep the old one until they're replaced; the next `api@` release replaces them all. Once it has, disable the previous version, so a leaked copy of it can't be read back: `gcloud secrets versions disable <VERSION> --secret=<SECRET> --project=<project>`.
- **Access for people:** the `gcp.managers.api@f3nation.com` group, whose members are managed in Google Workspace.

## Related Documentation

- [Main Monorepo README](../../README.md) — overview of the entire monorepo structure
- [API Package AGENTS.md](../../packages/api/AGENTS.md) — router/procedure implementation
- [ADR 0001](../../docs/adr/0001-api-server-framework.md) — apps/api → Hono migration rationale (epic [#644](https://github.com/F3-Nation/f3-nation/issues/644))

## License

AGPL-3.0-or-later — see the repository [LICENSE](../../LICENSE).
