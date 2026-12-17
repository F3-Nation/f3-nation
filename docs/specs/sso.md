# Single sign-on (SSO)

> Human designer: Tackle (@taterhead247)

## 1. Summary

Every F3 app signs people in through one standard OpenID Connect (OIDC)
provider, `apps/auth`, built on Better Auth with its defaults. A person proves
their email with a 6-digit code once; while their provider session lasts,
every other F3 app signs them in with no prompt, and signing out of any app
signs them out of all of them within an hour. Apps use `@f3nation/sso` (and
`@f3nation/sso-next` for Next.js) and the API accepts the provider's access
tokens by issuer and audience. This spec is the contract the provider, the
client libraries, every app and the API follow. Why it is built this way is
recorded in [ADR 0009](../adr/0009-vanilla-oidc-provider.md).

## 2. Context & links

- App(s) affected: auth (provider), api (token verification), admin, me, map,
  and external apps (Pax Vault, the-codex, Digital Weinke) through the
  published libraries.
- Key code:
  - Provider: `apps/auth` (Better Auth with `emailOTP`, `jwt` and
    `oauthProvider` from `@better-auth/oauth-provider`), its `/onboarding` page
    and its OAuth Clients page.
  - Libraries: `packages/sso` (`@f3nation/sso`) and `packages/sso-next`
    (`@f3nation/sso-next`).
  - API: the access-token verifier in `@f3nation/sso`, called from
    `packages/api/src/shared.ts`.

### Provider

**Issuer.** Better Auth's default, `<origin>/api/auth`:

| Environment             | Issuer                                        |
| ----------------------- | --------------------------------------------- |
| Local                   | `http://localhost:3004/api/auth`              |
| Staging, before move    | `https://staging.auth3.f3nation.com/api/auth` |
| Production, before move | `https://auth3.f3nation.com/api/auth`         |
| Staging, after move     | `https://staging.auth.f3nation.com/api/auth`  |
| Production, after move  | `https://auth.f3nation.com/api/auth`          |

"Before move" holds while the provider is tested on `auth3`; "after move" holds
once `auth.f3nation.com` and `staging.auth.f3nation.com` point at it.

**Discovery.** `<issuer>/.well-known/openid-configuration`, served by Better
Auth. Clients read every endpoint from it, including `authorization_endpoint`,
`token_endpoint`, `userinfo_endpoint`, `jwks_uri` and `end_session_endpoint`.
No client hard-codes an endpoint path.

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
(`users.avatar_url`), `email`, `email_verified`.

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
`users.status` is not `active` is refused a provider session with 403.

**Onboarding.** During authorization, a user whose `users.meta` has no
`onboarding_completed` timestamp is sent to `/onboarding`. The page requires F3
name and home region, and offers first name, last name, phone, emergency
contact, emergency phone and emergency notes as optional. Saving it writes
those fields to `users`, sets `meta.onboarding_completed` to the current time
and finishes the original authorization request.

### Client rules

- Clients are created and managed only on the provider's OAuth Clients page,
  by nation admins. Dynamic client registration is off.
- A client may request `F3_API_AUDIENCE` only if its registration is linked to
  that resource.
- Every client has `skip_consent`, `enable_end_session` and PKCE (S256)
  required.
- Web apps request `openid profile email` and never `offline_access`. Native
  apps may also request `offline_access`.
- Redirect URIs and post-logout redirect URIs match exactly, as registered.
  Only `http://localhost` URIs are accepted over plain HTTP, and only in local
  development.

### App behavior with `@f3nation/sso-next`

- Sign-in is an authorization-code request with PKCE, a `nonce` and a `state`
  the library can verify; the library validates the id_token (signature,
  `iss`, `aud`, `exp`, `nonce`) before creating the app's session.
- The app's session cookie is encrypted.
- On a page load in the last 10 minutes of the access token's life, the app
  renews it with a `prompt=none` authorization request. The user sees no
  prompt while the provider session is alive.
- An API call made with an expired access token gets a 401, and the app
  reloads the page, which renews the token.
- Sign-out clears the app's session and redirects to `end_session_endpoint`
  with `id_token_hint` and a registered `post_logout_redirect_uri`.

### API behavior

The API accepts a bearer token when its `iss` is the issuer, its signature
verifies against the issuer's `jwks_uri`, `exp` is in the future and `aud` is
`F3_API_AUDIENCE`. It then loads the user identified by `sub` and authorizes
the call from that user's roles in the database. Nothing in the token grants a
permission.

## 3. User stories

- As an F3 member, I want to enter one emailed code and be signed in to every
  F3 app, so that I don't sign in separately to each.
- As an F3 member, I want signing out of one F3 app to sign me out of all of
  them, so that a shared computer isn't left signed in.
- As a new F3 member, I want to pick my F3 name and home region when I first
  sign in, wherever I started, and land back where I was.
- As a nation admin, I want to register and manage the apps that may use F3
  sign-in and call the API, so that only apps we approve can.
- As an app developer, I want a published client library that follows OIDC,
  so that my app signs in the same way as every other F3 app.
- As an API maintainer, I want to accept only tokens issued for the API, so
  that a token issued to one app for itself can't be replayed against the API.

## 4. Acceptance criteria (testable, non-contradictory)

Provider:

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
  access token THEN it gets `sub`, `name` equal to `users.f3_name`, `picture`,
  `email` and `email_verified`.
- **AC-5** — GIVEN an email with no `users` row WHEN that person signs in with
  a correct code THEN a new `users` row is created and the person is sent to
  `/onboarding` before the client receives a code.
- **AC-6** — GIVEN a user with no `onboarding_completed` timestamp WHEN they
  save `/onboarding` with an F3 name and home region THEN those values are
  stored on `users`, `meta.onboarding_completed` is set, and the browser
  returns to the client's `redirect_uri` with an authorization code.
- **AC-7** — GIVEN `/onboarding` WHEN F3 name or home region is missing THEN
  the page refuses to save and the user stays on it.
- **AC-8** — GIVEN a user whose `users.status` is not `active` WHEN they enter
  a correct code THEN sign-in is refused with 403 and no session cookie is
  set.
- **AC-9** — GIVEN an emailed code WHEN it is used more than 5 minutes after it
  was sent, or after 3 wrong guesses THEN it is refused.
- **AC-10** — GIVEN a client linked to the API resource WHEN it sends
  `resource=<F3_API_AUDIENCE>` THEN its access token is a JWT with `aud` equal
  to `F3_API_AUDIENCE`, `azp` and `client_id` equal to its id, and an `exp` 1
  hour after `iat`.
- **AC-11** — GIVEN a client not linked to the API resource WHEN it sends
  `resource=<F3_API_AUDIENCE>` THEN the provider answers `invalid_target`.
- **AC-12** — GIVEN a web client WHEN it requests `offline_access` THEN the
  provider issues no refresh token.
- **AC-13** — GIVEN a registered client WHEN an authorization request has no
  PKCE `code_challenge` THEN it is refused.
- **AC-14** — GIVEN a registered client WHEN an authorization request's
  `redirect_uri` differs from every registered URI by any character THEN it is
  refused.
- **AC-15** — GIVEN the provider WHEN anyone calls the dynamic client
  registration endpoint THEN it is refused.
- **AC-16** — GIVEN a client WHEN it sends `prompt=consent` THEN the consent
  page is shown.

Single sign-on and sign-out:

- **AC-17** — GIVEN a user signed in to app A WHEN they open app B THEN app B
  signs them in with no code prompt.
- **AC-18** — GIVEN a user with a live provider session WHEN an app sends a
  `prompt=none` request THEN it receives a code with no prompt; GIVEN no
  provider session THEN it receives `login_required` and shows no prompt;
  GIVEN a session whose user has no onboarding timestamp THEN it receives
  `interaction_required` and shows no prompt.
- **AC-19** — GIVEN an app whose access token has less than 10 minutes left
  WHEN the user loads a page THEN the app renews the token with `prompt=none`
  and the page loads with no prompt.
- **AC-20** — GIVEN an app WHEN an API call returns 401 THEN the app reloads
  the page.
- **AC-21** — GIVEN a user signed in to apps A and B WHEN they sign out of A
  THEN A redirects to `end_session_endpoint` with `id_token_hint`, the provider
  session ends, and B's next renewal returns `login_required`.
- **AC-22** — GIVEN a provider session last used 7 days ago WHEN any app sends
  `prompt=none` THEN it receives `login_required`.

OAuth Clients page:

- **AC-23** — GIVEN a nation admin WHEN they create a client THEN its secret
  (confidential clients only) is shown once and never again, and the client
  has `skip_consent`, `enable_end_session` and PKCE required.
- **AC-24** — GIVEN a nation admin WHEN they rotate a client's secret THEN the
  old secret stops working at the token endpoint and the new one works.
- **AC-25** — GIVEN a nation admin WHEN they disable a client THEN its
  authorization requests are refused.
- **AC-26** — GIVEN a signed-in user who is not a nation admin WHEN they open
  the page or call any client-management endpoint THEN they are refused.

API:

- **AC-27** — GIVEN an access token from the provider with `aud` equal to
  `F3_API_AUDIENCE` WHEN it is sent to the API THEN the API acts as the user
  named by `sub`, with that user's database roles.
- **AC-28** — GIVEN a token whose `aud` is not `F3_API_AUDIENCE` (for example
  an id_token, or an access token issued without `resource`) WHEN it is sent
  to the API THEN the API answers 401.
- **AC-29** — GIVEN a token with a different `iss`, a bad signature or a past
  `exp` WHEN it is sent to the API THEN the API answers 401.

## 5. Roles & authorization (RBAC)

| Action                                      | Allowed                                                                                 | Explicitly denied                                               |
| ------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Sign in with an emailed code                | Anyone with an inbox whose user is active                                               | Users whose `users.status` is not `active`                      |
| Complete `/onboarding`                      | The signed-in user, for themselves                                                      | Everyone else                                                   |
| Create, edit, rotate, disable OAuth clients | Nation admins                                                                           | Every other signed-in user; anonymous callers                   |
| Link a client to `F3_API_AUDIENCE`          | Nation admins                                                                           | Every other signed-in user; the client itself                   |
| Register a client dynamically               | Nobody                                                                                  | Everyone                                                        |
| Get an access token for `F3_API_AUDIENCE`   | Clients linked to the resource                                                          | Clients not linked (`invalid_target`)                           |
| Get a refresh token                         | Native clients that request `offline_access`                                            | Web clients                                                     |
| Call the API with a bearer token            | Holders of a valid token for `F3_API_AUDIENCE`, authorized by the user's database roles | Tokens with another `aud`, `iss`, a bad signature or past `exp` |

## 6. Out of scope / non-goals

- Back-channel and front-channel logout.
- Refresh tokens for web apps.
- Magic links, passwords and social sign-in.
- Custom token claims, including roles or permissions in tokens.
- Third-party consent screens beyond the minimal `prompt=consent` page.
- Carrying over sessions, tokens, client ids or secrets from earlier auth
  servers.
- Who may see a user's emergency details (decided in Me).

## 7. Critical-path test cases

Each change to the provider, the libraries or the API adds the tests for the
scenarios it touches:

- **Discovery and keys** (AC-1, AC-2): discovery issuer and endpoints; RS256
  key in the JWKS verifies a freshly issued token.
- **Sign-in** (AC-3, AC-4, AC-9): code sign-in end to end through Mailpit,
  id_token `sub` and `nonce`, userinfo claims, expired and over-guessed codes.
- **Onboarding** (AC-5, AC-6, AC-7): new email creates a `users` row and is
  sent to `/onboarding`; saving returns to the client; required fields
  enforced; a user with the timestamp is not sent there.
- **Inactive user** (AC-8): refused with 403 and no cookie.
- **API audience** (AC-10, AC-11, AC-27, AC-28, AC-29): linked client gets
  `aud`; unlinked client gets `invalid_target`; API accepts the right token
  and refuses wrong `aud`, `iss`, signature and expiry.
- **Client rules** (AC-12, AC-13, AC-14, AC-15): no refresh token for web
  clients, PKCE required, exact redirect match, registration refused.
- **SSO and sign-out** (AC-17 to AC-22): second app signs in silently;
  `prompt=none` with and without a session; renewal in the last 10 minutes;
  401 reload; RP-initiated logout ends other apps at their next renewal.
- **OAuth Clients page** (AC-23 to AC-26): create, secret shown once, rotate,
  disable; non-admin refused.

## 8. Observability

- Better Auth's logger is routed to `@acme/logger`, so provider errors and
  warnings appear as structured log events with no codes, tokens, secrets or
  email addresses.
- Refused API tokens are logged by reason (`iss`, signature, `exp`, `aud`)
  without the token.
