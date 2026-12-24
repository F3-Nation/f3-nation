# @f3nation/sso-next-old

> Deprecated: `@f3nation/sso` replaces this package, which is deleted once nothing in the monorepo imports it. Don't add new consumers.

Next.js adapter for F3 SSO.

This package is Admin's and Me's Next.js adapter for F3 SSO.
It wraps the framework-agnostic `@f3nation/sso-old` core and re-exports its
public API so apps only need one dependency.

## Installation

Admin and Me already depend on this package. Don't add it to another app.

## Includes

Route handlers:

- `handleLoginRoute`
- `handleCallbackRoute`
- `handleLogoutRoute`

Adapter:

- `createSsoAdapter`
- `SSO_COOKIE_NAMES` (F3 platform defaults)
- `ACCESS_TOKEN_COOKIE_NAME` / `REFRESH_TOKEN_COOKIE_NAME` / `OAUTH_CSRF_COOKIE_NAME` / `OAUTH_CODE_VERIFIER_COOKIE_NAME`

Re-exported from `@f3nation/sso-old`:

- `verifyAccessToken`
- `isSafeReturnPath` / `sanitizeReturnPath`
- `createOAuthLoginFlowArtifacts`
- `AuthError`

## Peer Dependencies

- `next >= 15`

## Usage

### 1. Create the adapter (once per app)

```ts
// src/lib/auth/oauth.ts
import { createSsoAdapter } from "@f3nation/sso-next-old";
import { env } from "@/env";

export const sso = createSsoAdapter(() => ({
  clientId: env.OAUTH_CLIENT_ID,
  clientSecret: env.OAUTH_CLIENT_SECRET,
  redirectUri: env.OAUTH_REDIRECT_URI,
  authServerUrl: env.AUTH_PROVIDER_URL,
}));
```

### 2. Login route — `src/app/api/auth/login/route.ts`

```ts
import type { NextRequest } from "next/server";
import { handleLoginRoute, SSO_COOKIE_NAMES } from "@f3nation/sso-next-old";
import { sso } from "@/lib/auth/oauth";

export async function GET(request: NextRequest) {
  return handleLoginRoute(request, {
    adapter: sso,
    cookieNames: SSO_COOKIE_NAMES,
    flowCookieMaxAge: 600,
    defaultReturnTo: "/", // set to your app's post-login landing page
  });
}
```

### 3. Callback route — `src/app/api/auth/callback/route.ts`

```ts
import type { NextRequest } from "next/server";
import { handleCallbackRoute, SSO_COOKIE_NAMES } from "@f3nation/sso-next-old";
import { env } from "@/env";
import { sso } from "@/lib/auth/oauth";

export async function GET(request: NextRequest) {
  return handleCallbackRoute(request, {
    adapter: sso,
    cookieNames: SSO_COOKIE_NAMES,
    publicOrigin: env.NEXT_PUBLIC_SITE_URL, // use your validated env module
    errorPath: "/", // set to your app's sign-in or error page
    errorReturnToParam: "returnTo", // query param that carries the original URL to the error page so it can offer a retry link
    defaultReturnTo: "/", // set to your app's post-login landing page
    accessTokenMaxAge: 3600,
    refreshTokenMaxAge: 30 * 24 * 3600,
  });
}
```

### 4. Logout route — `src/app/api/auth/logout/route.ts`

```ts
import { cookies } from "next/headers";
import { handleLogoutRoute, SSO_COOKIE_NAMES } from "@f3nation/sso-next-old";
import { sso } from "@/lib/auth/oauth";

export async function POST() {
  const cookieStore = await cookies();
  return handleLogoutRoute(
    async () => cookieStore.get(SSO_COOKIE_NAMES.refreshToken)?.value,
    {
      adapter: sso,
      cookieNames: SSO_COOKIE_NAMES,
      postLogoutRedirectUri: "https://app.example.com?logged_out=true", // set to your app's post-logout landing page
    },
  );
}
```
