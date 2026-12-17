/**
 * The public tables a dev snapshot holds. The staging-refresh job
 * (tooling/scripts) exports exactly these, and `pnpm db:load:snapshot`
 * truncates and loads only these, so a replaced snapshot can't empty or
 * refill any other table. Adding a table here publishes it to a public
 * bucket: every column it has must already be in obfuscate-db.columns.txt.
 */
export const SNAPSHOT_TABLES = [
  "orgs",
  "locations",
  "events",
  "event_types",
  "event_tags",
  "positions",
  "achievements",
  "users",
  "events_x_event_types",
  "event_tags_x_events",
  "roles",
  "permissions",
  "roles_x_permissions",
  "roles_x_users_x_org",
  "positions_x_orgs_x_users",
  "event_instances",
  "event_instances_x_event_types",
  "event_tags_x_event_instances",
  "attendance",
  "achievements_x_users",
].map((t) => `public.${t}`);
