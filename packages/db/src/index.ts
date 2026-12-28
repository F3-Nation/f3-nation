import {
  achievements,
  apiKeys,
  attendance,
  authAccounts,
  authSessions,
  authVerificationSends,
  authVerificationTokens,
  betterAuthOauthClient,
  betterAuthSession,
  betterAuthUser,
  emailMfaCodes,
  eventInstances,
  eventInstancesXEventTypes,
  events,
  eventsXEventTypes,
  eventTags,
  eventTagsXEvents,
  eventTagsXEventInstances,
  eventTypes,
  locations,
  oauthAccessTokens,
  oauthAuthorizationCodes,
  oauthClients,
  oauthRefreshTokens,
  orgs,
  orgsXSlackSpaces,
  permissions,
  positions,
  positionsXOrgsXUsers,
  roles,
  rolesXApiKeysXOrg,
  rolesXPermissions,
  rolesXUsersXOrg,
  slackSpaces,
  slackUsers,
  updateRequests,
  users,
  userStravaCredentials,
} from "../drizzle/schema";

export const schema = {
  achievements,
  attendance,
  apiKeys,
  authAccounts,
  authSessions,
  authVerificationSends,
  authVerificationTokens,
  events,
  eventInstances,
  eventInstancesXEventTypes,
  eventTags,
  eventTagsXEvents,
  eventTagsXEventInstances,
  eventTypes,
  eventsXEventTypes,
  locations,
  orgs,
  permissions,
  positions,
  positionsXOrgsXUsers,
  roles,
  rolesXApiKeysXOrg,
  rolesXPermissions,
  rolesXUsersXOrg,
  slackSpaces,
  slackUsers,
  orgsXSlackSpaces,
  updateRequests,
  users,
  userStravaCredentials,
};

/** Auth schema tables (auth.*) — kept separate to avoid name collisions */
export const authSchema = {
  betterAuthOauthClient,
  betterAuthSession,
  betterAuthUser,
  emailMfaCodes,
  oauthAccessTokens,
  oauthAuthorizationCodes,
  oauthClients,
  oauthRefreshTokens,
};

export * from "drizzle-orm";

/**
 * SQLSTATE the `users` trigger raises when an insert or email change uses a
 * retired email (migration 0052).
 */
export const RETIRED_EMAIL_SQLSTATE = "F3R01";
export { getUserRoles } from "./queries/roles";
export type { UserRoleRow } from "./queries/roles";

export {
  auditContext,
  auditSettingsSql,
  runWithAuditContext,
  toAuditUserId,
  withAuditContext,
} from "./utils/audit-context";
export type { AuditContext } from "./utils/audit-context";
