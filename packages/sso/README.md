# @f3nation/sso

Sign people in to an F3 app through F3's OpenID Connect provider, from any
JavaScript server, and check the access tokens apps send to an API. It
follows the OpenID Connect standard and does nothing F3-specific, so code
written against it also works with any other standard provider.

It has three parts:

- **An OIDC client** (`createSsoClient`) for apps that sign people in.
- **Session sealing** (`sealSession`, `unsealSession`) to keep a session or a
  login in progress in a cookie that only your server can read.
- **An access-token verifier** (`createAccessTokenVerifier`) for APIs.

Next.js apps use `@f3nation/sso-next`, which adds route
handlers, cookies and a proxy on top of this package.

## Install

```sh
npm install @f3nation/sso
```

Inside this monorepo, add `"@f3nation/sso": "workspace:*"` to the app's
dependencies.

The package needs a runtime with `fetch` and Web Crypto (Node 20 or later,
Deno, Bun, Cloudflare Workers).

## Sign people in

Register your app as a client on the provider first: you get a client id, and
for a server-side app a client secret. The redirect URI and post-logout URI
you pass here must match the registered ones exactly.

| Environment | Issuer                                        |
| ----------- | --------------------------------------------- |
| Production  | `https://auth3.f3nation.com/api/auth`         |
| Staging     | `https://staging.auth3.f3nation.com/api/auth` |
| Local       | `http://localhost:3008/api/auth`              |

```ts
import {
  createSsoClient,
  sealSession,
  SsoError,
  unsealSession,
} from "@f3nation/sso";

const sso = createSsoClient({
  issuer: process.env.SSO_ISSUER!,
  clientId: process.env.SSO_CLIENT_ID!,
  clientSecret: process.env.SSO_CLIENT_SECRET, // leave out for a public client
  redirectUri: "https://myapp.example/auth/callback",
  postLogoutRedirectUri: "https://myapp.example/",
  // Only if the app calls the F3 API as the user; the client must be linked
  // to the API on the provider.
  resource: process.env.F3_API_AUDIENCE,
});

const SECRET = process.env.SESSION_SECRET!; // at least 32 bytes
```

**Start a login.** Keep the transaction until the callback. It holds the PKCE
verifier, so seal it rather than storing it in plain text:

```ts
// GET /auth/login?returnTo=/events
const { url, transaction } = await sso.beginLogin({ returnTo: "/events" });
const sealed = await sealSession(transaction, SECRET, { maxAge: 600 });
// Set `sealed` as an HttpOnly, Secure, SameSite=Lax cookie, then redirect to `url`.
```

`returnTo` must be a same-origin path such as `/events`; anything else
becomes `/`. Pass `prompt: "none"` to renew a session without showing the
user anything.

**Finish it** on the redirect URI:

```ts
// GET /auth/callback?code=...&state=...
const transaction = await unsealSession<LoginTransaction>(cookie, SECRET);
if (!transaction) {
  // No login in progress, or it expired: start again.
}
try {
  const login = await sso.completeLogin(request.url, transaction);
  // login.user: { sub, name, email, emailVerified, picture }
  // login.accessToken, login.idToken, login.expiresAt (seconds since the epoch)
  const session = await sealSession(login, SECRET, { maxAge: 7 * 24 * 3600 });
  // Set `session` as a cookie, clear the transaction cookie, redirect to
  // transaction.returnTo.
} catch (err) {
  if (err instanceof SsoError && err.code === "login_required") {
    // A prompt=none renewal found no provider session: sign in interactively.
  }
  throw err;
}
```

`completeLogin` checks the `state`, the PKCE verifier, and the id_token's
signature, issuer, audience, expiry and nonce, then reads the profile from
the provider's userinfo endpoint.

**Sign out.** Clear your session cookie and send the browser to the provider,
which ends its own session and returns the browser to `postLogoutRedirectUri`:

```ts
const url = await sso.endSessionUrl({ idTokenHint: session.idToken });
```

**Refresh tokens** are for native apps that request `offline_access` in
`scope`; web apps renew with `prompt: "none"` instead. Call
`sso.refresh(refreshToken)`, and never two refreshes of the same token at
once: the provider rotates refresh tokens, and reusing one signs the user out.

## Verify access tokens in an API

```ts
import { createAccessTokenVerifier, SsoError } from "@f3nation/sso";

const verifier = createAccessTokenVerifier({
  issuer: process.env.SSO_ISSUER!,
  audience: process.env.F3_API_AUDIENCE!, // this API's resource identifier
});

try {
  const token = await verifier.verify(bearerToken);
  // token: { sub, scope, clientId, sid, exp }
} catch (err) {
  if (err instanceof SsoError && err.code === "jwks_unavailable") {
    // The provider is down: answer 503, not 401.
  }
  // invalid_token or expired: answer 401.
}
```

A token passes only when it is an RS256 JWT signed by one of the provider's
published keys, with the provider's issuer, an `aud` that includes your API,
and an unexpired `exp`. An id_token never passes, because its audience is the
client, not the API.

## Errors

Every failure is an `SsoError`. Branch on its `code`:

| Code                                         | Meaning                                                                                                    |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| An OIDC error code, such as `login_required` | The provider refused the request; `description` holds its explanation.                                     |
| `state_mismatch`                             | The callback doesn't belong to this login. Start a new one.                                                |
| `invalid_response`                           | The provider's response failed validation.                                                                 |
| `discovery_failed`                           | The discovery document couldn't be read, names another issuer, or lacks an endpoint.                       |
| `provider_unavailable`                       | The provider couldn't be reached. Retry later, and don't sign the user out for it.                         |
| `invalid_token`, `expired`                   | The verifier refused the access token.                                                                     |
| `jwks_unavailable`                           | The verifier couldn't fetch the provider's keys. Retry later; the token is neither accepted nor known bad. |

## Security notes

- Only `https` issuers are accepted, except a loopback issuer (`localhost`,
  `127.0.0.1`, `[::1]`) for local development.
- Every endpoint comes from the provider's discovery document.
- Keep the session secret out of source control, and use a different one per
  environment. Changing it signs everyone out of your app.
