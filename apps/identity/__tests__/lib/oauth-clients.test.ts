import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq, sql } from "@acme/db";
import {
  orgs,
  providerOauthClient,
  providerOauthClientResource,
  roles,
  rolesXUsersXOrg,
  users,
} from "@acme/db/schema/schema";

import type { ClientContext } from "~/lib/oauth-clients";
import { NATION_CLIENT_REFERENCE } from "~/lib/client-access";
import {
  createClient,
  deleteClient,
  listClients,
  redirectUriProblem,
  rotateClientSecret,
  updateClient,
} from "~/lib/oauth-clients";
import { saveOnboarding } from "~/lib/onboarding";
import type { TestProvider } from "../support/provider";
import {
  API_AUDIENCE,
  authorizeUrl,
  BASE_URL,
  createTestProvider,
  pkce,
  REDIRECT_URI,
} from "../support/provider";

const DW_REDIRECT = "com.digitalweinke.f3nationapp:/oauth2redirect";

let provider: TestProvider;
let regionId: number;
let emailCounter = 0;
const newEmail = () => `clients${++emailCounter}-${Date.now()}@example.com`;

async function roleId(name: "admin" | "editor") {
  await provider.db.insert(roles).values({ name }).onConflictDoNothing();
  const [row] = await provider.db
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.name, name));
  return row!.id;
}

beforeAll(async () => {
  provider = createTestProvider();
  // isNationAdmin requires the admin role on org 1, named F3 Nation. The
  // provider tests share one database, so org 1 may already be another
  // file's region; take it over and keep the id sequence past it.
  await provider.db
    .insert(orgs)
    .values({ id: 1, name: "F3 Nation", orgType: "nation", isActive: true })
    .onConflictDoUpdate({
      target: orgs.id,
      set: { name: "F3 Nation", orgType: "nation", parentId: null },
    });
  await provider.db.execute(
    sql`SELECT setval(pg_get_serial_sequence('orgs', 'id'), (SELECT max(id) FROM orgs))`,
  );
  const [region] = await provider.db
    .insert(orgs)
    .values({ name: "Clients Region", orgType: "region", isActive: true })
    .returning({ id: orgs.id });
  regionId = region!.id;
});

afterAll(async () => {
  await provider.close();
});

/** Signs in a new, onboarded user holding `role` on `orgId`, if given. */
async function member(role?: { name: "admin" | "editor"; orgId: number }) {
  const email = newEmail();
  const { cookie } = await provider.signIn(email);
  const [row] = await provider.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email));
  const userId = row!.id;
  await saveOnboarding(provider.db, userId, {
    firstName: "Pat",
    lastName: "Smith",
  });
  if (role) {
    await provider.db.insert(rolesXUsersXOrg).values({
      userId,
      orgId: role.orgId,
      roleId: await roleId(role.name),
    });
  }
  const ctx: ClientContext = {
    api: provider.auth.api,
    db: provider.db,
    headers: new Headers({ cookie, origin: BASE_URL }),
    apiAudience: API_AUDIENCE,
    allowLocalhostRedirects: true,
  };
  return { ctx, cookie, userId };
}

const nationAdmin = () => member({ name: "admin", orgId: 1 });

const webApp = {
  name: "Test web app",
  kind: "web",
  redirectUris: [REDIRECT_URI],
  postLogoutRedirectUris: [`${REDIRECT_URI}/signed-out`],
  apiAccess: true,
} as const;

async function storedClient(clientId: string) {
  const [row] = await provider.db
    .select()
    .from(providerOauthClient)
    .where(eq(providerOauthClient.clientId, clientId));
  return row!;
}

async function apiLinks(clientId: string) {
  const rows = await provider.db
    .select({ resourceId: providerOauthClientResource.resourceId })
    .from(providerOauthClientResource)
    .where(eq(providerOauthClientResource.clientId, clientId));
  return rows.map((r) => r.resourceId);
}

/** Starts an authorization request for the API; returns where it redirects. */
async function authorizeForApi(cookie: string, clientId: string) {
  const res = await provider.request(
    authorizeUrl({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      scope: "openid profile email",
      state: "s1",
      code_challenge: pkce().challenge,
      code_challenge_method: "S256",
      resource: API_AUDIENCE,
    }),
    { cookie },
  );
  expect(res.status).toBe(302);
  return new URL(res.headers.get("location")!, BASE_URL);
}

describe("a nation admin", () => {
  it("creates a web app owned by the F3 Nation, with a secret shown once", async () => {
    const { ctx } = await nationAdmin();
    const created = await createClient(ctx, webApp);
    if (!created.ok) throw new Error(created.error);
    expect(created.value.clientSecret).toMatch(/^\S{32,}$/);

    const row = await storedClient(created.value.clientId);
    expect(row).toMatchObject({
      name: "Test web app",
      referenceId: NATION_CLIENT_REFERENCE,
      userId: null,
      tokenEndpointAuthMethod: "client_secret_basic",
      applicationType: "web",
      grantTypes: ["authorization_code"],
      scopes: ["openid", "profile", "email"],
      skipConsent: true,
      enableEndSession: true,
      requirePKCE: true,
    });
    expect(row.clientSecret).not.toBe(created.value.clientSecret);
    expect(await apiLinks(created.value.clientId)).toEqual([API_AUDIENCE]);
  });

  it("sees and manages a client another nation admin created", async () => {
    const first = await nationAdmin();
    const created = await createClient(first.ctx, webApp);
    if (!created.ok) throw new Error(created.error);
    const { clientId } = created.value;

    const second = await nationAdmin();
    const listed = await listClients(second.ctx);
    if (!listed.ok) throw new Error(listed.error);
    expect(listed.value.find((c) => c.clientId === clientId)).toEqual({
      clientId,
      name: "Test web app",
      kind: "web",
      redirectUris: [REDIRECT_URI],
      postLogoutRedirectUris: [`${REDIRECT_URI}/signed-out`],
      apiAccess: true,
      refreshTokens: false,
      disabled: false,
    });

    const rotated = await rotateClientSecret(second.ctx, clientId);
    if (!rotated.ok) throw new Error(rotated.error);
    expect(rotated.value.clientSecret).not.toBe(created.value.clientSecret);
  });

  it("edits addresses, disables and enables, and deletes", async () => {
    const { ctx } = await nationAdmin();
    const created = await createClient(ctx, webApp);
    if (!created.ok) throw new Error(created.error);
    const { clientId } = created.value;

    expect(
      await updateClient(ctx, {
        clientId,
        redirectUris: ["https://app.example.org/api/auth/callback"],
        postLogoutRedirectUris: ["https://app.example.org/"],
        disabled: true,
      }),
    ).toEqual({ ok: true });
    expect(await storedClient(clientId)).toMatchObject({
      redirectUris: ["https://app.example.org/api/auth/callback"],
      postLogoutRedirectUris: ["https://app.example.org/"],
      disabled: true,
    });

    expect(await updateClient(ctx, { clientId, disabled: false })).toEqual({
      ok: true,
    });
    expect((await storedClient(clientId)).disabled).toBe(false);

    expect(await deleteClient(ctx, clientId)).toEqual({ ok: true });
    const listed = await listClients(ctx);
    if (!listed.ok) throw new Error(listed.error);
    expect(listed.value.some((c) => c.clientId === clientId)).toBe(false);
  });

  it("decides whether a client may get a token for the API", async () => {
    const { ctx, cookie } = await nationAdmin();
    const created = await createClient(ctx, {
      ...webApp,
      kind: "browser",
      apiAccess: false,
    });
    if (!created.ok) throw new Error(created.error);
    const { clientId } = created.value;
    expect(created.value.clientSecret).toBeUndefined();

    const refused = await authorizeForApi(cookie, clientId);
    expect(refused.searchParams.get("error")).toBe("invalid_target");

    expect(await updateClient(ctx, { clientId, apiAccess: true })).toEqual({
      ok: true,
    });
    const allowed = await authorizeForApi(cookie, clientId);
    expect(allowed.searchParams.get("error")).toBeNull();
    expect(allowed.searchParams.get("code")).toBeTruthy();

    expect(await updateClient(ctx, { clientId, apiAccess: false })).toEqual({
      ok: true,
    });
    expect(await apiLinks(clientId)).toEqual([]);
  });

  it("registers a mobile app with its private-use redirect, consent and refresh tokens", async () => {
    const { ctx } = await nationAdmin();
    const created = await createClient(ctx, {
      name: "Digital Weinke",
      kind: "native",
      redirectUris: [DW_REDIRECT],
      apiAccess: true,
      staysSignedIn: true,
    });
    if (!created.ok) throw new Error(created.error);
    expect(created.value.clientSecret).toBeUndefined();
    expect(await storedClient(created.value.clientId)).toMatchObject({
      tokenEndpointAuthMethod: "none",
      applicationType: "native",
      redirectUris: [DW_REDIRECT],
      grantTypes: ["authorization_code", "refresh_token"],
      scopes: ["openid", "profile", "email", "offline_access"],
      skipConsent: false,
      requirePKCE: true,
    });
  });

  it("registers a mobile app without refresh tokens unless asked", async () => {
    const { ctx } = await nationAdmin();
    const created = await createClient(ctx, {
      name: "Loopback app",
      kind: "native",
      redirectUris: ["http://127.0.0.1:7777/callback"],
      apiAccess: false,
    });
    if (!created.ok) throw new Error(created.error);
    expect(await storedClient(created.value.clientId)).toMatchObject({
      grantTypes: ["authorization_code"],
      scopes: ["openid", "profile", "email"],
    });
  });

  it.each([
    [
      "a browser app that stays signed in",
      { kind: "browser", staysSignedIn: true },
      "Only mobile apps can stay signed in on their own.",
    ],
    [
      "a web app with a private-use redirect",
      { redirectUris: [DW_REDIRECT] },
      `${DW_REDIRECT}: must start with https://.`,
    ],
    [
      "a wildcard redirect",
      { redirectUris: ["https://*.example.org/cb"] },
      "https://*.example.org/cb: wildcards aren't allowed.",
    ],
    [
      "a post-logout address over http",
      { postLogoutRedirectUris: ["http://app.example.org/"] },
      "http://app.example.org/: must start with https://.",
    ],
    ["no redirect URI", { redirectUris: [] }, "Add at least one redirect URI."],
    ["no name", { name: "  " }, "Give the app a name."],
  ])("refuses %s and saves nothing", async (_label, overrides, error) => {
    const { ctx } = await nationAdmin();
    const name = `refused-${Date.now()}-${emailCounter}`;
    expect(await createClient(ctx, { ...webApp, name, ...overrides })).toEqual({
      ok: false,
      error,
    });
    const rows = await provider.db
      .select({ id: providerOauthClient.id })
      .from(providerOauthClient)
      .where(eq(providerOauthClient.name, name));
    expect(rows).toEqual([]);
  });

  it("can't rotate a secret a public app doesn't have", async () => {
    const { ctx } = await nationAdmin();
    const created = await createClient(ctx, { ...webApp, kind: "browser" });
    if (!created.ok) throw new Error(created.error);
    const rotated = await rotateClientSecret(ctx, created.value.clientId);
    expect(rotated.ok).toBe(false);
  });
});

describe("anyone who is not a nation admin", () => {
  let clientId: string;

  beforeAll(async () => {
    const { ctx } = await nationAdmin();
    const created = await createClient(ctx, webApp);
    if (!created.ok) throw new Error(created.error);
    clientId = created.value.clientId;
  });

  const notAllowed = { ok: false, error: "You're not allowed to manage apps." };

  it.each([
    ["a region admin", () => member({ name: "admin", orgId: regionId })],
    ["a nation editor", () => member({ name: "editor", orgId: 1 })],
    ["a plain member", () => member()],
  ])("is refused every action: %s", async (_label, who) => {
    const { ctx, cookie } = await who();
    expect(await listClients(ctx)).toEqual(notAllowed);
    expect(await createClient(ctx, webApp)).toEqual(notAllowed);
    expect(await updateClient(ctx, { clientId, disabled: true })).toEqual(
      notAllowed,
    );
    expect(await updateClient(ctx, { clientId, apiAccess: false })).toEqual(
      notAllowed,
    );
    expect(await rotateClientSecret(ctx, clientId)).toEqual(notAllowed);
    expect(await deleteClient(ctx, clientId)).toEqual(notAllowed);

    // The plugin's own endpoints refuse them too.
    for (const [path, init] of [
      ["/oauth2/get-clients", {}],
      [`/oauth2/get-client?client_id=${clientId}`, {}],
      ["/oauth2/create-client", { json: { redirect_uris: [REDIRECT_URI] } }],
      ["/oauth2/delete-client", { json: { client_id: clientId } }],
      ["/oauth2/client/rotate-secret", { json: { client_id: clientId } }],
    ] as const) {
      const res = await provider.request(path, { ...init, cookie });
      expect({ path, status: res.status }).toEqual({ path, status: 401 });
    }

    expect(await storedClient(clientId)).toMatchObject({
      disabled: false,
      name: "Test web app",
    });
    expect(await apiLinks(clientId)).toEqual([API_AUDIENCE]);
  });

  it("is refused when signed out", async () => {
    const ctx: ClientContext = {
      api: provider.auth.api,
      db: provider.db,
      headers: new Headers({ origin: BASE_URL }),
      apiAudience: API_AUDIENCE,
      allowLocalhostRedirects: true,
    };
    expect(await listClients(ctx)).toEqual(notAllowed);
    expect(await createClient(ctx, webApp)).toEqual(notAllowed);
  });
});

describe("redirectUriProblem", () => {
  it.each([
    ["https://app.example.org/cb", "web"],
    ["https://app.example.org/cb", "browser"],
    ["https://app.example.org/cb", "native"],
    [DW_REDIRECT, "native"],
    ["http://127.0.0.1:7777/cb", "native"],
    ["http://[::1]:7777/cb", "native"],
  ] as const)("accepts %s for a %s app", (uri, kind) => {
    expect(redirectUriProblem(uri, kind, false)).toBeNull();
  });

  it("accepts http://localhost only when local redirects are allowed", () => {
    expect(
      redirectUriProblem("http://localhost:3000/cb", "web", true),
    ).toBeNull();
    expect(redirectUriProblem("http://localhost:3000/cb", "web", false)).toBe(
      "http://localhost:3000/cb: must start with https://.",
    );
  });

  it.each([
    ["not a url", "web", "not a url: not a full address."],
    [
      "https://app.example.org/cb#x",
      "web",
      "https://app.example.org/cb#x: remove the # part.",
    ],
    [
      "https://me:pw@app.example.org/cb",
      "web",
      "https://me:pw@app.example.org/cb: remove the user name.",
    ],
    [
      "https://localhost/cb",
      "native",
      "https://localhost/cb: a mobile app's loopback address uses http.",
    ],
    [
      "http://app.example.org/cb",
      "native",
      "http://app.example.org/cb: must start with https://.",
    ],
    [
      "myapp:/cb",
      "native",
      "myapp:/cb: a mobile app's scheme is a reverse domain name, such as com.example.app:/callback.",
    ],
    [DW_REDIRECT, "browser", `${DW_REDIRECT}: must start with https://.`],
  ] as const)("refuses %s for a %s app", (uri, kind, problem) => {
    expect(redirectUriProblem(uri, kind, false)).toBe(problem);
  });
});

describe("errors from the provider", () => {
  /** A context whose provider calls all throw `error`. */
  function failingContext(error: unknown): ClientContext {
    const fail = async () => {
      // Errors are read by shape, so a plain object stands in for APIError.
      throw error;
    };
    return {
      api: {
        getOAuthClients: fail,
        getOAuthClient: fail,
        adminCreateOAuthClient: fail,
        rotateClientSecret: fail,
        deleteOAuthClient: fail,
      } as unknown as ClientContext["api"],
      db: provider.db,
      headers: new Headers(),
      apiAudience: API_AUDIENCE,
      allowLocalhostRedirects: true,
    };
  }

  it.each([
    [{ status: "FORBIDDEN" }, "You're not allowed to manage apps."],
    [{ status: "NOT_FOUND" }, "That app no longer exists."],
    [
      { status: "BAD_REQUEST", body: { error_description: "bad uri" } },
      "bad uri",
    ],
    [{ status: "BAD_REQUEST", body: { message: "too small" } }, "too small"],
    [{ status: "BAD_REQUEST", body: {} }, "Something went wrong. Try again."],
    [new Error("socket hang up"), "Something went wrong. Try again."],
    [null, "Something went wrong. Try again."],
  ])("shows %o as %s", async (error, message) => {
    const ctx = failingContext(error);
    const failed = { ok: false, error: message };
    expect(await listClients(ctx)).toEqual(failed);
    expect(await createClient(ctx, webApp)).toEqual(failed);
    expect(await updateClient(ctx, { clientId: "x", disabled: true })).toEqual(
      failed,
    );
    expect(await rotateClientSecret(ctx, "x")).toEqual(failed);
    expect(await deleteClient(ctx, "x")).toEqual(failed);
  });

  it("says when an app it was asked to edit is gone", async () => {
    const { ctx } = await nationAdmin();
    expect(
      await updateClient(ctx, { clientId: "no-such-client", disabled: true }),
    ).toEqual({ ok: false, error: "That app no longer exists." });
  });

  it("refuses a missing client id before calling the provider", async () => {
    const ctx = failingContext(new Error("should not be called"));
    expect(await rotateClientSecret(ctx, "")).toEqual({
      ok: false,
      error: "Choose an app.",
    });
    expect(await deleteClient(ctx, undefined)).toEqual({
      ok: false,
      error: "Choose an app.",
    });
    expect(await updateClient(ctx, { clientId: "" })).toMatchObject({
      ok: false,
    });
  });

  it("refuses an edit with a bad address before saving", async () => {
    const { ctx } = await nationAdmin();
    const created = await createClient(ctx, webApp);
    if (!created.ok) throw new Error(created.error);
    expect(
      await updateClient(ctx, {
        clientId: created.value.clientId,
        redirectUris: ["http://app.example.org/cb"],
      }),
    ).toEqual({
      ok: false,
      error: "http://app.example.org/cb: must start with https://.",
    });
    expect(
      await updateClient(ctx, {
        clientId: created.value.clientId,
        postLogoutRedirectUris: [],
      }),
    ).toEqual({ ok: false, error: "Keep at least one sign-out address." });
    expect((await storedClient(created.value.clientId)).redirectUris).toEqual([
      REDIRECT_URI,
    ]);
  });

  it("reports a rotation that returns no secret", async () => {
    const ctx = failingContext(null);
    ctx.api = {
      rotateClientSecret: () => Promise.resolve({ client_id: "x" }),
    } as unknown as ClientContext["api"];
    expect(await rotateClientSecret(ctx, "x")).toEqual({
      ok: false,
      error: "Only web apps have a secret.",
    });
  });

  it("fills in what a stored client leaves out", async () => {
    const ctx = failingContext(null);
    ctx.api = {
      getOAuthClients: () =>
        Promise.resolve([
          { client_id: "bare", redirect_uris: [] },
          {
            client_id: "app",
            client_name: "App",
            application_type: "native",
            redirect_uris: [DW_REDIRECT],
            client_id_issued_at: 5,
          },
        ]),
    } as unknown as ClientContext["api"];
    expect(await listClients(ctx)).toEqual({
      ok: true,
      value: [
        {
          clientId: "app",
          name: "App",
          kind: "native",
          redirectUris: [DW_REDIRECT],
          postLogoutRedirectUris: [],
          apiAccess: false,
          refreshTokens: false,
          disabled: false,
        },
        {
          clientId: "bare",
          name: "bare",
          kind: "web",
          redirectUris: [],
          postLogoutRedirectUris: [],
          apiAccess: false,
          refreshTokens: false,
          disabled: false,
        },
      ],
    });

    ctx.api = {
      getOAuthClients: () => Promise.resolve(null),
    } as unknown as ClientContext["api"];
    expect(await listClients(ctx)).toEqual({ ok: true, value: [] });
  });
});
