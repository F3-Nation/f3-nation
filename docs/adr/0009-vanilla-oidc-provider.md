# ADR 0009: One vanilla OpenID Connect provider at auth.f3nation.com

- **Date:** 2026-12-23
- **Author(s):** @taterhead247, @marquezluis

## Amendments

| #   | Date       | Amended by             | What changed                                                                                                                          |
| --- | ---------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 2026-12-31 | Correction to this ADR | The provider's code is in `apps/identity`, so its OpenTofu stacks go in `apps/identity/infra/`. When they are adopted doesn't change. |

## Context

F3 web apps sign people in through three different systems today:

- **auth2**, a hand-written OAuth2/OIDC server in `apps/auth` (`lib/oauth.ts`,
  `/api/oauth/*`, NextAuth for its own session). Admin and Me use it. It is
  deployed from `auth@` releases to the `f3-auth` Cloud Run service at
  `auth2.f3nation.com` and `staging.auth2.f3nation.com`.
- **The legacy server** at `auth.f3nation.com`, a separate Firebase app. Pax
  Vault and the-codex use it.
- **The Map's own sign-in**, through NextAuth in `packages/auth`.

`apps/auth` also holds a second server: Better Auth behind the
`AUTH_USE_BETTER_AUTH` flag, mounted at `/api/auth2/*` and deployed only by
hand-made `auth3@` tags to `f3-auth3` (`auth3.f3nation.com`,
`staging.auth3.f3nation.com`). No app signs in through it. Its configuration
is about 920 lines and far from vanilla: a shadow `better_auth_user` table
kept in sync with `users` by a trigger, adapters that keep the old
`/api/oauth/*` URLs, a custom `token_use` claim, its own OTP send and guess
budgets, registration, onboarding, phone and region pages, and an admin UI for
OAuth clients.

The client side is no more standard. `packages/sso` and `packages/sso-next`
skip discovery and hard-code `/api/oauth/*` paths, never validate the
id_token, send no nonce, use unsigned JSON `state`, store raw tokens in
cookies, use a numeric `sub` and fall back to `client_id` for the audience
check. Neither package is published, so Pax Vault uses `f3-nation-auth-sdk`, a
stale npm package an individual maintains. `apps/api` verifies tokens with a
custom check: the `token_use` claim, a client-id allowlist
(`AUTH_TRUSTED_CLIENT_IDS`) and no audience check.

Each system has its own code, bugs and custom behavior, and every custom piece
is something F3's volunteers have to keep secure. The earlier plan to finish
the Better Auth migration kept most of that customization.

## Decision

**F3 runs one standard OpenID Connect provider at `auth.f3nation.com`, built
on Better Auth with its defaults, and every F3 app signs in through it with
one client library, `@f3nation/sso` (plus `@f3nation/sso-next` for Next.js).**
Sign-in is by emailed code only.

### 1. Vanilla Better Auth, with deviations tracked in the auth spec

The provider runs Better Auth with three plugins: `emailOTP`, `jwt` and
`oauthProvider` from `@better-auth/oauth-provider`. Everything uses Better
Auth's defaults. Each setting that deviates from them is recorded, with its
reason, in the auth provider's feature spec in `docs/specs/` as it is built.

There are no custom claims, adapter routes or extra endpoints. Sign-in uses an
emailed 6-digit code only, with no magic link.

### 2. `users` is Better Auth's user table

`user.modelName = "users"`, with these field mappings:

| Better Auth field | `users` column                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`            | `f3_name`                                                                                                                                                                                                                                                                                                                                                                                                              |
| `image`           | `avatar_url`                                                                                                                                                                                                                                                                                                                                                                                                           |
| `emailVerified`   | `is_email_verified` (new boolean column, not backfilled: it is set when someone first signs in with an emailed code. It replaces the `email_verified` timestamp: every read and write of `email_verified`, including the API's `emailVerified` response field and clearing it on an email change, moves to it, and the timestamp column is dropped once auth2, NextAuth and the Python `User` model no longer read it) |
| `createdAt`       | `created`                                                                                                                                                                                                                                                                                                                                                                                                              |
| `updatedAt`       | `updated`                                                                                                                                                                                                                                                                                                                                                                                                              |

`advanced.database.generateId = "serial"` applies to every Better Auth table.
The OIDC `sub` is therefore `users.id`, and there is no shadow table, no sync
trigger and no registration hand-off.

Mapping Better Auth directly onto `users` keeps F3 user ids as the OIDC `sub`
and avoids a second identity store.

### 3. Onboarding stays in the provider, through the plugin's `signup` option

On every authorization request, `signup.shouldRedirect` is true for a user
whose `users.meta` has no `onboarding_completed` timestamp. That covers new
emails and existing users who never finished, whatever their other columns
hold, and clearing the timestamp sends someone through onboarding again.

The plugin then sends the user to `/onboarding`. The page requires first name
and last name; every other field, including F3 name and home region, is
optional, so someone new can sign up before their first workout. It saves the
fields to `users` with `meta.onboarding_completed` set to the current time,
then calls `oauth2.continue({ created: true })`, and the plugin finishes the
original request. For example, someone who starts at the Map signs in, onboards and
lands back on the Map page they started from.

### 4. Standard endpoints, found through discovery

Better Auth is mounted at its default `/api/auth`, and its issuer is its
default `<origin>/api/auth`, for example `https://auth.f3nation.com/api/auth`.
Discovery is at `<issuer>/.well-known/openid-configuration` and is served by
Better Auth itself. Clients read every endpoint from discovery, including
`jwks_uri` and `end_session_endpoint`. Nothing hard-codes a path, and there
are no root `/.well-known` routes.

### 5. One API audience, linked per client

Every app that signs someone in receives an access token for that person. If
the API accepted any token the provider signed, a token handed to one app,
such as a third-party app or one whose server was compromised, could be sent
to the API to read and change data as that person. The audience (`aud`) claim
says which service a token is for, so the API can refuse tokens that were not
issued for it. Linking each client to the API resource then decides which apps
may get such tokens at all; every other app can still sign people in, but
cannot call the API as them.

The provider registers one resource, `F3_API_AUDIENCE`:

| Environment | `F3_API_AUDIENCE`                  |
| ----------- | ---------------------------------- |
| Production  | `https://api.f3nation.com`         |
| Staging     | `https://staging.api.f3nation.com` |
| Local       | `http://localhost:3001`            |

An app may request it only if its client registration is linked to that
resource; Better Auth refuses unlinked clients with `invalid_target`. Links are
managed on the OAuth Clients page (decision 6).

An app that calls the API sends `resource=<F3_API_AUDIENCE>` and gets a JWT
access token with that `aud`. The API accepts a token when its issuer,
signature, expiry and `aud` are valid, then loads the user's roles from the
database as it does today. This replaces the API's `AUTH_TRUSTED_CLIENT_IDS`
list and the custom `token_use` claim.

### 6. Clients are managed on an OAuth Clients page served by the provider

- The page is served by the provider and linked from Admin's navigation.
  Better Auth's client endpoints require a signed-in provider session, so a
  page on the provider uses that session directly, with no cross-site
  cookies, CORS or API in between.
- Only nation admins may use it, enforced by the plugin's `clientPrivileges`
  hook with roles read from the database.
- It creates clients (name, redirect URIs, post-logout URIs, public or
  confidential, API access, refresh tokens), shows a secret once, rotates
  secrets, edits redirect URIs and disables clients.
- Every client is first-party, with `skip_consent`, `enable_end_session` and
  PKCE required (the plugin's default).
- Web apps request `openid profile email`. Native apps also request
  `offline_access`.
- Native apps are public clients: they hold no secret and authenticate with
  PKCE alone. Only a server-side web app may be confidential.
- Dynamic client registration stays off (the default).
- A minimal consent page still exists, so `prompt=consent` works as OIDC
  requires.

### 7. One sign-in for every app, and sign-out reaches every app

- A person enters a code once. While their provider session lasts, every other
  app signs them in with no prompt. The session is Better Auth's default: it
  expires 7 days after it was last used, and any use renews it to 7 days from
  then, at most once a day. Only a request that reaches the provider, such as
  a sign-in or a silent renewal, counts as a use; a page load that doesn't
  renew a token does not extend the session.
- Web apps don't use refresh tokens. Better Auth issues them only for
  `offline_access`, and OIDC defines them to survive sign-out, so another app
  holding one would stay signed in after the user signed out. Refresh tokens
  also sign people out when two tabs or requests refresh at once.
- Instead, each app's access token lasts 1 hour. `@f3nation/sso-next` renews it
  silently with a `prompt=none` redirect on a page load when it has expired
  or expires within 10 minutes; the user sees nothing. An API call made with an expired token gets
  a 401, and the app reloads the page, which renews it.
- Signing out of any app ends the provider session through RP-initiated
  logout (`end_session_endpoint` with `id_token_hint`). Every other web app's
  access token still expires within an hour, and the app clears its own
  session at its next renewal attempt, which fails; an app left idle keeps its
  local session until then.
- When a silent renewal answers `login_required` or `interaction_required`,
  the app clears its own session and starts an interactive sign-in.
- Back-channel logout is not used: it needs a server-side session store in
  every app.

### 8. `@f3nation/sso` and `@f3nation/sso-next` are rewritten in place

- The current packages move to `packages/sso-old` and `packages/sso-next-old`
  while Admin and Me still use them, and are deleted once those apps move.
- The new `@f3nation/sso` holds everything that works without a framework:
  the OIDC client on `openid-client` and `jose`, the access-token verifier and
  session encryption.
- The new `@f3nation/sso-next` adds the Next.js route handlers, cookies and
  proxy, so non-Next apps never install `next`.
- Both are published to npm with provenance, so Pax Vault and the-codex
  install them instead of copying code.

### 9. Final address `auth.f3nation.com`

The provider's address is `auth.f3nation.com`, and `staging.auth.f3nation.com`
on staging.

### 10. No legacy carried over

No refresh tokens, sessions, client secrets or client ids move from auth2 or
the legacy server, and every app gets a new client. People sign in again once
in each app when it moves over. The hand-written server, NextAuth (in
`apps/auth` and `packages/auth`), the `AUTH_USE_BETTER_AUTH` flag and their
tables are deleted.

### 11. OpenTofu last

Once auth2 and the legacy server are gone, `apps/auth/infra/{staging,production}`
adopts the provider's Cloud Run service the same way `apps/me/infra` does, and the hand-run
`cloud-run-env*.sh` scripts are deleted. (see [Amendment 1](#amendments))

## Alternatives considered

- **Finish the earlier migration plan.** Keep the shadow `better_auth_user` table and sync
  trigger, the `/api/oauth/*` adapter routes, the `token_use` claim and the
  custom OTP budgets, and move apps onto auth3 one at a time with
  `AUTH_TRUSTED_ISSUERS`. Rejected: it keeps most of the custom code this
  change exists to remove, and every adapter has to track Better Auth's
  internals on each upgrade.
- **Keep auth2 and fix it.** Rejected: a hand-written OAuth server is the
  riskiest code F3 owns, and the legacy server and the Map's NextAuth would
  still be separate.
- **Keep a shadow user table.** Rejected: mapping Better Auth's `user` model
  onto `users` with serial ids works (decision 2), and makes `sub` the F3 user
  id with no trigger to drift.
- **Refresh tokens for web apps.** Rejected: OIDC refresh tokens outlive
  sign-out, and concurrent refreshes sign people out. Silent
  `prompt=none` renewal gives the same experience and honours sign-out at
  the app's next renewal attempt.
- **Back-channel logout.** Rejected: every app would need a server-side
  session store to act on it.
- **A client allowlist in the API (`AUTH_TRUSTED_CLIENT_IDS`).** Rejected in
  favour of a standard `aud` check on one registered resource, with the list
  of allowed clients kept on the provider's client links.
- **The OAuth Clients screen in Admin, calling the provider through the API.**
  Rejected: the provider's client endpoints need a provider session, which a
  page on the provider already has, with no cross-site cookies or CORS.
- **EdDSA signing (the `jwt` plugin's default).** Rejected: OIDC requires
  RS256 support, and not every client library supports EdDSA.
- **A separate `packages/sso` v2 alongside v1.** Rejected: renaming the old
  code to `sso-old` keeps one name for the new library and makes the old one
  easy to delete.

## Consequences

- One sign-in for every F3 web app, by emailed code, and one client library
  that Pax Vault, the-codex, Digital Weinke and future apps install from npm.
- `sub` is `users.id` as a string, so apps and the API use the F3 user id
  directly.
- Every person signs in again once in each app as it moves. People who never
  finished onboarding, including Map users who never went through auth2, see
  `/onboarding` once on their next sign-in.
- Every app gets a new client id and secret; nothing is copied from auth2 or
  the legacy server. Third-party apps need a new client and must switch to
  discovery.
- Sign-out doesn't reach other web apps instantly: their access tokens expire
  within an hour, and each clears its own session at its next renewal. Native apps
  that hold `offline_access` refresh tokens stay signed in after a web
  sign-out, as OIDC defines.
- Customization now has to justify itself against this ADR: any setting beyond
  Better Auth's defaults needs its reason recorded in the auth spec.
- `identity@` releases deploy the new provider to its own Cloud Run service,
  `identity`, in its own `f3nation-identity` projects, and
  auth2 stays on `f3-auth` with no new releases until Admin and Me move. A
  security fix to it in that window goes out by hand from its last release tag.
- Moving `auth.f3nation.com` from the legacy Firebase app takes a short planned
  outage, and rolling back means pointing DNS back at it until it is retired.
- The provider's signing keys are encrypted with `BETTER_AUTH_SECRET`, so that
  secret is set once per environment and never regenerated.
