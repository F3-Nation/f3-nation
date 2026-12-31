import { createHash, randomBytes } from "node:crypto";

import { betterAuth } from "better-auth";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { schema } from "@acme/db";
import {
  providerOauthClient,
  providerOauthClientResource,
  providerOauthResource,
} from "@acme/db/schema/schema";

import { buildAuthOptions } from "~/lib/provider-options";
import { authTestDatabaseUrl } from "./test-database";

export const BASE_URL = "http://localhost:3004";
export const ISSUER = `${BASE_URL}/api/auth`;
export const API_AUDIENCE = "http://localhost:3001";
export const REDIRECT_URI = "http://localhost:3000/callback";

/**
 * The app's Better Auth configuration on the provider tests' database.
 * Better Auth skips its origin checks under NODE_ENV=test; `checkOrigins`
 * turns them back on.
 */
export function createTestProvider({ checkOrigins = false } = {}) {
  const client = postgres(authTestDatabaseUrl(), {
    max: 4,
    onnotice: () => undefined,
  });
  const db = drizzle(client, { schema });
  const sentCodes = new Map<string, string>();
  /** Calls to the mail callback, sent or not. */
  const mailAttempts: string[] = [];
  /** Addresses whose next email fails, as a rejecting mail server would. */
  const failNextSendTo = new Set<string>();
  const options = buildAuthOptions({
    db,
    baseURL: BASE_URL,
    secret: "provider-test-secret-at-least-32-characters",
    apiAudience: API_AUDIENCE,
    sendSignInCode: async (email, code) => {
      mailAttempts.push(email);
      if (failNextSendTo.delete(email)) {
        throw new Error("550 mailbox unavailable");
      }
      sentCodes.set(email, code);
    },
    allowLocalhostRedirects: true,
    logger: { disabled: true },
  });
  const auth = betterAuth(
    checkOrigins
      ? {
          ...options,
          advanced: { ...options.advanced, disableOriginCheck: false },
        }
      : options,
  );

  /** Sends a request through the provider's handler, as a browser would. */
  async function request(
    path: string,
    init: {
      method?: string;
      json?: unknown;
      form?: Record<string, string>;
      cookie?: string;
      headers?: Record<string, string>;
    } = {},
  ) {
    const headers = new Headers({ origin: BASE_URL, ...init.headers });
    let body: string | undefined;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.json);
    } else if (init.form) {
      headers.set("content-type", "application/x-www-form-urlencoded");
      body = new URLSearchParams(init.form).toString();
    }
    if (init.cookie) headers.set("cookie", init.cookie);
    const url = path.startsWith("http") ? path : `${ISSUER}${path}`;
    return auth.handler(
      new Request(url, {
        method: init.method ?? (body ? "POST" : "GET"),
        headers,
        body,
      }),
    );
  }

  async function sendCode(
    email: string,
    ip = "203.0.113.10",
    body: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ) {
    return request("/email-otp/send-verification-otp", {
      json: { email, type: "sign-in", ...body },
      headers: { "x-forwarded-for": ip, ...headers },
    });
  }

  /** Signs in with an emailed code; returns the session cookie. */
  async function signIn(email: string) {
    const sent = await sendCode(email);
    if (sent.status !== 200) throw new Error(`send code: ${sent.status}`);
    const res = await request("/sign-in/email-otp", {
      json: { email, otp: sentCodes.get(email) },
    });
    return { res, cookie: cookieFrom(res) };
  }

  /**
   * Registers a public PKCE web client linked to the API resource. A web
   * client's scopes leave out offline_access, which is what keeps refresh
   * tokens from it: the plugin lets any authorization_code client refresh. Written
   * straight to the tables: the plugin's client endpoints are switched off.
   */
  async function registerClient(
    overrides: Partial<typeof providerOauthClient.$inferInsert> = {},
    { linkApi = true } = {},
  ): Promise<{ clientId: string }> {
    const clientId = `test-${randomBytes(6).toString("hex")}`;
    await db
      .insert(providerOauthResource)
      .values({ identifier: API_AUDIENCE, name: "F3 API" })
      .onConflictDoNothing();
    await db.insert(providerOauthClient).values({
      clientId,
      name: "Test app",
      redirectUris: [REDIRECT_URI],
      postLogoutRedirectUris: [`${REDIRECT_URI}/signed-out`],
      tokenEndpointAuthMethod: "none",
      grantTypes: ["authorization_code"],
      scopes: ["openid", "profile", "email"],
      responseTypes: ["code"],
      requirePKCE: true,
      skipConsent: true,
      enableEndSession: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    });
    if (linkApi) {
      await db
        .insert(providerOauthClientResource)
        .values({ clientId, resourceId: API_AUDIENCE, createdAt: new Date() });
    }
    return { clientId };
  }

  return {
    auth,
    db,
    sentCodes,
    mailAttempts,
    failNextSendTo,
    request,
    sendCode,
    signIn,
    registerClient,
    close: () => client.end(),
  };
}

export type TestProvider = ReturnType<typeof createTestProvider>;

/** The `name=value` pairs of a response's Set-Cookie headers. */
export function cookieFrom(res: Response, previous = ""): string {
  const jar = new Map(
    previous
      .split("; ")
      .filter(Boolean)
      .map((pair) => pair.split("=", 2) as [string, string]),
  );
  for (const header of res.headers.getSetCookie()) {
    const [pair] = header.split(";");
    const index = pair?.indexOf("=") ?? -1;
    if (!pair || index < 0) continue;
    const value = pair.slice(index + 1);
    if (value === "" || /max-age=0/i.test(header))
      jar.delete(pair.slice(0, index));
    else jar.set(pair.slice(0, index), value);
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function authorizeUrl(params: Record<string, string>) {
  const url = new URL(`${ISSUER}/oauth2/authorize`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}
