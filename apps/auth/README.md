# F3 Auth -- OpenID Connect provider

The OpenID Connect provider every F3 app signs in through. A person enters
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
  `auth.provider_*` tables
- **Runtime**: Next.js (App Router, standalone output) on Cloud Run

---

## Quick start

```bash
# From the monorepo root, after `pnpm local:setup` (Postgres, Mailpit, .env files)
pnpm -F f3-auth dev        # http://localhost:3004
```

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

Clients are registered by nation admins on the OAuth Clients page; the
plugin's own client endpoints refuse every caller. A client that calls the
API must be linked to the `F3_API_AUDIENCE` resource
(`auth.provider_oauth_client_resource`), or its authorization requests get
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
the script never writes them.
