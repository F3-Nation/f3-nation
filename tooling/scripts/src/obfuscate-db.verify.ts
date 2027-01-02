/**
 * Verification harness for obfuscate-db.ts (F3-65, phase 1).
 *
 * Proves the obfuscator against the LOCAL SANDBOX SEED ONLY — never against
 * real data. It spins up a throwaway dockerized Postgres on port 5434, runs
 * migrations + the local seed, plants synthetic PII fixtures (real-looking
 * emails, phones, tokens, JSON meta), runs the obfuscator WITHOUT
 * --preserve-local-seed, then asserts:
 *
 *   1. No email-shaped string anywhere (public + auth schemas) except
 *      the shared email sink (dev.staging-email-sink+<tag>@f3nation.com).
 *   2. Sessions / verification tokens / OAuth artifacts / api_keys and the
 *      Slack tables (not replicated) are empty.
 *   3. Referential integrity: row counts unchanged for kept tables, and the
 *      same source email maps to the same fake across tables
 *      (users.email <-> update_requests.submitted_by).
 *   4. Free-text scrubbing rewrote the planted backblast email.
 *   5. Audit snapshots, including historical-only PII and OLD values captured
 *      during obfuscation, are discarded without removing audit structures.
 *
 * Usage (from repo root or tooling/scripts):
 *   pnpm -F @acme/scripts obfuscate-db:verify
 *
 * Uses docker (postgres:18) when a daemon is available; otherwise falls back
 * to a throwaway local cluster via initdb/pg_ctl (still localhost:5434, still
 * ephemeral). Cleans up the instance when it finishes.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";

import { checkRestoreScript } from "@acme/db/restore-script-check";

import {
  readColumnSnapshot,
  readTargetColumns,
  unreviewedColumns,
} from "./obfuscate-db.columns";
import { isLoremRich, isLoremText } from "./obfuscate-db.lorem";
import { libpqEnv, quoteIdent, quoteQualified } from "./db-url";
import type { FkEdge } from "./staging-refresh.checks";
import { fkEdges, planKeptFks } from "./staging-refresh.checks";
import {
  PRESERVED_TABLES,
  SNAPSHOT_EMAIL_SINK,
  SNAPSHOT_TABLES,
  SNAPSHOT_WINDOW,
} from "./staging-refresh.config";
import {
  dropFksAndTruncate,
  LOAD_PGOPTIONS,
  LOAD_WITHOUT_TRIGGERS,
  Refusal,
} from "./staging-refresh.load";
import { pgMajor, pgTool } from "./staging-refresh.proc";
import type {
  DeliveryState,
  SnapshotManifest,
} from "./staging-refresh.snapshot";
import {
  assertSnapshotColumnsReviewed,
  deliveryOutcome,
  leakScan,
  publishSnapshot,
  trackDelivery,
  trimSnapshot,
  writeTo,
} from "./staging-refresh.snapshot";

const CONTAINER = "f3-obfuscate-verify-pg";
const PORT = 5434;
const DB_NAME = "f3nation";
// Local dev defaults to the mutable Docker Hub tag (no auth needed). CI sets
// this to the repo's own GHCR mirror (mirror-postgres-image.yml) to dodge
// Docker Hub's shared unauthenticated pull rate limit; that image is
// private, so the CI job logs in to GHCR before this script runs.
const POSTGRES_IMAGE =
  process.env.OBFUSCATE_VERIFY_POSTGRES_IMAGE ?? "postgres:18";
const DATABASE_URL = `postgresql://f3local:f3local@localhost:${PORT}/${DB_NAME}`;

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const KEPT_TABLES = [
  "users",
  "orgs",
  "locations",
  "events",
  "event_instances",
  "attendance",
  "update_requests",
  "positions",
  "event_types",
  "event_tags",
];

const EMPTY_TABLES = [
  "user_strava_credentials",
  "account_merge_request_emails",
  "account_merge_requests",
  "retired_emails",
  "auth_sessions",
  "auth_verification_tokens",
  "auth_accounts",
  "api_keys",
  "orgs_x_slack_spaces",
  "slack_spaces",
  "slack_users",
  "slackbot.f3versary_delivery_runs",
  "slackbot.f3versary_delivery_pages",
  "slackbot.backblast_cross_posts",
  "slackbot.q_lineup_posts",
  "auth.oauth_authorization_codes",
  "auth.oauth_access_tokens",
  "auth.oauth_refresh_tokens",
  "auth.email_mfa_codes",
  "auth.better_auth_oauth_access_token",
  "auth.better_auth_oauth_refresh_token",
  "auth.better_auth_oauth_consent",
  "auth.better_auth_oauth_client_assertion",
  "auth.better_auth_session",
  "auth.better_auth_account",
  "auth.better_auth_verification",
  "auth.better_auth_jwks",
  "identity.oauth_access_token",
  "identity.oauth_refresh_token",
  "identity.oauth_consent",
  "identity.oauth_client_assertion",
  "identity.session",
  "identity.account",
  "identity.verification",
  "identity.jwks",
  "identity.rate_limit",
];

const EMAIL_REGEX = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
// The obfuscator's default --email-sink; every rewritten address is a +tag on it.
const SINK_PREFIX = "dev.staging-email-sink+";
const SINK_SUFFIX = "@f3nation.com";
const SYNTHETIC_LOCATION_DESCRIPTION =
  "Synthetic Runner meets here before sunrise.";
const SYNTHETIC_REQUEST_LOCATION_DESCRIPTION =
  "Synthetic Gardener shares directions to this field.";
const SYNTHETIC_REQUEST_TOKEN = "00000000-0000-4000-8000-000000001061";

function isSinkAddress(email: string): boolean {
  const lower = email.toLowerCase();
  return lower.startsWith(SINK_PREFIX) && lower.endsWith(SINK_SUFFIX);
}
// Retina-image filenames (logo@2x.png) are email-shaped; not PII. Keep this
// in sync with the same guard in obfuscate-db.verify-target.ts.
const IMAGE_DENSITY_SUFFIX = /@\dx\.(?:png|jpe?g|gif|webp|svg)$/i;

function run(cmd: string, args: string[], env?: Record<string, string>) {
  console.log(`\n$ ${cmd} ${args.join(" ")}`);
  const result = spawnSync(cmd, args, {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} exited with ${result.status}`);
  }
}

function docker(args: string[], opts: { allowFail?: boolean } = {}): string {
  try {
    return execFileSync("docker", args, { encoding: "utf8" });
  } catch (error) {
    if (opts.allowFail) return "";
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Throwaway Postgres backends: docker (preferred) or local initdb/pg_ctl
// ---------------------------------------------------------------------------

async function startDockerPostgres(): Promise<() => void> {
  docker(["rm", "-f", CONTAINER], { allowFail: true });
  docker([
    "run",
    "-d",
    "--name",
    CONTAINER,
    "-e",
    "POSTGRES_USER=f3local",
    "-e",
    "POSTGRES_PASSWORD=f3local",
    "-e",
    `POSTGRES_DB=${DB_NAME}`,
    "-p",
    `127.0.0.1:${PORT}:5432`,
    POSTGRES_IMAGE,
  ]);
  for (let i = 0; ; i++) {
    // -h forces TCP: the image's init-time temp server answers on the socket
    // only, then restarts, which would reset the host's first connection.
    const ready = spawnSync("docker", [
      "exec",
      CONTAINER,
      "pg_isready",
      "-h",
      "127.0.0.1",
      "-U",
      "f3local",
      "-d",
      DB_NAME,
    ]);
    if (ready.status === 0) break;
    if (i > 60) throw new Error("Postgres container never became ready");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  console.log(`Postgres (docker) up on :${PORT}`);
  return () => {
    docker(["rm", "-f", CONTAINER], { allowFail: true });
    console.log("Removed docker container.");
  };
}

async function startLocalPostgres(): Promise<() => void> {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "f3-obfuscate-verify-"));
  const logFile = path.join(dataDir, "postgres.log");
  execFileSync(
    "initdb",
    ["-D", dataDir, "-U", "f3local", "-A", "trust", "--no-sync"],
    { stdio: "ignore" },
  );
  execFileSync("pg_ctl", [
    "-D",
    dataDir,
    "-l",
    logFile,
    "-o",
    `-p ${PORT} -c listen_addresses=127.0.0.1 -F`,
    "start",
  ]);
  for (let i = 0; ; i++) {
    const ready = spawnSync("pg_isready", [
      "-h",
      "127.0.0.1",
      "-p",
      String(PORT),
      "-U",
      "f3local",
    ]);
    if (ready.status === 0) break;
    if (i > 60) throw new Error("Local postgres never became ready");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  execFileSync("createdb", [
    "-h",
    "127.0.0.1",
    "-p",
    String(PORT),
    "-U",
    "f3local",
    DB_NAME,
  ]);
  console.log(`Postgres (local initdb, ${dataDir}) up on :${PORT}`);
  return () => {
    spawnSync("pg_ctl", ["-D", dataDir, "-m", "fast", "stop"]);
    try {
      rmSync(dataDir, { recursive: true, force: true });
      console.log("Stopped local postgres and removed its temp data dir.");
    } catch (err) {
      console.error(
        `Stopped local postgres, but failed to remove ${dataDir}:`,
        err,
      );
    }
  };
}

async function startPostgres(): Promise<() => void> {
  const dockerUp =
    spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
  if (dockerUp) return startDockerPostgres();
  const hasInitdb =
    spawnSync("initdb", ["--version"], { stdio: "ignore" }).status === 0;
  if (!hasInitdb) {
    throw new Error(
      "Neither a docker daemon nor local postgres binaries (initdb/pg_ctl) are available.",
    );
  }
  console.log("Docker daemon unavailable — falling back to local initdb.");
  return startLocalPostgres();
}

interface CheckResult {
  name: string;
  pass: boolean;
  detail: string;
}

const results: CheckResult[] = [];

function check(name: string, pass: boolean, detail: string) {
  results.push({ name, pass, detail });
  console.log(`  ${pass ? "PASS" : "FAIL"}  ${name} — ${detail}`);
}

interface PlantedIds {
  userId: number;
  expansionId: number;
  achievementId: number;
  requestId: string;
  privateLocationId: number;
  mixedLocationId: number;
  unusedLocationId: number;
  privateEventId: number;
  inheritedLocationIds: number[];
  inheritedEventIds: number[];
  inheritedInstanceIds: number[];
  inheritedRequestId: string;
  inheritedOrgId: number;
  mixedEventIds: number[];
  mixedInstanceId: number;
  publicParentLocationId: number;
  publicParentEventId: number;
  publicSiblingLocationId: number;
  publicSiblingEventId: number;
  cycleLocationId: number;
  cycleEventId: number;
}

/**
 * An invalidated secret: `revoked:` + 64 hex chars of an unknown input. Not
 * derivable from anything in the row, so `revoked:<id>` (the old scheme's
 * working secret) must not be it.
 */
function secretRevoked(secret: string | null): boolean {
  return !!secret && /^revoked:[0-9a-f]{64}$/.test(secret);
}

async function plantSyntheticPii(sql: postgres.Sql): Promise<PlantedIds> {
  console.log("\nPlanting synthetic PII fixtures...");
  const [region] = await sql<{ id: number }[]>`
    SELECT id FROM orgs WHERE org_type = 'region' ORDER BY id LIMIT 1`;
  const [ao] = await sql<{ id: number }[]>`
    SELECT id FROM orgs WHERE org_type = 'ao' ORDER BY id LIMIT 1`;
  if (!region || !ao) throw new Error("Seed data missing region/ao orgs");

  // A user with every PII field populated. jane@example.com also appears in
  // update_requests.submitted_by to prove cross-table consistency.
  const [user] = await sql<{ id: number }[]>`
    INSERT INTO users (f3_name, first_name, last_name, email, phone,
      avatar_url, emergency_contact, emergency_phone, emergency_notes, meta)
    VALUES ('Bluto', 'Jane', 'Doe', 'jane@example.com', '704-555-1234',
      'https://example.com/jane.jpg', 'John Doe', '704-555-9999',
      'Call john.doe@gmail.com if injured',
      '{"notes": "reach me at jane@example.com"}')
    RETURNING id`;
  if (!user) throw new Error("Failed to insert synthetic user");

  await sql`UPDATE users SET meta = meta || '{"strava_access_token":"synthetic-access","strava_refresh_token":"synthetic-refresh","strava_future":"synthetic-future"}'::jsonb WHERE id = ${user.id}`;
  await sql`INSERT INTO user_strava_credentials (user_id, athlete_id, access_token, refresh_token, expires_at) VALUES (${user.id}, 7000001, 'synthetic-access', 'synthetic-refresh', 2000000000)`;

  const [mergeRequest] = await sql<{ id: number }[]>`
    INSERT INTO account_merge_requests (kept_user_id, expires_at)
    VALUES (${user.id}, now() + interval '14 days') RETURNING id`;
  if (!mergeRequest) throw new Error("Failed to insert synthetic merge");
  await sql`
    INSERT INTO account_merge_request_emails (request_id, old_email,
      decline_token_hash)
    VALUES (${mergeRequest.id}, 'merge.pending@gmail.com', 'synthetic-hash')`;
  await sql`
    INSERT INTO retired_emails (email, retired_into_user_id, request_id)
    VALUES ('merge.retired@gmail.com', ${user.id}, ${mergeRequest.id})`;

  const [expansion] = await sql<{ id: number }[]>`
    INSERT INTO expansions (area, pinned_lat, pinned_lon, user_lat, user_lon,
      interested_in_organizing)
    VALUES ('Synthetic Expansion Field', 35.61234, -80.93456, 35.67891,
      -80.96234, true)
    RETURNING id`;
  if (!expansion) throw new Error("Failed to insert synthetic expansion");
  await sql`
    INSERT INTO expansions_x_users (expansion_id, user_id, notes)
    VALUES (${expansion.id}, ${user.id},
      'Call Synthetic Organizer at 704-555-0199')`;

  const [achievement] = await sql<{ id: number }[]>`
    INSERT INTO achievements (name, description)
    VALUES ('Synthetic Contact Achievement', 'Award contact: jane@example.com')
    RETURNING id`;
  if (!achievement) throw new Error("Failed to insert synthetic achievement");

  // This address no longer exists in the source row. Rewriting current users
  // cannot remove it from OLD/NEW snapshots already held by the audit trigger.
  await sql`
    UPDATE users SET email = 'history.only@example.com' WHERE id = ${user.id}`;
  await sql`
    UPDATE users SET email = 'jane@example.com' WHERE id = ${user.id}`;

  await sql`
    INSERT INTO auth_sessions (session_token, user_id, expires)
    VALUES ('super-secret-session-token', ${user.id}, now() + interval '30 days')`;
  await sql`
    INSERT INTO auth_verification_tokens (identifier, token, expires)
    VALUES ('jane@example.com', 'verification-token-123', now() + interval '1 day')`;
  await sql`
    INSERT INTO auth_accounts (user_id, type, provider, provider_account_id,
      refresh_token, access_token)
    VALUES (${user.id}, 'oauth', 'google', 'google-123',
      'oauth-refresh-secret', 'oauth-access-secret')`;
  await sql`
    INSERT INTO api_keys (key, name, description, owner_id)
    VALUES ('prod-secret-api-key-123', 'Prod Integration', 'secret', ${user.id})`;
  await sql`
    INSERT INTO auth.oauth_access_tokens (token, client_id, user_id, expires_at)
    VALUES ('oauth-at-secret', 'f3-me-local', ${user.id}, now() + interval '1 hour')`;
  await sql`
    INSERT INTO auth.oauth_refresh_tokens (token, client_id, user_id, expires_at)
    VALUES ('oauth-rt-secret', 'f3-me-local', ${user.id}, now() + interval '1 day')`;
  await sql`
    INSERT INTO auth.email_mfa_codes (id, email, code_hash, expires_at)
    VALUES (gen_random_uuid()::text, 'jane@example.com', 'deadbeef',
      now() + interval '10 minutes')`;

  const [request] = await sql<{ id: string }[]>`
    INSERT INTO update_requests (region_id, event_name, request_type,
      submitted_by, event_contact_email, location_contact_email,
      event_description, meta, location_description, ao_website, event_meta,
      token)
    VALUES (${region.id}, 'Test Workout', 'create_event',
      'jane@example.com', 'siteq@hotmail.com', 'ao-contact@yahoo.com',
      'Questions? Ping siteq@hotmail.com',
      '{"contact": "jane@example.com", "note": "text 704-555-1234"}',
      ${SYNTHETIC_REQUEST_LOCATION_DESCRIPTION},
      'Contact jane@example.com for the AO website',
      ${sql.json({
        contact: "jane@example.com",
        nested: { note: "Email jane@example.com" },
        count: 2,
        active: true,
      })}, ${SYNTHETIC_REQUEST_TOKEN})
    RETURNING id`;
  if (!request) throw new Error("Failed to insert synthetic request");

  await sql`
    INSERT INTO event_instances (org_id, is_active, highlight, start_date,
      name, email, backblast, meta)
    VALUES (${ao.id}, true, false, current_date, 'Synthetic Beatdown',
      'q-contact@gmail.com',
      'Great morning. FNG welcomed — reach bob.smith@yahoo.com to connect.',
      '{"mumblechatter": "email carl@aol.com"}')`;

  // Prose (backblast, preblast, description, Block Kit) becomes lorem ipsum,
  // so the Slack-mention scrub is proven on a column that is still scrubbed:
  // meta. No email anywhere in this row — proves the row-selection WHERE
  // clause (keyed on a bare "%@%" LIKE) still catches Slack mention syntax on
  // its own, since "<@U...>" itself contains "@".
  await sql`
    INSERT INTO event_instances (org_id, is_active, highlight, start_date,
      name, meta)
    VALUES (${ao.id}, true, false, current_date, 'Mention-Only Beatdown',
      '{"type": "mrkdwn", "text": "<@U0REALSLACK> led 20 burpees"}')`;

  // The pipe form Slack emits when the readable name is inlined, plus an
  // enterprise-grid `W` member id. Both the id and the display name after
  // the pipe are real PII and must not survive.
  await sql`
    INSERT INTO event_instances (org_id, is_active, highlight, start_date,
      name, meta)
    VALUES (${ao.id}, true, false, current_date, 'Pipe-Mention Beatdown',
      '{"note": "Q was <@U0PIPEFORM|bob.smith>, co-Q <@W0GRIDUSER|Grid Person>."}')`;

  // A real id can be all hex (any id is ~(16/36)^n likely to be): it must be
  // rewritten, and must not pass for a fake.
  await sql`
    INSERT INTO event_instances (org_id, is_active, highlight, start_date,
      name, meta)
    VALUES (${ao.id}, true, false, current_date, 'Hex-Mention Beatdown',
      '{"note": "Thanks <@UABC12345> for the coffee."}')`;

  // The Slack bot puts a word joiner (U+2060) after the "<" and "@" of a
  // mention typed from another region, in an event's name as well as its meta.
  // It can land in an address too, after a local part that ends in a symbol.
  // Pasted text can already hold more than one.
  await sql`
    INSERT INTO event_instances (org_id, is_active, highlight, start_date,
      name, meta)
    VALUES (${ao.id}, true, false, current_date,
      ${"Joiner-Mention Beatdown <\u2060@\u2060U0JOINNAME> <\u2060\u2060@\u2060\u2060W0JOINPIPE|Joe Joiner>"},
      ${sql.json({ backblast_fngs: "<\u2060@\u2060U0JOINMETA|Jim Joiner>, joiner-@\u2060gmail.com, joiner-@gmail.com" })})`;

  // Phone numbers in a JSON meta field (not a prose column): SCRUB must fake
  // them, while a bare digit run (a Slack ts) stays as it is.
  await sql`
    INSERT INTO event_instances (org_id, is_active, highlight, start_date,
      name, meta)
    VALUES (${ao.id}, true, false, current_date, 'Phone-Meta Beatdown',
      '{"contact": "Call Jim at (704) 555-0199 or 828.555.0123", "ts": "1791314072.092799"}')`;

  // Prose holding no words at all (just a contact number) must still be
  // replaced: an "already lorem" test that only looks at words would skip it.
  await sql`
    INSERT INTO event_instances (org_id, is_active, highlight, start_date,
      name, description)
    VALUES (${ao.id}, true, false, current_date, 'Phone-Only Beatdown',
      '704-555-1234')`;

  // Real names in prose, which SCRUB never touched: plain text with line
  // breaks, and Block Kit with a mrkdwn section, a user mention, an emoji
  // and a link.
  await sql`
    INSERT INTO event_instances (org_id, is_active, highlight, start_date,
      name, description, preblast, backblast, backblast_rich)
    VALUES (${ao.id}, true, false, current_date, 'Real-Name Beatdown',
      'Jane Realname runs this one.',
      'Jane Realname is Q tomorrow, bring a coupon.',
      ${"Jane Realname led the beatdown.\nPAX: Bob Realperson, Carl Truename\n\nGreat work, everyone!"},
      ${sql.json([
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: "*Backblast! Real-Name Beatdown*\n*Q*: <@U0RICHQ> Jane Realname",
          },
        },
        {
          type: "rich_text",
          elements: [
            {
              type: "rich_text_section",
              elements: [
                { type: "text", text: "Jane Realname led the beatdown with " },
                { type: "user", user_id: "U0RICHUSER" },
                { type: "emoji", name: "muscle" },
                {
                  type: "link",
                  url: "https://www.strava.com/athletes/jane-realname",
                  text: "Jane's run",
                },
              ],
            },
          ],
        },
      ])})`;

  await sql`
    INSERT INTO slack_users (slack_id, user_name, email, is_admin, is_owner,
      is_bot, slack_team_id, strava_access_token, strava_refresh_token,
      avatar_url)
    VALUES ('U0REALSLACK', 'Jane Doe', 'jane@example.com', false, false,
      false, 'T0TEAM', 'strava-access-secret', 'strava-refresh-secret',
      'https://avatars.slack.com/jane.png')`;

  // Prod's Slack tables are emptied, not scrubbed: a workspace with a live
  // bot token, linked to a real region, must not survive the run.
  const [space] = await sql<{ id: number }[]>`
    INSERT INTO slack_spaces (team_id, workspace_name, bot_token, settings)
    VALUES ('T0TEAM', 'F3 Real Region', 'xoxb-real-bot-token',
      '{"admin_email": "jane@example.com"}')
    RETURNING id`;
  if (!space) throw new Error("Failed to insert synthetic slack space");
  await sql`
    INSERT INTO orgs_x_slack_spaces (org_id, slack_space_id)
    VALUES (${region.id}, ${space.id})`;

  // F3versary's delivery state references the workspace, and its pages carry
  // the announcement text, which names members: emptied with the Slack tables.
  const [run] = await sql<{ id: number }[]>`
    INSERT INTO slackbot.f3versary_delivery_runs (slack_space_id, org_id,
      processing_date, target_date, channel, lead_days)
    VALUES (${space.id}, ${region.id}, current_date, current_date,
      'C0ANNOUNCE', 0)
    RETURNING id`;
  if (!run) throw new Error("Failed to insert synthetic F3versary run");
  await sql`
    INSERT INTO slackbot.f3versary_delivery_pages (run_id, page_number, text,
      blocks, client_msg_id)
    VALUES (${run.id}, 1, 'Happy F3versary, Jane Doe (jane@example.com)!',
      '[]', gen_random_uuid())`;

  // Messages the bot posted in prod workspaces.
  await sql`
    INSERT INTO slackbot.backblast_cross_posts (event_instance_id,
      slack_space_id, channel_id, slack_ts)
    SELECT id, ${space.id}, 'C0DOWNRANGE', '1700000000.000100'
    FROM event_instances WHERE name = 'Synthetic Beatdown'`;
  await sql`
    INSERT INTO slackbot.q_lineup_posts (org_id, slack_space_id, channel_id,
      slack_ts, start_date, end_date, send_method)
    VALUES (${region.id}, ${space.id}, 'C0LINEUP', '1700000000.000200',
      current_date, current_date + 6, 'yes_for_all')`;

  // Locations by who uses them. One only private events use (likely a
  // private residence: dropped), one a public and a private event share
  // (kept), and one no event uses (kept, useful for testing).
  const location = async (name: string): Promise<number> => {
    const [row] = await sql<{ id: number }[]>`
      INSERT INTO locations (org_id, name, is_active, address_street,
        address_city, address_state)
      VALUES (${ao.id}, ${name}, true, '12 Home Lane', 'Boone', 'NC')
      RETURNING id`;
    if (!row) throw new Error(`Failed to insert location ${name}`);
    return row.id;
  };
  const privateLocationId = await location("Synthetic Backyard");
  const mixedLocationId = await location("Synthetic Park");
  await sql`
    UPDATE locations SET email = 'location-contact@example.com',
      description = ${SYNTHETIC_LOCATION_DESCRIPTION}
    WHERE id = ${mixedLocationId}`;
  const unusedLocationId = await location("Synthetic Unused Field");
  const event = async (
    name: string,
    locationId: number,
    isPrivate: boolean,
    seriesId: number | null = null,
  ): Promise<number> => {
    const [row] = await sql<{ id: number }[]>`
      INSERT INTO events (org_id, is_active, highlight, start_date, name,
        location_id, is_private, series_id)
      VALUES (${ao.id}, true, false, current_date, ${name}, ${locationId},
        ${isPrivate}, ${seriesId})
      RETURNING id`;
    if (!row) throw new Error(`Failed to insert event ${name}`);
    return row.id;
  };
  const privateEventId = await event(
    "Synthetic Private Q",
    privateLocationId,
    true,
  );
  const publicMixedEventId = await event(
    "Synthetic Public Beatdown",
    mixedLocationId,
    false,
  );
  const privateMixedEventId = await event(
    "Synthetic Private Ruck",
    mixedLocationId,
    true,
  );
  await sql`
    INSERT INTO event_instances (org_id, is_active, highlight, start_date,
      name, location_id, is_private)
    VALUES (${ao.id}, true, false, current_date, 'Synthetic Private Q',
      ${privateLocationId}, true)`;

  // False privacy flags do not make descendants of a private series public.
  // The grandchild uses a different location so inheritance cannot be inferred
  // just from sharing the private parent's location.
  const inheritedLocationId = await location("Synthetic Private Series Yard");
  const descendantLocationId = await location("Synthetic Descendant Yard");
  const privateSeriesId = await event(
    "Synthetic Private Series",
    inheritedLocationId,
    true,
  );
  const childEventId = await event(
    "Synthetic Private Series Child",
    inheritedLocationId,
    false,
    privateSeriesId,
  );
  const grandchildEventId = await event(
    "Synthetic Private Series Grandchild",
    descendantLocationId,
    false,
    childEventId,
  );
  const inheritedInstanceIds: number[] = [];
  for (const [seriesId, locationId] of [
    [privateSeriesId, inheritedLocationId],
    [childEventId, inheritedLocationId],
    [grandchildEventId, descendantLocationId],
  ] as const) {
    const [instance] = await sql<{ id: number }[]>`
      INSERT INTO event_instances (org_id, is_active, highlight, start_date,
        name, location_id, is_private, series_id)
      VALUES (${ao.id}, true, false, current_date,
        'Synthetic Inherited Private Instance', ${locationId}, false,
        ${seriesId}) RETURNING id`;
    if (!instance)
      throw new Error("Failed to insert inherited private instance");
    inheritedInstanceIds.push(instance.id);
  }
  const [inheritedRequest] = await sql<{ id: string }[]>`
    INSERT INTO update_requests (region_id, event_name, request_type,
      submitted_by, location_id)
    VALUES (${region.id}, 'Synthetic Private Series Request', 'create_event',
      'jane@example.com', ${inheritedLocationId}) RETURNING id`;
  if (!inheritedRequest)
    throw new Error("Failed to insert inherited private request");
  await sql`
    UPDATE orgs SET default_location_id = ${descendantLocationId}
    WHERE id = ${ao.id}`;

  // Inherited privacy must not delete a location a genuinely public event
  // shares, or unlink any of that location's series or instance references.
  const inheritedMixedEventId = await event(
    "Synthetic Private Series Shared Child",
    mixedLocationId,
    false,
    privateSeriesId,
  );
  const [mixedInstance] = await sql<{ id: number }[]>`
    INSERT INTO event_instances (org_id, is_active, highlight, start_date,
      name, location_id, is_private, series_id)
    VALUES (${ao.id}, true, false, current_date,
      'Synthetic Inherited Private Shared Instance', ${mixedLocationId}, false,
      ${privateSeriesId}) RETURNING id`;
  if (!mixedInstance)
    throw new Error("Failed to insert inherited private shared instance");

  // Keep the cycle before the final event: the snapshot checks rewrite the
  // highest event ID's series_id. Its private location is already included in
  // the direct-private deletion count, not the inherited-only fixture list.
  const cycleLocationId = await location("Synthetic Private Cycle Yard");
  const cycleEventId = await event(
    "Synthetic Private Cycle",
    cycleLocationId,
    true,
  );
  await sql`UPDATE events SET series_id = id WHERE id = ${cycleEventId}`;

  // A private child must not make its public parent or sibling private.
  // Separate locations expose both upward and sideways privacy propagation.
  const publicParentLocationId = await location("Synthetic Public Parent Park");
  const publicParentEventId = await event(
    "Synthetic Public Parent",
    publicParentLocationId,
    false,
  );
  await sql`
    UPDATE events SET series_id = ${publicParentEventId}
    WHERE id = ${privateEventId}`;
  const publicSiblingLocationId = await location(
    "Synthetic Public Sibling Park",
  );
  const publicSiblingEventId = await event(
    "Synthetic Public Sibling",
    publicSiblingLocationId,
    false,
    publicParentEventId,
  );

  // Better Auth shadow row, 1:1 with the users row above. f3_user_id is a
  // GENERATED ALWAYS column ((id)::integer) with an FK to users.id and a
  // CHECK that id is a canonical positive integer, so it cannot be inserted
  // and an "orphan" shadow row is not constructible -- every row here is
  // reachable by migration 0025's email-sync trigger. That is exactly what
  // makes this fixture worth planting: it proves the trigger and the
  // obfuscator agree, and that name/image (which no trigger touches) are
  // cleared by the script itself.
  await sql`
    INSERT INTO auth.better_auth_user (id, name, email, email_verified, image,
      created_at, updated_at)
    VALUES (${String(user.id)}, 'Jane Doe', 'jane@example.com', true,
      'https://example.com/jane-shadow.jpg', now(), now())`;

  // An OpenID Connect provider OAuth client. Without this the contacts/metadata/secret
  // jobs run against 0 rows every time -- and `contacts` is a text[], the
  // only array column this script scrubs, so it is the least-like-anything-
  // else code path in the file.
  await sql`
    INSERT INTO identity.oauth_client (client_id, client_secret,
      name, redirect_uris, post_logout_redirect_uris, backchannel_logout_uri,
      contacts, metadata)
    VALUES ('synthetic-client', 'super-secret-value',
      'Synthetic Client',
      ARRAY['https://example.com/cb', 'https://map.f3nation.com/api/auth/callback',
        'https://pax-vault.f3nation.com/cb', 'http://localhost:3000/cb'],
      ARRAY['https://auth.f3nation.com/logged-out'],
      'https://admin.f3nation.com/api/auth/backchannel',
      ARRAY['admin@example.com', 'ops@example.com'],
      '{"owner_email": "carl@aol.com"}')`;

  // The earlier auth3 attempt's client table gets the same treatment, so it
  // gets a client too.
  await sql`
    INSERT INTO auth.better_auth_oauth_client (id, client_id, client_secret,
      name, redirect_uris, post_logout_redirect_uris, backchannel_logout_uri,
      contacts, metadata)
    VALUES ('synthetic-ba-client', 'synthetic-ba-client-id', 'ba-secret-value',
      'Synthetic Better Auth Client',
      ARRAY['https://example.com/ba-cb', 'https://map.f3nation.com/api/auth/callback'],
      ARRAY['https://auth.f3nation.com/logged-out'],
      'https://admin.f3nation.com/api/auth/backchannel',
      ARRAY['ba.admin@example.com'],
      '{"owner_email": "ba.owner@example.com"}')`;

  // The resource tables are kept, so their free-form json has to be scrubbed.
  // The email sweep fails if any of these addresses survives.
  await sql`
    INSERT INTO identity.oauth_resource (identifier, name, custom_claims, metadata)
    VALUES ('https://synthetic-api.example.com', 'Synthetic API',
      '{"contact": "claims.owner@example.com"}',
      '{"owner_email": "resource.owner@example.com"}')`;
  await sql`
    INSERT INTO identity.oauth_client_resource (client_id, resource_id, metadata)
    VALUES ('synthetic-client', 'https://synthetic-api.example.com',
      '{"added_by": "link.owner@example.com"}')`;

  // One row in each identity table the obfuscator empties, so the
  // "<table> empty" checks fail if its truncation is dropped. Each row carries
  // the kind of secret or PII the truncation exists for.
  const [providerSession] = await sql<{ id: number }[]>`
    INSERT INTO identity.session (expires_at, token, updated_at, ip_address,
      user_agent, user_id)
    VALUES (now() + interval '1 day', 'synthetic-session-token', now(),
      '203.0.113.7', 'Synthetic Agent/1.0', ${user.id})
    RETURNING id`;
  if (!providerSession) throw new Error("Failed to plant identity.session");
  const [providerRefresh] = await sql<{ id: number }[]>`
    INSERT INTO identity.oauth_refresh_token (token, client_id, session_id,
      user_id, expires_at, created_at, scopes)
    VALUES ('synthetic-refresh-token', 'synthetic-client', ${providerSession.id},
      ${user.id}, now() + interval '30 days', now(),
      ARRAY['openid', 'offline_access'])
    RETURNING id`;
  if (!providerRefresh) {
    throw new Error("Failed to plant identity.oauth_refresh_token");
  }
  await sql`
    INSERT INTO identity.oauth_access_token (token, client_id, session_id,
      user_id, refresh_id, expires_at, created_at, scopes)
    VALUES ('synthetic-access-token', 'synthetic-client', ${providerSession.id},
      ${user.id}, ${providerRefresh.id}, now() + interval '1 hour', now(),
      ARRAY['openid'])`;
  await sql`
    INSERT INTO identity.oauth_consent (client_id, user_id, scopes, created_at,
      updated_at)
    VALUES ('synthetic-client', ${user.id}, ARRAY['openid', 'email'], now(),
      now())`;
  await sql`
    INSERT INTO identity.oauth_client_assertion (expires_at)
    VALUES (now() + interval '5 minutes')`;
  await sql`
    INSERT INTO identity.account (account_id, provider_id, user_id,
      access_token, refresh_token, id_token, password, updated_at)
    VALUES (${String(user.id)}, 'credential', ${user.id},
      'synthetic-account-access', 'synthetic-account-refresh',
      'synthetic-id-token', 'synthetic-password-hash', now())`;
  await sql`
    INSERT INTO identity.verification (identifier, value, expires_at)
    VALUES ('sign-in-otp-jane@example.com', '123456',
      now() + interval '10 minutes')`;
  await sql`
    INSERT INTO identity.jwks (public_key, private_key, created_at, alg)
    VALUES ('{"kty":"RSA","n":"synthetic"}', 'synthetic-private-key', now(),
      'RS256')`;
  await sql`
    INSERT INTO identity.rate_limit (key, count, last_request)
    VALUES ('203.0.113.7/email-otp/send-verification-otp', 3,
      ${Date.now()})`;

  // A legacy (NextAuth-era) client with prod URIs: redirect_uris is a JSON
  // array in a text column and allowed_origin is a bare origin, so both
  // exercise different code than the text[] columns above.
  await sql`
    INSERT INTO auth.oauth_clients (id, name, client_secret_hash,
      redirect_uris, allowed_origin)
    VALUES ('synthetic-legacy-client', 'Synthetic Legacy', 'x',
      '["https://me.f3nation.com/api/auth/callback","https://regions.f3nation.com/cb"]',
      'https://me.f3nation.com')`;

  // Retina-density asset filename: email-shaped but not PII, and untouched
  // by the obfuscator (orgs.logo_url is not a scrubbed column). Exercises
  // the IMAGE_DENSITY_SUFFIX guard in sweepForEmails rather than leaving it
  // as an untested mirror of the one in obfuscate-db.verify-target.ts.
  await sql`
    UPDATE orgs SET logo_url = 'https://cdn.f3nation.com/logo@2x.png'
    WHERE id = ${region.id}`;

  console.log(
    "  Planted user, session, tokens, api key, request, backblast, locations.",
  );
  return {
    userId: user.id,
    expansionId: expansion.id,
    achievementId: achievement.id,
    requestId: request.id,
    privateLocationId,
    mixedLocationId,
    unusedLocationId,
    privateEventId,
    inheritedLocationIds: [inheritedLocationId, descendantLocationId],
    inheritedEventIds: [privateSeriesId, childEventId, grandchildEventId],
    inheritedInstanceIds,
    inheritedRequestId: inheritedRequest.id,
    inheritedOrgId: ao.id,
    mixedEventIds: [
      publicMixedEventId,
      privateMixedEventId,
      inheritedMixedEventId,
    ],
    mixedInstanceId: mixedInstance.id,
    publicParentLocationId,
    publicParentEventId,
    publicSiblingLocationId,
    publicSiblingEventId,
    cycleLocationId,
    cycleEventId,
  };
}

/** Collect every string in a JSON value: leaves and object keys. */
function stringLeaves(value: unknown, out: string[]): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) {
    for (const v of value) stringLeaves(v, out);
  } else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      stringLeaves(v, out);
    }
  }
  return out;
}

async function sweepForEmails(
  sql: postgres.Sql,
): Promise<{ violations: string[]; columnsScanned: number }> {
  const columns = await sql<
    {
      table_schema: string;
      table_name: string;
      column_name: string;
      data_type: string;
    }[]
  >`
    SELECT c.table_schema, c.table_name, c.column_name, c.data_type
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema IN ('public', 'auth', 'identity', 'slackbot')
      AND t.table_type = 'BASE TABLE'
      AND (c.data_type IN ('text', 'character varying', 'json', 'jsonb')
        OR c.udt_name = 'citext')`;

  const violations: string[] = [];
  for (const col of columns) {
    const qualified = `${col.table_schema === "public" ? "" : `${col.table_schema}.`}${col.table_name}`;
    const isJson = col.data_type === "json" || col.data_type === "jsonb";
    const rows = await sql<{ v: string | null }[]>`
      SELECT ${sql(col.column_name)}::text AS v FROM ${sql(qualified)}
      WHERE ${sql(col.column_name)}::text LIKE '%@%'`;
    for (const row of rows) {
      if (row.v === null) continue;
      // Regexing a jsonb column's raw ::text serialization risks false
      // matches around backslash-escapes; parse and scan actual string
      // leaves instead, same as obfuscate-db.verify-target.ts.
      const texts = isJson ? stringLeaves(JSON.parse(row.v), []) : [row.v];
      for (const text of texts) {
        for (const match of text.match(EMAIL_REGEX) ?? []) {
          if (IMAGE_DENSITY_SUFFIX.test(match)) continue;
          if (!isSinkAddress(match)) {
            violations.push(`${qualified}.${col.column_name}: ${match}`);
          }
        }
      }
    }
  }
  return { violations, columnsScanned: columns.length };
}

// ---------------------------------------------------------------------------
// staging-refresh --snapshot-only (staging-refresh.snapshot.ts)
// ---------------------------------------------------------------------------

const SNAPSHOT_DB = "f3_snapshot";
const SNAPSHOT_COPY_DB = "f3_snapshot_copy";
const SNAPSHOT_LOAD_DB = "f3_snapshot_load";
const { daysBack: WINDOW_BACK, daysAhead: WINDOW_AHEAD } = SNAPSHOT_WINDOW;
const dbUrl = (db: string) => {
  const url = new URL(DATABASE_URL);
  url.pathname = `/${db}`;
  return url.toString();
};

/** Rows of `e.table` whose non-null FK columns match no `e.refTable` row. */
async function danglingFor(sql: postgres.Sql, e: FkEdge): Promise<number> {
  const match = e.columns
    .map((c, i) => `r.${quoteIdent(e.refColumns[i]!)} = t.${quoteIdent(c)}`)
    .join(" AND ");
  const set = e.columns
    .map((c) => `t.${quoteIdent(c)} IS NOT NULL`)
    .join(" AND ");
  const [row] = await sql.unsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM ${quoteQualified(e.table)} t
     WHERE ${set} AND NOT EXISTS (
       SELECT 1 FROM ${quoteQualified(e.refTable)} r WHERE ${match})`,
  );
  return row?.n ?? 0;
}

/**
 * A clone of the planted, not yet obfuscated sandbox for the snapshot
 * checks, an empty database to stand in for the refresh's copy, and a
 * second clone to stand in for a developer's seeded database that the
 * published file is loaded into.
 * CREATE DATABASE … TEMPLATE needs no other session on the template.
 */
async function cloneForSnapshot(): Promise<void> {
  const admin = postgres(dbUrl("postgres"), {
    max: 1,
    onnotice: () => undefined,
  });
  try {
    await admin.unsafe(`CREATE DATABASE ${SNAPSHOT_DB} TEMPLATE ${DB_NAME}`);
    await admin.unsafe(`CREATE DATABASE ${SNAPSHOT_COPY_DB}`);
    await admin.unsafe(
      `CREATE DATABASE ${SNAPSHOT_LOAD_DB} TEMPLATE ${DB_NAME}`,
    );
  } finally {
    await admin.end();
  }
}

/** A child that is awaited, not spawnSync'd: the decoy below needs the loop. */
function runAsync(
  args: string[],
  env: Record<string, string>,
): Promise<{ status: number; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", args, {
      cwd: repoRoot,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status: status ?? 1, out }));
  });
}

async function verifySnapshotMode(
  childEnv: Record<string, string>,
): Promise<void> {
  console.log("\n--- staging-refresh --snapshot-only ---");
  const snapUrl = dbUrl(SNAPSHOT_DB);
  const snap = postgres(snapUrl, { max: 1, onnotice: () => undefined });
  const work = mkdtempSync(path.join(os.tmpdir(), "f3-snapshot-verify-"));
  try {
    // Instances on both sides of each edge of the window, with link rows,
    // blasts, counts and an attendance row (with a type and free-text meta).
    const planted = new Map<number, number>();
    const plantedAttendance = new Map<number, number>();
    for (const offset of [
      -WINDOW_BACK - 1,
      -WINDOW_BACK,
      WINDOW_AHEAD,
      WINDOW_AHEAD + 1,
    ]) {
      const [row] = await snap<{ id: number }[]>`
        INSERT INTO event_instances (org_id, is_active, highlight, start_date,
          name, preblast, backblast, pax_count, fng_count)
        SELECT org_id, true, false, current_date + ${offset}::int,
          'Window ' || ${offset}::int, 'Preblast by Bob Smith',
          'Backblast: Bob Smith, Jim Jones', 7, 2
        FROM event_instances LIMIT 1
        RETURNING id`;
      if (!row) throw new Error("Harness bug: no event_instances to copy");
      planted.set(offset, row.id);
      await snap`
        INSERT INTO event_instances_x_event_types (event_instance_id, event_type_id)
        SELECT ${row.id}, min(id) FROM event_types`;
      const [att] = await snap<{ id: number }[]>`
        INSERT INTO attendance (user_id, event_instance_id, is_planned,
          attendance_type, meta)
        SELECT min(id), ${row.id}, false, 'q',
          '{"note": "Jane Smith carpools from 123 Main Street"}'::jsonb
        FROM users
        RETURNING id`;
      if (!att) throw new Error("Harness bug: could not plant attendance");
      plantedAttendance.set(offset, att.id);
    }
    // The local seed has no achievements, so plant one to award.
    const [award] = await snap<{ n: number }[]>`
      WITH ach AS (
        INSERT INTO achievements (name) VALUES ('Snapshot probe') RETURNING id),
      ins AS (
        INSERT INTO achievements_x_users (achievement_id, user_id, award_year,
          award_period, meta)
        SELECT ach.id, (SELECT min(id) FROM users), 1901, 1,
          '{"citation": "Jane Smith, 123 Main Street"}'::jsonb
        FROM ach
        RETURNING 1)
      SELECT count(*)::int AS n FROM ins`;
    if (award?.n !== 1) {
      throw new Error("Harness bug: could not plant an achievement award");
    }

    // Inside the window: a private series and one under it, a private
    // instance and an instance of each series; plus a free-text profile
    // answer.
    const [series] = await snap<{ priv: number; child: number }[]>`
      SELECT min(id)::int AS priv, max(id)::int AS child FROM events`;
    if (!series || series.priv === series.child) {
      throw new Error("Harness bug: need two events");
    }
    const privateSeries = [series.priv, series.child];
    await snap`UPDATE events SET is_private = true WHERE id = ${series.priv}`;
    await snap`
      UPDATE events SET is_private = false, series_id = ${series.priv}
      WHERE id = ${series.child}`;
    const privateInstances: number[] = [];
    for (const [isPrivate, seriesId] of [
      [true, null],
      [false, series.priv],
      [false, series.child],
    ] as const) {
      const [row] = await snap<{ id: number }[]>`
        INSERT INTO event_instances (org_id, is_active, highlight, start_date,
          name, is_private, series_id)
        SELECT org_id, true, false, current_date, 'Private probe',
          ${isPrivate}, ${seriesId}
        FROM event_instances LIMIT 1
        RETURNING id`;
      if (!row) throw new Error("Harness bug: no event_instances to copy");
      privateInstances.push(row.id);
      await snap`
        INSERT INTO event_instances_x_event_types (event_instance_id, event_type_id)
        SELECT ${row.id}, min(id) FROM event_types`;
      await snap`
        INSERT INTO attendance (user_id, event_instance_id, is_planned, meta)
        SELECT min(id), ${row.id}, false, '{"note": "private probe"}'::jsonb
        FROM users`;
    }
    await snap`
      UPDATE users
      SET meta = '{"my_f3_why": "I am Jane Smith and live at 123 Main Street"}'::jsonb
      WHERE id = (SELECT min(id) FROM users)`;

    const obf = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.ts",
        "--allow-db",
        SNAPSHOT_DB,
        "--i-understand-this-rewrites-data",
        "--email-sink",
        SNAPSHOT_EMAIL_SINK,
      ],
      {
        cwd: repoRoot,
        env: { ...process.env, ...childEnv, DATABASE_URL: snapUrl },
        stdio: "pipe",
      },
    );
    if (obf.status !== 0) {
      throw new Error(
        `obfuscate-db on the snapshot clone exited ${obf.status}: ${obf.stderr.toString().slice(-500)}`,
      );
    }

    // Plant after obfuscation so trim's independent private-location cleanup
    // is exercised even though obfuscate-db now removes inherited-private
    // locations too. One location is exclusive to a private series and its
    // false-flagged descendants; the other is also used by a kept public row.
    const [locs] = await snap<{ priv: number; shared: number }[]>`
      WITH ins AS (
        INSERT INTO locations (org_id, name, is_active, address_street,
          latitude, longitude)
        SELECT org_id, 'Private probe ' || n, true,
          n || ' Evergreen Terrace', 12.3456789 + n, -98.7654321
        FROM (SELECT org_id FROM event_instances LIMIT 1) o,
          generate_series(1, 2) n
        RETURNING id, name)
      SELECT min(id) FILTER (WHERE name LIKE '%1')::int AS priv,
        min(id) FILTER (WHERE name LIKE '%2')::int AS shared FROM ins`;
    if (!locs?.priv || !locs.shared) {
      throw new Error("Harness bug: could not plant locations");
    }
    await snap`
      UPDATE events SET location_id = ${locs.priv}
      WHERE id IN ${snap(privateSeries)}`;
    await snap`
      UPDATE event_instances SET location_id = ${locs.priv}
      WHERE id = ${privateInstances[2]!}`;
    await snap`
      UPDATE orgs SET default_location_id = ${locs.priv}
      WHERE id = (SELECT min(id) FROM orgs)`;
    await snap`
      UPDATE event_instances SET location_id = ${locs.shared}
      WHERE id IN (${privateInstances[0]!}, ${planted.get(WINDOW_AHEAD)!})`;

    const trim = await trimSnapshot(snap);
    const ids = [...planted.values()];
    const survivors = await snap<
      { id: number; pax: number; fng: number; links: number }[]
    >`
      SELECT ei.id, ei.pax_count AS pax, ei.fng_count AS fng,
        (SELECT count(*)::int FROM event_instances_x_event_types x
         WHERE x.event_instance_id = ei.id) AS links
      FROM event_instances ei WHERE ei.id IN ${snap(ids)} ORDER BY ei.start_date`;
    const [orphanLinks] = await snap<{ n: number }[]>`
      SELECT count(*)::int AS n FROM event_instances_x_event_types
      WHERE event_instance_id IN ${snap(ids)}
        AND event_instance_id NOT IN (SELECT id FROM event_instances)`;
    const [outside] = await snap<{ n: number }[]>`
      SELECT count(*)::int AS n FROM event_instances
      WHERE start_date NOT BETWEEN current_date - ${WINDOW_BACK}::int
        AND current_date + ${WINDOW_AHEAD}::int`;
    const [blasts] = await snap<{ n: number }[]>`
      SELECT count(*)::int AS n FROM event_instances
      WHERE preblast IS NOT NULL OR backblast IS NOT NULL
        OR preblast_rich IS NOT NULL OR backblast_rich IS NOT NULL`;
    const keptIds = [planted.get(-WINDOW_BACK), planted.get(WINDOW_AHEAD)];
    check(
      `snapshot trim keeps exactly the -${WINDOW_BACK}..+${WINDOW_AHEAD} day window, with link rows and counts`,
      survivors.length === 2 &&
        survivors.every(
          (r, i) =>
            r.id === keptIds[i] && r.pax === 7 && r.fng === 2 && r.links === 1,
        ) &&
        orphanLinks?.n === 0 &&
        outside?.n === 0 &&
        trim.instancesDropped > 0,
      `${survivors.length}/2 edge rows kept, ${outside?.n ?? "?"} outside the window, ${orphanLinks?.n ?? "?"} orphaned link rows, ${trim.instancesDropped} dropped`,
    );
    const [privateLeft] = await snap<{ n: number }[]>`
      SELECT (SELECT count(*) FROM event_instances
              WHERE is_private OR id IN ${snap(privateInstances)})::int
        + (SELECT count(*) FROM events
           WHERE is_private OR id IN ${snap(privateSeries)})::int
        + (SELECT count(*) FROM event_instances_x_event_types
           WHERE event_instance_id IN ${snap(privateInstances)})::int
        + (SELECT count(*) FROM events_x_event_types
           WHERE event_id IN ${snap(privateSeries)})::int AS n`;
    check(
      "snapshot trim drops private series and instances, with their link rows",
      privateLeft?.n === 0 && trim.privateSeriesDropped >= 2,
      `${privateLeft?.n ?? "?"} private row(s) left, ${trim.privateSeriesDropped} series dropped`,
    );
    const [locLeft] = await snap<
      { priv: number; shared: number; defaults: number }[]
    >`
      SELECT
        (SELECT count(*) FROM locations WHERE id = ${locs.priv})::int AS priv,
        (SELECT count(*) FROM locations WHERE id = ${locs.shared})::int AS shared,
        (SELECT count(*) FROM orgs
         WHERE default_location_id = ${locs.priv})::int AS defaults`;
    check(
      "snapshot trim drops a location only an effectively private series uses",
      locLeft?.priv === 0 &&
        locLeft.defaults === 0 &&
        locLeft.shared === 1 &&
        trim.privateLocationsDropped >= 1,
      `private-only ${locLeft?.priv === 0 ? "dropped" : "KEPT"}, ` +
        `shared ${locLeft?.shared === 1 ? "kept" : "DROPPED"}, ${locLeft?.defaults ?? "?"} org default(s) left`,
    );
    const [metaLeft] = await snap<{ n: number }[]>`
      SELECT count(*)::int AS n FROM users WHERE meta IS NOT NULL`;
    check(
      "snapshot trim clears users.meta",
      metaLeft?.n === 0,
      `${metaLeft?.n ?? "?"} user(s) still have meta`,
    );
    const attIds = [...plantedAttendance.values()];
    const keptAtt = [
      plantedAttendance.get(-WINDOW_BACK),
      plantedAttendance.get(WINDOW_AHEAD),
    ];
    const attSurvivors = await snap<{ id: number; type: string }[]>`
      SELECT a.id, a.attendance_type::text AS type
      FROM attendance a WHERE a.id IN ${snap(attIds)} ORDER BY a.id`;
    // The local seed has no attendance, so only the two kept edge rows may
    // remain: not the outside-window rows, nor those on private instances.
    const [attTotal] = await snap<{ n: number }[]>`
      SELECT count(*)::int AS n FROM attendance`;
    check(
      "snapshot trim keeps attendance only on kept instances, with its type",
      attSurvivors.length === 2 &&
        attSurvivors.every((r, i) => r.id === keptAtt[i] && r.type === "q") &&
        attTotal?.n === 2,
      `${attSurvivors.length}/2 edge rows kept, ${attTotal?.n ?? "?"} attendance row(s) left in all (expected 2)`,
    );
    const [attMeta] = await snap<{ attendance: number; awards: number }[]>`
      SELECT
        (SELECT count(*) FROM attendance WHERE meta IS NOT NULL)::int AS attendance,
        (SELECT count(*) FROM achievements_x_users
         WHERE meta IS NOT NULL)::int AS awards`;
    check(
      "snapshot trim clears attendance.meta and achievements_x_users.meta",
      attMeta?.attendance === 0 && attMeta.awards === 0,
      `${attMeta?.attendance ?? "?"} attendance and ${attMeta?.awards ?? "?"} award row(s) still have meta`,
    );
    check(
      "snapshot trim nulls every blast",
      blasts?.n === 0,
      `${blasts?.n ?? "?"} instance(s) still carry a blast`,
    );

    const others = (
      await snap<{ t: string }[]>`
        SELECT n.nspname || '.' || c.relname AS t FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
          AND n.nspname IN ('public', 'auth', 'identity', 'slackbot', 'public_history')`
    )
      .map((r) => r.t)
      .filter((t) => !SNAPSHOT_TABLES.includes(t));
    const populated: string[] = [];
    for (const t of others) {
      const [row] = await snap.unsafe<{ present: boolean }[]>(
        `SELECT EXISTS (SELECT 1 FROM ${quoteQualified(t)}) AS present`,
      );
      if (row?.present) populated.push(t);
    }
    check(
      "snapshot trim empties every table outside SNAPSHOT_TABLES",
      populated.length === 0 && others.length > 0,
      populated.length === 0
        ? `${others.length} tables empty (slack_*, api_keys, update_requests, auth.*, history, …)`
        : `still populated: ${populated.join(", ")}`,
    );

    check(
      "leak scan passes on the trimmed snapshot",
      await leakScan(snapUrl),
      "verify-target with the @f3nation.local sink",
    );

    // The path that is actually published, with the real pg tools.
    const pgVersions = [pgMajor("pg_dump"), pgMajor("pg_restore")];
    if (pgVersions.some((v) => v !== 18)) {
      throw new Error(
        `the snapshot checks need pg_dump and pg_restore 18 on PATH (or PG_BIN_DIR); found ${pgVersions.join(", ")}`,
      );
    }
    const publishWork = path.join(work, "publish");
    const extracted = path.join(work, "extracted");
    mkdirSync(publishWork);
    mkdirSync(extracted);
    const outFile = path.join(work, "out.tar");
    let published = 0;
    const manifest = await publishSnapshot({
      sql: snap,
      copyUrl: snapUrl,
      work: publishWork,
      migration: { tag: "harness", createdAt: 0 },
      window: trim.window,
      deliver: (file) => {
        published += 1;
        return writeTo(outFile)(file);
      },
    });
    const listing = execFileSync("tar", ["-tf", outFile], { encoding: "utf8" })
      .trim()
      .split("\n")
      .sort();
    execFileSync("tar", ["-xf", outFile, "-C", extracted]);
    const shipped = JSON.parse(
      readFileSync(path.join(extracted, "manifest.json"), "utf8"),
    ) as SnapshotManifest;
    const miscounted: string[] = [];
    for (const t of SNAPSHOT_TABLES) {
      const [row] = await snap.unsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM ${quoteQualified(t)}`,
      );
      if (shipped.tables[t]?.rows !== row?.n) miscounted.push(t);
    }
    const pgRestore = process.env.PG_BIN_DIR
      ? path.join(process.env.PG_BIN_DIR, "pg_restore")
      : "pg_restore";
    const tableData = execFileSync(
      pgRestore,
      ["-l", path.join(extracted, "snapshot.dump")],
      { encoding: "utf8" },
    )
      .split("\n")
      .filter((l) => l.includes(" TABLE DATA ")).length;
    check(
      "snapshot publishes a tar of the manifest and every kept table's data",
      published === 1 &&
        listing.join(",") === "manifest.json,snapshot.dump" &&
        Object.keys(shipped.tables).sort().join() ===
          [...SNAPSHOT_TABLES].sort().join() &&
        miscounted.length === 0 &&
        tableData === SNAPSHOT_TABLES.length &&
        JSON.stringify(shipped) === JSON.stringify(manifest),
      `delivered ${published}x; tar [${listing.join(", ")}]; ${tableData} TABLE DATA entries; ` +
        `row counts ${miscounted.length === 0 ? "match" : `differ: ${miscounted.join(", ")}`}`,
    );
    const attendanceTables = [
      "public.attendance",
      "public.achievements_x_users",
    ];
    const emptyAttendance = attendanceTables.filter(
      (t) => !shipped.tables[t]?.rows,
    );
    check(
      "the manifest lists attendance and awards, with rows",
      emptyAttendance.length === 0,
      emptyAttendance.length === 0
        ? attendanceTables
            .map((t) => `${t}: ${shipped.tables[t]?.rows}`)
            .join(", ")
        : `missing or empty: ${emptyAttendance.join(", ")}`,
    );

    // Must replay BUILD_SCRIPT and APPLY_SCRIPT in
    // packages/db/src/load-snapshot-lib.ts (change both together), into a
    // seeded database: only the dump's TABLE DATA entries, as data-only SQL
    // with triggers off behind a TRUNCATE … CASCADE of the manifest's tables,
    // applied by psql in one transaction, after the loader's own check of the
    // restore script.
    // With triggers off Postgres checks no FK, so check every one here.
    const loadUrl = dbUrl(SNAPSHOT_LOAD_DB);
    const dumpFile = path.join(extracted, "snapshot.dump");
    const loadList = path.join(work, "load.list");
    const loadSql = path.join(work, "load.sql");
    const tocLines = execFileSync(pgRestore, ["-l", dumpFile], {
      encoding: "utf8",
    })
      .split("\n")
      .filter((l) => /^[0-9]+; [0-9]+ [0-9]+ TABLE DATA /.test(l));
    writeFileSync(loadList, `${tocLines.join("\n")}\n`);
    const restoreSql = execFileSync(
      pgRestore,
      [
        "--data-only",
        "--disable-triggers",
        "--no-owner",
        "-L",
        loadList,
        "-f",
        "-",
        dumpFile,
      ],
      { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    );
    const refusal = await checkRestoreScript(
      restoreSql.split("\n"),
      shipped,
    ).then(
      () => null,
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
    check(
      "the loader's restore-script check accepts the snapshot",
      refusal === null,
      refusal ?? "every line has a shape pg_restore writes",
    );
    // The loader never runs a script it refuses, so neither does this replay.
    if (refusal !== null) {
      throw new Error(`the loader would refuse this snapshot: ${refusal}`);
    }
    writeFileSync(
      loadSql,
      "SET client_min_messages = warning;\n" +
        `TRUNCATE TABLE ${Object.keys(shipped.tables).map(quoteQualified).join(", ")} CASCADE;\n` +
        restoreSql,
    );
    const psql = process.env.PG_BIN_DIR
      ? path.join(process.env.PG_BIN_DIR, "psql")
      : "psql";
    const applied = spawnSync(
      psql,
      [
        "-q",
        "-o",
        "/dev/null",
        "-v",
        "ON_ERROR_STOP=1",
        "--single-transaction",
        "-f",
        loadSql,
      ],
      { env: { ...process.env, ...libpqEnv(loadUrl) }, stdio: "pipe" },
    );
    if (applied.error) throw applied.error;
    if (applied.status !== 0) {
      throw new Error(
        `psql could not load the published dump (exit ${applied.status}): ${applied.stderr.toString().slice(-500)}`,
      );
    }
    const load = postgres(loadUrl, { max: 1, onnotice: () => undefined });
    try {
      const loadMiscounted: string[] = [];
      for (const [t, { rows }] of Object.entries(shipped.tables)) {
        const [row] = await load.unsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM ${quoteQualified(t)}`,
        );
        if (row?.n !== rows) loadMiscounted.push(`${t} ${row?.n}/${rows}`);
      }
      const dangling: string[] = [];
      const edges = (await fkEdges(load, ["public"])).filter((e) =>
        Object.hasOwn(shipped.tables, e.table),
      );
      for (const e of edges) {
        const n = await danglingFor(load, e);
        if (n) dangling.push(`${e.name} (${n})`);
      }
      // Negative control: with triggers off, orphan an attendance row and
      // the detector must count it.
      const attEdge = edges.find(
        (e) =>
          e.table === "public.attendance" &&
          e.refTable === "public.event_instances",
      );
      const probe = await load.reserve();
      let caught = 0;
      try {
        await probe`BEGIN`;
        await probe`SET LOCAL session_replication_role = replica`;
        await probe`
          DELETE FROM event_instances
          WHERE id = (SELECT min(event_instance_id) FROM attendance)`;
        caught = attEdge ? await danglingFor(probe, attEdge) : 0;
      } finally {
        await probe`ROLLBACK`;
        probe.release();
      }
      check(
        "a loaded snapshot matches the manifest's row counts and every FK resolves",
        loadMiscounted.length === 0 && dangling.length === 0 && caught > 0,
        `${loadMiscounted.length === 0 ? "counts match" : `counts differ: ${loadMiscounted.join(", ")}`}; ` +
          `${edges.length} FKs checked, ${dangling.length === 0 ? "none dangling" : `dangling: ${dangling.join(", ")}`}; ` +
          `orphaned attendance probe ${caught > 0 ? `caught (${caught})` : "NOT caught"}`,
      );
    } finally {
      await load.end();
    }

    const dumpedData = execFileSync(
      pgRestore,
      ["--data-only", "-f", "-", path.join(extracted, "snapshot.dump")],
      { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    );
    check(
      "the published dump holds no private-only location's address or coordinates",
      !dumpedData.includes("1 Evergreen Terrace") &&
        !dumpedData.includes("13.3456789") &&
        dumpedData.includes("2 Evergreen Terrace"),
      dumpedData.includes("2 Evergreen Terrace")
        ? "private-only address and coordinates absent; shared location present"
        : "shared location MISSING from the dump (probe is not looking at locations data)",
    );

    // An empty required table: refused before anything is built. The
    // rollback restores it; the leak scan's own connection still sees rows.
    const reserved = await snap.reserve();
    let floorDelivered = 0;
    let floorError = "";
    try {
      await reserved`BEGIN`;
      await reserved`DELETE FROM event_instances_x_event_types`;
      await reserved`DELETE FROM event_tags_x_event_instances`;
      await reserved`DELETE FROM event_instances`;
      await publishSnapshot({
        sql: reserved,
        copyUrl: snapUrl,
        work: publishWork,
        migration: { tag: "harness", createdAt: 0 },
        window: trim.window,
        deliver: () => {
          floorDelivered += 1;
          return Promise.resolve("delivered");
        },
      });
    } catch (e) {
      floorError = e instanceof Error ? e.message : String(e);
    } finally {
      await reserved`ROLLBACK`;
      reserved.release();
    }
    check(
      "an empty required table stops the snapshot before it is published",
      floorError.includes("public.event_instances has 0 rows") &&
        floorDelivered === 0,
      `${floorError ? "refused" : "NOT refused"}, delivered ${floorDelivered}x`,
    );

    // The probe above stops at event_instances, so empty attendance alone.
    const attReserved = await snap.reserve();
    let attFloorDelivered = 0;
    let attFloorError = "";
    try {
      await attReserved`BEGIN`;
      await attReserved`DELETE FROM attendance`;
      await publishSnapshot({
        sql: attReserved,
        copyUrl: snapUrl,
        work: publishWork,
        migration: { tag: "harness", createdAt: 0 },
        window: trim.window,
        deliver: () => {
          attFloorDelivered += 1;
          return Promise.resolve("delivered");
        },
      });
    } catch (e) {
      attFloorError = e instanceof Error ? e.message : String(e);
    } finally {
      await attReserved`ROLLBACK`;
      attReserved.release();
    }
    check(
      "an empty attendance table stops the snapshot before it is published",
      attFloorError.includes("public.attendance has 0 rows") &&
        attFloorDelivered === 0,
      `${attFloorError ? "refused" : "NOT refused"}, delivered ${attFloorDelivered}x`,
    );

    await snap`ALTER TABLE orgs ADD COLUMN snapshot_probe text`;
    let gateError = "";
    try {
      await assertSnapshotColumnsReviewed(snap);
    } catch (e) {
      gateError = e instanceof Error ? e.message : String(e);
    }
    await snap`ALTER TABLE orgs DROP COLUMN snapshot_probe`;
    check(
      "snapshot refuses a kept table with an unreviewed column",
      gateError.includes("public.orgs.snapshot_probe"),
      gateError ? "refused, naming the column" : "DID NOT REFUSE",
    );

    // A real address in a kept table: the scan fails and nothing is built
    // or handed on.
    await snap`
      UPDATE orgs SET website = 'real.person@gmail.com'
      WHERE id = (SELECT min(id) FROM orgs)`;
    let delivered = 0;
    let publishError = "";
    try {
      await publishSnapshot({
        sql: snap,
        copyUrl: snapUrl,
        work,
        migration: { tag: "harness", createdAt: 0 },
        window: trim.window,
        deliver: () => {
          delivered += 1;
          return Promise.resolve("delivered");
        },
      });
    } catch (e) {
      publishError = e instanceof Error ? e.message : String(e);
    }
    // Upload accepted, then the response fails: the run can't say nothing
    // was published.
    const states: DeliveryState[] = [];
    let deliverError = "";
    try {
      await trackDelivery(
        async (file) => {
          await writeTo(path.join(work, "accepted.tar"))(file);
          throw new Error("response body failed");
        },
        (state) => states.push(state),
      )(outFile);
    } catch (e) {
      deliverError = e instanceof Error ? e.message : String(e);
    }
    const lastState = states.at(-1) ?? "none";
    check(
      "a delivery that fails after starting reports the snapshot as maybe replaced",
      deliverError === "response body failed" &&
        lastState === "in-flight" &&
        deliveryOutcome(lastState).includes(
          "may or may not have been replaced",
        ),
      `state ${lastState}: ${deliveryOutcome(lastState)}`,
    );

    check(
      "a leak stops the snapshot before it is built or published",
      publishError.includes("leak scan did not pass") &&
        delivered === 0 &&
        !existsSync(path.join(work, "snapshot.dump")),
      `${publishError ? "refused" : "NOT refused"}, delivered ${delivered}x`,
    );
  } finally {
    await snap.end();
    rmSync(work, { recursive: true, force: true });
  }

  // The orchestrator itself: snapshot mode never opens staging. STAGING_
  // DATABASE_URL points at a listener that counts connections; stub pg tools
  // pass the version check and then fail the dump, after preflight has read
  // prod and the copy.
  const stubs = mkdtempSync(path.join(os.tmpdir(), "f3-snapshot-pgstub-"));
  for (const tool of ["pg_dump", "pg_restore"]) {
    writeFileSync(
      path.join(stubs, tool),
      `#!/usr/bin/env bash\nif [ "\${1:-}" = "--version" ]; then echo "${tool} (PostgreSQL) 18.0"; exit 0; fi\necho "stub ${tool}" >&2; exit 1\n`,
      { mode: 0o755 },
    );
  }
  let stagingConnections = 0;
  const decoy = createServer((socket) => {
    stagingConnections += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => decoy.listen(0, "127.0.0.1", resolve));
  const decoyPort = (decoy.address() as AddressInfo).port;
  const snapshotEnv = {
    ...childEnv,
    PROD_DATABASE_URL: DATABASE_URL,
    INTERMEDIATE_DATABASE_URL: dbUrl(SNAPSHOT_COPY_DB),
    STAGING_DATABASE_URL: `postgresql://decoy:decoy@127.0.0.1:${decoyPort}/f3_staging`,
    PG_BIN_DIR: stubs,
    CLOUD_RUN_JOB: "",
  };
  const script = [
    "-F",
    "@acme/scripts",
    "exec",
    "tsx",
    "src/staging-refresh.ts",
  ];
  try {
    const out = path.join(stubs, "snapshot.tar");
    const runRes = await runAsync(
      [...script, "--snapshot-only", "--snapshot-out", out],
      snapshotEnv,
    );
    check(
      "--snapshot-only never connects to staging",
      stagingConnections === 0 &&
        runRes.out.includes("will dump prod schemas") &&
        runRes.out.includes("stub pg_dump") &&
        runRes.out.includes("DEV SNAPSHOT FAILED") &&
        !existsSync(out),
      `${stagingConnections} connection(s) to the staging decoy; preflight ${runRes.out.includes("will dump prod schemas") ? "passed" : "DID NOT PASS"}`,
    );

    const withYes = await runAsync(
      [...script, "--snapshot-only", "--yes", "--snapshot-out", out],
      snapshotEnv,
    );
    const noOut = await runAsync([...script, "--snapshot-only"], snapshotEnv);
    const inJob = { ...snapshotEnv, CLOUD_RUN_JOB: "harness" };
    const bareOut = await runAsync(
      [...script, "--snapshot-only", "--snapshot-out"],
      inJob,
    );
    const emptyOut = await runAsync(
      [...script, "--snapshot-only", "--snapshot-out="],
      inJob,
    );
    const refreshOut = await runAsync(
      [...script, "--snapshot-out", out],
      snapshotEnv,
    );
    check(
      "--snapshot-only refuses refresh flags, and publishing outside Cloud Run",
      withYes.status !== 0 &&
        withYes.out.includes("can't be combined with --yes") &&
        noOut.status !== 0 &&
        noOut.out.includes("only the job publishes") &&
        stagingConnections === 0,
      `--yes ${withYes.status !== 0 ? "refused" : "ACCEPTED"}, no --snapshot-out ${noOut.status !== 0 ? "refused" : "ACCEPTED"}`,
    );
    check(
      "--snapshot-out is refused without a path, or without --snapshot-only",
      [bareOut, emptyOut].every(
        (r) =>
          r.status !== 0 && r.out.includes("--snapshot-out needs a file path"),
      ) &&
        refreshOut.status !== 0 &&
        refreshOut.out.includes(
          "--snapshot-out only works with --snapshot-only",
        ) &&
        stagingConnections === 0,
      `bare ${bareOut.status !== 0 ? "refused" : "ACCEPTED"}, empty ${emptyOut.status !== 0 ? "refused" : "ACCEPTED"}, ` +
        `without --snapshot-only ${refreshOut.status !== 0 ? "refused" : "ACCEPTED"}`,
    );
  } finally {
    decoy.close();
    rmSync(stubs, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// staging-refresh's load into staging (staging-refresh.load.ts)
// ---------------------------------------------------------------------------

const LOAD_DB = "f3_load_verify";

async function verifyRefreshAccess(sql: postgres.Sql) {
  const read = (stage: string) =>
    readFileSync(
      path.join(repoRoot, "packages/db", `refresh-access-${stage}.sql`),
      "utf8",
    );
  const prod = read("prod");
  const staging = read("staging");
  interface Gap {
    requirement: string;
    object_name: string;
    grantor: string;
    repair: string | null;
    undo: string | null;
  }
  await sql.begin(async (tx) => {
    const checkLogin = async (state: string) => {
      for (const query of [prod, staging]) {
        check(
          `a ${state} refresh login blocks readiness`,
          (await tx.unsafe<Gap[]>(query)).some(
            (g) =>
              g.requirement === "REVIEW LOGIN" &&
              g.repair === null &&
              g.undo === null,
          ),
          "login requires separate review",
        );
      }
    };
    await checkLogin("missing");
    await tx`CREATE ROLE staging_refresh NOLOGIN`;
    await tx`CREATE TABLE public."New Table" (id serial)`;
    await tx`GRANT SELECT ON TABLE public."New Table" TO staging_refresh`;
    const gaps = () => tx.unsafe<Gap[]>(prod);
    await checkLogin("disabled");
    await tx`ALTER ROLE staging_refresh LOGIN VALID UNTIL '2000-01-01'`;
    await checkLogin("password-expired");
    await tx`ALTER ROLE staging_refresh VALID UNTIL 'infinity'`;
    const absent = await gaps();
    for (const schema of ["auth", "drizzle"]) {
      check(
        `missing required schema ${schema} blocks readiness`,
        absent.some(
          (g) =>
            g.object_name === schema &&
            g.requirement === "REVIEW REQUIRED SCHEMA",
        ),
        "optional schemas may be absent",
      );
    }
    await tx`CREATE SCHEMA auth`;
    await tx`CREATE SCHEMA drizzle`;
    await tx`GRANT USAGE ON SCHEMA auth, drizzle TO staging_refresh`;
    const [gap, ...others] = await gaps();
    if (!gap?.repair || !gap.undo) throw new Error("Missing sequence repair");
    check(
      "only the missing sequence gets a reversible read grant",
      !others.length &&
        gap.object_name === 'public."New Table_id_seq"' &&
        gap.repair ===
          'GRANT SELECT ON SEQUENCE public."New Table_id_seq" TO staging_refresh;' &&
        gap.undo ===
          'REVOKE SELECT ON SEQUENCE public."New Table_id_seq" FROM staging_refresh;',
      "table SELECT already present",
    );
    await tx.unsafe(gap.repair);
    check(
      "complete access needs no changes",
      (await gaps()).length === 0,
      "effective access",
    );
    const reviewOnly = async (query: string, requirement: string) => {
      const rows = await tx.unsafe<Gap[]>(query);
      check(
        requirement,
        rows.length === 1 &&
          rows[0]?.requirement === requirement &&
          rows[0].repair === null &&
          rows[0].undo === null,
        "no automatic changes",
      );
    };
    await tx`GRANT load_verify_other TO staging_refresh`;
    await reviewOnly(prod, "REVIEW MEMBERSHIP");
    await tx`REVOKE load_verify_other FROM staging_refresh`;
    await tx`ALTER ROLE staging_refresh CREATEDB`;
    await reviewOnly(prod, "REVIEW ROLE ATTRIBUTES");
    await tx`ALTER ROLE staging_refresh NOCREATEDB`;
    await tx`GRANT UPDATE (id) ON public."New Table" TO staging_refresh`;
    await reviewOnly(prod, "REVIEW WRITE ACCESS");
    await tx`REVOKE UPDATE (id) ON public."New Table" FROM staging_refresh`;
    await tx`GRANT USAGE ON SEQUENCE public."New Table_id_seq" TO staging_refresh`;
    await reviewOnly(prod, "REVIEW WRITE ACCESS");
    await tx`REVOKE USAGE ON SEQUENCE public."New Table_id_seq" FROM staging_refresh`;
    await tx`GRANT DELETE ON public."New Table" TO staging_refresh`;
    await reviewOnly(prod, "REVIEW WRITE ACCESS");
    await tx`REVOKE DELETE ON public."New Table" FROM staging_refresh`;
    await tx`GRANT TRUNCATE ON public."New Table" TO staging_refresh`;
    await reviewOnly(prod, "REVIEW WRITE ACCESS");
    await tx`REVOKE TRUNCATE ON public."New Table" FROM staging_refresh`;
    await tx`GRANT CREATE ON SCHEMA public TO staging_refresh`;
    await reviewOnly(prod, "REVIEW WRITE ACCESS");
    await tx`REVOKE CREATE ON SCHEMA public FROM staging_refresh`;
    await tx.unsafe(`GRANT CREATE ON DATABASE ${LOAD_DB} TO staging_refresh`);
    await reviewOnly(prod, "REVIEW WRITE ACCESS");
    await tx.unsafe(
      `REVOKE CREATE ON DATABASE ${LOAD_DB} FROM staging_refresh`,
    );
    for (const schema of ["identity", "slackbot", "audit", "auth"]) {
      if (schema !== "auth") await tx`CREATE SCHEMA ${tx(schema)}`;
      const table = tx(`${schema}.probe`);
      await tx`CREATE TABLE ${table} (id int)`;
      if (schema !== "auth") {
        const rows = await gaps();
        check(
          `Production checks ${schema} schema and table`,
          rows.some(
            (g) =>
              g.object_name === schema && g.requirement === "USAGE ON SCHEMA",
          ) &&
            rows.some(
              (g) =>
                g.object_name === `${schema}.probe` &&
                g.requirement === "SELECT ON TABLE",
            ),
          "missing schema and table grants",
        );
      }
      if (schema !== "audit") {
        check(
          `Staging checks ${schema} ownership`,
          (await tx.unsafe<Gap[]>(staging)).some(
            (g) =>
              g.object_name === `${schema}.probe` &&
              g.requirement === "REVIEW OWNERSHIP",
          ),
          "unowned load table",
        );
      }
      await tx`DROP TABLE ${table}`;
      if (schema !== "auth") await tx`DROP SCHEMA ${tx(schema)}`;
    }
    await tx.unsafe(gap.undo);
    check(
      "rollback preserves the table grant",
      JSON.stringify(await gaps()) === JSON.stringify([gap]),
      "original gaps restored",
    );
    await tx`CREATE SCHEMA public_history`;
    await tx`CREATE TABLE public_history.events (id int)`;
    const history = await gaps();
    check(
      "history needs both schema and table access",
      history.some(
        (g) =>
          g.repair ===
          "GRANT USAGE ON SCHEMA public_history TO staging_refresh;",
      ) &&
        history.some(
          (g) =>
            g.repair ===
            "GRANT SELECT ON TABLE public_history.events TO staging_refresh;",
        ),
      "schema-only dumps still lock history tables",
    );
    await tx`GRANT SELECT (id) ON public_history.events TO staging_refresh`;
    check(
      "a table revoke would also remove prior column access",
      (await gaps()).some(
        (g) =>
          g.object_name === "public_history.events" &&
          g.repair === null &&
          g.undo === null,
      ),
      "column grant requires separate review",
    );
    await tx`REVOKE SELECT (id) ON public_history.events FROM staging_refresh`;
    await tx`ALTER TABLE public_history.events ENABLE ROW LEVEL SECURITY`;
    check(
      "row security stops automatic grant advice",
      (await gaps()).some(
        (g) =>
          g.object_name === "public_history.events" &&
          g.repair === null &&
          g.undo === null,
      ),
      "a read grant alone cannot authorize the dump",
    );
    await tx`GRANT SELECT ON public_history.events TO staging_refresh`;
    check(
      "row security still requires review with SELECT",
      (await gaps()).some(
        (g) =>
          g.object_name === "public_history.events" &&
          g.requirement === "REVIEW ROW SECURITY" &&
          g.repair === null &&
          g.undo === null,
      ),
      "readable but protected",
    );
    await tx`SET LOCAL ROLE load_verify_other`;
    const blocked = (await gaps()).find(
      (g) => g.object_name === gap.object_name,
    );
    check(
      "insufficient authority stops the repair",
      blocked?.grantor === gap.grantor &&
        blocked.repair === null &&
        blocked.undo === null,
      "owner identified without executable grants",
    );
    await tx`RESET ROLE`;
    await tx`CREATE TABLE drizzle.__drizzle_migrations (id int)`;
    await tx`GRANT SELECT ON drizzle.__drizzle_migrations TO staging_refresh`;
    const missing = await tx.unsafe<Gap[]>(staging);
    check(
      "Staging needs CREATE and effective table ownership",
      missing.length === 2 &&
        missing.some((g) => g.object_name === LOAD_DB) &&
        missing.some(
          (g) => g.object_name === 'public."New Table"' && !g.repair,
        ),
      "ownership is not a table privilege",
    );
    const create = missing.find((g) => g.object_name === LOAD_DB);
    if (!create?.repair || !create.undo)
      throw new Error("Missing CREATE repair");
    await tx.unsafe(create.repair);
    await tx`ALTER TABLE public."New Table" OWNER TO load_verify_owner`;
    await tx`GRANT load_verify_owner TO staging_refresh`;
    check(
      "Staging recognizes inherited ownership",
      (await tx.unsafe(staging)).length === 0,
      "no repair",
    );
    await tx`ALTER ROLE staging_refresh CREATEDB`;
    await reviewOnly(staging, "REVIEW ROLE ATTRIBUTES");
    await tx`ALTER ROLE staging_refresh NOCREATEDB`;
    await tx`GRANT pg_read_all_data TO staging_refresh`;
    await reviewOnly(staging, "REVIEW MEMBERSHIP");
    await tx`REVOKE pg_read_all_data FROM staging_refresh`;
    await tx`GRANT pg_read_all_data TO load_verify_owner`;
    await reviewOnly(staging, "REVIEW MEMBERSHIP");
    await tx`REVOKE pg_read_all_data FROM load_verify_owner`;
    await tx`REVOKE USAGE ON SCHEMA drizzle FROM staging_refresh`;
    await reviewOnly(staging, "REVIEW SCHEMA USAGE");
    await tx`GRANT USAGE ON SCHEMA drizzle TO staging_refresh`;
    await tx`REVOKE SELECT ON drizzle.__drizzle_migrations FROM staging_refresh`;
    await reviewOnly(staging, "REVIEW JOURNAL SELECT");
    await tx`CREATE TABLE drizzle.__drizzle_migrations_old (id int)`;
    await reviewOnly(staging, "REVIEW JOURNAL SELECTION");
    const preferred = tx(`__drizzle_migrations_${LOAD_DB}`);
    await tx`CREATE TABLE drizzle.${preferred} (id int)`;
    await tx`GRANT SELECT ON drizzle.${preferred} TO staging_refresh`;
    await tx`ALTER TABLE public."New Table" ADD PRIMARY KEY (id)`;
    await tx`CREATE SCHEMA outside_load`;
    await tx`CREATE TABLE outside_load.child (id int REFERENCES public."New Table")`;
    check(
      "external referencing tables need owner rights and schema access",
      (await tx.unsafe<Gap[]>(staging)).some(
        (g) =>
          g.object_name === "outside_load.child" &&
          g.requirement === "REVIEW OWNERSHIP",
      ),
      "the loader drops inbound constraints",
    );
    await tx`ALTER TABLE outside_load.child OWNER TO load_verify_owner`;
    await reviewOnly(staging, "REVIEW SCHEMA USAGE");
    await tx`GRANT USAGE ON SCHEMA outside_load TO staging_refresh`;
    await tx`CREATE SCHEMA reporting`;
    await tx`CREATE TABLE reporting.parent (a int, b int, PRIMARY KEY (a,b))`;
    await tx`CREATE TABLE public.extra (x int, y int, FOREIGN KEY (x,y) REFERENCES reporting.parent)`;
    await tx`ALTER TABLE public.extra OWNER TO load_verify_owner`;
    await tx`GRANT REFERENCES (a) ON reporting.parent TO staging_refresh`;
    const outbound = await tx.unsafe<Gap[]>(staging);
    check(
      "outbound keys require parent schema access and every referenced column",
      outbound.some(
        (g) =>
          g.object_name === "reporting" &&
          g.requirement === "REVIEW SCHEMA USAGE",
      ) &&
        outbound.some(
          (g) =>
            g.object_name === "reporting.parent" &&
            g.requirement === "REVIEW REFERENCES",
        ),
      "a partial column grant is insufficient",
    );
    await tx`GRANT USAGE ON SCHEMA reporting TO staging_refresh`;
    await reviewOnly(staging, "REVIEW REFERENCES");
    await tx`GRANT REFERENCES (b) ON reporting.parent TO staging_refresh`;
    check(
      "column REFERENCES suffices without parent ownership",
      (await tx.unsafe(staging)).length === 0,
      "all referenced columns",
    );
    await tx`REVOKE REFERENCES (a,b) ON reporting.parent FROM staging_refresh`;
    await tx`GRANT REFERENCES ON reporting.parent TO staging_refresh`;
    await tx.unsafe(create.undo);
    const restored = await tx.unsafe<Gap[]>(staging);
    check(
      "undo removes only CREATE",
      restored.length === 1 && restored[0]?.object_name === LOAD_DB,
      "ownership remains",
    );
  });
}

/**
 * Staging's conditions in miniature: tables owned by a role that the job's
 * non-superuser login belongs to, an audit-style AFTER INSERT trigger with a
 * history table, and an FK that dropFksAndTruncate drops. Checks that the
 * trigger-free load skips the audit rows and leaves the triggers on (after a
 * failed load too), and that each refusal comes before the truncate.
 */
async function verifyLoadWithoutTriggers(): Promise<void> {
  console.log("\n--- staging-refresh load (triggers disabled) ---");
  const admin = postgres(dbUrl("postgres"), {
    max: 1,
    onnotice: () => undefined,
  });
  await admin.unsafe(`CREATE DATABASE ${LOAD_DB}`);
  await admin.unsafe(`CREATE ROLE load_verify_owner NOLOGIN`);
  await admin.unsafe(`CREATE ROLE load_verify_other NOLOGIN`);
  await admin.unsafe(
    `CREATE ROLE load_verify_runner LOGIN PASSWORD 'load_verify_runner' IN ROLE load_verify_owner`,
  );
  await admin.end();

  const superUrl = dbUrl(LOAD_DB);
  const runnerUrl = (() => {
    const url = new URL(superUrl);
    url.username = "load_verify_runner";
    url.password = "load_verify_runner";
    return url.toString();
  })();
  const su = postgres(superUrl, { max: 1, onnotice: () => undefined });
  const runner = postgres(runnerUrl, { max: 1, onnotice: () => undefined });
  const work = mkdtempSync(path.join(os.tmpdir(), "f3-load-verify-"));
  const dump = path.join(work, "load.dump");
  const tables = ["lv.parent", "lv.child"];
  const fk = {
    table: `"lv"."child"`,
    name: `"child_parent_fk"`,
    def: "FOREIGN KEY (parent_id) REFERENCES lv.parent(id)",
    validated: true,
  };
  const state = async () => {
    const [row] = await su<
      { parent: number; child: number; history: number; off: string[] }[]
    >`
      SELECT (SELECT count(*)::int FROM lv.parent) AS parent,
        (SELECT count(*)::int FROM lv.child) AS child,
        (SELECT count(*)::int FROM lv.history) AS history,
        ARRAY(SELECT tg.tgname::text FROM pg_trigger tg
          JOIN pg_class c ON c.oid = tg.tgrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'lv' AND NOT tg.tgisinternal
            AND tg.tgenabled <> 'O') AS off`;
    if (!row) throw new Error("load harness: no state row");
    return row;
  };
  const load = () =>
    pgTool(
      "pg_restore",
      [
        "--data-only",
        "--no-owner",
        "--no-privileges",
        "--single-transaction",
        "--exit-on-error",
        LOAD_WITHOUT_TRIGGERS,
        "-d",
        LOAD_DB,
        dump,
      ],
      runnerUrl,
      { pgoptions: LOAD_PGOPTIONS },
    );
  /** The refusal's message, or what happened instead. */
  const refusal = async (fks: (typeof fk)[]): Promise<string> => {
    try {
      await dropFksAndTruncate(runner, fks, tables);
      return "no refusal: the truncate went ahead";
    } catch (error) {
      return error instanceof Refusal
        ? error.message
        : `not a Refusal: ${String(error)}`;
    }
  };
  try {
    await su.unsafe(`
      CREATE SCHEMA lv AUTHORIZATION load_verify_owner;
      CREATE TABLE lv.parent (id int PRIMARY KEY);
      CREATE TABLE lv.child (id int PRIMARY KEY,
        parent_id int CONSTRAINT child_parent_fk REFERENCES lv.parent (id));
      CREATE TABLE lv.history (row_id int);
      ALTER TABLE lv.parent OWNER TO load_verify_owner;
      ALTER TABLE lv.child OWNER TO load_verify_owner;
      ALTER TABLE lv.history OWNER TO load_verify_owner;
      CREATE FUNCTION lv.audit() RETURNS trigger LANGUAGE plpgsql
        SECURITY DEFINER AS $$
        BEGIN INSERT INTO lv.history VALUES (NEW.id); RETURN NULL; END $$;
      CREATE TRIGGER zz_audit_parent AFTER INSERT ON lv.parent
        FOR EACH ROW EXECUTE FUNCTION lv.audit();
      CREATE TRIGGER zz_audit_child AFTER INSERT ON lv.child
        FOR EACH ROW EXECUTE FUNCTION lv.audit();
      INSERT INTO lv.parent SELECT generate_series(1, 50);
      INSERT INTO lv.child SELECT g, g FROM generate_series(1, 50) g;
      TRUNCATE lv.history;`);
    await pgTool(
      "pg_dump",
      ["--data-only", "-Fc", "-t", "lv.parent", "-t", "lv.child", "-f", dump],
      superUrl,
    );

    await dropFksAndTruncate(runner, [fk], tables);
    await load();
    const loaded = await state();
    check(
      "staging load as the non-superuser owner: rows in, no audit rows, triggers back on",
      loaded.parent === 50 &&
        loaded.child === 50 &&
        loaded.history === 0 &&
        loaded.off.length === 0,
      `parent ${loaded.parent}, child ${loaded.child}, history ${loaded.history}, not enabled: ${loaded.off.join(", ") || "none"}`,
    );

    // Loading the same rows again fails on the primary keys and rolls back.
    const failed = await load().then(
      () => "loaded",
      () => "failed",
    );
    const after = await state();
    check(
      "a failed load leaves the triggers on",
      failed === "failed" &&
        after.off.length === 0 &&
        after.history === 0 &&
        after.parent === 50,
      `${failed}; not enabled: ${after.off.join(", ") || "none"}, history ${after.history}`,
    );

    await su.unsafe(
      `ALTER TABLE lv.child ADD CONSTRAINT child_parent_fk FOREIGN KEY (parent_id) REFERENCES lv.parent (id)`,
    );
    // The ownership case makes child, which holds the FK, unowned: the
    // refusal has to come before the FK drop's own "must be owner" error.
    const refusals: [string, string, string, string, (typeof fk)[]][] = [
      [
        "a system trigger left after the FK drop (DEFERRABLE unique)",
        `ALTER TABLE lv.parent ADD CONSTRAINT parent_id_deferrable UNIQUE (id) DEFERRABLE`,
        `ALTER TABLE lv.parent DROP CONSTRAINT parent_id_deferrable`,
        "parent_id_deferrable",
        [fk],
      ],
      [
        "a trigger not in the default enabled state",
        `ALTER TABLE lv.parent DISABLE TRIGGER zz_audit_parent`,
        `ALTER TABLE lv.parent ENABLE TRIGGER zz_audit_parent`,
        "lv.parent.zz_audit_parent",
        [fk],
      ],
      [
        "a loaded table the job's login doesn't own",
        `ALTER TABLE lv.child OWNER TO load_verify_other`,
        `ALTER TABLE lv.child OWNER TO load_verify_owner`,
        "doesn't own lv.child",
        [fk],
      ],
    ];
    for (const [what, setUp, undo, expected, fks] of refusals) {
      await su.unsafe(setUp);
      const message = await refusal(fks);
      if (expected === "doesn't own lv.child") {
        check(
          "ownership refusal directs operators to access checks",
          message.includes("docs/STAGING_REFRESH.md#check-refresh-access") &&
            !message.includes("setup.sh"),
          message,
        );
      }
      const kept = await state();
      const [fkLeft] = await su<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_constraint
        WHERE conname = 'child_parent_fk'`;
      await su.unsafe(undo);
      check(
        `the load refuses before the truncate on ${what}`,
        message.includes(expected) &&
          kept.parent === 50 &&
          kept.child === 50 &&
          fkLeft?.n === 1,
        `${message.slice(0, 160)}; rows ${kept.parent}/${kept.child}, FK ${fkLeft?.n === 1 ? "kept" : "dropped"}`,
      );
    }
    await verifyRefreshAccess(su);
  } finally {
    await runner.end();
    await su.end();
    rmSync(work, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  console.log("=== obfuscate-db verification harness (sandbox seed only) ===");

  // --- 1. Throwaway Postgres ------------------------------------------------
  const stopPostgres = await startPostgres();

  // An abrupt SIGINT/SIGTERM (Ctrl-C) skips the finally below, so stop the
  // throwaway Postgres on those signals too.
  const onSignal = (): void => {
    try {
      stopPostgres();
    } catch {
      // best effort
    }
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  let sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  try {
    // --- 2. Migrate + seed (same recipe as preview-env.yml) ------------------
    // The children get DATABASE_URL from their environment, which takes
    // precedence over anything a package's .env file sets.
    const childEnv = {
      CI: "",
      SKIP_ENV_VALIDATION: "1",
      DATABASE_URL,
      // obfuscate-db.ts now requires this (a committed salt let anyone
      // rebuild a rainbow table against the public repo). This harness only
      // ever touches a throwaway sandbox database, so a fixed test value is
      // fine here — real runs must use a real secret from the prod secret
      // manager, never this one.
      OBFUSCATION_SALT: "sandbox-verify-harness-test-salt-not-for-real-use",
    };
    run("pnpm", ["db:migrate:local"], childEnv);
    run("pnpm", ["db:seed:local"], childEnv);

    // --- 2b. Every column the migrations create has been reviewed -------------
    // obfuscate-db refuses a column missing from obfuscate-db.columns.txt. Say
    // which up front, so a migration PR that adds one fails here with the fix
    // in the message rather than halfway through the harness.
    const unreviewedAtHead = unreviewedColumns(
      await readTargetColumns(sql),
      readColumnSnapshot(),
    );
    check(
      "every column at head is in obfuscate-db.columns.txt",
      unreviewedAtHead.length === 0,
      unreviewedAtHead.length === 0
        ? "all reviewed"
        : `not reviewed: ${unreviewedAtHead.join(", ")}`,
    );
    if (unreviewedAtHead.length > 0) {
      throw new Error(
        `${unreviewedAtHead.length} column(s) at head are missing from ` +
          `tooling/scripts/src/obfuscate-db.columns.txt: ${unreviewedAtHead.join(", ")}. ` +
          `Classify each in obfuscate-db.ts (and docs/STAGING_REFRESH.md), then add ` +
          `it with: pnpm -F @acme/scripts obfuscate-db -- --update-column-snapshot`,
      );
    }

    // --- 3. Synthetic PII + pre-counts --------------------------------------
    const planted = await plantSyntheticPii(sql);
    const { userId } = planted;

    const historyTables = (
      await sql<{ qualified: string }[]>`
        SELECT n.nspname || '.' || c.relname AS qualified FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public_history'
          AND c.relkind IN ('r', 'p', 'm') AND NOT c.relispartition
        ORDER BY c.relname`
    ).map((row) => row.qualified);
    const [historyFixture] = await sql<
      { historical: boolean; live: boolean }[]
    >`
      SELECT EXISTS (
        SELECT 1 FROM public_history.users
        WHERE row_id = ${String(userId)}
          AND (old_row ->> 'email' = 'history.only@example.com'
            OR new_row ->> 'email' = 'history.only@example.com')
      ) AS historical,
      EXISTS (SELECT 1 FROM users WHERE email = 'history.only@example.com') AS live`;
    check(
      "historical-only PII fixture captured by the audit trigger",
      historyFixture?.historical === true && historyFixture.live === false,
      `history ${historyFixture?.historical ? "populated" : "missing"}, source ${historyFixture?.live ? "still holds historical email" : "does not hold historical email"}`,
    );

    // Count directly private locations, then add the two known inherited-only
    // fixtures. Their false-flagged references exclude them from this query;
    // the expected count does not reproduce the obfuscator's ancestry logic.
    const [privateOnlyBefore] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM (
        SELECT location_id FROM (
          SELECT location_id, is_private FROM events
          WHERE location_id IS NOT NULL
          UNION ALL
          SELECT location_id, is_private FROM event_instances
          WHERE location_id IS NOT NULL
        ) refs
        GROUP BY location_id
        HAVING bool_and(is_private)
      ) private_only`;
    const expectedDroppedLocations =
      (privateOnlyBefore?.n ?? 0) + planted.inheritedLocationIds.length;

    for (const table of EMPTY_TABLES.filter((t) => t.startsWith("identity."))) {
      const [row] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ${sql(table)}`;
      check(
        `${table} planted before obfuscation`,
        (row?.n ?? 0) > 0,
        `${row?.n ?? "?"} rows`,
      );
    }

    const preCounts = new Map<string, number>();
    for (const table of KEPT_TABLES) {
      const [row] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ${sql(table)}`;
      preCounts.set(table, row?.n ?? 0);
    }

    const { violations: preViolations } = await sweepForEmails(sql);
    console.log(
      `\nPre-obfuscation sweep: ${preViolations.length} real-looking email value(s) present (expected > 0).`,
    );
    if (preViolations.length === 0) {
      throw new Error("Harness bug: expected planted PII before obfuscation");
    }

    // --- 3a. --snapshot-only, on a clone taken before obfuscation -------------
    await sql.end();
    await cloneForSnapshot();
    sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
    await verifySnapshotMode(childEnv);
    await verifyLoadWithoutTriggers();

    // --- 3b. Stash the target's own API keys ------------------------------------
    // On a real refresh the stash runs on staging before the load; here the
    // sandbox plays both roles. Restored in 5c after the logins exist.
    const [keysBefore] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM api_keys`;
    run(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/staging-api-keys.ts",
        "--allow-db",
        DB_NAME,
        "--stash",
      ],
      childEnv,
    );

    // Dry-run must leave every copied snapshot intact, including payloads:
    // unchanged counts alone would miss rewriting values in place.
    const historyFingerprint = async () => {
      const hashes: string[] = [];
      for (const table of historyTables) {
        const [row] = await sql<{ h: string | null }[]>`
          SELECT md5(string_agg(h::text, '|' ORDER BY id)) AS h
          FROM ${sql(table)} h`;
        hashes.push(row?.h ?? "");
      }
      return hashes.join("|");
    };
    const historyBeforeDryRun = await historyFingerprint();
    const dryRun = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.ts",
        "--allow-db",
        DB_NAME,
        "--i-understand-this-rewrites-data",
        "--dry-run",
      ],
      { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
    );
    const historyAfterDryRun = await historyFingerprint();
    check(
      "dry-run leaves audit history unchanged",
      dryRun.status === 0 &&
        dryRun.stdout.toString().includes("No data was written") &&
        historyBeforeDryRun === historyAfterDryRun,
      `exit ${dryRun.status}, history ${historyBeforeDryRun === historyAfterDryRun ? "unchanged" : "REWRITTEN"}`,
    );

    // --- 4. Run the obfuscator (NO --preserve-local-seed) --------------------
    run(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.ts",
        "--allow-db",
        DB_NAME,
        "--i-understand-this-rewrites-data",
      ],
      childEnv,
    );

    const [legacyStrava] = await sql<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM users u WHERE EXISTS (SELECT 1 FROM jsonb_object_keys(u.meta) k WHERE left(k, 7) = 'strava_')`;
    check(
      "legacy Strava metadata removed",
      legacyStrava?.n === 0,
      "credential key count only",
    );

    // --- 5. Assertions --------------------------------------------------------
    console.log("\nAssertions:");

    const { violations, columnsScanned } = await sweepForEmails(sql);
    check(
      "email sweep",
      violations.length === 0,
      violations.length === 0
        ? `0 non-obfuscated emails across ${columnsScanned} text/json columns (public + auth + identity + slackbot)`
        : `${violations.length} leaked: ${violations.slice(0, 5).join("; ")}`,
    );

    for (const table of EMPTY_TABLES) {
      const [row] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ${sql(table)}`;
      check(`${table} empty`, row?.n === 0, `${row?.n ?? "?"} rows`);
    }

    // Source UPDATE/DELETE jobs generate audit rows containing original OLD
    // values. Clearing history before those jobs would leave these populated.
    const populatedHistory: string[] = [];
    for (const table of historyTables) {
      const [row] = await sql<{ present: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM ${sql(table)}) AS present`;
      if (row?.present) populatedHistory.push(table);
    }
    check(
      "historical and obfuscation-generated snapshots discarded",
      historyTables.length === 29 && populatedHistory.length === 0,
      `${historyTables.length} history tables, ${populatedHistory.length} populated${populatedHistory.length > 0 ? `: ${populatedHistory.join(", ")}` : ""}`,
    );
    const [auditStructure] = await sql<
      { functions: number; triggers: number }[]
    >`
      SELECT (SELECT count(*)::int FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'audit'
          AND p.proname IN ('log_change', 'enable_tracking', 'disable_tracking')) AS functions,
        (SELECT count(*)::int FROM pg_trigger t
          JOIN pg_proc p ON p.oid = t.tgfoid
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'audit' AND p.proname = 'log_change'
            AND NOT t.tgisinternal AND t.tgenabled = 'O') AS triggers`;
    check(
      "audit helpers and enabled source triggers retained",
      auditStructure?.functions === 3 && auditStructure.triggers === 27,
      `${auditStructure?.functions ?? "?"} helpers, ${auditStructure?.triggers ?? "?"} enabled triggers`,
    );
    // Prove capture still works after the purge. Roll back both the source
    // change and its snapshot so later verification still sees empty history.
    const captureRollback = new Error("Rollback audit capture fixture");
    try {
      await sql.begin(async (tx) => {
        await tx`
          UPDATE users SET f3_name = 'Audit Capture Fixture' WHERE id = ${userId}`;
        const [captured] = await tx<{ present: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM public_history.users
            WHERE row_id = ${String(userId)} AND op = 'U'
              AND old_row ->> 'f3_name' = ${`F3 ${userId}`}
              AND new_row ->> 'f3_name' = 'Audit Capture Fixture') AS present`;
        check(
          "source writes still capture history after obfuscation",
          captured?.present === true,
          captured?.present ? "snapshot captured" : "snapshot missing",
        );
        throw captureRollback;
      });
    } catch (error) {
      if (error !== captureRollback) throw error;
    }

    let countsOk = true;
    const countDetails: string[] = [];
    for (const table of KEPT_TABLES) {
      const [row] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ${sql(table)}`;
      const before =
        (preCounts.get(table) ?? -1) -
        (table === "locations" ? expectedDroppedLocations : 0);
      if (row?.n !== before) {
        countsOk = false;
        countDetails.push(`${table}: ${before} -> ${row?.n ?? "?"}`);
      }
    }
    check(
      "kept-table row counts unchanged",
      countsOk,
      countsOk
        ? `${KEPT_TABLES.length} tables identical (less ${expectedDroppedLocations} private-only location(s))`
        : countDetails.join("; "),
    );

    const [locs] = await sql<
      {
        private_gone: boolean;
        mixed_kept: boolean;
        unused_kept: boolean;
        private_event_unlinked: boolean;
        private_only_left: number;
      }[]
    >`
      SELECT
        NOT EXISTS (SELECT 1 FROM locations
          WHERE id = ${planted.privateLocationId}) AS private_gone,
        EXISTS (SELECT 1 FROM locations
          WHERE id = ${planted.mixedLocationId}) AS mixed_kept,
        EXISTS (SELECT 1 FROM locations
          WHERE id = ${planted.unusedLocationId}) AS unused_kept,
        EXISTS (SELECT 1 FROM events WHERE id = ${planted.privateEventId}
          AND location_id IS NULL) AS private_event_unlinked,
        (SELECT count(*)::int FROM (
          SELECT location_id FROM (
            SELECT location_id, is_private FROM events
            WHERE location_id IS NOT NULL
            UNION ALL
            SELECT location_id, is_private FROM event_instances
            WHERE location_id IS NOT NULL
          ) refs
          GROUP BY location_id
          HAVING bool_and(is_private)
        ) private_only) AS private_only_left`;
    check(
      "locations only private events use are dropped",
      (privateOnlyBefore?.n ?? 0) > 0 &&
        locs?.private_gone === true &&
        locs.mixed_kept &&
        locs.unused_kept &&
        locs.private_event_unlinked &&
        locs.private_only_left === 0,
      `${expectedDroppedLocations} dropped; private-only ${locs?.private_gone ? "gone" : "KEPT"}, shared ${locs?.mixed_kept ? "kept" : "DROPPED"}, unused ${locs?.unused_kept ? "kept" : "DROPPED"}, private event ${locs?.private_event_unlinked ? "kept without a location" : "NOT unlinked"}, ${locs?.private_only_left ?? "?"} left`,
    );

    const [inherited] = await sql<
      {
        locations_left: number;
        events_unlinked: number;
        instances_unlinked: number;
        request_unlinked: boolean;
        org_unlinked: boolean;
      }[]
    >`
      SELECT
        (SELECT count(*)::int FROM locations
          WHERE id IN ${sql(planted.inheritedLocationIds)}) AS locations_left,
        (SELECT count(*)::int FROM events
          WHERE id IN ${sql(planted.inheritedEventIds)}
            AND location_id IS NULL) AS events_unlinked,
        (SELECT count(*)::int FROM event_instances
          WHERE id IN ${sql(planted.inheritedInstanceIds)}
            AND location_id IS NULL) AS instances_unlinked,
        EXISTS (SELECT 1 FROM update_requests
          WHERE id = ${planted.inheritedRequestId}
            AND location_id IS NULL) AS request_unlinked,
        EXISTS (SELECT 1 FROM orgs WHERE id = ${planted.inheritedOrgId}
          AND default_location_id IS NULL) AS org_unlinked`;
    check(
      "private series descendants and instances cannot preserve exclusive locations",
      inherited?.locations_left === 0 &&
        inherited.events_unlinked === planted.inheritedEventIds.length &&
        inherited.instances_unlinked === planted.inheritedInstanceIds.length &&
        inherited.request_unlinked &&
        inherited.org_unlinked,
      `${inherited?.locations_left ?? "?"} locations left; ${inherited?.events_unlinked ?? "?"}/${planted.inheritedEventIds.length} events and ${inherited?.instances_unlinked ?? "?"}/${planted.inheritedInstanceIds.length} instances kept without locations; request ${inherited?.request_unlinked ? "unlinked" : "NOT unlinked"}, org ${inherited?.org_unlinked ? "unlinked" : "NOT unlinked"}`,
    );

    const [shared] = await sql<
      {
        location_kept: boolean;
        events_linked: number;
        instance_linked: boolean;
      }[]
    >`
      SELECT
        EXISTS (SELECT 1 FROM locations
          WHERE id = ${planted.mixedLocationId}) AS location_kept,
        (SELECT count(*)::int FROM events
          WHERE id IN ${sql(planted.mixedEventIds)}
            AND location_id = ${planted.mixedLocationId}) AS events_linked,
        EXISTS (SELECT 1 FROM event_instances
          WHERE id = ${planted.mixedInstanceId}
            AND location_id = ${planted.mixedLocationId}) AS instance_linked`;
    check(
      "public-shared locations retain inherited-private series and instance references",
      shared?.location_kept === true &&
        shared.events_linked === planted.mixedEventIds.length &&
        shared.instance_linked,
      `location ${shared?.location_kept ? "kept" : "DROPPED"}; ${shared?.events_linked ?? "?"}/${planted.mixedEventIds.length} events linked; instance ${shared?.instance_linked ? "linked" : "UNLINKED"}`,
    );

    const [publicRelations] = await sql<
      { parent_kept: boolean; sibling_kept: boolean }[]
    >`
      SELECT
        EXISTS (SELECT 1 FROM events e JOIN locations l ON e.location_id = l.id
          WHERE e.id = ${planted.publicParentEventId}
            AND l.id = ${planted.publicParentLocationId}) AS parent_kept,
        EXISTS (SELECT 1 FROM events e JOIN locations l ON e.location_id = l.id
          WHERE e.id = ${planted.publicSiblingEventId}
            AND l.id = ${planted.publicSiblingLocationId}) AS sibling_kept`;
    check(
      "a private child does not make its public parent or sibling locations private",
      publicRelations?.parent_kept === true && publicRelations.sibling_kept,
      `parent location/reference ${publicRelations?.parent_kept ? "kept" : "LOST"}; sibling location/reference ${publicRelations?.sibling_kept ? "kept" : "LOST"}`,
    );

    const [cycle] = await sql<
      { location_gone: boolean; event_unlinked: boolean }[]
    >`
      SELECT
        NOT EXISTS (SELECT 1 FROM locations
          WHERE id = ${planted.cycleLocationId}) AS location_gone,
        EXISTS (SELECT 1 FROM events WHERE id = ${planted.cycleEventId}
          AND location_id IS NULL) AS event_unlinked`;
    check(
      "a private self-referencing series terminates and loses only its location",
      cycle?.location_gone === true && cycle.event_unlinked,
      `location ${cycle?.location_gone ? "gone" : "KEPT"}; event ${cycle?.event_unlinked ? "kept without a location" : "NOT unlinked"}`,
    );

    const [named] = await sql<
      {
        f3_name: string | null;
        first_name: string | null;
        last_name: string | null;
      }[]
    >`SELECT f3_name, first_name, last_name FROM users WHERE id = ${userId}`;
    check(
      "planted user renamed to F3/First/Last <id>",
      named?.f3_name === `F3 ${userId}` &&
        named.first_name === `First ${userId}` &&
        named.last_name === `Last ${userId}`,
      `${named?.f3_name} / ${named?.first_name} / ${named?.last_name}`,
    );

    // Deterministic cross-table consistency: jane@example.com must map to the
    // same fake in users.email and update_requests.submitted_by.
    const expectedUserEmail = `${SINK_PREFIX}${userId}${SINK_SUFFIX}`;
    const [fakeUser] = await sql<{ email: string }[]>`
      SELECT email FROM users WHERE id = ${userId}`;
    const [request] = await sql<
      {
        submitted_by: string;
        location_description: string | null;
        ao_website: string | null;
        event_meta_matches: boolean | null;
        token_changed: boolean;
        token_unique: boolean;
      }[]
    >`
      SELECT r.submitted_by, r.location_description, r.ao_website,
        r.event_meta = ${sql.json({
          contact: expectedUserEmail,
          nested: { note: `Email ${expectedUserEmail}` },
          count: 2,
          active: true,
        })}::jsonb AS event_meta_matches,
        r.token <> ${SYNTHETIC_REQUEST_TOKEN}::uuid AS token_changed,
        NOT EXISTS (
          SELECT 1 FROM update_requests AS other
          WHERE other.id <> r.id AND other.token = r.token
        ) AS token_unique
      FROM update_requests AS r WHERE r.id = ${planted.requestId}`;
    check(
      "deterministic cross-table email mapping",
      fakeUser?.email === request?.submitted_by &&
        fakeUser?.email === expectedUserEmail,
      `users.email=${fakeUser?.email} vs update_requests.submitted_by=${request?.submitted_by}`,
    );

    const [expansion] = await sql<
      {
        user_lat: number;
        user_lon: number;
        pinned_lat: number;
        pinned_lon: number;
      }[]
    >`
      SELECT user_lat, user_lon, pinned_lat, pinned_lon FROM expansions
      WHERE id = ${planted.expansionId}`;
    check(
      "expansion user latitude rounded to one decimal",
      !!expansion && expansion.user_lat === 35.7,
      `row ${expansion ? "present" : "missing"}; latitude ${expansion?.user_lat ?? "missing"}`,
    );
    check(
      "expansion user longitude rounded to one decimal",
      !!expansion && expansion.user_lon === -81,
      `row ${expansion ? "present" : "missing"}; longitude ${expansion?.user_lon ?? "missing"}`,
    );
    check(
      "expansion pinned coordinates preserved",
      !!expansion &&
        expansion.pinned_lat === 35.61234 &&
        expansion.pinned_lon === -80.93456,
      `row ${expansion ? "present" : "missing"}; pinned coordinates ${expansion?.pinned_lat ?? "missing"}, ${expansion?.pinned_lon ?? "missing"}`,
    );

    const [membership] = await sql<{ notes: string | null }[]>`
      SELECT notes FROM expansions_x_users
      WHERE expansion_id = ${planted.expansionId} AND user_id = ${userId}`;
    check(
      "expansion membership notes cleared to NULL",
      !!membership && membership.notes === null,
      `row ${membership ? "present" : "missing"}; notes ${membership?.notes === null ? "NULL" : "not NULL"}`,
    );

    const [achievement] = await sql<{ description: string | null }[]>`
      SELECT description FROM achievements
      WHERE id = ${planted.achievementId}`;
    check(
      "achievement description email scrubbed with prose preserved",
      !!achievement &&
        achievement.description === `Award contact: ${expectedUserEmail}`,
      `row ${achievement ? "present" : "missing"}; description ${achievement?.description ?? "missing"}`,
    );

    const [location] = await sql<
      { email: string | null; description: string | null }[]
    >`
      SELECT email, description FROM locations
      WHERE id = ${planted.mixedLocationId}`;
    check(
      "retained location email rewritten to its row sink",
      !!location &&
        location.email ===
          `${SINK_PREFIX}location-${planted.mixedLocationId}${SINK_SUFFIX}`,
      `row ${location ? "present" : "missing"}; email ${location?.email ?? "missing"}`,
    );
    check(
      "retained location description replaced with lorem ipsum",
      !!location &&
        !!location.description &&
        location.description.trim().length > 0 &&
        location.description !== SYNTHETIC_LOCATION_DESCRIPTION &&
        isLoremText(location.description),
      `row ${location ? "present" : "missing"}; description ${location?.description ?? "missing"}`,
    );

    check(
      "request location description replaced with lorem ipsum",
      !!request &&
        !!request.location_description &&
        request.location_description.trim().length > 0 &&
        request.location_description !==
          SYNTHETIC_REQUEST_LOCATION_DESCRIPTION &&
        isLoremText(request.location_description),
      `row ${request ? "present" : "missing"}; location description ${request?.location_description ?? "missing"}`,
    );
    check(
      "request AO website email scrubbed with prose preserved",
      !!request &&
        request.ao_website ===
          `Contact ${expectedUserEmail} for the AO website`,
      `row ${request ? "present" : "missing"}; AO website ${request?.ao_website ?? "missing"}`,
    );
    check(
      "request event metadata scrubbed with structure preserved",
      !!request && request.event_meta_matches === true,
      `row ${request ? "present" : "missing"}; metadata ${request?.event_meta_matches === true ? "matches" : "does not match"}`,
    );
    check(
      "request capability token changed and unique",
      !!request &&
        request.token_changed === true &&
        request.token_unique === true,
      `row ${request ? "present" : "missing"}; token ${request?.token_changed === true ? "changed" : "unchanged"}; unique ${request?.token_unique === true ? "yes" : "no"}`,
    );

    const [instance] = await sql<{ backblast: string | null }[]>`
      SELECT backblast FROM event_instances
      WHERE name = 'Synthetic Beatdown' LIMIT 1`;
    const backblastOk =
      !!instance?.backblast &&
      !instance.backblast.includes("bob.smith@yahoo.com") &&
      isLoremText(instance.backblast);
    check(
      "free-text backblast replaced with lorem ipsum",
      backblastOk,
      instance?.backblast ?? "missing",
    );

    const [mentionRow] = await sql<{ meta: string | null }[]>`
      SELECT meta::text AS meta FROM event_instances
      WHERE name = 'Mention-Only Beatdown' LIMIT 1`;
    const mentionOk =
      !!mentionRow?.meta &&
      !mentionRow.meta.includes("U0REALSLACK") &&
      /<@Uf3[0-9a-f]{8,}>/.test(mentionRow.meta);
    check(
      "Slack mention in JSON scrubbed with no email present",
      mentionOk,
      mentionRow?.meta ?? "missing",
    );

    const [pipeRow] = await sql<{ note: string | null }[]>`
      SELECT meta->>'note' AS note FROM event_instances
      WHERE name = 'Pipe-Mention Beatdown' LIMIT 1`;
    const pipeText = pipeRow?.note ?? "";
    const pipeOk =
      !!pipeRow?.note &&
      // Neither member id survives...
      !pipeText.includes("U0PIPEFORM") &&
      !pipeText.includes("W0GRIDUSER") &&
      // ...nor the display name Slack inlined after the pipe...
      !pipeText.includes("bob.smith") &&
      !pipeText.includes("Grid Person") &&
      // ...and the replacement emits the bare form, so no pipe remains.
      !pipeText.includes("|") &&
      (pipeText.match(/<@Uf3[0-9a-f]{8,}>/g) ?? []).length === 2;
    check("piped/enterprise Slack mentions scrubbed", pipeOk, pipeText);

    const [joinerRow] = await sql<{ name: string; fngs: string | null }[]>`
      SELECT name, meta->>'backblast_fngs' AS fngs FROM event_instances
      WHERE name LIKE 'Joiner-Mention Beatdown%' LIMIT 1`;
    check(
      "Slack mentions holding a word joiner scrubbed",
      /^Joiner-Mention Beatdown <@Uf3[0-9a-f]{8,}> <@Uf3[0-9a-f]{8,}>$/.test(
        joinerRow?.name ?? "",
      ) && /^<@Uf3[0-9a-f]{8,}>, /.test(joinerRow?.fngs ?? ""),
      JSON.stringify(joinerRow ?? "missing"),
    );
    const [, joinerEmail = "", plainEmail = ""] = (joinerRow?.fngs ?? "").split(
      ", ",
    );
    check(
      "email holding a word joiner gets the same fake as without it",
      isSinkAddress(joinerEmail) && joinerEmail === plainEmail,
      JSON.stringify(joinerRow?.fngs ?? "missing"),
    );

    const [hexRow] = await sql<{ note: string | null }[]>`
      SELECT meta->>'note' AS note FROM event_instances
      WHERE name = 'Hex-Mention Beatdown' LIMIT 1`;
    const hexText = hexRow?.note ?? "";
    check(
      "all-hex real Slack id rewritten to the lowercase fake form",
      !hexText.includes("UABC12345") &&
        /^Thanks <@Uf3[0-9a-f]{8,}> for the coffee\.$/.test(hexText),
      hexText,
    );

    // Prose: names gone, lorem only, about the same length, same line
    // breaks; Block Kit keeps its blocks, types and emoji.
    const [prose] = await sql<
      {
        description: string | null;
        preblast: string | null;
        backblast: string | null;
        rich: string | null;
      }[]
    >`
      SELECT description, preblast, backblast, backblast_rich::text AS rich
      FROM event_instances WHERE name = 'Real-Name Beatdown' LIMIT 1`;
    const plantedBackblast =
      "Jane Realname led the beatdown.\nPAX: Bob Realperson, Carl Truename\n\nGreat work, everyone!";
    const proseText = [prose?.description, prose?.preblast, prose?.backblast]
      .map((v) => v ?? "")
      .join("\n");
    const lengthRatio =
      (prose?.backblast?.length ?? 0) / plantedBackblast.length;
    const rich = JSON.parse(prose?.rich ?? "null") as
      | {
          type: string;
          elements?: { elements?: { type: string; name?: string }[] }[];
        }[]
      | null;
    const richElements = rich?.[1]?.elements?.[0]?.elements ?? [];
    check(
      "prose replaced with lorem ipsum: names gone, length and line breaks kept",
      !/Realname|Realperson|Truename/.test(proseText) &&
        isLoremText(proseText) &&
        prose?.backblast?.split("\n").length === 4 &&
        prose.backblast.split("\n")[2] === "" &&
        lengthRatio > 0.7 &&
        lengthRatio < 1.5,
      `backblast ${prose?.backblast?.length ?? 0} chars vs ${plantedBackblast.length} planted, ${prose?.backblast?.split("\n").length ?? 0} lines: ${prose?.backblast ?? "missing"}`,
    );
    check(
      "Block Kit prose replaced, mentions and links gone, structure kept",
      !!rich &&
        !/Realname|U0RICH|strava/.test(prose?.rich ?? "") &&
        isLoremRich(rich) &&
        rich.map((b) => b.type).join(",") === "section,rich_text" &&
        richElements.map((e) => e.type).join(",") === "text,text,emoji,text" &&
        richElements[2]?.name === "muscle",
      prose?.rich ?? "missing",
    );
    const [phoneOnly] = await sql<{ description: string | null }[]>`
      SELECT description FROM event_instances
      WHERE name = 'Phone-Only Beatdown' LIMIT 1`;
    const [phoneMeta] = await sql<{ meta: string | null }[]>`
      SELECT meta::text AS meta FROM event_instances
      WHERE name = 'Phone-Meta Beatdown' LIMIT 1`;
    const metaPhones = phoneMeta?.meta?.match(/555-[2-9]\d{2}-\d{4}/g) ?? [];
    check(
      "phone numbers in JSON meta are faked, digit runs kept",
      !!phoneMeta?.meta &&
        !/0199|0123|704|828/.test(phoneMeta.meta) &&
        metaPhones.length === 2 &&
        phoneMeta.meta.includes("1791314072.092799"),
      phoneMeta?.meta ?? "missing",
    );
    check(
      "prose holding only a phone number is replaced too",
      !!phoneOnly?.description &&
        !/\d/.test(phoneOnly.description) &&
        isLoremText(phoneOnly.description),
      phoneOnly?.description ?? "missing",
    );

    const [shadow] = await sql<
      { id: string; name: string; email: string; image: string | null }[]
    >`
      SELECT id, name, email, image FROM auth.better_auth_user
      WHERE id = ${String(userId)} LIMIT 1`;
    const shadowOk =
      !!shadow &&
      isSinkAddress(shadow.email) &&
      !shadow.name.includes("Jane Doe") &&
      shadow.image === null;
    check(
      "better_auth_user shadow row obfuscated (name/image by the script)",
      shadowOk,
      shadow ? `${shadow.email} / ${shadow.name} / ${shadow.image}` : "missing",
    );

    // The trigger and the obfuscator must agree, or a staging sign-in lands on
    // a shadow row whose email no longer matches users.email and the user is
    // locked out -- the exact failure migration 0025 exists to prevent.
    const [triggerMatch] = await sql<{ matched: boolean }[]>`
      SELECT (u.email = b.email) AS matched
      FROM users u JOIN auth.better_auth_user b ON b.f3_user_id = u.id
      WHERE u.id = ${userId} LIMIT 1`;
    check(
      "users.email and its better_auth_user shadow still agree",
      triggerMatch?.matched === true,
      String(triggerMatch?.matched),
    );

    const [client] = await sql<
      {
        contacts: string[] | null;
        metadata: string | null;
        client_secret: string | null;
      }[]
    >`
      SELECT contacts, metadata::text AS metadata, client_secret
      FROM identity.oauth_client WHERE client_id = 'synthetic-client' LIMIT 1`;
    const clientOk =
      !!client &&
      (client.contacts ?? []).length === 2 &&
      (client.contacts ?? []).every((c) => isSinkAddress(c)) &&
      !!client.metadata &&
      !client.metadata.includes("carl@aol.com") &&
      client.metadata.includes(SINK_PREFIX) &&
      secretRevoked(client.client_secret);
    check(
      "identity.oauth_client contacts[]/metadata scrubbed, secret invalidated",
      clientOk,
      client
        ? `${(client.contacts ?? []).join(",")} | ${client.metadata} | secret ${secretRevoked(client.client_secret) ? "invalidated" : "INTACT"}`
        : "missing",
    );

    const [baClient] = await sql<
      {
        contacts: string[] | null;
        metadata: string | null;
        client_secret: string | null;
        redirect_uris: string[];
        backchannel_logout_uri: string | null;
      }[]
    >`
      SELECT contacts, metadata::text AS metadata, client_secret,
        redirect_uris, backchannel_logout_uri
      FROM auth.better_auth_oauth_client WHERE id = 'synthetic-ba-client'`;
    check(
      "better_auth_oauth_client contacts[]/metadata scrubbed, secret invalidated, URIs repointed",
      !!baClient &&
        (baClient.contacts ?? []).length === 1 &&
        (baClient.contacts ?? []).every((c) => isSinkAddress(c)) &&
        !!baClient.metadata &&
        !baClient.metadata.includes("ba.owner@example.com") &&
        secretRevoked(baClient.client_secret) &&
        JSON.stringify(baClient.redirect_uris) ===
          JSON.stringify([
            "https://example.com/ba-cb",
            "https://staging.map.f3nation.com/api/auth/callback",
          ]) &&
        baClient.backchannel_logout_uri ===
          "https://staging.admin.f3nation.com/api/auth/backchannel",
      baClient
        ? `${(baClient.contacts ?? []).join(",")} | ${baClient.metadata} | secret ${secretRevoked(baClient.client_secret) ? "invalidated" : "INTACT"} | ${baClient.redirect_uris.join(",")}`
        : "missing",
    );

    // Prod F3 hosts repointed at staging, unknown F3 prod hosts dropped,
    // third-party and localhost URIs untouched, bare origin kept bare.
    const [uris] = await sql<
      {
        redirect_uris: string[];
        post_logout_redirect_uris: string[] | null;
        backchannel_logout_uri: string | null;
      }[]
    >`
      SELECT redirect_uris, post_logout_redirect_uris, backchannel_logout_uri
      FROM identity.oauth_client WHERE client_id = 'synthetic-client'`;
    const [legacy] = await sql<
      { redirect_uris: string; allowed_origin: string }[]
    >`
      SELECT redirect_uris, allowed_origin FROM auth.oauth_clients
      WHERE id = 'synthetic-legacy-client'`;
    const expectedRedirects = [
      "https://example.com/cb",
      "https://staging.map.f3nation.com/api/auth/callback",
      "http://localhost:3000/cb",
    ];
    const urisOk =
      !!uris &&
      JSON.stringify(uris.redirect_uris) ===
        JSON.stringify(expectedRedirects) &&
      JSON.stringify(uris.post_logout_redirect_uris) ===
        JSON.stringify(["https://staging.auth2.f3nation.com/logged-out"]) &&
      uris.backchannel_logout_uri ===
        "https://staging.admin.f3nation.com/api/auth/backchannel" &&
      !!legacy &&
      legacy.redirect_uris ===
        JSON.stringify(["https://staging.me.f3nation.com/api/auth/callback"]) &&
      legacy.allowed_origin === "https://staging.me.f3nation.com";
    check(
      "OAuth client URIs repointed prod -> staging",
      urisOk,
      `${JSON.stringify(uris)} | ${JSON.stringify(legacy)}`,
    );

    const [logoRow] = await sql<{ logo_url: string | null }[]>`
      SELECT logo_url FROM orgs
      WHERE logo_url LIKE '%@2x.png' LIMIT 1`;
    check(
      "retina asset filename survives the email sweep (not PII)",
      logoRow?.logo_url === "https://cdn.f3nation.com/logo@2x.png",
      logoRow?.logo_url ?? "missing",
    );

    // FK spot-check: every attendance row still resolves to a user + instance.
    const [orphans] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM attendance a
      LEFT JOIN users u ON u.id = a.user_id
      LEFT JOIN event_instances ei ON ei.id = a.event_instance_id
      WHERE u.id IS NULL OR ei.id IS NULL`;
    check(
      "attendance FKs intact",
      orphans?.n === 0,
      `${orphans?.n ?? "?"} orphaned rows`,
    );

    // --- 4b. The real-copy suite agrees ----------------------------------------
    // obfuscate-db.verify-target.ts is what a human runs on the real copy
    // before the load; run it here too so its checks can't drift from the
    // obfuscator unnoticed.
    const targetSuite = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.verify-target.ts",
      ],
      { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
    );
    const targetOut = targetSuite.stdout.toString();
    check(
      "verify-target passes on the obfuscated copy",
      targetSuite.status === 0 && /ALL \d+ CHECKS PASSED/.test(targetOut),
      targetSuite.status === 0
        ? (/ALL \d+ CHECKS PASSED/.exec(targetOut)?.[0] ?? "no summary line")
        : `exit ${targetSuite.status}: ${targetOut
            .split("\n")
            .filter((l) => l.includes("FAIL"))
            .slice(0, 3)
            .join("; ")}`,
    );

    // A name-only snapshot defeats email/phone regex sweeps. The intermediate
    // copy must reject any retained history, and report only its table.
    await sql`
      INSERT INTO public_history.users (row_id, op, old_row)
      VALUES (${String(userId)}, 'D', '{"first_name": "Historical Person"}')`;
    const historySuite = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.verify-target.ts",
      ],
      { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
    );
    const historyOut = `${historySuite.stdout.toString()}${historySuite.stderr.toString()}`;
    await sql`TRUNCATE public_history.users`;
    check(
      "verify-target rejects a name-only historical snapshot",
      historySuite.status !== 0 &&
        /FAIL\s+audit history empty/.test(historyOut) &&
        historyOut.includes("public_history.users") &&
        !historyOut.includes("Historical Person"),
      historySuite.status !== 0
        ? "FAIL names public_history.users, value withheld"
        : "verify-target passed with historical PII",
    );

    // The sweep must also read array columns: put one real-looking address
    // back into the provider client's contacts[] and expect a FAIL that
    // names that column (location only), then undo it.
    const [contactsBefore] = await sql<{ contacts: string[] | null }[]>`
      SELECT contacts FROM identity.oauth_client LIMIT 1`;
    await sql`
      UPDATE identity.oauth_client
      SET contacts = array_append(contacts, 'array.leak@example.com')`;
    const arraySuite = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.verify-target.ts",
      ],
      { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
    );
    const arrayOut = arraySuite.stdout.toString();
    await sql`
      UPDATE identity.oauth_client
      SET contacts = ${contactsBefore?.contacts ?? null}`;
    check(
      "verify-target catches an email left in an array column",
      arraySuite.status !== 0 &&
        arrayOut.includes("identity.oauth_client.contacts") &&
        !arrayOut.includes("array.leak@example.com"),
      arraySuite.status !== 0
        ? "FAIL names identity.oauth_client.contacts, value withheld"
        : "verify-target passed with a real address in contacts[]",
    );

    // Same for a Slack id: put a real-looking all-hex one (the shape the old
    // uppercase-hex fakes had) back into a backblast and expect a FAIL that
    // names the column, value withheld; then undo it.
    const [hexBefore] = await sql<{ meta: string | null }[]>`
      SELECT meta::text AS meta FROM event_instances
      WHERE name = 'Hex-Mention Beatdown' LIMIT 1`;
    await sql`
      UPDATE event_instances
      SET meta = '{"note": "Thanks <@UABC12345> for the coffee."}'
      WHERE name = 'Hex-Mention Beatdown'`;
    const hexSuite = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.verify-target.ts",
      ],
      { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
    );
    const hexOut = `${hexSuite.stdout.toString()}${hexSuite.stderr.toString()}`;
    await sql`
      UPDATE event_instances SET meta = ${hexBefore?.meta ?? null}::jsonb
      WHERE name = 'Hex-Mention Beatdown'`;
    check(
      "verify-target catches an all-hex Slack id left in place",
      hexSuite.status !== 0 &&
        /FAIL\s+Slack id sweep/.test(hexOut) &&
        hexOut.includes("public.event_instances.meta") &&
        !hexOut.includes("UABC12345"),
      hexSuite.status !== 0
        ? "FAIL names public.event_instances.meta, value withheld"
        : "verify-target passed with <@UABC12345> in meta",
    );

    // The same id and an email with the Slack bot's word joiner inside them.
    await sql`
      UPDATE event_instances
      SET meta = ${sql.json({ note: "Thanks <\u2060@\u2060\u2060UABC12345> and joiner-@\u2060\u2060gmail.com" })}
      WHERE name = 'Hex-Mention Beatdown'`;
    const joinerSuite = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.verify-target.ts",
      ],
      { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
    );
    const joinerOut = `${joinerSuite.stdout.toString()}${joinerSuite.stderr.toString()}`;
    await sql`
      UPDATE event_instances SET meta = ${hexBefore?.meta ?? null}::jsonb
      WHERE name = 'Hex-Mention Beatdown'`;
    check(
      "verify-target catches a Slack id and an email holding a word joiner",
      joinerSuite.status !== 0 &&
        /FAIL\s+Slack id sweep/.test(joinerOut) &&
        /FAIL\s+email sweep/.test(joinerOut) &&
        joinerOut.includes("public.event_instances.meta") &&
        !joinerOut.includes("UABC12345") &&
        !joinerOut.includes("joiner-"),
      joinerSuite.status !== 0
        ? "FAIL names public.event_instances.meta, values withheld"
        : "verify-target passed with both in meta",
    );

    // And a real-looking phone number left in meta: FAIL naming the column,
    // value withheld; then undo it.
    const [phoneBefore] = await sql<{ meta: string | null }[]>`
      SELECT meta::text AS meta FROM event_instances
      WHERE name = 'Phone-Meta Beatdown' LIMIT 1`;
    await sql`
      UPDATE event_instances
      SET meta = '{"contact": "Call Jim at (704) 867-5309"}'
      WHERE name = 'Phone-Meta Beatdown'`;
    const phoneSuite = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.verify-target.ts",
      ],
      { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
    );
    const phoneOut = `${phoneSuite.stdout.toString()}${phoneSuite.stderr.toString()}`;
    await sql`
      UPDATE event_instances SET meta = ${phoneBefore?.meta ?? null}::jsonb
      WHERE name = 'Phone-Meta Beatdown'`;
    check(
      "verify-target catches a real phone number left in meta",
      phoneSuite.status !== 0 &&
        /FAIL\s+phone sweep/.test(phoneOut) &&
        phoneOut.includes("public.event_instances.meta") &&
        !phoneOut.includes("867-5309"),
      phoneSuite.status !== 0
        ? "FAIL names public.event_instances.meta, value withheld"
        : "verify-target passed with a real phone number in meta",
    );

    // And a real name back in a backblast: the prose check must FAIL, naming
    // the column, never the text.
    const [nameBefore] = await sql<{ backblast: string | null }[]>`
      SELECT backblast FROM event_instances
      WHERE name = 'Real-Name Beatdown' LIMIT 1`;
    await sql`
      UPDATE event_instances SET backblast = 'Jane Realname led the beatdown.'
      WHERE name = 'Real-Name Beatdown'`;
    const nameSuite = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.verify-target.ts",
      ],
      { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
    );
    const nameOut = `${nameSuite.stdout.toString()}${nameSuite.stderr.toString()}`;
    await sql`
      UPDATE event_instances SET backblast = ${nameBefore?.backblast ?? null}
      WHERE name = 'Real-Name Beatdown'`;
    check(
      "verify-target catches a real name left in a backblast",
      nameSuite.status !== 0 &&
        /FAIL\s+prose columns hold only lorem ipsum/.test(nameOut) &&
        nameOut.includes("public.event_instances.backblast") &&
        !nameOut.includes("Realname"),
      nameSuite.status !== 0
        ? "FAIL names public.event_instances.backblast, value withheld"
        : "verify-target passed with a real name in a backblast",
    );

    // --- 4b. Preserved staging tables stay consistent with a load ----------------
    // staging-refresh keeps PRESERVED_TABLES as staging has them and loads the
    // rest from an obfuscated copy like this one. Every FK from a preserved
    // table into a loaded one must be one it can fix up after the load, and
    // every loaded table pointing into a preserved one must be empty here (it
    // would name prod's rows), so a migration that breaks either fails on its
    // own PR instead of at the next refresh's FK validation.
    const loadSchemas = ["public", "auth", "identity", "slackbot"];
    const allTables = (
      await sql<{ t: string }[]>`
        SELECT n.nspname || '.' || c.relname AS t FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'r' AND NOT c.relispartition
          AND n.nspname = ANY(${loadSchemas})`
    ).map((r) => r.t);
    const preservedHere = PRESERVED_TABLES.filter((t) => allTables.includes(t));
    const loadedHere = allTables.filter((t) => !preservedHere.includes(t));
    const edges = await fkEdges(sql, loadSchemas);
    const intoPreserved = new Map<string, number>();
    for (const e of edges) {
      if (loadedHere.includes(e.table) && preservedHere.includes(e.refTable)) {
        const [row] = await sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM ${sql(e.table)}`;
        intoPreserved.set(e.table, row?.n ?? 0);
      }
    }
    const keptPlan = planKeptFks(
      edges,
      loadedHere,
      preservedHere,
      intoPreserved,
    );
    check(
      "preserved staging tables stay consistent with a load",
      keptPlan.errors.length === 0 && preservedHere.length > 0,
      keptPlan.errors.length > 0
        ? keptPlan.errors.join("; ")
        : `${preservedHere.length} preserved, fix-ups: ${keptPlan.fixups.map((f) => `${f.table}.${f.column}`).join(", ") || "none"}, ${intoPreserved.size} loaded table(s) into them, all empty`,
    );

    // A JSON string can conceal credentials from object-key filtering.
    const [metadataBefore] = await sql<{ meta: string | null }[]>`
      SELECT meta::text AS meta FROM users WHERE id = ${userId}`;
    if (!metadataBefore)
      throw new Error("Harness bug: missing metadata fixture");
    const encodedMetadata = JSON.stringify({
      strava_access_token: "synthetic-malformed-metadata-token",
    });
    try {
      await sql`UPDATE users SET meta = ${sql.json(encodedMetadata)} WHERE id = ${userId}`;
      const malformedRun = spawnSync(
        "pnpm",
        [
          "-F",
          "@acme/scripts",
          "exec",
          "tsx",
          "src/obfuscate-db.ts",
          "--allow-db",
          DB_NAME,
          "--i-understand-this-rewrites-data",
        ],
        { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
      );
      const output = `${malformedRun.stdout.toString()}${malformedRun.stderr.toString()}`;
      check(
        "string-encoded user metadata aborts sanitization with a safe row diagnostic",
        malformedRun.status !== null &&
          malformedRun.status !== 0 &&
          output.includes(
            `User metadata must be an object or null for sanitization (users.id=${userId})`,
          ) &&
          !output.includes(encodedMetadata) &&
          !output.includes("synthetic-malformed-metadata-token"),
        `exit ${malformedRun.status}; diagnostic ${output.includes(`users.id=${userId}`) ? "identifies row" : "MISSING"}`,
      );
    } finally {
      await sql`UPDATE users SET meta = ${metadataBefore.meta}::text::jsonb WHERE id = ${userId}`;
    }

    // --- 5a. Unclassified-table gate ------------------------------------------
    // The gate has fired for real (auth schema drift), but only its
    // pass path ran here. Add an unclassified table, plant a real-looking
    // email the obfuscator would rewrite, re-run, and require a non-zero exit
    // with the users table byte-for-byte unchanged (nothing written).
    const [prior] = await sql<{ email: string }[]>`
      SELECT email FROM users WHERE id = ${userId}`;
    await sql`CREATE TABLE public._unclassified_gate_test (id int)`;
    await sql`
      UPDATE users SET email = 'gate-sentinel@example.com'
      WHERE id = ${userId}`;
    const usersHash = async () => {
      const [row] = await sql<{ h: string }[]>`
        SELECT md5(string_agg(u::text, '|' ORDER BY id)) AS h FROM users u`;
      return row?.h ?? "";
    };
    const before = await usersHash();
    const gateRun = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.ts",
        "--allow-db",
        DB_NAME,
        "--i-understand-this-rewrites-data",
      ],
      { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
    );
    const after = await usersHash();
    // Name the table in the reason, so an unrelated failure (bad env, a
    // crash) can't pass for the gate.
    const gateFired =
      `${gateRun.stdout.toString()}${gateRun.stderr.toString()}`.includes(
        "classified: public._unclassified_gate_test",
      );
    check(
      "unclassified table aborts the run before any write",
      gateRun.status !== 0 && gateFired && before === after,
      `exit ${gateRun.status}, gate ${gateFired ? "fired" : "DID NOT FIRE"}, users ${before === after ? "unchanged" : "REWRITTEN"}`,
    );
    await sql`DROP TABLE public._unclassified_gate_test`;
    await sql`UPDATE users SET email = ${prior?.email ?? ""} WHERE id = ${userId}`;

    // --- 5b. Unreviewed-column gate --------------------------------------------
    // Same proof for a new column on a classified table: the coverage gate
    // passes it, the column snapshot must not.
    await sql`ALTER TABLE users ADD COLUMN _unreviewed_gate_test text`;
    await sql`
      UPDATE users SET email = 'gate-sentinel@example.com'
      WHERE id = ${userId}`;
    const beforeColumn = await usersHash();
    const columnRun = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.ts",
        "--allow-db",
        DB_NAME,
        "--i-understand-this-rewrites-data",
      ],
      { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
    );
    const afterColumn = await usersHash();
    const columnGateFired =
      `${columnRun.stdout.toString()}${columnRun.stderr.toString()}`.includes(
        "public.users._unreviewed_gate_test:text",
      );
    check(
      "unreviewed column aborts the run before any write",
      columnRun.status !== 0 && columnGateFired && beforeColumn === afterColumn,
      `exit ${columnRun.status}, gate ${columnGateFired ? "fired" : "DID NOT FIRE"}, users ${beforeColumn === afterColumn ? "unchanged" : "REWRITTEN"}`,
    );
    await sql`ALTER TABLE users DROP COLUMN _unreviewed_gate_test`;
    await sql`UPDATE users SET email = ${prior?.email ?? ""} WHERE id = ${userId}`;

    // Classifying the approved history tables must not grant a wildcard
    // exemption to unrelated relations or new payload columns in the schema.
    const historyHash = async () => {
      const [row] = await sql<{ h: string }[]>`
        SELECT md5(string_agg(h::text, '|' ORDER BY id)) AS h
        FROM public_history.users h`;
      return row?.h ?? "";
    };
    const historyGateRun = () =>
      spawnSync(
        "pnpm",
        [
          "-F",
          "@acme/scripts",
          "exec",
          "tsx",
          "src/obfuscate-db.ts",
          "--allow-db",
          DB_NAME,
          "--i-understand-this-rewrites-data",
        ],
        { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
      );
    await sql`
      CREATE TABLE public_history._unclassified_gate_test
        (id integer PRIMARY KEY, email text)`;
    const beforeHistoryTable = await historyHash();
    const historyTableRun = historyGateRun();
    const historyTableGateFired =
      `${historyTableRun.stdout.toString()}${historyTableRun.stderr.toString()}`.includes(
        "classified: public_history._unclassified_gate_test",
      );
    const afterHistoryTable = await historyHash();
    check(
      "unclassified history table aborts before discarding snapshots",
      historyTableRun.status !== 0 &&
        historyTableGateFired &&
        beforeHistoryTable === afterHistoryTable,
      `exit ${historyTableRun.status}, gate ${historyTableGateFired ? "fired" : "DID NOT FIRE"}, history ${beforeHistoryTable === afterHistoryTable ? "unchanged" : "REWRITTEN"}`,
    );
    await sql`DROP TABLE public_history._unclassified_gate_test`;
    await sql`ALTER TABLE public_history.users ADD COLUMN _unreviewed_gate_test text`;
    const beforeHistoryColumn = await historyHash();
    const historyColumnRun = historyGateRun();
    const historyColumnGateFired =
      `${historyColumnRun.stdout.toString()}${historyColumnRun.stderr.toString()}`.includes(
        "public_history.users._unreviewed_gate_test:text",
      );
    const afterHistoryColumn = await historyHash();
    check(
      "unreviewed history column aborts before discarding snapshots",
      historyColumnRun.status !== 0 &&
        historyColumnGateFired &&
        beforeHistoryColumn === afterHistoryColumn,
      `exit ${historyColumnRun.status}, gate ${historyColumnGateFired ? "fired" : "DID NOT FIRE"}, history ${beforeHistoryColumn === afterHistoryColumn ? "unchanged" : "REWRITTEN"}`,
    );
    await sql`ALTER TABLE public_history.users DROP COLUMN _unreviewed_gate_test`;

    // --- 5c. Restore only the named API keys -----------------------------------
    // Without --keep the restore refuses and changes nothing.
    const scripts = (script: string, args: string[]) =>
      spawnSync(
        "pnpm",
        ["-F", "@acme/scripts", "exec", "tsx", `src/${script}`, ...args],
        { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
      );
    const refused = scripts("staging-api-keys.ts", [
      "--allow-db",
      DB_NAME,
      "--restore",
    ]);
    const [stillStashed] = await sql<{ stash: boolean; n: number }[]>`
      SELECT to_regnamespace('refresh_keep') IS NOT NULL AS stash,
        (SELECT count(*)::int FROM api_keys) AS n`;
    check(
      "API key restore refuses without --keep",
      refused.status !== 0 &&
        refused.stderr.toString().includes("without --keep") &&
        !!stillStashed?.stash &&
        stillStashed.n === 0,
      `exit ${refused.status}, stash ${stillStashed?.stash ? "kept" : "GONE"}, ${stillStashed?.n ?? "?"} key(s) in api_keys`,
    );

    const keepNames = ["Map App (local dev)", "Slackbot (local dev)"];
    // An unwanted key sharing a service key's name: --keep by that name must
    // refuse (it would keep both), and --keep-id picks the right one.
    const [slackbotKey] = await sql<{ id: number }[]>`
      SELECT id FROM refresh_keep.api_keys WHERE name = 'Slackbot (local dev)'`;
    if (!slackbotKey) throw new Error("Seed data missing the slackbot key");
    await sql`
      INSERT INTO refresh_keep.api_keys
      SELECT * FROM refresh_keep.api_keys WHERE id = ${slackbotKey.id}`;
    await sql`
      UPDATE refresh_keep.api_keys SET id = 999999, key = 'unwanted-dup-key'
      WHERE ctid = (SELECT max(ctid) FROM refresh_keep.api_keys
        WHERE id = ${slackbotKey.id})`;
    await sql`
      INSERT INTO refresh_keep.roles_x_api_keys_x_org (role_id, api_key_id, org_id)
      SELECT role_id, 999999, org_id FROM refresh_keep.roles_x_api_keys_x_org
      WHERE api_key_id = ${slackbotKey.id}`;
    const ambiguous = scripts("staging-api-keys.ts", [
      "--allow-db",
      DB_NAME,
      "--restore",
      ...keepNames.flatMap((name) => ["--keep", name]),
    ]);
    check(
      "a --keep name shared by two keys is refused",
      ambiguous.status !== 0 &&
        ambiguous.stderr.toString().includes("More than one stashed key"),
      `exit ${ambiguous.status}`,
    );
    run(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/staging-api-keys.ts",
        "--allow-db",
        DB_NAME,
        "--restore",
        "--keep",
        "Map App (local dev)",
        "--keep-id",
        String(slackbotKey.id),
      ],
      childEnv,
    );
    const keysAfter = await sql<{ name: string }[]>`
      SELECT name FROM api_keys ORDER BY name`;
    const [dupGone] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM api_keys WHERE id = 999999`;
    const [stashAfter] = await sql<{ stash: boolean; grants: number }[]>`
      SELECT to_regnamespace('refresh_keep') IS NOT NULL AS stash,
        (SELECT count(*)::int FROM roles_x_api_keys_x_org) AS grants`;
    const [slackbotGrants] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM roles_x_api_keys_x_org g
      JOIN api_keys k ON k.id = g.api_key_id
      WHERE k.name = 'Slackbot (local dev)'`;
    const restoredNames = keysAfter.map((k) => k.name);
    check(
      "only the --keep API keys survive the refresh",
      (keysBefore?.n ?? 0) > keepNames.length &&
        JSON.stringify(restoredNames) === JSON.stringify(keepNames) &&
        stashAfter?.grants === slackbotGrants?.n &&
        (slackbotGrants?.n ?? 0) > 0 &&
        dupGone?.n === 0 &&
        stashAfter?.stash === false,
      `${keysBefore?.n ?? "?"} stashed, restored [${restoredNames.join(", ")}], ${stashAfter?.grants ?? "?"} grant(s), stash ${stashAfter?.stash ? "LEFT BEHIND" : "dropped"}`,
    );

    // --- 5d. Staging's own Slack data survives the refresh ---------------------
    // The obfuscator emptied prod's Slack tables above. Plant staging's own
    // workspace, stash it, empty the tables as the load does, restore.
    const [stagingSpace] = await sql<{ id: number }[]>`
      INSERT INTO slack_spaces (team_id, workspace_name, bot_token)
      VALUES ('T0STAGING', 'App Pioneers', 'xoxb-staging-bot-token')
      RETURNING id`;
    if (!stagingSpace) throw new Error("Failed to insert staging workspace");
    const [linkOrg] = await sql<{ id: number }[]>`
      SELECT id FROM orgs WHERE org_type = 'region' ORDER BY id LIMIT 1`;
    if (!linkOrg) throw new Error("Seed data missing a region org");
    await sql`
      INSERT INTO orgs_x_slack_spaces (org_id, slack_space_id)
      VALUES (${linkOrg.id}, ${stagingSpace.id})`;
    // A second link, to an org whose id the next copy gives to a different
    // org: it must not be relinked on the id alone.
    const [movedOrg] = await sql<{ id: number; name: string }[]>`
      SELECT id, name FROM orgs WHERE org_type = 'ao' ORDER BY id LIMIT 1`;
    if (!movedOrg) throw new Error("Seed data missing an ao org");
    await sql`
      INSERT INTO orgs_x_slack_spaces (org_id, slack_space_id)
      VALUES (${movedOrg.id}, ${stagingSpace.id})`;
    await sql`
      INSERT INTO slack_users (slack_id, user_name, email, is_admin, is_owner,
        is_bot, slack_team_id, user_id, strava_access_token,
        strava_refresh_token, strava_expires_at, strava_athlete_id, meta)
      VALUES
        ('U0SINKED', 'F3 1', ${`${SINK_PREFIX}1${SINK_SUFFIX}`}, false, false,
          false, 'T0STAGING', 1, NULL, NULL, NULL, NULL, NULL),
        ('U0SYNCED', 'Real Person', 'real.person@example.com', false, false,
          false, 'T0STAGING', 1, 'staging-strava-access',
          'staging-strava-refresh', now(), 4242,
          '{"phone": "+1 828 555 0100"}'::jsonb)`;
    const [stagingRun] = await sql<{ id: number }[]>`
      INSERT INTO slackbot.f3versary_delivery_runs (slack_space_id, org_id,
        processing_date, target_date, channel, lead_days, status, page_count)
      VALUES (${stagingSpace.id}, ${linkOrg.id}, current_date, current_date,
        'C0STAGING', 0, 'complete', 1)
      RETURNING id`;
    if (!stagingRun) throw new Error("Failed to insert staging F3versary run");
    // Pages carry the announcement as posted, which named members (with real
    // names before the bot's non-prod privacy change): none may survive.
    await sql`
      INSERT INTO slackbot.f3versary_delivery_pages (run_id, page_number,
        text, blocks, client_msg_id, status)
      VALUES (${stagingRun.id}, 1,
        'Happy F3versary, Jane Realname <@U0JANEREAL>!',
        ${sql.json([{ type: "section", text: { type: "mrkdwn", text: "Jane Realname <@U0JANEREAL>" } }])},
        gen_random_uuid(), 'sent')`;
    // A run still delivering (yesterday's, planned, a page pending) must not
    // resume and post after the refresh.
    const [pendingRun] = await sql<{ id: number }[]>`
      INSERT INTO slackbot.f3versary_delivery_runs (slack_space_id, org_id,
        processing_date, target_date, channel, lead_days, status, page_count)
      VALUES (${stagingSpace.id}, ${linkOrg.id}, current_date - 1,
        current_date - 1, 'C0STAGING', 0, 'planned', 1)
      RETURNING id`;
    if (!pendingRun) throw new Error("Failed to insert pending F3versary run");
    await sql`
      INSERT INTO slackbot.f3versary_delivery_pages (run_id, page_number,
        text, blocks, client_msg_id, status)
      VALUES (${pendingRun.id}, 1, 'Happy F3versary, Bob Realperson <@U0BOBREAL>!',
        '[]', gen_random_uuid(), 'pending')`;
    run(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/staging-slack.ts",
        "--allow-db",
        DB_NAME,
        "--stash",
      ],
      childEnv,
    );
    // The "loaded copy" now has a different org under movedOrg's id.
    await sql`UPDATE orgs SET name = 'Some Other AO' WHERE id = ${movedOrg.id}`;
    // A member whose user and a link whose org the next copy won't have.
    await sql`
      UPDATE refresh_keep_slack.slack_users SET user_id = 999999
      WHERE slack_id = 'U0SINKED'`;
    await sql`
      INSERT INTO refresh_keep_slack.orgs_x_slack_spaces (org_id, slack_space_id)
      VALUES (999999, ${stagingSpace.id})`;
    // ...and an F3versary run for that missing org.
    await sql`
      INSERT INTO refresh_keep_slack.f3versary_delivery_runs (id,
        slack_space_id, org_id, processing_date, target_date, channel,
        lead_days, status, page_count, created_at, updated_at)
      VALUES (999999, ${stagingSpace.id}, 999999, current_date, current_date,
        'C0GONE', 0, 'complete', 1, now(), now())`;
    await sql`TRUNCATE slackbot.f3versary_delivery_pages,
      slackbot.f3versary_delivery_runs, slackbot.backblast_cross_posts,
      slackbot.q_lineup_posts, orgs_x_slack_spaces, slack_spaces,
      slack_users`;
    const slackRestore = scripts("staging-slack.ts", [
      "--allow-db",
      DB_NAME,
      "--restore",
    ]);
    const slackOut = slackRestore.stdout.toString();
    const [slackAfter] = await sql<
      {
        spaces: number;
        members: number;
        links: number;
        nulled: number;
        real: number;
        secrets: number;
        runs: number;
        pending: number;
        pages: number;
        stash: boolean;
      }[]
    >`
      SELECT
        (SELECT count(*)::int FROM slack_spaces WHERE team_id = 'T0STAGING') AS spaces,
        (SELECT count(*)::int FROM slack_users) AS members,
        (SELECT count(*)::int FROM orgs_x_slack_spaces
          WHERE org_id = ${linkOrg.id} AND slack_space_id = ${stagingSpace.id})
          - (SELECT count(*)::int FROM orgs_x_slack_spaces
            WHERE org_id <> ${linkOrg.id} AND slack_space_id = ${stagingSpace.id})
          AS links,
        (SELECT count(*)::int FROM slack_users
          WHERE user_id IS NULL AND avatar_url IS NULL
            AND user_name = 'F3 pending') AS nulled,
        (SELECT count(*)::int FROM slack_users
          WHERE email NOT LIKE ${`${SINK_PREFIX}slack-%`}) AS real,
        (SELECT count(*)::int FROM slack_users
          WHERE strava_access_token IS NOT NULL OR strava_refresh_token IS NOT NULL
            OR strava_expires_at IS NOT NULL OR strava_athlete_id IS NOT NULL
            OR meta IS NOT NULL) AS secrets,
        (SELECT count(*)::int FROM slackbot.f3versary_delivery_runs
          WHERE slack_space_id = ${stagingSpace.id}) AS runs,
        (SELECT count(*)::int FROM slackbot.f3versary_delivery_runs
          WHERE status = 'planned') AS pending,
        (SELECT count(*)::int FROM slackbot.f3versary_delivery_pages) AS pages,
        to_regnamespace('refresh_keep_slack') IS NOT NULL AS stash`;
    check(
      "staging's own Slack data survives the refresh",
      slackRestore.status === 0 &&
        slackAfter?.spaces === 1 &&
        slackAfter.members === 2 &&
        slackAfter.links === 1 &&
        slackAfter.nulled === 2 &&
        slackAfter.real === 0 &&
        slackAfter.secrets === 0 &&
        slackAfter.runs === 2 &&
        slackAfter.pending === 0 &&
        slackAfter.pages === 0 &&
        !slackAfter.stash &&
        slackOut.includes("Restored 2 F3versary run(s) without their pages") &&
        slackOut.includes("Marked 1 unfinished run(s) abandoned") &&
        !slackOut.includes("Realname") &&
        !slackOut.includes("Realperson") &&
        slackOut.includes("Dropped 1 run(s)") &&
        slackOut.includes("workspace T0STAGING -> org 999999") &&
        slackOut.includes(
          `workspace T0STAGING -> org ${movedOrg.id} (was "${movedOrg.name}", now "Some Other AO")`,
        ) &&
        slackOut.includes("Scrubbed 1 member profile(s)") &&
        !slackOut.includes("real.person@example.com"),
      `exit ${slackRestore.status}${slackRestore.status === 0 ? "" : ` (${slackRestore.stderr.toString().trim().split("\n")[0]})`}, ${slackAfter?.spaces ?? "?"} workspace, ${slackAfter?.members ?? "?"} member(s), ${slackAfter?.links ?? "?"} link, ${slackAfter?.nulled ?? "?"} unlinked + placeholder member(s), ${slackAfter?.real ?? "?"} real email(s), ${slackAfter?.runs ?? "?"} F3versary run(s) (${slackAfter?.pending ?? "?"} still planned) / ${slackAfter?.pages ?? "?"} page(s), stash ${slackAfter?.stash ? "LEFT BEHIND" : "dropped"}`,
    );

    // --- 5e. --preserve-local-seed keeps local identities and credentials ------
    // Plant fresh rows: the first run already obfuscated the original seed.
    const preserveUsers = [];
    for (const fixture of [
      { label: "local", email: "preserve@f3local.dev", preserve: true },
      {
        label: "mixed-case local",
        email: "MixedPreserve@F3LOCAL.DEV",
        preserve: true,
      },
      { label: "nonlocal", email: "preserve@example.com", preserve: false },
      {
        label: "suffix lookalike",
        email: "preserve@f3local.dev.example.com",
        preserve: false,
      },
      {
        label: "subdomain lookalike",
        email: "preserve@sub.f3local.dev",
        preserve: false,
      },
    ]) {
      const [user] = await sql<{ id: number }[]>`
        INSERT INTO users (f3_name, first_name, last_name, email, phone,
          avatar_url, emergency_contact, emergency_phone, emergency_notes, meta)
        VALUES ('Preservation Fixture', 'Synthetic', 'Person', ${fixture.email},
          '704-555-1234', 'https://example.com/avatar.png', 'Synthetic Contact',
          '704-555-9999', 'Call profile-contact@example.com',
          ${sql.json({ owner: fixture.email, contact: "profile-contact@example.com", strava_access_token: "synthetic-access", strava_refresh_token: "synthetic-refresh", strava_future: "synthetic-future" })})
        RETURNING id`;
      if (!user) throw new Error(`Failed to plant ${fixture.label} user`);
      await sql`INSERT INTO user_strava_credentials (user_id, athlete_id, access_token, refresh_token, expires_at) VALUES (${user.id}, ${user.id}, 'synthetic-access', 'synthetic-refresh', 2000000000)`;
      await sql`
        INSERT INTO auth.better_auth_user (id, name, email, email_verified, image,
          created_at, updated_at)
        VALUES (${String(user.id)}, 'Preservation Fixture', ${fixture.email.toLowerCase()},
          true, 'https://example.com/shadow-avatar.png', now(), now())`;
      const [request] = await sql<{ id: string }[]>`
        INSERT INTO update_requests (region_id, event_name, request_type, submitted_by,
          reviewed_by, event_contact_email, location_contact_email)
        VALUES (${linkOrg.id}, 'Preservation Fixture', 'create_event', ${fixture.email},
          ${fixture.email}, ${fixture.email}, ${fixture.email})
        RETURNING id`;
      if (!request) throw new Error(`Failed to plant ${fixture.label} contact`);
      const [org] = await sql<{ id: number }[]>`
        INSERT INTO orgs (parent_id, name, is_active, org_type, email)
        VALUES (${linkOrg.id}, 'Preservation Fixture', true, 'ao', ${fixture.email})
        RETURNING id`;
      if (!org)
        throw new Error(`Failed to plant ${fixture.label} organization`);
      preserveUsers.push({
        ...fixture,
        id: user.id,
        requestId: request.id,
        orgId: org.id,
      });
    }

    const [preserveRole] = await sql<{ id: number }[]>`
      SELECT id FROM roles WHERE name = 'editor' ORDER BY id LIMIT 1`;
    if (!preserveRole) throw new Error("Seed data missing the editor role");
    const preserveKeys = [];
    for (const fixture of [
      { label: "local", key: "local-preserve-fixture", preserve: true },
      { label: "nonlocal", key: "external-fixture", preserve: false },
      { label: "prefix lookalike", key: "not-local-fixture", preserve: false },
      { label: "case lookalike", key: "Local-fixture", preserve: false },
      { label: "hyphenless lookalike", key: "localfixture", preserve: false },
    ]) {
      const [key] = await sql<{ id: number }[]>`
        INSERT INTO api_keys (key, name, owner_id)
        VALUES (${fixture.key}, 'Preservation Fixture', ${userId}) RETURNING id`;
      if (!key) throw new Error(`Failed to plant ${fixture.label} API key`);
      const [grant] = await sql<{ api_key_id: number }[]>`
        INSERT INTO roles_x_api_keys_x_org (role_id, api_key_id, org_id)
        VALUES (${preserveRole.id}, ${key.id}, ${linkOrg.id}) RETURNING api_key_id`;
      if (!grant)
        throw new Error(`Failed to plant ${fixture.label} API key grant`);
      preserveKeys.push({ ...fixture, id: key.id });
    }

    // Legacy singular auth.oauth_client exists only on prod; create it as prod
    // has it (its columns are in the reviewed snapshot). Run last: it re-runs
    // the obfuscator over this already-obfuscated sandbox.
    await sql`
      CREATE TABLE auth.oauth_client (id text PRIMARY KEY, name text,
        client_secret text, redirect_uris text, allowed_origin text,
        scopes text, is_active boolean, created_at timestamp)`;
    await sql`
      INSERT INTO auth.oauth_client (id, name, client_secret) VALUES
        ('legacy-local', 'Legacy (local dev)', 'legacy-local-secret'),
        ('legacy-prod', 'Legacy (prod)', 'legacy-prod-secret')`;
    await sql`
      INSERT INTO auth.oauth_clients (id, name, client_secret_hash,
        redirect_uris, allowed_origin, scopes, is_active)
      VALUES ('plural-local', 'Plural (local dev)', 'plural-local-hash', '[]',
          '', 'openid', true),
        ('plural-prod', 'Plural (prod)', 'plural-prod-hash', '[]', '',
          'openid', true)`;
    await sql`
      INSERT INTO identity.oauth_client (client_id, client_secret,
        redirect_uris)
      VALUES ('provider-local', 'provider-local-secret', ARRAY['http://localhost:3002/cb']),
             ('provider-prod', 'provider-prod-secret', ARRAY['https://example.com/cb'])`;
    const preserveRun = spawnSync(
      "pnpm",
      [
        "-F",
        "@acme/scripts",
        "exec",
        "tsx",
        "src/obfuscate-db.ts",
        "--allow-db",
        DB_NAME,
        "--i-understand-this-rewrites-data",
        "--preserve-local-seed",
      ],
      { cwd: repoRoot, env: { ...process.env, ...childEnv }, stdio: "pipe" },
    );
    const [preservedStrava] = await sql<
      { n: number }[]
    >`SELECT (SELECT count(*) FROM user_strava_credentials)::int + (SELECT count(*) FROM users u WHERE EXISTS (SELECT 1 FROM jsonb_object_keys(u.meta) k WHERE left(k, 7) = 'strava_'))::int AS n`;
    check(
      "preserve-local-seed removes every Strava connection",
      preservedStrava?.n === 0,
      "credential row/key count only",
    );
    for (const fixture of preserveUsers) {
      const [user] = await sql<
        {
          email: string;
          f3_name: string;
          first_name: string;
          last_name: string;
          phone_faked: boolean;
          sensitive_cleared: boolean;
          meta_owner: string | null;
          meta_contact: string | null;
        }[]
      >`
        SELECT email, f3_name, first_name, last_name,
          phone ~ '^555-[2-9][0-9]{2}-[0-9]{4}$' AS phone_faked,
          avatar_url IS NULL AND emergency_contact IS NULL
            AND emergency_phone IS NULL AND emergency_notes IS NULL AS sensitive_cleared,
          meta->>'owner' AS meta_owner, meta->>'contact' AS meta_contact
        FROM users WHERE id = ${fixture.id}`;
      const expectedEmail = fixture.preserve
        ? fixture.email
        : `${SINK_PREFIX}${fixture.id}${SINK_SUFFIX}`;
      const identityOk =
        !!user &&
        user.email === expectedEmail &&
        user.f3_name ===
          (fixture.preserve ? "Preservation Fixture" : `F3 ${fixture.id}`) &&
        user.first_name ===
          (fixture.preserve ? "Synthetic" : `First ${fixture.id}`) &&
        user.last_name === (fixture.preserve ? "Person" : `Last ${fixture.id}`);
      check(
        `--preserve-local-seed ${fixture.label} user identity`,
        preserveRun.status === 0 && identityOk,
        `exit ${preserveRun.status}; row ${user ? "present" : "missing"}, expected identity ${identityOk ? "matched" : "NOT matched"}`,
      );
      const profileOk =
        user?.phone_faked === true &&
        user.sensitive_cleared &&
        user.meta_owner === expectedEmail &&
        !!user.meta_contact &&
        isSinkAddress(user.meta_contact);
      check(
        `--preserve-local-seed ${fixture.label} profile still scrubbed`,
        preserveRun.status === 0 && profileOk,
        `exit ${preserveRun.status}; phone faked: ${user?.phone_faked === true}, sensitive fields cleared: ${user?.sensitive_cleared === true}, metadata scrubbed: ${user?.meta_owner === expectedEmail && !!user.meta_contact && isSinkAddress(user.meta_contact)}`,
      );
      const [shadow] = await sql<
        {
          id: string;
          f3_user_id: number;
          email: string;
          name: string;
          image: string | null;
        }[]
      >`
        SELECT id, f3_user_id, email, name, image
        FROM auth.better_auth_user WHERE id = ${String(fixture.id)}`;
      const shadowIdentityOk =
        !!shadow &&
        shadow.id === String(fixture.id) &&
        shadow.f3_user_id === fixture.id &&
        shadow.email ===
          (fixture.preserve ? fixture.email.toLowerCase() : expectedEmail);
      check(
        `--preserve-local-seed ${fixture.label} login identity`,
        preserveRun.status === 0 && shadowIdentityOk,
        `exit ${preserveRun.status}; row ${shadow ? "present" : "missing"}, expected identity ${shadowIdentityOk ? "matched" : "NOT matched"}`,
      );
      const shadowProfileOk =
        !!shadow && shadow.name === `F3 ${fixture.id}` && shadow.image === null;
      check(
        `--preserve-local-seed ${fixture.label} login profile scrubbed`,
        preserveRun.status === 0 && shadowProfileOk,
        `exit ${preserveRun.status}; row ${shadow ? "present" : "missing"}, expected profile ${shadowProfileOk ? "matched" : "NOT matched"}`,
      );
      const [request] = await sql<
        {
          submitted_by: string;
          reviewed_by: string | null;
          event_contact_email: string | null;
          location_contact_email: string | null;
        }[]
      >`
        SELECT submitted_by, reviewed_by, event_contact_email, location_contact_email
        FROM update_requests WHERE id = ${fixture.requestId}`;
      for (const column of [
        "submitted_by",
        "reviewed_by",
        "event_contact_email",
        "location_contact_email",
      ] as const) {
        const contactOk = !!request && request[column] === expectedEmail;
        check(
          `--preserve-local-seed ${fixture.label} ${column} allowlist`,
          preserveRun.status === 0 && contactOk,
          `exit ${preserveRun.status}; row ${request ? "present" : "missing"}, expected contact ${contactOk ? "matched" : "NOT matched"}`,
        );
      }
      const [org] = await sql<{ email: string }[]>`
        SELECT email FROM orgs WHERE id = ${fixture.orgId}`;
      check(
        `--preserve-local-seed ${fixture.label} organization email allowlist`,
        preserveRun.status === 0 && org?.email === expectedEmail,
        `exit ${preserveRun.status}; row ${org ? "present" : "missing"}, expected email ${org?.email === expectedEmail ? "matched" : "NOT matched"}`,
      );
    }
    for (const fixture of preserveKeys) {
      const [key] = await sql<{ key: string; owner_id: number }[]>`
        SELECT key, owner_id FROM api_keys WHERE id = ${fixture.id}`;
      const grants = await sql<{ role_id: number; org_id: number }[]>`
        SELECT role_id, org_id FROM roles_x_api_keys_x_org WHERE api_key_id = ${fixture.id}`;
      const keyOk = fixture.preserve
        ? key?.key === fixture.key && key.owner_id === userId
        : key === undefined;
      const grantsOk = fixture.preserve
        ? grants.length === 1 &&
          grants[0]?.role_id === preserveRole.id &&
          grants[0].org_id === linkOrg.id
        : grants.length === 0;
      check(
        `--preserve-local-seed ${fixture.label} API key and grants`,
        preserveRun.status === 0 && keyOk && grantsOk,
        `exit ${preserveRun.status}; key ${key ? "present" : "absent"}, ${grants.length} grant(s); expected key/grants ${keyOk && grantsOk ? "matched" : "NOT matched"}`,
      );
    }
    const secrets = new Map(
      (
        await sql<{ k: string; s: string | null }[]>`
          SELECT 'legacy:' || id AS k, client_secret AS s FROM auth.oauth_client
          UNION ALL SELECT 'plural:' || id, client_secret_hash FROM auth.oauth_clients
          UNION ALL SELECT 'provider:' || client_id, client_secret FROM identity.oauth_client
            WHERE client_id IN ('provider-local', 'provider-prod')`
      ).map((r) => [r.k, r.s]),
    );
    check(
      "--preserve-local-seed keeps *-local OAuth clients in all three client tables",
      preserveRun.status === 0 &&
        secrets.get("legacy:legacy-local") === "legacy-local-secret" &&
        secretRevoked(secrets.get("legacy:legacy-prod") ?? null) &&
        secrets.get("provider:provider-local") === "provider-local-secret" &&
        secretRevoked(secrets.get("provider:provider-prod") ?? null) &&
        secrets.get("plural:plural-local") === "plural-local-hash" &&
        secretRevoked(secrets.get("plural:plural-prod") ?? null),
      `exit ${preserveRun.status}; local kept: legacy ${secrets.get("legacy:legacy-local") === "legacy-local-secret"}, plural ${secrets.get("plural:plural-local") === "plural-local-hash"}, provider ${secrets.get("provider:provider-local") === "provider-local-secret"}; others revoked: legacy ${secretRevoked(secrets.get("legacy:legacy-prod") ?? null)}, plural ${secretRevoked(secrets.get("plural:plural-prod") ?? null)}, provider ${secretRevoked(secrets.get("provider:provider-prod") ?? null)}`,
    );

    // --- 6. Verdict -----------------------------------------------------------
    const failed = results.filter((r) => !r.pass);
    console.log("\n=== VERIFICATION SUMMARY ===");
    for (const r of results) {
      console.log(`  ${r.pass ? "PASS" : "FAIL"}  ${r.name}`);
    }
    console.log(
      failed.length === 0
        ? `\nALL ${results.length} CHECKS PASSED — sandbox seed only.`
        : `\n${failed.length}/${results.length} CHECKS FAILED`,
    );
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    try {
      await sql.end({ timeout: 5 });
    } catch {
      // best effort — stopPostgres must still run even if the backend
      // already went away, or the container/temp cluster keeps running
    }
    stopPostgres();
    console.log("Cleaned up throwaway postgres.");
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
