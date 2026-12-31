# Single sign-on (SSO)

> Human designer: Tackle (taterhead247)

## 1. Summary

Every F3 app signs people in through one standard OpenID Connect (OIDC)
provider, `apps/identity`, built on Better Auth with its defaults. A person proves
their email with a 6-digit code, fills in their first and last name the first
time, and returns to the app that sent them. This spec is the contract the
provider follows; why it is built this way is recorded in
[ADR 0009](../adr/0009-vanilla-oidc-provider.md). The settings that differ
from Better Auth's defaults, and why, are listed under
[Deviations](#9-deviations-from-better-auths-defaults).

## 2. Context & links

- App affected: auth (the provider).
- Key code:
  - Configuration: [`apps/identity/src/lib/provider-options.ts`](../../apps/identity/src/lib/provider-options.ts)
    (Better Auth with `emailOTP`, `jwt` and `oauthProvider` from
    `@better-auth/oauth-provider`).
  - Pages: `/sign-in`, `/onboarding`, `/consent` and `/clients` under
    [`apps/identity/src/app`](../../apps/identity/src/app);
    onboarding rules in
    [`apps/identity/src/lib/onboarding.ts`](../../apps/identity/src/lib/onboarding.ts);
    client management in
    [`apps/identity/src/lib/oauth-clients.ts`](../../apps/identity/src/lib/oauth-clients.ts)
    and
    [`apps/identity/src/lib/client-access.ts`](../../apps/identity/src/lib/client-access.ts).
  - Tables: `users` and the tables in the `identity` schema in
    [`packages/db/drizzle/schema.ts`](../../packages/db/drizzle/schema.ts),
    mapped to Better Auth's model names by `betterAuthSchema` in
    [`packages/db/src/index.ts`](../../packages/db/src/index.ts).
  - Tests: [`apps/identity/__tests__/lib/provider.test.ts`](../../apps/identity/__tests__/lib/provider.test.ts).

### Provider

**Issuer.** Better Auth's default, `<origin>/api/auth`, where the origin is
`BETTER_AUTH_URL`:

| Environment | Issuer                                        |
| ----------- | --------------------------------------------- |
| Local       | `http://localhost:3008/api/auth`              |
| Staging     | `https://staging.auth3.f3nation.com/api/auth` |
| Production  | `https://auth3.f3nation.com/api/auth`         |

**Discovery.** `<issuer>/.well-known/openid-configuration`, served by Better
Auth. It lists `authorization_endpoint`, `token_endpoint`,
`userinfo_endpoint`, `jwks_uri` and `end_session_endpoint`, all under the
issuer.

**Scopes.** `openid`, `profile`, `email`, `offline_access`.

**id_token claims**, as Better Auth issues them:

| Claim   | Value                                                       |
| ------- | ----------------------------------------------------------- |
| `iss`   | the issuer                                                  |
| `sub`   | `users.id` as a string                                      |
| `aud`   | the client's `client_id`                                    |
| `exp`   | issue time + 10 hours                                       |
| `iat`   | issue time                                                  |
| `nonce` | the `nonce` the client sent                                 |
| `sid`   | the provider session id (clients have `enable_end_session`) |

Better Auth also adds its standard `auth_time`, `acr` and `at_hash`.

**userinfo claims:** `sub`, `name` (the F3 name, `users.f3_name`), `picture`
(`users.avatar_url`), `email`, `email_verified`. A claim whose column is
empty is left out.

**Access token claims** when the client sends `resource=<F3_API_AUDIENCE>`:
`iss`, `sub`, `aud` (= `F3_API_AUDIENCE`), `scope`, `exp`, `iat`, `azp` and
`client_id` (both the client's id), `sid`, plus Better Auth's `jti`. The token
is a JWT signed with RS256 by a key published at `jwks_uri`.

| Environment | `F3_API_AUDIENCE`                  |
| ----------- | ---------------------------------- |
| Production  | `https://api.f3nation.com`         |
| Staging     | `https://staging.api.f3nation.com` |
| Local       | `http://localhost:3001`            |

**Lifetimes** (Better Auth's defaults):

| Item               | Lifetime                                          |
| ------------------ | ------------------------------------------------- |
| Access token       | 1 hour                                            |
| id_token           | 10 hours                                          |
| Authorization code | 10 minutes                                        |
| Provider session   | 7 days after last use, renewed at most once a day |
| Email sign-in code | 5 minutes, 3 guesses                              |

**Users.** `users` is Better Auth's user table, with serial ids. A user whose
`users.status` is not `active` is refused a provider session with 403, and a
session they already hold ends at their next authorization request.

**Onboarding.** During authorization, a user whose `users.meta` has no
`onboarding_completed` timestamp is sent to `/onboarding`. The page requires
first name and last name; every other field (F3 name, home region, phone,
emergency contact, emergency phone, emergency notes) is optional. The fields
are prefilled from the user's row, validated with the matching fields of the
API's `CrupdateUserSchema`, and the home region list holds active regions
whose ancestors are all active. Saving writes those fields to `users`, sets
`meta.onboarding_completed` to the current time, keeps the rest of `meta`, and
finishes the original authorization request. A home region left empty keeps
the one already on the row.

### Client rules

- Clients are managed on the provider's OAuth Clients page (`/clients`), by
  nation admins only. Dynamic client registration is off.
- Every client belongs to the F3 Nation (`reference_id` `f3-nation`), not to
  the admin who created it, so every nation admin sees and manages every
  client.
- A client may request `F3_API_AUDIENCE` only if its registration is linked to
  that resource ("Can call the F3 API" on the page).
- Every client has `enable_end_session` and PKCE (S256) required. Web and
  browser apps also have `skip_consent`; a mobile app shows the consent page,
  because any app on a phone can claim its private-use redirect scheme.
- A client is one of three types: a web app (confidential,
  `client_secret_basic`), a browser app (public, `application_type` `web`) or
  a mobile app (public, `application_type` `native`).
- Only a mobile app may have `offline_access` and the `refresh_token` grant
  ("Stays signed in on its own"), so web and browser apps never get a refresh
  token.
- Only the `authorization_code` and `refresh_token` grants exist: every token
  is issued for a person.
- Redirect URIs and post-logout redirect URIs match exactly, as registered.
  Web and browser apps use https; `http://localhost` is accepted only outside
  production. A mobile app uses a reverse-domain private-use scheme
  (`com.example.app:/callback`), an `http` loopback address (`127.0.0.1`,
  `[::1]` or `localhost`) or https. Wildcards and fragments are refused.

## 3. User stories

- As an F3 member, I want to enter one emailed code and be signed in, so that
  I don't need a password.
- As a new F3 member, I want to give only my first and last name when I first
  sign in, wherever I started, and land back where I was.
- As an app developer, I want a provider that follows OIDC, so that my app
  signs in the same way as every other F3 app.
- As an API maintainer, I want access tokens to name the API as their
  audience, so that a token issued to one app for itself can't be replayed
  against the API.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN the provider WHEN a client fetches
  `<issuer>/.well-known/openid-configuration` THEN it gets the discovery
  document with `issuer` equal to `<origin>/api/auth`, and every endpoint in it
  is under the issuer.
- **AC-2** — GIVEN the provider WHEN a client fetches `jwks_uri` THEN it gets
  at least one RS256 public key, and every token the provider signs verifies
  against a key there.
- **AC-3** — GIVEN an active user with an onboarding timestamp WHEN they sign
  in with a correct emailed code through a registered client THEN the client
  receives an id_token whose `sub` is that user's `users.id` as a string and
  whose `nonce` matches the request.
- **AC-4** — GIVEN a signed-in user WHEN the client calls userinfo with the
  access token THEN it gets `sub`, `name` equal to `users.f3_name`, `email` and
  `email_verified`, and `picture` when `users.avatar_url` is set.
- **AC-5** — GIVEN an email with no `users` row WHEN that person signs in with
  a correct code THEN a new `users` row is created with `is_email_verified`
  true and `status` active, and the person is sent to `/onboarding` before
  the client receives a code.
- **AC-6** — GIVEN a user with no `onboarding_completed` timestamp WHEN they
  save `/onboarding` with a first and last name THEN those values are stored
  on `users`, `meta.onboarding_completed` is set, and the browser returns to
  the client's `redirect_uri` with an authorization code.
- **AC-7** — GIVEN `/onboarding` WHEN first name or last name is missing THEN
  the page refuses to save and the user stays on it.
- **AC-8** — GIVEN a user with an `onboarding_completed` timestamp WHEN they
  authorize THEN they return to the client with a code, even with no F3 name
  or home region; GIVEN a user without one THEN they are sent to
  `/onboarding`, even with both filled in.
- **AC-9** — GIVEN a user whose `users.status` is not `active` WHEN they enter
  a correct code THEN sign-in is refused with 403 and no session cookie is
  set; WHEN they already hold a provider session and an app sends them to
  authorize THEN that session ends and they are asked to sign in; WHEN a
  client exchanges a code issued to them or a refresh token they hold THEN
  the provider answers `invalid_grant`, and the refresh token works again
  once the user is active.
- **AC-10** — GIVEN an emailed code WHEN it is used more than 5 minutes after
  it was sent, or after 3 wrong guesses THEN it is refused.
- **AC-11** — GIVEN one email address WHEN a sixth code is requested for it
  within 60 minutes of the first of the last five, from any IP address THEN
  the request is refused with 429 and no code is sent.
- **AC-12** — GIVEN a client linked to the API resource WHEN it sends
  `resource=<F3_API_AUDIENCE>` THEN its access token is a JWT with `aud` equal
  to `F3_API_AUDIENCE`, `azp` and `client_id` equal to its id, and an `exp` 1
  hour after `iat`.
- **AC-13** — GIVEN a client WHEN it sends a `resource` it isn't linked to, or
  one the provider doesn't know THEN the provider answers `invalid_target`.
- **AC-14** — GIVEN a web client WHEN it requests `offline_access` THEN the
  provider answers `invalid_scope` and issues no code; GIVEN a native client
  THEN it gets a refresh token only when it requests `offline_access`; GIVEN
  any client WHEN an authorization request has no `scope`, or one without
  `openid` THEN the provider answers `invalid_scope` with the request's
  `state` and issues no code.
- **AC-15** — GIVEN a registered client WHEN an authorization request has no
  PKCE `code_challenge` THEN it is refused.
- **AC-16** — GIVEN a registered client WHEN an authorization request's
  `redirect_uri` differs from every registered URI by any character THEN it is
  refused and no code is sent anywhere.
- **AC-17** — GIVEN the provider WHEN anyone calls the dynamic client
  registration endpoint, or a signed-in user calls a client-management
  endpoint THEN it is refused.
- **AC-18** — GIVEN a client WHEN it sends `prompt=consent` THEN the consent
  page is shown with the client's name and the requested scopes.
- **AC-19** — GIVEN a `prompt=none` request WHEN there is a live provider
  session for an onboarded user THEN the client receives a code with no
  prompt; GIVEN no provider session THEN it receives `login_required`; GIVEN a
  session whose user has no onboarding timestamp THEN it receives
  `interaction_required`.
- **AC-20** — GIVEN a signed-in user WHEN a client redirects to
  `end_session_endpoint` with `id_token_hint` and a registered
  `post_logout_redirect_uri` THEN the provider session ends and the browser
  returns to that URI; GIVEN an unregistered URI THEN the browser is not sent
  there.
- **AC-21** — GIVEN a signed-in user WHEN they call `/api/auth/update-user`,
  `/api/auth/token`, `/api/auth/email-otp/request-password-reset`,
  `/api/auth/forget-password/email-otp` or
  `/api/auth/email-otp/request-email-change` THEN the provider answers 404, and `/api/auth/get-session` carries no
  `set-auth-jwt` header.
- **AC-22** — GIVEN any client WHEN it asks for the `client_credentials`
  grant THEN the provider answers `unsupported_grant_type`, and discovery
  doesn't list that grant.
- **AC-31** — GIVEN a nation admin WHEN they create a client on `/clients`
  THEN it is stored with `reference_id` `f3-nation`, a web app's secret is
  shown once and stored hashed, and another nation admin can list, edit,
  rotate, disable and delete it.
- **AC-32** — GIVEN a region admin, a nation editor, a plain member or a
  signed-out visitor WHEN they open `/clients` or call any client endpoint
  THEN the page says they're not allowed (or asks them to sign in) and every
  endpoint answers 401, changing nothing.
- **AC-33** — GIVEN a client not linked to `F3_API_AUDIENCE` WHEN it asks for
  that resource THEN it gets `invalid_target`; GIVEN a nation admin turns on
  "Can call the F3 API" THEN the same request gets a code.
- **AC-34** — GIVEN a mobile app WHEN it is created with
  `com.digitalweinke.f3nationapp:/oauth2redirect` THEN it is accepted, with
  consent shown, and gets `offline_access` and `refresh_token` only when "Stays
  signed in on its own" is chosen.
- **AC-35** — GIVEN a web or browser app WHEN its redirect or post-logout URI
  is plain http (other than local `localhost`), a private-use scheme, or holds
  a wildcard or fragment THEN creating it is refused and nothing is saved;
  GIVEN a browser app WHEN "Stays signed in on its own" is asked for THEN it
  is refused.

## 5. Roles & authorization (RBAC)

| Action                                    | Allowed                                      | Explicitly denied                                                                 |
| ----------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------- |
| Sign in with an emailed code              | Anyone with an inbox whose user is active    | Users whose `users.status` is not `active`                                        |
| Complete `/onboarding`                    | The signed-in user, for themselves           | Everyone else                                                                     |
| Create, edit or delete OAuth clients      | Nation admins, on `/clients`                 | Region and other org admins; editors; every other user; anonymous callers         |
| Register a client dynamically             | Nobody                                       | Everyone                                                                          |
| Get an access token for `F3_API_AUDIENCE` | Clients linked to the resource               | Clients not linked (`invalid_target`)                                             |
| Get a refresh token                       | Native clients that request `offline_access` | Web and browser clients (`invalid_scope`)                                         |
| Get a token, by any grant                 | Clients acting for an active user            | Inactive users (`invalid_grant`); `client_credentials` (`unsupported_grant_type`) |
| Change a user's name or picture           | Nobody through the provider                  | Every signed-in user (`/update-user` is 404)                                      |

## 6. Out of scope / non-goals

- Back-channel and front-channel logout.
- Refresh tokens for web apps.
- Machine-to-machine tokens (`client_credentials`).
- Magic links, passwords and social sign-in.
- Custom token claims, including roles or permissions in tokens.
- Third-party consent screens beyond the minimal `prompt=consent` page.
- Carrying over sessions, tokens, client ids or secrets from earlier auth
  servers.
- Who may see a user's emergency details (decided in Me).

## 7. Critical-path test cases

- **Discovery and keys** (AC-1, AC-2): discovery issuer and endpoints; RS256
  key in the JWKS verifies a freshly issued token.
- **Sign-in** (AC-3, AC-4, AC-10, AC-11): code sign-in end to end, id_token
  `sub` and `nonce`, userinfo claims, over-guessed codes, the per-address send
  limit.
- **Onboarding** (AC-5 to AC-8): new email creates a `users` row and is sent
  to `/onboarding`; saving returns to the client; required fields enforced;
  the timestamp alone decides who is sent there.
- **Inactive user** (AC-9): refused with 403 and no cookie; an existing
  session ends; a native refresh token and an earlier code are refused, and
  the refresh token works again on reactivation.
- **API audience** (AC-12, AC-13): linked client gets `aud`; unknown or
  unlinked resource gets `invalid_target`.
- **Client rules** (AC-14 to AC-17, AC-22): no refresh token for web clients,
  PKCE required, exact redirect match, registration refused, no
  `client_credentials`.
- **OAuth Clients page** (AC-31 to AC-35), in
  [`oauth-clients.test.ts`](../../apps/identity/__tests__/lib/oauth-clients.test.ts):
  a nation admin creates, rotates, edits, disables and deletes, and sees
  another admin's clients; a region admin, nation editor, plain member and
  signed-out caller are refused every action and endpoint; API access
  decides `invalid_target`; mobile-app redirects and refresh tokens;
  redirect URI validation.
- **Silent and signed-out flows** (AC-19, AC-20): `prompt=none` with and
  without a session; RP-initiated logout.

## 8. Observability

- Better Auth's logger is routed to `@acme/logger` as
  `auth.better_auth.<level>` events carrying only Better Auth's message and,
  for errors and warnings, the `Error`. Its other arguments, which can hold
  request data, are dropped.

## 9. Deviations from Better Auth's defaults

Each setting below differs from Better Auth's default; everything else is the
default.

| Setting                                                                                                                                         | Why                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tables in an `identity` schema, under Better Auth's default names                                                                               | The `auth` schema still holds earlier servers' `session`, `oauth_client`, `oauth_access_token` and `oauth_refresh_token` tables, which the default names would collide with. A schema of its own keeps the names `npx auth generate` emits, so after an upgrade the schema can be regenerated and diffed. `betterAuthSchema` maps the model names, so the configuration doesn't change.                                  |
| `user` maps to `users` (`f3Name`, `avatarUrl`, `isEmailVerified`, `created`, `updated`), with serial ids and a read-only `status`               | F3's existing user table is Better Auth's user table.                                                                                                                                                                                                                                                                                                                                                                    |
| `advanced.ipAddress.trustedProxies: ["127.0.0.1", "::1"]`                                                                                       | Cloud Run appends the client's address to `X-Forwarded-For`. Without trusted proxies Better Auth uses the header only when it holds one entry, so a caller who sends their own lands in a shared rate-limit bucket anyone can fill.                                                                                                                                                                                      |
| At most 5 sign-in codes per address in any 60 minutes                                                                                           | `emailOTP` limits sends per IP only, and each new code brings a fresh guess budget. Each address has 5 send slots in the rate-limit table, across every IP; a send takes one last used over an hour ago. A refused request (another code type, a bad address, an untrusted origin) takes none. Accepted cost: anyone who knows an address can use up its 5 codes and keep that person from signing in for up to an hour. |
| Only `sign-in` codes are sent; a failed email answers 503                                                                                       | The other code types would email a code the message calls a sign-in code. `emailOTP` logs a failed send and answers success, so the page would say a code is on its way; the send's slot is given back.                                                                                                                                                                                                                  |
| `disabledPaths`: `/update-user`, `/email-otp/request-password-reset`, `/forget-password/email-otp`, `/email-otp/request-email-change`, `/token` | There are no passwords, so the email routes would only email a code to any address someone types. `/update-user` would let a signed-in user set their own F3 name or an arbitrary picture URL, skipping onboarding's validation and Me. `/token` is the jwt plugin's session-to-JWT endpoint: it would give any signed-in browser a token signed with the access tokens' key.                                            |
| `jwt` `disableSettingJwtHeader: true`                                                                                                           | Same reason as `/token`: no session JWT in a `set-auth-jwt` header on `/get-session`.                                                                                                                                                                                                                                                                                                                                    |
| `oauthProvider` `grantTypes: ["authorization_code", "refresh_token"]`                                                                           | The default also allows `client_credentials`. Every token is issued for a person, so a client registered with that grant by mistake still can't get one.                                                                                                                                                                                                                                                                 |
| `oauthProvider` `requireOpenId: true`                                                                                                           | By default a request with no `scope` gets every scope the client is registered for, so a native client registered for `offline_access` would get a refresh token it never asked for. Requiring `openid` refuses that request, and any that leaves `openid` out, with `invalid_scope`.                                                                                                                                    |
| `oauthProvider` `customTokenResponseFields` refuses tokens for a user who is not active                                                         | The plugin issues tokens without reading `users.status`, and a native app's `offline_access` refresh token isn't tied to the session that ends at authorization. It runs before any token is created, so the refresh token isn't rotated and works again on reactivation.                                                                                                                                                |
| An inactive user's session ends at `/oauth2/authorize`, `/oauth2/continue` and `/oauth2/consent`                                                | The session hook only runs when a session is created, so a user marked inactive would otherwise keep signing in to apps until their session expired.                                                                                                                                                                                                                                                                     |
| `emailOTP` `storeOTP: "hashed"`                                                                                                                 | A database read must not reveal a usable sign-in code.                                                                                                                                                                                                                                                                                                                                                                   |
| `rateLimit.storage: "database"`                                                                                                                 | Rate limits hold across Cloud Run instances.                                                                                                                                                                                                                                                                                                                                                                             |
| `clientPrivileges` and `resourcePrivileges`: nation admins only; `clientReference` is `f3-nation`                                               | Without `clientPrivileges`, any signed-in user could create clients, and without `resourcePrivileges` any could link one to the API. A fixed reference makes clients the F3 Nation's, so they stay when the admin who made them leaves. Resources come from configuration, so nobody creates, edits or deletes one.                                                                                                      |
| `allowInsecureRedirectUri` for `localhost`, outside production                                                                                  | Local apps run on plain HTTP.                                                                                                                                                                                                                                                                                                                                                                                            |
