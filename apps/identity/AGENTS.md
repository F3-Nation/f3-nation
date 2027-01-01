<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# F3 Auth -- Agent Guide

> Context for AI coding agents and QA-automation agents working with the F3
> OpenID Connect provider. What it does is in
> [`docs/specs/sso.md`](../../docs/specs/sso.md).

The two most useful things to know up front:

1. **In local development all outbound mail is caught by [Mailpit](https://mailpit.axllent.org/), started for you by `pnpm docker:up`.** Nothing leaves your machine and no real inbox has to be polled. Read messages at `$MAILPIT` (default `http://localhost:8025`) -- web UI for humans, REST API on the same port for agents.
2. **Sign-in is two JSON POSTs to Better Auth.** Send a code with `POST /api/auth/email-otp/send-verification-otp`, read it from Mailpit, then `POST /api/auth/sign-in/email-otp`. The response sets the session cookie. See the recipe below.

---

## Architecture summary

`apps/identity` is Better Auth with the `emailOTP`, `jwt` and `oauthProvider`
plugins, configured in `src/lib/provider-options.ts` and mounted at
`/api/auth`. The issuer is `<BETTER_AUTH_URL>/api/auth` (locally
`http://localhost:3008/api/auth`; port 3004 is the frozen auth2 release in
Docker, which Admin and Me still use). Apps redirect to
`/api/auth/oauth2/authorize`; a signed-out user is sent to `/sign-in`, a user
who hasn't onboarded to `/onboarding`, and then back to the app with a code.

The sign-in email (`src/lib/sign-in-email.ts`) is sent through a nodemailer
transport built from `EMAIL_SERVER`, so where it lands is configuration only:

| Environment | `EMAIL_SERVER`                                | Where the mail lands                                               |
| ----------- | --------------------------------------------- | ------------------------------------------------------------------ |
| Local dev   | `smtp://localhost:1025` (from `.env.example`) | Mailpit -- read it at `$MAILPIT` (default `http://localhost:8025`) |
| Production  | SendGrid SMTP credentials                     | The recipient's real inbox                                         |

**Nothing is logged when a message is sent** -- read mail from Mailpit, never
from the server's output.

---

## Sign-in codes

- The email's subject is "Your F3 sign-in code"; the 6-digit code appears in
  the text body as `Your F3 sign-in code is 123456.` There is no magic link.
- A code expires after 5 minutes and is refused after 3 wrong guesses. Each
  new send replaces the address's previous code.
- One address is sent at most 5 codes in any 60 minutes, from any IP; past
  that the send answers 429 and sends nothing. Use a fresh address per QA run.
- If the email can't be sent, the send answers 503 and doesn't count.
- Codes are stored hashed, so the database can't tell you a code.

---

## Recipe -- Autonomous QA against the local provider

### 0. Bring up the stack

```bash
pnpm docker:up
# Slotted checkout (`local:setup --slot N`)? Load its ports first: set -a; . ./.env; set +a
MAILPIT="http://localhost:${F3_MAILPIT_UI_PORT:-8025}"
AUTH="http://localhost:${F3_PROVIDER_PORT:-3008}"
pnpm -F f3-identity dev
curl -sf "$MAILPIT"/api/v1/messages >/dev/null && echo "Mailpit is up"
```

### 1. Send a code

Better Auth checks the `Origin` header on cookie-bearing POSTs, so send it.
Empty the mailbox first, so the newest message is yours:

```bash
EMAIL=qa-bot-$(date +%s)@f3nation.test
curl -s -X DELETE "$MAILPIT"/api/v1/messages
curl -s -X POST -H 'Content-Type: application/json' -H "Origin: $AUTH" \
  -d "{\"email\":\"$EMAIL\",\"type\":\"sign-in\"}" \
  "$AUTH/api/auth/email-otp/send-verification-otp"
```

### 2. Read the code from Mailpit

```bash
ID=$(curl -s "$MAILPIT/api/v1/search?query=to:$EMAIL" | jq -r '.messages[0].ID')
CODE=$(curl -s "$MAILPIT/api/v1/message/$ID" | jq -r '.Text' \
  | grep -oE 'code is [0-9]{6}' | grep -oE '[0-9]{6}')
```

### 3. Sign in

```bash
curl -s -c /tmp/jar -X POST -H 'Content-Type: application/json' -H "Origin: $AUTH" \
  -d "{\"email\":\"$EMAIL\",\"otp\":\"$CODE\"}" \
  "$AUTH/api/auth/sign-in/email-otp"
```

A new address creates a `users` row. `/tmp/jar` now holds the session cookie
(`better-auth.session_token` locally; `__Secure-better-auth.session_token`
over https).

### 4. Authorize, onboarding a new address

Start an authorization request with PKCE, reading the redirect instead of
following it:

```bash
VERIFIER=$(openssl rand -base64 48 | tr '+/' '-_' | tr -d '=')
CHALLENGE=$(printf '%s' "$VERIFIER" | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=')
LOCATION=$(curl -sb /tmp/jar -o /dev/null -w '%{redirect_url}' \
  "$AUTH/api/auth/oauth2/authorize?response_type=code&client_id=$CLIENT_ID&redirect_uri=$REDIRECT_URI&scope=openid%20profile%20email&state=s1&code_challenge=$CHALLENGE&code_challenge_method=S256")
```

`$CLIENT_ID` and `$REDIRECT_URI` (URL-encoded) belong to a registered client.
An onboarded user's `$LOCATION` is the client's redirect URI with `code=`. A
new address goes to `/onboarding?<signed query>` instead: fill the form in a
browser, or for a headless run set the user's `meta.onboarding_completed`
directly in the local database, then call continue with that signed query:

```bash
QUERY=${LOCATION#*\?}
curl -sb /tmp/jar -X POST -H 'Content-Type: application/json' -H "Origin: $AUTH" \
  -d "{\"created\":true,\"oauth_query\":\"$QUERY\"}" \
  "$AUTH/api/auth/oauth2/continue"
# -> {"redirect":true,"url":"<redirect_uri>?code=...&state=s1&iss=..."}
```

Exchange the code at `$AUTH/api/auth/oauth2/token` with `code_verifier`.

### Browser mode

Open the app under test, let it redirect to `$AUTH/sign-in`, type the address,
read the code as in step 2, and type it. The page resumes the authorization
request itself.

---

## Failure modes worth knowing

- **Mailpit's message list is empty.** The send was refused (check the
  response: 429 means the address hit its hourly limit) or the mail went
  somewhere else. Check that Mailpit is running and that `EMAIL_SERVER` in
  `apps/identity/.env` is `smtp://localhost:1025`.
- **The code is rejected.** It was replaced by a newer send, it expired after
  5 minutes, or 3 wrong guesses used it up. Send a new one.
- **403 on sign-in.** The user's `users.status` is not `active`.
- **403 naming the origin.** Add `-H "Origin: $AUTH"`.
- **Emails for the wrong recipient.** Mailpit is one shared mailbox; search
  by recipient as in step 2.

---

## Production safety

Local safety comes from configuration: `.env.example` ships
`smtp://localhost:1025`, so a default checkout can only deliver into Mailpit.
A local `.env` with real SendGrid credentials **will** send real email, because
nothing gates it on `NODE_ENV`.

---

## Security rules

These apply to `apps/identity`, `packages/auth`, `packages/sso*`, the app
proxies (`proxy.ts`) and session resolution in `packages/api/src/shared.ts`.
All of it is human-owned security work (`docs/AI_GUARDRAILS.md`): assume the
client is hostile.

### Tokens and sessions

- Relying parties verify this provider's access tokens with `jwtVerify`
  pinning `algorithms: ["RS256"]`, the issuer (`<BETTER_AUTH_URL>/api/auth`),
  the audience (`F3_API_AUDIENCE`) and `requiredClaims: ["exp"]`
  (`jwtVerify` alone accepts a token with no `exp`), against the keys at the
  discovery document's `jwks_uri` (`<issuer>/jwks`). Never trust a decoded
  payload or the mere presence of a cookie.
- The audience check is what keeps ID tokens out: they share keys and issuer
  with access tokens, but their `aud` is the client's `client_id`. The
  provider sets no `token_use` claim. An access token's `aud` can be an array
  (the API audience plus `<issuer>/oauth2/userinfo` when `openid` was
  granted), so check that it includes the audience, as `jwtVerify` does, not
  that it equals it.
- Never copy roles or other privilege claims from client-supplied data
  (session `update()` payloads, cookies, headers) into a token; re-read them
  from the DB. A fix for forged or over-privileged tokens also invalidates
  tokens already issued.
- Fail closed when the user is missing or a lookup throws. A JWKS or
  auth-server outage never authenticates a request, but it is
  non-destructive: no forced logout and no cookie clearing on a transient
  error.
- The issuer, `jwks_uri` and token claims are pinned by
  `__tests__/lib/provider.test.ts`, which verifies real tokens against the
  published keys. Change them only together with every relying party.
- The API's bearer check (`packages/api/src/shared.ts`) and
  `verifyAccessToken` in `packages/sso-old` still verify auth2's tokens
  (bare-origin issuer, `/.well-known/jwks.json`, `token_use`). They don't
  accept this provider's tokens; moving the API over is its own change.
- Classify `jose` errors by `err.code`, not `name` or message (minification
  breaks names).
- The provider is an OpenID Connect provider only. An authorize
  request must name its scopes and include `openid`; anything else gets
  `invalid_scope`. Never fall back to a client's registered scopes:
  `offline_access` (a refresh token) is granted only when it is requested.

### One-time secrets and codes

- Generate codes and secrets with `crypto.randomInt` / `randomBytes`, never
  `Math.random`. `randomInt`'s max is exclusive: a 6-digit code is
  `randomInt(100000, 1000000)`.
- Consume codes, auth codes and refresh tokens in one atomic statement
  (`UPDATE … WHERE <used>_at IS NULL RETURNING`, or `DELETE … RETURNING`) and
  reject an empty result.
- Reusing a rotated refresh token revokes every refresh token for that user
  and client, including the replacement just issued; there is no grace
  window. Issued access tokens stay valid until they expire. Clients must
  serialize refresh calls for a token, or concurrent refreshes force a
  re-login.
- Only `/email-otp/send-verification-otp` (type `sign-in`) may email a code;
  the other email-code routes are in `disabledPaths` in
  `src/lib/provider-options.ts`. A route that sends a code counts against
  the per-address send limit in `hooks.before`, which runs before the
  endpoint's body, session and CSRF checks: repeat the checks that would
  refuse the request before taking a slot.
- Compare secrets in constant time (`constantTimeEqual`, or `timingSafeEqual`
  behind a length check). Store OAuth client secrets and email OTP codes
  hashed, and show a generated secret once.
- Normalize emails identically at store and lookup (`trim().toLowerCase()`).

### Requests

- Validate redirect targets (`callbackUrl`, `returnTo`, `redirect_uri`,
  `post_logout_redirect_uri`): accept a same-origin relative path (`/x`, not
  `//x`) or a match against the client's registered URIs or origins, and
  re-validate wherever the target is consumed. `NextResponse.redirect` needs
  an absolute URL.
- Rate-limit keys use the proxy-appended (rightmost) `X-Forwarded-For` hop,
  never the leftmost, which the caller controls. In-memory limiters are
  per-instance. Better Auth's built-in limiter doesn't use our helper; it needs
  `advanced.ipAddress` (`trustedProxies` or `ipAddressHeaders`) to key on the
  real client IP.
- Unauthenticated endpoints that accept credentials, codes or identifiers are
  rate-limited or attempt-budgeted (see the attempt-budget rule above), return
  generic errors that never echo `err.message`, and never reveal whether an
  account exists.
- Parse request bodies in `try`/`catch` (400 on bad JSON), then `safeParse`
  with Zod; no `as` casts on bodies.
- Encode every dynamic URL part with `encodeURIComponent`, and test with
  values containing `&`, `#` and `+`.
- Never log codes, tokens, emails, magic links or query strings. Keep tokens,
  codes, phone numbers and emergency contacts out of browser storage.

### Proxies and gates

- Use `proxy.ts`, not `middleware.ts`. Next finds it only beside the `app`
  directory (`src/proxy.ts` when the app is `src/app`); a misplaced file is
  silently never loaded.
- Dead-session paths (invalid token, failed refresh) return 401 or a
  redirect, never `NextResponse.next()`. The exception is a JWKS outage, which
  passes through to the point-of-use verifier.
- New public endpoints (health, status) join the proxy's public paths, with a
  test.
- Enforce on the server anything the UI gates; a disabled button is not a
  control.
- Dev-only auth (a dev sign-in provider, the API's mock session) is gated on
  the server by a channel allowlist that fails closed, never by a
  `NEXT_PUBLIC_*` value alone: Next.js freezes one into the bundle when it is
  set at build. Next.js-only code reads `F3_CHANNEL`. `packages/api/src/shared.ts`
  also runs in `apps/api`, which has no `F3_CHANNEL`, so it reads
  `NEXT_PUBLIC_CHANNEL` and also requires `NODE_ENV === "development"`, which
  no deployed build has.

### Tests

- Deny-path tests discriminate: wrong value **and** missing value, a
  same-length wrong key, revoked **and** expired, a replayed token, and each
  branch of an allowlist.
- Don't mock away `jose` or `@f3nation/sso-old` in the only test of a verifier.

---

## See also

- [`apps/identity/README.md`](README.md) -- environment, structure, deployment
- [`docs/specs/sso.md`](../../docs/specs/sso.md) -- what the provider does and its deviations from Better Auth's defaults
- [`docs/LOCAL_DEV_DOCKER.md`](../../docs/LOCAL_DEV_DOCKER.md) -- bringing up Mailpit and the rest of the Docker stack

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
