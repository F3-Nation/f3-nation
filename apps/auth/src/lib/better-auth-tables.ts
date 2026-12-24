// The Drizzle definitions of the tables behind AUTH_USE_BETTER_AUTH. Those
// tables are no longer in the database: the OpenID Connect provider uses the
// auth.provider_* tables in @acme/db instead. This code path stays off, and
// the tests drive it through memoryAdapter or a mock Drizzle client, so the
// definitions only keep it compiling until the provider replaces this app.
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

import { users } from "@acme/db/schema/schema";

const authProviderSchema = pgSchema("auth");

export const betterAuthUser = authProviderSchema.table(
  "better_auth_user",
  {
    id: text().primaryKey().notNull(),
    name: text().notNull(),
    email: text().notNull(),
    emailVerified: boolean("email_verified").default(false).notNull(),
    image: text(),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    f3UserId: integer("f3_user_id").generatedAlwaysAs(sql`(id)::integer`),
  },
  (table) => [
    unique("better_auth_user_email_key").on(table.email),
    unique("better_auth_user_f3_user_id_key").on(table.f3UserId),
    check(
      "better_auth_user_id_is_canonical_integer",
      sql`${table.id} ~ '^[1-9][0-9]*$'`,
    ),
    foreignKey({
      columns: [table.f3UserId],
      foreignColumns: [users.id],
      name: "better_auth_user_f3_user_id_fkey",
    }).onDelete("cascade"),
  ],
);

export const betterAuthSession = authProviderSchema.table(
  "better_auth_session",
  {
    id: text().primaryKey().notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    token: text().notNull(),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => betterAuthUser.id, { onDelete: "cascade" }),
  },
  (table) => [unique("better_auth_session_token_key").on(table.token)],
);

export const betterAuthAccount = authProviderSchema.table(
  "better_auth_account",
  {
    id: text().primaryKey().notNull(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => betterAuthUser.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      mode: "date",
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      mode: "date",
    }),
    scope: text(),
    password: text(),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
);

export const betterAuthVerification = authProviderSchema.table(
  "better_auth_verification",
  {
    id: text().primaryKey().notNull(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
);

export const betterAuthJwks = authProviderSchema.table("better_auth_jwks", {
  id: text().primaryKey().notNull(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: timestamp("created_at", { mode: "date" })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
  expiresAt: timestamp("expires_at", { mode: "date" }),
  alg: text(),
  crv: text(),
});

export const betterAuthOauthClient = authProviderSchema.table(
  "better_auth_oauth_client",
  {
    id: text().primaryKey().notNull(),
    clientId: text("client_id").notNull(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: boolean(),
    skipConsent: boolean("skip_consent"),
    enableEndSession: boolean("enable_end_session"),
    subjectType: text("subject_type"),
    scopes: text().array(),
    clientCredentialsScopes: text("client_credentials_scopes").array(),
    userId: text("user_id").references(() => betterAuthUser.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { mode: "date" }),
    updatedAt: timestamp("updated_at", { mode: "date" }),
    name: text(),
    uri: text(),
    icon: text(),
    contacts: text().array(),
    tos: text(),
    policy: text(),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").array().notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: boolean(
      "backchannel_logout_session_required",
    ),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text(),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types").array(),
    responseTypes: text("response_types").array(),
    requirePKCE: boolean("require_pkce"),
    dpopBoundAccessTokens: boolean("dpop_bound_access_tokens"),
    referenceId: text("reference_id"),
    metadata: jsonb(),
  },
  (table) => [
    unique("better_auth_oauth_client_client_id_key").on(table.clientId),
  ],
);

export const betterAuthOauthResource = authProviderSchema.table(
  "better_auth_oauth_resource",
  {
    id: text().primaryKey().notNull(),
    identifier: text().notNull(),
    name: text().notNull(),
    accessTokenTtl: integer("access_token_ttl"),
    refreshTokenTtl: integer("refresh_token_ttl"),
    signingAlgorithm: text("signing_algorithm"),
    signingKeyId: text("signing_key_id"),
    allowedScopes: text("allowed_scopes").array(),
    customClaims: jsonb("custom_claims"),
    dpopBoundAccessTokensRequired: boolean("dpop_bound_access_tokens_required"),
    disabled: boolean(),
    createdAt: timestamp("created_at", { mode: "date" }),
    updatedAt: timestamp("updated_at", { mode: "date" }),
    policyVersion: integer("policy_version"),
    metadata: jsonb(),
  },
  (table) => [
    unique("better_auth_oauth_resource_identifier_key").on(table.identifier),
  ],
);

export const betterAuthOauthClientResource = authProviderSchema.table(
  "better_auth_oauth_client_resource",
  {
    id: text().primaryKey().notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => betterAuthOauthClient.clientId, {
        onDelete: "cascade",
      }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => betterAuthOauthResource.identifier, {
        onDelete: "cascade",
      }),
    metadata: jsonb(),
    createdAt: timestamp("created_at", { mode: "date" }),
  },
);

export const betterAuthOauthRefreshToken = authProviderSchema.table(
  "better_auth_oauth_refresh_token",
  {
    id: text().primaryKey().notNull(),
    token: text().notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => betterAuthOauthClient.clientId),
    sessionId: text("session_id").references(() => betterAuthSession.id, {
      onDelete: "set null",
    }),
    userId: text("user_id")
      .notNull()
      .references(() => betterAuthUser.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text().array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    expiresAt: timestamp("expires_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" }),
    revoked: timestamp({ mode: "date" }),
    rotatedAt: timestamp("rotated_at", { mode: "date" }),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: timestamp("rotation_replay_expires_at", {
      mode: "date",
    }),
    authTime: timestamp("auth_time", { mode: "date" }),
    confirmation: jsonb(),
    scopes: text().array().notNull(),
  },
  (table) => [
    unique("better_auth_oauth_refresh_token_token_key").on(table.token),
  ],
);

export const betterAuthOauthAccessToken = authProviderSchema.table(
  "better_auth_oauth_access_token",
  {
    id: text().primaryKey().notNull(),
    token: text(),
    clientId: text("client_id")
      .notNull()
      .references(() => betterAuthOauthClient.clientId),
    sessionId: text("session_id").references(() => betterAuthSession.id, {
      onDelete: "set null",
    }),
    userId: text("user_id").references(() => betterAuthUser.id, {
      onDelete: "cascade",
    }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text().array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: text("refresh_id").references(
      () => betterAuthOauthRefreshToken.id,
    ),
    expiresAt: timestamp("expires_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" }),
    revoked: timestamp({ mode: "date" }),
    confirmation: jsonb(),
    scopes: text().array().notNull(),
  },
  (table) => [
    unique("better_auth_oauth_access_token_token_key").on(table.token),
  ],
);

export const betterAuthOauthConsent = authProviderSchema.table(
  "better_auth_oauth_consent",
  {
    id: text().primaryKey().notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => betterAuthOauthClient.clientId),
    userId: text("user_id").references(() => betterAuthUser.id, {
      onDelete: "cascade",
    }),
    referenceId: text("reference_id"),
    resources: text().array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text().array().notNull(),
    createdAt: timestamp("created_at", { mode: "date" }),
    updatedAt: timestamp("updated_at", { mode: "date" }),
  },
);

export const betterAuthOauthClientAssertion = authProviderSchema.table(
  "better_auth_oauth_client_assertion",
  {
    id: text().primaryKey().notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
  },
);
