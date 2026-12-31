/**
 * What the OAuth Clients page does, on the server. Each call goes through
 * the plugin's endpoints with the caller's own request headers, so its
 * `clientPrivileges` and `resourcePrivileges` (nation admins only) decide
 * every action, and the plugin applies its own redirect URI rules on top of
 * the friendlier checks here.
 */
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { z } from "zod";

import { eq } from "@acme/db";
import { providerOauthClientResource } from "@acme/db/schema/schema";

import type { auth } from "~/lib/auth";

type ProviderApi = (typeof auth)["api"];
type AuthDb = PostgresJsDatabase<Record<string, unknown>>;

/**
 * - `web`: a server-side app. Confidential, `client_secret_basic`.
 * - `browser`: a single-page app. Public, https redirects.
 * - `native`: a mobile or desktop app. Public, with a private-use scheme
 *   (`com.example.app:/callback`), loopback or https redirect.
 */
const CLIENT_KINDS = ["web", "browser", "native"] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];

export interface ClientContext {
  api: ProviderApi;
  db: AuthDb;
  headers: Headers;
  /** F3_API_AUDIENCE: the resource "Can call the F3 API" links to. */
  apiAudience: string;
  /** Accept plain-http localhost redirect URIs (local development only). */
  allowLocalhostRedirects: boolean;
}

export interface ClientSummary {
  clientId: string;
  name: string;
  kind: ClientKind;
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  apiAccess: boolean;
  refreshTokens: boolean;
  disabled: boolean;
}

export type ClientResult<T = undefined> =
  | ({ ok: true } & (T extends undefined ? unknown : { value: T }))
  | { ok: false; error: string };

const MAX_URIS = 10;

const uriList = z
  .array(z.string().trim().min(1).max(2048))
  .max(MAX_URIS, `At most ${MAX_URIS} addresses.`);

const createInput = z
  .object({
    name: z.string().trim().min(1, "Give the app a name.").max(100),
    kind: z.enum(CLIENT_KINDS),
    redirectUris: uriList.min(1, "Add at least one redirect URI."),
    postLogoutRedirectUris: uriList.default([]),
    apiAccess: z.boolean(),
    staysSignedIn: z.boolean().default(false),
  })
  .refine((v) => v.kind === "native" || !v.staysSignedIn, {
    error: "Only mobile apps can stay signed in on their own.",
    path: ["staysSignedIn"],
  });

const updateInput = z.object({
  clientId: z.string().min(1),
  redirectUris: uriList.min(1, "Add at least one redirect URI.").optional(),
  postLogoutRedirectUris: uriList
    .min(1, "Keep at least one sign-out address.")
    .optional(),
  apiAccess: z.boolean().optional(),
  disabled: z.boolean().optional(),
});

const clientIdInput = z.string().min(1);

const BASE_SCOPES = ["openid", "profile", "email"];

/**
 * A friendly first pass over one redirect URI. The plugin checks the same
 * rules again, per application type, when the client is saved.
 */
export function redirectUriProblem(
  uri: string,
  kind: ClientKind,
  allowLocalhostRedirects: boolean,
): string | null {
  if (uri.includes("*")) return `${uri}: wildcards aren't allowed.`;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return `${uri}: not a full address.`;
  }
  if (url.hash || uri.includes("#")) return `${uri}: remove the # part.`;
  if (url.username || url.password) return `${uri}: remove the user name.`;
  const loopback =
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]";
  if (url.protocol === "https:") {
    return kind === "native" && loopback
      ? `${uri}: a mobile app's loopback address uses http.`
      : null;
  }
  if (url.protocol === "http:") {
    if (kind === "native" && loopback) return null;
    if (allowLocalhostRedirects && url.hostname === "localhost") return null;
    return `${uri}: must start with https://.`;
  }
  if (kind !== "native") return `${uri}: must start with https://.`;
  // RFC 8252 §7.1: a private-use scheme is a reverse domain name the app's
  // owner controls, such as com.example.app.
  const scheme = url.protocol.slice(0, -1);
  if (!/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/i.test(scheme)) {
    return `${uri}: a mobile app's scheme is a reverse domain name, such as com.example.app:/callback.`;
  }
  return null;
}

function checkUris(
  uris: string[],
  kind: ClientKind,
  allowLocalhostRedirects: boolean,
): string | null {
  for (const uri of uris) {
    const problem = redirectUriProblem(uri, kind, allowLocalhostRedirects);
    if (problem) return problem;
  }
  return null;
}

function kindOf(client: {
  token_endpoint_auth_method?: string | null;
  application_type?: string | null;
}): ClientKind {
  if (client.application_type === "native") return "native";
  return client.token_endpoint_auth_method === "none" ? "browser" : "web";
}

/**
 * The message to show for an error a plugin endpoint threw. Better Auth's
 * endpoint errors carry `status` and `body`; their class can come from
 * more than one copy of better-call, so they're read by shape.
 */
function errorMessage(error: unknown): string {
  const { status, body } = (error ?? {}) as {
    status?: unknown;
    body?: { error_description?: unknown; message?: unknown };
  };
  if (status === "UNAUTHORIZED" || status === "FORBIDDEN") {
    return "You're not allowed to manage apps.";
  }
  if (status === "NOT_FOUND") return "That app no longer exists.";
  if (typeof status === "string") {
    if (typeof body?.error_description === "string") {
      return body.error_description;
    }
    if (typeof body?.message === "string") return body.message;
  }
  return "Something went wrong. Try again.";
}

function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

/** Every client, newest first, with whether each may call the API. */
export async function listClients(
  ctx: ClientContext,
): Promise<ClientResult<ClientSummary[]>> {
  try {
    const clients =
      (await ctx.api.getOAuthClients({ headers: ctx.headers })) ?? [];
    const linked = new Set(
      (
        await ctx.db
          .select({ clientId: providerOauthClientResource.clientId })
          .from(providerOauthClientResource)
          .where(eq(providerOauthClientResource.resourceId, ctx.apiAudience))
      ).map((row) => row.clientId),
    );
    const value = clients
      .map((c) => ({
        clientId: c.client_id,
        name: c.client_name ?? c.client_id,
        kind: kindOf(c),
        redirectUris: c.redirect_uris,
        postLogoutRedirectUris: c.post_logout_redirect_uris ?? [],
        apiAccess: linked.has(c.client_id),
        refreshTokens: c.grant_types?.includes("refresh_token") ?? false,
        disabled: c.disabled ?? false,
        issuedAt: c.client_id_issued_at ?? 0,
      }))
      .sort((a, b) => b.issuedAt - a.issuedAt)
      .map(({ issuedAt: _issuedAt, ...summary }) => summary);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

/**
 * Registers a client. Returns its id, and its secret for a web app, which
 * is shown once and can't be read again.
 */
export async function createClient(
  ctx: ClientContext,
  input: unknown,
): Promise<ClientResult<{ clientId: string; clientSecret?: string }>> {
  const parsed = createInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const v = parsed.data;
  const problem = checkUris(
    [...v.redirectUris, ...v.postLogoutRedirectUris],
    v.kind,
    ctx.allowLocalhostRedirects,
  );
  if (problem) return { ok: false, error: problem };

  const native = v.kind === "native";
  const refresh = native && v.staysSignedIn;
  try {
    const created = await ctx.api.adminCreateOAuthClient({
      headers: ctx.headers,
      body: {
        client_name: v.name,
        redirect_uris: v.redirectUris,
        // The plugin refuses an empty list.
        ...(v.postLogoutRedirectUris.length > 0 && {
          post_logout_redirect_uris: v.postLogoutRedirectUris,
        }),
        application_type: native ? "native" : "web",
        token_endpoint_auth_method:
          v.kind === "web" ? "client_secret_basic" : "none",
        grant_types: refresh
          ? ["authorization_code", "refresh_token"]
          : ["authorization_code"],
        response_types: ["code"],
        scope: [...BASE_SCOPES, ...(refresh ? ["offline_access"] : [])].join(
          " ",
        ),
        // Any app on a phone can claim a private-use scheme, so a mobile
        // app shows the consent page on first sign-in.
        skip_consent: !native,
        enable_end_session: true,
        require_pkce: true,
        resources: v.apiAccess ? [ctx.apiAudience] : [],
      },
    });
    return {
      ok: true,
      value: {
        clientId: created.client_id,
        clientSecret: created.client_secret ?? undefined,
      },
    };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

/** Changes a client's addresses, API access, or whether it is disabled. */
export async function updateClient(
  ctx: ClientContext,
  input: unknown,
): Promise<ClientResult> {
  const parsed = updateInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const v = parsed.data;
  try {
    const current = await ctx.api.getOAuthClient({
      headers: ctx.headers,
      query: { client_id: v.clientId },
    });
    const problem = checkUris(
      [...(v.redirectUris ?? []), ...(v.postLogoutRedirectUris ?? [])],
      kindOf(current),
      ctx.allowLocalhostRedirects,
    );
    if (problem) return { ok: false, error: problem };

    const update = {
      ...(v.redirectUris && { redirect_uris: v.redirectUris }),
      ...(v.postLogoutRedirectUris && {
        post_logout_redirect_uris: v.postLogoutRedirectUris,
      }),
      ...(v.disabled !== undefined && { disabled: v.disabled }),
    };
    if (Object.keys(update).length > 0) {
      await ctx.api.adminUpdateOAuthClient({
        headers: ctx.headers,
        body: { client_id: v.clientId, update },
      });
    }
    if (v.apiAccess !== undefined) {
      const params = { identifier: ctx.apiAudience, client_id: v.clientId };
      if (v.apiAccess) {
        await ctx.api.adminLinkClientResource({ headers: ctx.headers, params });
      } else {
        await ctx.api.adminUnlinkClientResource({
          headers: ctx.headers,
          params,
        });
      }
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

/** Issues a web app a new secret, shown once; the old one stops working. */
export async function rotateClientSecret(
  ctx: ClientContext,
  clientId: unknown,
): Promise<ClientResult<{ clientSecret: string }>> {
  const parsed = clientIdInput.safeParse(clientId);
  if (!parsed.success) return { ok: false, error: "Choose an app." };
  try {
    const rotated = await ctx.api.rotateClientSecret({
      headers: ctx.headers,
      body: { client_id: parsed.data },
    });
    if (!rotated.client_secret) {
      return { ok: false, error: "Only web apps have a secret." };
    }
    return { ok: true, value: { clientSecret: rotated.client_secret } };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

/** Deletes a client, so it can no longer sign anyone in. */
export async function deleteClient(
  ctx: ClientContext,
  clientId: unknown,
): Promise<ClientResult> {
  const parsed = clientIdInput.safeParse(clientId);
  if (!parsed.success) return { ok: false, error: "Choose an app." };
  try {
    await ctx.api.deleteOAuthClient({
      headers: ctx.headers,
      body: { client_id: parsed.data },
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}
