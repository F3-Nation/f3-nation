# F3 Auth -- OpenID Connect provider

The OpenID Connect provider F3 apps sign in through. A person enters
their email, types the 6-digit code they're sent, fills in onboarding the
first time, and returns to the app that sent them. What the provider does,
who may do what and how it's verified is in the
[SSO spec](../../docs/specs/sso.md); why it's built this way is in
[ADR 0009](../../docs/adr/0009-vanilla-oidc-provider.md).

- **Provider**: [Better Auth](https://www.better-auth.com/) with the
  `emailOTP`, `jwt` and `oauthProvider` plugins, configured in
  [`src/lib/provider-options.ts`](src/lib/provider-options.ts)
- **Issuer**: `<BETTER_AUTH_URL>/api/auth`; discovery at
  `<issuer>/.well-known/openid-configuration`
- **Database**: the shared `@acme/db` schema: `users` plus the
  tables in the `identity` schema
- **Runtime**: Next.js (App Router, standalone output) on Cloud Run

---

## Quick start

```bash
# From the monorepo root, after `pnpm local:setup` (Postgres, Mailpit, .env files)
pnpm -F f3-identity dev        # http://localhost:3008
```

Port 3004 belongs to the frozen auth2 release, which `pnpm local:setup` runs
in Docker because Admin, Me and the API still sign in through it.

Sign-in codes go to Mailpit at `http://localhost:8025`. To drive sign-in from
a script, follow the recipe in [`AGENTS.md`](AGENTS.md).

Checks:

```bash
pnpm -F f3-identity typecheck
pnpm -F f3-identity lint
pnpm -F f3-identity test       # needs the local Postgres (see Tests)
```

---

## Environment variables

Every variable is validated in [`src/env.ts`](src/env.ts);
[`.env.example`](.env.example) has the local values.

| Variable             | Purpose                                                                |
| -------------------- | ---------------------------------------------------------------------- |
| `BETTER_AUTH_URL`    | The provider's origin. The issuer is `<BETTER_AUTH_URL>/api/auth`.     |
| `BETTER_AUTH_SECRET` | Signs session cookies; 32+ characters. Changing it signs everyone out. |
| `F3_API_AUDIENCE`    | The API's resource identifier, the `aud` of access tokens for the API. |
| `DATABASE_*`         | Postgres connection (`HOST`, `PORT`, `USER`, `PASSWORD`, `NAME`).      |
| `EMAIL_SERVER`       | SMTP connection string for sign-in codes (Mailpit locally).            |
| `EMAIL_FROM`         | Sender address for sign-in codes.                                      |
| `F3_CHANNEL`         | Optional deployment channel for error reporting.                       |
| `TEST_DATABASE_URL`  | Tests only: the provider tests use `<its database>_auth_test`.         |

---

## Project structure

```
src/
  app/
    api/auth/[...all]/   Better Auth's handler: discovery, JWKS, oauth2/*, email-otp/*
    api/health/          Database and JWKS health check
    sign-in/             Email step, then code step
    onboarding/          First-time details (first and last name required)
    consent/             Shown for prompt=consent, and on a mobile app's first sign-in
    clients/             OAuth Clients page for nation admins
    page.tsx             "Signed in as" with Sign out, or a link to sign in
  lib/
    provider-options.ts  The Better Auth configuration
    auth.ts              The provider instance, built from the environment
    auth-client.ts       Browser client used by the pages
    onboarding.ts        Onboarding validation, prefill and save
    oauth-clients.ts     What the OAuth Clients page does, through the plugin's endpoints
    client-access.ts     Who may manage clients: nation admins only
    sign-in-email.ts     The sign-in code email
```

---

## Authorization flow

1. An app redirects to `<issuer>/oauth2/authorize` with PKCE, `state`,
   `nonce`, `scope` and, for API access, `resource=<F3_API_AUDIENCE>`.
2. Without a provider session, the provider sends the browser to `/sign-in`
   with a signed copy of the request. The page sends a code
   (`POST /api/auth/email-otp/send-verification-otp`) and signs in with it
   (`POST /api/auth/sign-in/email-otp`); the browser client attaches the
   signed request, so the provider answers with a redirect that resumes it.
3. A user whose `users.meta` has no `onboarding_completed` timestamp is sent
   to `/onboarding`. Saving it calls `POST /api/auth/oauth2/continue`, which
   finishes the request.
4. The app receives a code at its registered redirect URI and exchanges it at
   `<issuer>/oauth2/token`.

Apps sign out by redirecting to the discovery document's
`end_session_endpoint` with `id_token_hint`.

---

## OAuth clients

Nation admins register the apps that sign people in at `/clients`. The page
creates a client, shows a web app's secret once, rotates it, edits redirect
URIs and post-logout URIs, turns API access on or off, and disables or
deletes a client. Each action runs through the plugin's endpoints with the
admin's own session, so the plugin's `clientPrivileges` and
`resourcePrivileges` (`src/lib/client-access.ts`) decide it; everyone else
gets 401. Clients are stored under the `f3-nation` reference, so every nation
admin sees every client.

| Type        | For                      | Secret | Redirect URIs                                                      | Consent    | Refresh tokens |
| ----------- | ------------------------ | ------ | ------------------------------------------------------------------ | ---------- | -------------- |
| Web app     | An app with a server     | Yes    | https (`http://localhost` outside production)                      | Skipped    | Never          |
| Browser app | A single-page app        | No     | https (`http://localhost` outside production)                      | Skipped    | Never          |
| Mobile app  | An Android or iPhone app | No     | `com.example.app:/callback`, `http://127.0.0.1:<port>/…`, or https | First time | If chosen      |

"Can call the F3 API" links the client to the `F3_API_AUDIENCE` resource
(`identity.oauth_client_resource`); without it, a request for that resource
gets `invalid_target`.

---

## Tests

Vitest. [`__tests__/lib/provider.test.ts`](__tests__/lib/provider.test.ts)
and [`__tests__/lib/oauth-clients.test.ts`](__tests__/lib/oauth-clients.test.ts)
run the real configuration against Postgres: the global setup creates and
migrates `<TEST_DATABASE_URL's database>_auth_test` on every run, so it never
races the API package's suite on the shared test database. Page and helper
tests mock the provider.

---

## Deployment

Auth builds from the shared Next.js Dockerfile,
[`apps/Dockerfile.nextjs`](../Dockerfile.nextjs), with `APP=identity`, and runs
on Cloud Run as the `identity` service in the `f3nation-identity-staging` and
`f3nation-identity` projects.

```bash
# Copy the example to one env file per environment and fill in the values
cp apps/identity/.env.cloud-run.example apps/identity/.env.cloud-run.staging
cp apps/identity/.env.cloud-run.example apps/identity/.env.cloud-run.prod

# Push the provider's secret and env vars to the identity service
bash apps/identity/scripts/cloud-run-env.sh --env staging
bash apps/identity/scripts/cloud-run-env.sh --env prod
```

The script pushes only `better-auth-secret`. `BETTER_AUTH_SECRET` encrypts the
stored signing keys, so the script refuses to replace a stored value unless
`ROTATE_BETTER_AUTH_SECRET=1` is set, and it keeps earlier versions for a
rollback. It also stops without changing anything unless the service runs as
`cloudrun-identity`, the account every release deploys with.

A new environment goes in this order:

1. Set up the project with [GCP app setup](../../docs/GCP_APP_SETUP.md):
   service `identity`, on a placeholder image, and runtime account
   `cloudrun-identity`. Do these parts differently from the guide:
   - **Names:** set `APP_NAME=auth` and `CLOUDRUN_SERVICE=identity`. The guide
     builds the GitHub environment names from `APP_NAME`, and the deploy
     accounts must trust `auth-staging` and `auth-production`, the ones
     `deploy-identity.yml` runs in.
   - **Cloud SQL access:** run its `f3data` commands for the deploy account
     only. The runtime account gets access from `cloudsql_clients` in
     [`infra/bootstrap`](../../infra/bootstrap/main.tf), which limits it to its
     own environment's instance; the guide's command would let staging reach
     the production database. An owner applies that stack once the runtime
     accounts of both environments exist, because it grants both together, and
     before the first deploy is approved.
   - **GitHub environments:** don't add any. `auth-staging` and
     `auth-production` are already in
     [`infra/github`](../../infra/github/main.tf), and they deploy from
     `identity@*` tags, not the `auth@*` the guide's pattern would give. An
     owner applies that stack before the first release; until then GitHub
     refuses its tag.
   - **Map Custom Domains:** leave it until the deployed release passes its
     health checks, so the public address never points at the placeholder.
2. Enable Secret Manager
   (`gcloud services enable secretmanager.googleapis.com --project=<project>`),
   then create the secrets the service only references, each with a first
   version holding that environment's value: `database-host`, `database-user`,
   `database-password`, `database-name` and `email-server`. The script grants
   the runtime account access to them but never writes their values.
3. Count the signing keys in that environment's database:
   `select count(*) from identity.jwks`. If there are none, use a new
   `BETTER_AUTH_SECRET`, different in each environment. If there are any, stop
   until you have the secret that encrypted them: with another one the provider
   can't read its keys or sign tokens.
4. Run the script. The provider refuses to start without its values, and a
   deploy only swaps the image.
5. Deploy the release and check `/api/health` and
   `/api/auth/.well-known/openid-configuration` on the service's `run.app` URL.
6. Map the custom domain.

Releases: `deploy-identity.yml` runs on tags matching `identity@*` and deploys
Cloud Run service `identity` (image `identity`), served at
`staging.auth3.f3nation.com` and `auth3.f3nation.com`. It never deploys
`f3-auth`; see [auth2 is frozen](#auth2-is-frozen). The deploy attaches the
Cloud SQL instance on every deploy (`--set-cloudsql-instances`) and caps the
service at 4 instances of 4 database connections each, within the connection
budget in [ADR 0004](../../docs/adr/0004-retire-pgbouncer.md).

The service reads the referenced secrets as `:latest`, which Cloud Run
resolves only when an instance starts. auth2 keeps its own copies of the
database and email secrets in the `f3-authentication` projects, so change a
credential in both places, then roll a new `identity` revision:

```bash
gcloud run services update identity --project <f3nation-identity-staging|f3nation-identity> --region us-central1 --update-env-vars=SECRETS_ROTATED_AT=$(date +%s)
```

---

## auth2 is frozen

Cloud Run service `f3-auth`, in the `f3-authentication-staging` and
`f3-authentication` projects, serves `auth2.f3nation.com` and
`staging.auth2.f3nation.com` from release `auth@2.10.3`, its last deploy.
Apps whose `AUTH_PROVIDER_URL` points at an auth2 host sign in through it. No
workflow redeploys it: `identity@` releases deploy to the `identity` service. Its code,
including the `scripts/cloud-run-env.sh` that targets `f3-auth` and owns the
database and email secrets, lives only at that tag now.

An emergency fix to auth2:

1. Branch from the tag of the commit `f3-auth` runs now: `auth@2.10.3`, or
   the latest `auth2-fix@` tag once a fix has shipped. Check that tag's image
   against the revision serving production traffic on `f3-auth` first. Make
   the fix, and open a pull request for it. It is never merged into `main`,
   but it still needs a code owner's review and green CI before anything
   deploys.
2. A project owner of `f3-authentication-staging` and `f3-authentication`
   builds it with `docker build --platform=linux/amd64 -f
apps/Dockerfile.nextjs --build-arg APP=auth --build-arg
NEXT_PUBLIC_POSTHOG_KEY=<the project's public PostHog key> --build-arg
RELEASE_VERSION=<the fix version> …`, pushes the image to the project's
   Artifact Registry as `f3-auth:<the fix version>`, and deploys it with
   `gcloud run deploy f3-auth --image …`, to staging first, then production.
   Without the PostHog key the image reports no server errors. If env vars or
   secrets change, run `scripts/cloud-run-env.sh` from the fix branch, not
   from `main`.
3. An organization admin (the release-tags ruleset reserves tag creation)
   tags the deployed commit, for example `auth2-fix@2.10.4`, so the
   next fix branches from it.

Never re-deploy an `auth@` tag up to and including `auth@2.10.3` with **Run
workflow** using the tag's own workflow file, and never re-run an old Deploy
Auth run: those workflow files target `f3-auth`. The `auth-staging` and
`auth-production` environments refuse them because they accept only `main` and
`identity@*` tags. Keep `auth@*` out of both, or an old run could replace auth2
with an older release. Deploy Identity accepts only `identity@` tags, so it
can't put auth2 code on the `identity` service.

auth2 is deleted once every app has moved off it.
