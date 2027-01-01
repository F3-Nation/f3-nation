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
pnpm -F f3-auth dev        # http://localhost:3008
```

Port 3004 belongs to the frozen auth2 release, which `pnpm local:setup` runs
in Docker because Admin, Me and the API still sign in through it.

Sign-in codes go to Mailpit at `http://localhost:8025`. To drive sign-in from
a script, follow the recipe in [`AGENTS.md`](AGENTS.md).

Checks:

```bash
pnpm -F f3-auth typecheck
pnpm -F f3-auth lint
pnpm -F f3-auth test       # needs the local Postgres (see Tests)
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
    consent/             Shown only for prompt=consent
    page.tsx             "Signed in as" with Sign out, or a link to sign in
  lib/
    provider-options.ts  The Better Auth configuration
    auth.ts              The provider instance, built from the environment
    auth-client.ts       Browser client used by the pages
    onboarding.ts        Onboarding validation, prefill and save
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

Clients are registered as rows in `identity.oauth_client`, written with
SQL by someone with database access: the plugin's own client endpoints
refuse every caller, and there is no registration page. A client that calls the
API must be linked to the `F3_API_AUDIENCE` resource
(`identity.oauth_client_resource`), or its authorization requests get
`invalid_target`. A web client is registered without `offline_access` in its
scopes, which is what keeps it from getting refresh tokens.

---

## Tests

Vitest. [`__tests__/lib/provider.test.ts`](__tests__/lib/provider.test.ts)
runs the real configuration against Postgres: the global setup creates and
migrates `<TEST_DATABASE_URL's database>_auth_test` on every run, so it never
races the API package's suite on the shared test database. Page and helper
tests mock the provider.

---

## Deployment

Auth builds from the shared Next.js Dockerfile,
[`apps/Dockerfile.nextjs`](../Dockerfile.nextjs), with `APP=auth`, and runs
on Cloud Run as the `f3-auth3` service in the `f3-authentication-staging` and
`f3-authentication` projects.

```bash
# Copy the example to one env file per environment and fill in the values
cp apps/auth/.env.cloud-run.example apps/auth/.env.cloud-run.staging
cp apps/auth/.env.cloud-run.example apps/auth/.env.cloud-run.prod

# Push the provider's secret and env vars to the f3-auth3 service
bash apps/auth/scripts/cloud-run-env.sh --env staging
bash apps/auth/scripts/cloud-run-env.sh --env prod
```

The script pushes only `better-auth-secret`. The service reads the database
and email secrets that the `f3-auth` service in the same project owns, and
the script never writes them. The service must already exist (deploy it
once first). `BETTER_AUTH_SECRET` encrypts the stored signing keys, so the
script refuses to replace a stored value unless `ROTATE_BETTER_AUTH_SECRET=1`
is set, and it keeps earlier versions for a rollback.

If `better-auth-secret` exists but has no enabled version (an earlier run
stopped between creating it and adding its value, another run is in progress,
or its versions were disabled), the script stops and changes nothing. If a
disabled version holds the value the signing keys were encrypted with, enable
it. Otherwise, once no other run is going and `identity.jwks` is empty, run
the script again with `RECOVER_BETTER_AUTH_SECRET=1`.

The script also removes the variables only the old `f3-auth3` image read, so
the first release in an environment goes in this order:

1. **Before the release deploys, only add.** The provider refuses to start
   without `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` and `F3_API_AUDIENCE`, and
   the deploy only swaps the image. Create `better-auth-secret` as a new
   secret and let the service's runtime account read it
   (`roles/secretmanager.secretAccessor`). Never add a version to or rotate
   `auth-secret`: `f3-auth` reads it as `AUTH_SECRET`. Then add the values
   without removing anything, so the running image keeps working:

   ```bash
   gcloud run services update f3-auth3 --project <project> --region us-central1 \
     --update-env-vars BETTER_AUTH_URL=...,F3_API_AUDIENCE=...,EMAIL_FROM=...,F3_CHANNEL=... \
     --update-secrets BETTER_AUTH_SECRET=better-auth-secret:latest
   ```

2. **Deploy the release** and check `/api/health` and
   `/api/auth/.well-known/openid-configuration`.
3. **Once it is live, run the script** with an env file that holds the same
   `BETTER_AUTH_SECRET` (read it back with
   `gcloud secrets versions access latest --secret better-auth-secret --project <project>`),
   so the secret stays as it is and only the old variables go. Running it before the deploy would leave the old image
   unable to start.

Releases: `deploy-auth.yml` runs on tags matching `auth@*` and deploys Cloud
Run service `f3-auth3` (image `f3-auth3`), served at
`staging.auth3.f3nation.com` and `auth3.f3nation.com`. It never deploys
`f3-auth`; see [auth2 is frozen](#auth2-is-frozen). The deploy attaches the
Cloud SQL instance on every deploy (`--set-cloudsql-instances`) and caps the
service at 4 instances of 4 database connections each, within the connection
budget in [ADR 0004](../../docs/adr/0004-retire-pgbouncer.md).

`f3-auth3` reads the referenced secrets as `:latest`, which Cloud Run
resolves only when an instance starts. After `f3-auth`'s own script rotates
one, roll a new `f3-auth3` revision in the same project:

```bash
gcloud run services update f3-auth3 --project <f3-authentication-staging|f3-authentication> --region us-central1 --update-env-vars=SECRETS_ROTATED_AT=$(date +%s)
```

---

## auth2 is frozen

Cloud Run service `f3-auth` serves `auth2.f3nation.com` and
`staging.auth2.f3nation.com` from release `auth@2.10.3`, its last deploy.
Apps whose `AUTH_PROVIDER_URL` points at an auth2 host sign in through it. No
workflow redeploys it: `auth@` releases deploy to `f3-auth3`. Its code,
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
   tags the deployed commit, for example `auth2-fix@2.10.4`, never `auth@`,
   which would deploy to `f3-auth3`, so the next fix branches from it.

Never re-deploy an `auth@` tag up to and including `auth@2.10.3` with **Run
workflow** using the tag's own workflow file, and never re-run an old Deploy
Auth run: those workflow files still target `f3-auth`, so they would replace
auth2 with an older release. Deploy Auth itself refuses those tags, so
dispatching it from `main` can't put auth2 code on `f3-auth3` either.

auth2 is deleted once every app has moved off it.
