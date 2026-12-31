import type { OrgType, UserRole } from "./enums";

export interface PermissionDefinition {
  /** The stable id, in `resource.action` form. */
  readonly name: string;
  readonly displayName: string;
  readonly description: string;
}

/**
 * What the API checks before an action. Code asks for a permission; people and
 * API keys are given roles, and each role is a named bundle of permissions.
 * `displayName` and `description` are shown to API users. Every entry is
 * permanent API surface: splitting one later is cheap, merging two is not.
 */
export const Permission = {
  EntitiesManage: {
    name: "entities.manage",
    displayName: "Manage entities",
    description:
      "Create, edit and delete orgs, locations, events and other records.",
  },
  SecurityManage: {
    name: "security.manage",
    displayName: "Manage security",
    description: "Give and remove roles, and manage API keys.",
  },
  MessagesSend: {
    name: "messages.send",
    displayName: "Send messages",
    description: "Send and edit Slack messages through the API.",
  },
  PiiRead: {
    name: "pii.read",
    displayName: "Read personal information",
    description: "See people's personal information, such as email addresses.",
  },
  UsersActFor: {
    name: "users.act_for",
    displayName: "Act for users",
    description:
      "Call the API on behalf of an F3 user, with that user's own permissions. Only for an API key, and only on procedures that accept it.",
  },
  StravaCredentials: {
    name: "strava.credentials",
    displayName: "Manage Strava connections",
    description:
      "Store and refresh an F3 user's Strava connection. Only for an API key, and only on F3 Nation.",
  },
  AchievementsAwardBulk: {
    name: "achievements.award_bulk",
    displayName: "Award achievements in bulk",
    description:
      "Read the automatic achievement rules and save the awards users earned. Only for an API key, and only on F3 Nation.",
  },
} as const satisfies Record<string, PermissionDefinition>;

export type Permission = (typeof Permission)[keyof typeof Permission];

/** The permissions each role includes, exhaustive over `UserRole`. */
export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  admin: [
    Permission.EntitiesManage,
    Permission.SecurityManage,
    Permission.MessagesSend,
    Permission.PiiRead,
  ],
  editor: [Permission.EntitiesManage, Permission.PiiRead],
  user: [],
  password_manager: [],
  password_reader: [],
  // Granted only to API keys, never to people, and no other role includes it,
  // so `admin` never implies acting for users.
  act_for_users: [Permission.UsersActFor],
  // Granted only to API keys and only on F3 Nation, never to people. No other
  // role includes it, so `admin` never implies it.
  strava_credentials: [Permission.StravaCredentials],
  // Granted only to API keys and only on F3 Nation, never to people. No other
  // role includes it, so `admin` never implies it.
  achievement_awards: [Permission.AchievementsAwardBulk],
};

/**
 * Roles that open only their own endpoints, for a job or app calling as
 * itself. Only an API key can hold one, and only on F3 Nation. That grant must
 * not make a key read as nation-wide, or as signed in, anywhere else.
 */
export const SERVICE_ROLES = [
  "strava_credentials",
  "achievement_awards",
] as const satisfies readonly UserRole[];

export type ServiceRole = (typeof SERVICE_ROLES)[number];

/** Accepts any string: a role name read from the database may be unknown. */
export const isServiceRole = (roleName: string): roleName is ServiceRole =>
  (SERVICE_ROLES as readonly string[]).includes(roleName);

/**
 * False for a role name that isn't in `ROLE_PERMISSIONS`. A session's role
 * names come from the database, which can hold a role this build has no
 * entry for.
 */
export const roleHasPermission = (
  roleName: UserRole,
  permission: Permission,
): boolean =>
  Object.hasOwn(ROLE_PERMISSIONS, roleName) &&
  ROLE_PERMISSIONS[roleName].some(({ name }) => name === permission.name);

/**
 * The org types a role can be given on. A role not listed here can be given on
 * an org of any type. The API refuses a grant outside these types, and the
 * admin site offers each role only where it is allowed.
 */
export const ROLE_ORG_TYPES: Partial<Record<UserRole, readonly OrgType[]>> = {
  // The password vault keeps one collection per region.
  password_manager: ["region"],
  password_reader: ["region"],
  // One Strava connection store for the whole nation.
  strava_credentials: ["nation"],
  // The bulk award endpoints cover only nation-wide achievements.
  achievement_awards: ["nation"],
};

/** True when `roleName` can be given on an org of type `orgType`. */
export const roleAllowedOnOrgType = (
  roleName: UserRole,
  orgType: OrgType,
): boolean => {
  const allowed = Object.hasOwn(ROLE_ORG_TYPES, roleName)
    ? ROLE_ORG_TYPES[roleName]
    : undefined;
  return allowed === undefined || allowed.includes(orgType);
};
