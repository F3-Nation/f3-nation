# Slackbot token rotation

> Human designer: Moneyball (@evanpetzoldt)

## 1. Summary

The Slackbot's tokens for each Slack workspace expire every 12 hours and are
renewed automatically, so a leaked token stops working on its own. Each
workspace's credentials live in one place, the `slack_spaces` row, with the
refresh token encrypted. Python code reads tokens through one getter. Only
Python refreshes, one refresh per workspace at a time, and the TypeScript API
only reads. The architecture and its tradeoffs are in
[ADR 0005](../adr/0005-slack-official-token-rotation.md).

## 2. Context & links

- Apps affected: Slackbot service, Slackbot scheduled job, API, and the shared
  schema.
- Bolt app and OAuth settings: [`main.py`](../../apps/slackbot/main.py) and
  `get_oauth_settings` in
  [`helper_functions.py`](../../apps/slackbot/utilities/helper_functions.py).
  The per-request region lookup in the same file fills a workspace's settings
  and never writes a token.
- Token readers: Slackbot code outside `apps/slackbot/utilities/slack_tokens/`
  gets a client from `slack_client_for_team` and never reads `bot_token`,
  apart from the release-owner CLIs that convert or re-key tokens;
  `apps/slackbot/tests/test_token_access_boundary.py` enforces this. DB Admin
  has no action that writes a token: Bolt's request token is read from the
  same row, so copying it back would change nothing.
- API reader: `getSlackBotTokenForOrg` in
  [`slack.ts`](../../packages/api/src/router/slack.ts).
- Hourly job: [`hourly_runner.py`](../../apps/slackbot/scripts/hourly_runner.py),
  deployed as a Cloud Run Job by
  [`deploy-slackbot.yml`](../../.github/workflows/deploy-slackbot.yml).
- Schema: [Drizzle](../../packages/db/drizzle/schema.ts) and the Python models
  in `packages/db-python`. Follow the
  [db-migration skill](../../.agents/skills/db-migration/SKILL.md).
- Slack: [token rotation](https://docs.slack.dev/authentication/using-token-rotation),
  `oauth.v2.access` with `grant_type=refresh_token`, `oauth.v2.exchange`.
  `slack_sdk.oauth.token_rotation.TokenRotator` performs refreshes.
- Slack revocation behavior the design depends on is recorded in the ADR's
  Context section.

### Data model

`slack_spaces` stays one row per workspace (`team_id`) and gains the fields Bolt
needs to authorize and rotate. The exact column names are the builder's call:

- `bot_token`: the current access token, plaintext. Its meaning is unchanged
  for the API.
- The access token's expiry. Null means a long-lived, non-rotating token.
- The refresh token, encrypted. Null for non-rotating tokens.
- `bot_refresh_blocked_at` and `bot_refresh_error`: the UTC timestamp and
  Slack error code of a terminal renewal rejection, null otherwise.
- `bot_id`, `bot_user_id` and the bot scopes, so the store can rebuild Bolt's
  `Bot` object.

The `bot_token` key in the `settings` JSON is removed. Non-credential settings
in that JSON are preserved.

### Encryption

- Use `cryptography`'s `MultiFernet` (already a Slackbot dependency) with a
  dedicated key, `SLACK_TOKEN_ENCRYPTION_KEY`, separate from
  `PASSWORD_ENCRYPT_KEY`. The variable accepts a comma-separated list of keys,
  newest first, so a key can be replaced without downtime.
- The key is given to the Slackbot service and job only, never to the API.
- The refresh token is decrypted only inside the refresh procedure and the
  re-key CLI, which decrypts each row to re-encrypt it. No other function
  returns it, and no `Bot` handed to Bolt or to callers carries it.
- Changing the key: put the new key first in the list, keeping the old one
  second, and run the re-key CLI. It re-encrypts every row's refresh token with
  the newest key under the workspace lock, without calling Slack. Its check
  mode lists rows the newest key alone can't decrypt. The old key is removed
  only after the check finds none.
- `scripts/cloud-run-env.sh` refuses a value whose entries aren't Fernet keys
  before any cloud call, and never destroys earlier versions of the key's
  secret, so a key that rows were encrypted with stays recoverable.
- Adding the variable follows the env-var checklist in the root
  [`AGENTS.md`](../../AGENTS.md#dependencies-and-environment-variables).

### Refresh procedure

All refresh paths share one function:

1. Open a transaction and take
   `pg_advisory_xact_lock` on a key derived from the team ID, with a lock
   timeout.
2. Re-read the row. Both the initial token lookup and this locked read
   return no bot for a blocked installation. If the token no longer expires within the refresh window,
   another process already refreshed it, so return the stored token.
3. Otherwise call `TokenRotator` with the decrypted refresh token. If the
   outcome is ambiguous under AC-21,
   retry once immediately under the same lock if at least one second remains.
   Both requests share a 2.5-second deadline including response body reads.
   Slack may have completed part of the operation but may still accept
   the original refresh token briefly. Disable SDK retries. Honor `NO_PROXY` for the renewal host.
   Commit only a complete bot response with nonblank access and refresh
   tokens and a positive integer lifetime. A failed renewal preserves the stored
   credentials, but Slack may already have revoked them. Record a terminal
   rejection on either attempt under the same lock (AC-20).
   Retry a failed save with the issued credentials, not another Slack call.
4. If the lock times out, re-read the row and return its token without
   refreshing.

Every write to the token fields, including the store's `save` after an OAuth
install, happens under the same lock. A write never replaces a token with one
that expires earlier, and never replaces a rotating token with one that has no
expiry. An unblocked token without an expiry allows exchange or reinstall.

A transaction that locks the workspace's row during a slow call, as a manual
achievement award does, first takes the same advisory lock in shared mode
(`share_token_lock`). A refresh then waits before it calls Slack, so it can't
revoke the stored tokens and then fail to save the new ones.

Where it runs:

- **Bolt requests.** Bolt runs in bot-only mode, so it looks installations up
  only through the store's `find_bot`. `find_bot` runs the procedure, then
  hands Bolt the access token without its expiry or refresh token. Bolt
  rotates only a `Bot` that carries a refresh token, so it treats every
  installation as non-rotating and its built-in, unlocked refresh never runs.
- **The getter**, for Python code outside Bolt's request context and for jobs.
- **The hourly sweep.**

Refresh windows: the store and the getter refresh tokens expiring within 2
hours. The hourly sweep refreshes tokens expiring within 3 hours. Refreshing a
token that isn't close to expiry revokes tokens in use for no gain, so no path
refreshes earlier than its window.

## 3. User stories

- As a region admin, my Slackbot keeps working with no reinstall when tokens
  start rotating.
- As an F3 tech maintainer, a token that leaks through a bug stops working
  within 12 hours without anyone acting.
- As an F3 tech maintainer, a copy of the database doesn't give whoever holds
  it lasting access to any workspace.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN a workspace row with a non-null expiry more than 2 hours
  away WHEN the getter is called THEN it returns the stored access token and
  makes no call to Slack.
- **AC-2** — GIVEN a workspace row whose token expires within 2 hours WHEN the
  getter or the store's lookup runs THEN it refreshes once and returns the new
  token. The row holds the new access token, the new expiry, and a refresh
  token that decrypts to Slack's new value.
- **AC-3** — GIVEN two processes that both find the same workspace's token
  near expiry WHEN they run the refresh procedure concurrently and Slack
  returns a complete success on the first call THEN Slack is called exactly
  once, and both return the token that was saved. If the first attempt fails ambiguously
  and the retry succeeds, both return the saved token after two
  calls total.
- **AC-4** — GIVEN a row holding a token that expires at time T WHEN any
  write offers a token that expires before T, or a token with no expiry, THEN
  the row is unchanged. GIVEN an unblocked row whose token has no
  expiry WHEN any write offers a token THEN the row holds the offered token.
  AC-20 covers blocked rows.
- **AC-5** — GIVEN an unblocked row with a token and a null expiry WHEN any
  path reads it THEN the stored token is used as-is and no refresh is attempted.
- **AC-6** — GIVEN a new installation or reinstall through Bolt's OAuth flow
  WHEN Slack returns a rotating token THEN the `slack_spaces` row for that team
  holds the access token, its expiry and the encrypted refresh token, and no
  token is written to the settings JSON or the GCS bucket.
- **AC-7** — GIVEN a stored refresh token WHEN the row is read with SQL THEN
  the column's value is not the plaintext token and decrypts to it with
  `SLACK_TOKEN_ENCRYPTION_KEY`. GIVEN that key's previous value is listed
  second THEN rows encrypted with it still decrypt, and the next refresh writes
  them with the first key.
- **AC-8** — GIVEN workspaces whose tokens expire within 3 hours WHEN the
  hourly job starts THEN each unblocked token is refreshed before the job's other scripts run.
  A failure for one workspace is logged and does not stop the others or the
  rest of the job; once every script has run, the job exits non-zero. The
  Cloud Run job is deployed with no task retries, so that exit never reruns
  scripts that have already sent their messages.
- **AC-9** — GIVEN a Slack call that fails with `token_revoked` WHEN it was
  made with a token from the getter THEN the caller re-reads the row and
  retries once with the stored token if it differs from the one that failed.
  A second failure is raised.
- **AC-10** — GIVEN the TypeScript API sending a Slack message for a region
  WHEN the region's row has a valid token THEN the API uses
  `slack_spaces.bot_token`, makes no refresh call, and has no access to the
  encryption key.
- **AC-11** — GIVEN the API's Slack call fails with `token_revoked` WHEN it
  used `slack_spaces.bot_token` THEN the API re-reads the row and retries once
  with the stored token if it differs from the one that failed. A second
  failure is reported like any other Slack API error.
- **AC-12** — GIVEN any workspace WHEN an admin opens the DB Admin menu THEN
  it offers no action that writes a bot token; reinstalling the app is how a
  stale token is replaced.
- **AC-13** — GIVEN a non-rotating row WHEN the conversion CLI runs for that
  team with `--apply` THEN it calls `oauth.v2.exchange` under the
  per-workspace lock and saves the access token, expiry and encrypted refresh
  token. Without `--apply` the CLI only reports what it would do, and
  `--apply` is refused unless `--database` names the database the CLI is
  connected to. GIVEN an encryption key that can't encrypt THEN `--apply`
  exits non-zero before any exchange. GIVEN a row that is already rotating
  THEN the CLI skips it. GIVEN a row whose `settings` JSON still holds a
  `bot_token`, or isn't a JSON object, THEN the CLI prints that team as
  `blocked:settings_token`, makes no exchange call, leaves the row unchanged
  and exits non-zero; `--all` never selects such rows, so they don't affect its
  exit status; it prints to stderr how many non-rotating rows in the table are
  blocked this way. GIVEN an exchange failure THEN the row is unchanged
  and the failure is printed by team ID. GIVEN Slack answers
  `token_already_exchanged`, the exchange response lacks a token field, or the
  exchange succeeds but the save still fails after retries, THEN the CLI
  prints that team as needing a reinstall, logs
  `slack.token.exchange_lost`, doesn't call the exchange again for it in that
  run, and exits non-zero. GIVEN the first save fails and a reinstall replaces
  the row's token before the retry THEN the retry keeps the reinstall's
  credentials, the CLI prints that team as `superseded` and logs
  `slack.token.exchange_superseded`. GIVEN the exchange call fails with an
  error that carries no Slack error code (such as a dropped connection, a
  gateway error or a non-JSON body) or with a Slack server-side code
  (`fatal_error`, `internal_error`, `request_timeout`, `service_unavailable`)
  THEN the CLI prints that team as `error:<exception class>`, logs
  `slack.token.exchange_uncertain`, and exits non-zero; Slack may or may not
  have exchanged the token, so a re-run for that team either converts it or
  reports it as needing a reinstall. `--all` batches resume with `--after`, so
  rows a batch couldn't convert don't hold up the next one.
- **AC-14** — GIVEN any Slackbot code path WHEN it builds a Slack client for a
  workspace other than the one in Bolt's request context THEN the client comes
  from the token module, and the calling code never holds the token string. No token is read from the settings JSON, stored in a
  module-level cache, written to Slack metadata or logged. A test fails if any
  Slackbot source file outside the token module reads a `bot_token` attribute
  or key, or calls the getter directly. The release-owner CLIs that
  convert or re-key the stored tokens are the only files exempt, because
  moving or re-encrypting those tokens is their job.
- **AC-15** — GIVEN local development (`LOCAL_DEVELOPMENT`) WHEN the Slackbot
  starts THEN it runs with the single long-lived `SLACK_BOT_TOKEN` and no
  OAuth store, and the getter returns that token.
- **AC-16** — GIVEN the hourly sweep WHEN the encryption key is missing or
  can't decrypt a row THEN the job fails that workspace with a logged error
  and does not overwrite the row.
- **AC-17** — GIVEN `ADMIN_TEAM_ID` names a workspace with a `slack_spaces`
  row WHEN the connection-request flow notifies admins in `ADMIN_CHANNEL_ID`
  THEN the token comes from the getter for that team. GIVEN `ADMIN_TEAM_ID` is
  unset or its workspace has no usable token THEN no admin notification is
  sent and `slack.token.admin_team_missing` is logged; the rest of the
  connection-request flow continues without the admin notification.
- **AC-18** — GIVEN a rotating row WHEN Bolt authorizes a request for that
  workspace THEN the `Bot` the store returns has no expiry and no refresh
  token, and Bolt makes no refresh call and no `save_bot` call of its own.
- **AC-19** — GIVEN `SLACK_TOKEN_ENCRYPTION_KEY` lists a new key before the
  old one WHEN the re-key CLI runs THEN every row's refresh token decrypts with
  the new key alone, no Slack call is made, and the access tokens are
  unchanged. GIVEN a row the newest key alone can't decrypt WHEN the CLI runs
  in check mode THEN it prints that team ID, writes nothing and exits
  non-zero.
- **AC-20** — GIVEN a renewal response with HTTP 200, `ok: false` and
  `invalid_refresh_token`, `app_uninstalled` or `tokens_revoked` THEN the
  first rejection logs a failure and blocks the installation under its lock.
  A sweep that receives the rejection fails after completing its other work.
  If Bolt or the getter records the block first, that rejection does not fail
  the hourly job. A sweep counts blocks present at selection separately and
  skips a token that becomes blocked before its locked read. Once the block
  commits, new Bolt and Python token lookups, including member sync, return
  no credentials. Clients that already hold a token can still use it.
  Timeouts, rate limits, server errors, failed writes and decryption errors
  do not establish a block. If recording the block fails, the getter and Bolt
  can still fall back to the stored token. A rejected or rolled-back save leaves the block
  intact. Delayed save retries cannot undo a block. After credential deletion,
  only an OAuth installation can restore a blocked workspace, including with
  a non-rotating token. Otherwise, saving a different access token and a refresh token under the
  expiry guard clears both fields in the same transaction.
- **AC-21** — GIVEN a due renewal WHEN Slack rate-limits it, returns a status
  outside HTTP 200, 500, 502, 503 or 504, or explicitly rejects it without
  `internal_error` or `fatal_error`, THEN make one call. DNS, TLS and proxy
  failures also stop after one call. WHEN the connection breaks, the HTTP
  response cannot be parsed, or a reply with one of the listed statuses is
  unreadable, carries either of those error codes or lacks a complete
  replacement pair on success, THEN retry once if at least one second remains.
  If no call yields a complete success, preserve the stored credentials and
  log one refresh failure. A terminal rejection on either attempt records the
  block described in AC-20, changing only `bot_refresh_error` and
  `bot_refresh_blocked_at`. Other failed renewals leave the row unchanged.
  Never save a partial pair.

## 5. Roles & authorization (RBAC)

This feature adds no user-facing procedures. Its authorization boundary is
which runtimes hold which secrets.

| Action                                   | Allowed                                                                                 | Explicitly denied                                         |
| ---------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Decrypt a refresh token                  | Slackbot service and Slackbot job (hold `SLACK_TOKEN_ENCRYPTION_KEY`)                   | API, Next.js apps, local dev against shared DBs           |
| Refresh a token                          | Slackbot service (Bolt authorization, getter) and Slackbot job (getter, sweep)          | API                                                       |
| Read the current access token            | Slackbot service, Slackbot job, API (existing `slack_spaces` read)                      | Browser clients, Slack metadata, logs                     |
| Overwrite a workspace's token by hand    | Nobody; a workspace admin reinstalls the app, which saves a new token through the store | Everyone, including DB Admin                              |
| Convert a workspace to rotation          | Release owner, with the conversion CLI                                                  | Everyone else; the Slackbot service and job never convert |
| Re-encrypt refresh tokens with a new key | Release owner, with the re-key CLI                                                      | Everyone else                                             |

## 6. Out of scope / non-goals

- A token broker or token endpoint (see the ADR).
- Encrypting the access token, or `PASSWORD_ENCRYPT_KEY`-protected fields.
- Replacing Bolt's built-in OAuth callback or the GCS OAuth state store.
- User tokens, Enterprise Grid org-wide installs, and `SLACK_APP_TOKEN` and
  `SLACK_CLIENT_SECRET`, which are separate credentials.
- A Slack IP allowlist.
- Tooling to revoke a leaked refresh token. Recovery is revoking that
  workspace's tokens and reinstalling the app.
- Installer user tokens from the manifest's user scopes. They rotate too once
  rotation is on, but nothing reads them, so they aren't stored.

### Rollout constraints

Rotation can't be disabled on a Slack app, so the order is binding:

1. Every reader goes through the getter or the API's table read, and the
   custom store is live in production, while tokens are still long-lived
   (null expiry). The settings-JSON copy is gone, and `slack_spaces` is the
   only store of workspace installations.
   `ADMIN_TEAM_ID` has replaced `ADMIN_BOT_TOKEN` in every environment, and
   `ADMIN_BOT_TOKEN` is removed from the Slackbot service and job once an
   image that reads `ADMIN_TEAM_ID` runs there, because that token is a copy
   of the production app's token for the admin workspace and would be revoked
   by converting it.
2. The rotation path is exercised against a separate rotation-enabled test
   app, never the production or shared dev app.
3. Rotation is enabled on the staging app, its workspaces are converted with
   the conversion CLI, and staging runs on rotating tokens for at least a few
   days with no `slack.token.refresh_failed` events before production is
   touched. Staging has its own `SLACK_TOKEN_ENCRYPTION_KEY`.
4. Rotation is enabled on the production app, and existing workspaces are
   converted with the conversion CLI in batches, starting with one workspace
   the tech team uses. Workspaces not yet converted keep working as
   non-rotating rows. Conversion can't be undone for a workspace, and Slack
   exchanges a token only once, so a workspace whose exchange response is lost
   before it is saved, or whose rotating token breaks, recovers by
   reinstalling the app.

## 7. Critical-path test cases

- AC-3, AC-20 and AC-21 against Postgres: verify call counts and stored credentials
  for concurrent refreshes, retries and rejections.
- AC-2 and AC-7 round trip: refresh, save, decrypt.
- AC-8: the sweep refreshes near-expiry rows and survives one failing workspace.
- AC-14: the static boundary test over Slackbot source.
- AC-18: Bolt's own authorizer, run against the store, never refreshes.
- AC-13: a lost exchange response is reported as needing a reinstall, logged
  as `slack.token.exchange_lost`, and never retried in that run. An exchange call that fails with a non-Slack error is
  reported as `error:<exception class>`, and a re-run reports the team as
  needing a reinstall or converts it.

## 8. Observability

Events through the Slackbot's logging helpers. They never include token
values, refresh tokens or key material, only the team ID.

- `slack.token.refresh_retry`: team ID, path and reason (`unreadable`,
  `incomplete`, `server_error` or `transport`) before the second attempt.
- `slack.token.refreshed`: team ID, path (`authorize`, `getter`, `sweep`).
- `slack.token.refresh_failed`: team ID, path, error type and Slack error code when
  available. Include `http_status` for non-200 API errors and
  `connection_error_type` for DNS, TLS and proxy failures, never the exception
  message. If a proxy rejects the tunnel request, include its numeric
  `proxy_status` separately from Slack’s HTTP status. Ambiguous failures
  include the reason for the final attempt.
  When the deadline prevents a retry, retain the first attempt's reason and
  Slack code, if present, and include `retry_skipped: insufficient_time`. `path` is
  `save_bot_locked` when the database rejects the write or commit of an
  install, a Bolt `save_bot`, or a rotation or conversion save retry,
  `install` when an OAuth install hits a lock timeout or an encryption-key
  error, `convert_slack_tokens` when the conversion CLI's first save after
  an exchange fails, and `convert_slack_tokens.save_retry` when a conversion
  save retry fails with anything other than a database error (such as a lock
  timeout). Alert on any occurrence in the sweep.
- `slack.token.refresh_blocked`: team ID, path and Slack error code. Logged
  at ERROR once after a terminal rejection commits, including when Bolt or
  the getter encounters it first. Later skips do not emit this event.
- `slack.token.rotation_lost`: team ID, path. Logged at ERROR when Slack
  issued new tokens but neither the first save nor its retries in fresh
  transactions stored them. Slack has revoked the stored tokens, so the
  workspace needs a reinstall. Alert on any occurrence.
- `slack.token.exchange_lost`: team ID, path, reason (`token_already_exchanged`,
  `save_failed`, or `missing_<field>` when the exchange response lacked a
  token field). Logged at ERROR by the conversion CLI when a workspace's
  long-lived token can no longer be converted, so it needs a reinstall. Alert
  on any occurrence.
- `slack.token.exchange_superseded`: team ID, path. Logged at WARNING by the
  conversion CLI when a reinstall replaced the token between a failed save and
  its retry; the reinstall's credentials are kept.
- `slack.token.exchange_uncertain`: team ID, path, reason. Logged at WARNING by
  the conversion CLI when the exchange call failed and Slack may have exchanged
  the token; re-run the team to find out.
- `slack.token.lock_timeout`: team ID, path. Logged at WARNING when a
  refresh, or a retry saving rotated tokens, times out waiting for the
  workspace's lock.
- `slack.token.still_blocked`: team ID, Slack error code and block timestamp.
  Logged at WARNING for each already blocked workspace in the sweep window
  so operators can identify which installations need attention.
- `slack.token.sweep_complete`: counts of workspaces refreshed, skipped,
  failed and already blocked (`blocked`) at selection; WARNING when any failed, INFO otherwise.
- `slack.token.revoked_retry`: team ID, whether the retry succeeded.
- `slack.token.decrypt_failed`: team ID.
- `slack.token.admin_team_missing`: whether `ADMIN_TEAM_ID` is unset or its
  workspace has no usable token (none stored, or renewal blocked).
- `slack.token.encryption_key_invalid`: logged at ERROR when the app or the
  hourly job starts outside local development and `SLACK_TOKEN_ENCRYPTION_KEY`
  is unset or doesn't parse. No key material.
- `slack.token.install_refused`: team ID. The offered OAuth token would
  replace a rotating token with an earlier expiry or no expiry, or the
  installation does not meet the recovery conditions in AC-20.
- `slack.token.save_refused`: team ID, path. A refresh or a Bolt save offered
  a token the save guard rejected.
