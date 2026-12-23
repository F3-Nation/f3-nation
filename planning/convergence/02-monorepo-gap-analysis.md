# Convergence — Technical Monorepo Reuse & Gap Analysis

> **Purpose:** Grounds Convergence engineering in the exact current state of `F3-Nation/f3-nation` — documenting existing Pre-Convergence monorepo prerequisites, what [`packages/db`](../../packages/db/), [`packages/api`](../../packages/api/), [`apps/auth`](../../apps/auth/), [`packages/shared`](../../packages/shared/), [`apps/slackbot`](../../apps/slackbot/), and [`apps/analytics`](../../apps/analytics/) already provide, and what must be added or refactored before each milestone.

---

## Pre-Convergence Monorepo Gates (`cvg 1.0`)

Several in-flight monorepo initiatives sit directly on Convergence's critical path. Rather than holding all `M0` work behind a separate Pre-M0 milestone, these existing initiatives are tagged with `cvg 1.0`, the label for everything the 1.0 release needs, and linked directly to the Convergence epics they gate:

| Pre-Convergence Monorepo Initiative                                                                                                                                                                   | Why Convergence Needs It                                                                                                                                                                                 | Convergence Epics Gated                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **`apps/auth` Architecture Cleanup & Better Auth Consolidation**                                                                                                                                      | Consolidates OAuth 2.0 / OIDC authorization flows, Better Auth (`auth3`) rollout, and public PKCE client handling before mobile/web login integration.                                                   | `EPIC-M0-5` (Native & Web SSO Walking Skeleton)                                               |
| **Permission-Based Authorization Rollout in `packages/api` ([ADR 0002](../../docs/adr/0002-permission-based-authorization.md) & [ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md))** | Replaces coarse `editor`/`admin` role gates with `permissionProcedure` and establishes the API foundation needed to express Q, Co-Q, AO Site-Q, and `comz` permissions cleanly.                          | `EPIC-M1-1` (Event/Q/Site-Q RBAC & Blast API), `EPIC-M2-1` (Commz RBAC)                       |
| **`apps/slackbot` Shared-Table Direct-DB Write Migration to `apps/api`** (`apps/slackbot/tests/shared_table_writes_baseline.json`)                                                                    | Moves remaining direct SQLAlchemy writes (including `features/backblast.py` and user/region mutations) behind `apps/api` so Slackbot and Convergence cannot diverge on shared tables or write semantics. | `EPIC-M1-1` (atomic blasts), `EPIC-M3-1` & `EPIC-M3-2` (Slackbot decoupling & cutover freeze) |

---

## 1. Monorepo Architecture Baseline, Staging & Workspace Wiring

Convergence is planned as a universal workspace at `apps/convergence` consuming the monorepo's existing TypeScript, Drizzle, Zod, and oRPC backend (`apps/api`).

### Existing Assets to Reuse Immediately

- **Dual-Protocol API Gateway ([`apps/api/src/handler.ts`](../../apps/api/src/handler.ts)):** Routes requests carrying a recognized `client` header (`Client.*` in [`packages/shared/src/common/enums.ts`](../../packages/shared/src/common/enums.ts)) through `RPCHandler` (`/v1/*`) for full end-to-end TypeScript inference with `@orpc/client` and `@orpc/tanstack-query`, and routes all other callers through `OpenAPIHandler`.
- **Non-Credentialed Public CORS (`apps/api/src/handler.ts`):** `origin: "*"` with `credentials: false` and `allowHeaders: [Header.ContentType, Header.Authorization, Header.Client]` already allows both Convergence Native and Convergence Web to authenticate cleanly with `Authorization: Bearer <jwt>`.
- **Row-Level Audit History (`packages/db/drizzle/0030_public_audit_history.sql` & [`packages/api/src/audit-source.ts`](../../packages/api/src/audit-source.ts)):** Any request bearing a Bearer JWT and `Client` header automatically stamps `changed_by` and `changed_via` in `public_history.*` tables.
- **Established GCP Staging & Release Pattern ([`docs/GCP_APP_SETUP.md`](../../docs/GCP_APP_SETUP.md), [`docs/STAGING_REFRESH.md`](../../docs/STAGING_REFRESH.md)):** Existing monorepo apps already pair a `*-staging` environment (backed by `staging.api`, `staging.auth`, and sanitized Staging Postgres) with `*-production`.

### Monorepo & Full-Stack Staging Wiring Gaps (`M0`)

- Add `Client.F3_CONVERGENCE = "f3-convergence"` to `Client` in [`packages/shared/src/common/enums.ts`](../../packages/shared/src/common/enums.ts) and add it to `isOrpcClient` in [`apps/api/src/handler.ts`](../../apps/api/src/handler.ts).
- Add `"convergence"` to `scope-enum` in [`commitlint.config.mjs`](../../commitlint.config.mjs).
- Provision a **full-stack Staging environment across every Convergence service**:
  - Dedicated `convergence-staging` web Cloud Run / static deployment (`staging.convergence.f3nation.com`) paired with `convergence-production`.
  - Dedicated EAS `staging` mobile app variant (distinct iOS bundle ID / Android application ID and `"Staging"` display badge on TestFlight & Google Play Internal so Staging and Production run side-by-side on one device).
  - Isolated Staging backend wiring (`staging.api.f3nation.com`, `staging.auth.f3nation.com`, sanitized Staging Postgres, staging GCS bucket, and isolated Staging Commz + Push environments so test notifications never reach production PAX).
- Opt new `public` Convergence domain tables into `SELECT audit.enable_tracking('public.<table>')` in Drizzle migrations where appropriate.
- Follow the new-app registration checklist in [`docs/RELEASE_PROCESS.md`](../../docs/RELEASE_PROCESS.md#adding-a-new-app-to-release-please) (`release-please-config.json`, `.release-please-manifest.json`, deploy workflows, `scripts/lib/local-ports.sh`, `.github/ISSUE_TEMPLATE/*.yml`, `.github/workflows/label-issues-by-app.yml`, and `.greptile/files.json`).

---

## 2. Authentication & Mobile/Web OAuth PKCE (`apps/auth` & `packages/sso`)

### Existing Assets to Reuse

- **Public Native OAuth 2.0 Clients Already Supported:** Both the hand-rolled OAuth tables (`auth.oauth_clients.is_public`) and the Better Auth schema (`auth.better_auth_oauth_client` with `require_pkce: true`, `token_endpoint_auth_method: "none"`, `redirect_uris`) already support RFC 8252 public mobile clients with mandatory S256 PKCE and custom URL schemes.
- **Passwordless Email MFA & Onboarding Gate:** [`apps/auth`](../../apps/auth/) supports 6-digit Email OTP + magic links (`auth.email_mfa_codes`, 5 guesses max, DB-backed 5/hr & 1/30s per-address caps), new-user registration (`POST /api/register`), and legacy incomplete-profile onboarding (`/onboarding` gated on `users.meta.onboarding_completed`).
- **Rotating Refresh Tokens (`offline_access`):** [`packages/shared/src/common/oauth-scopes.ts`](../../packages/shared/src/common/oauth-scopes.ts) supports `offline_access`, issuing 30-day single-use rotating refresh tokens with reuse detection (`rotated_at` replay revokes the entire token family).
- **Direct User JWT Verification (`packages/api/src/shared.ts`):** `getSessionFromJWT` verifies RS256 JWKS tokens, requires `payload.token_use === "access"` and trusted `client_id` (`AUTH_TRUSTED_CLIENT_IDS`), maps `sub` to `users.id`, and loads **fresh per-request roles** from `roles_x_users_x_org`. Per [ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md), Convergence sends user OAuth JWTs directly and never uses `acting-user-id` delegation.

### Auth & SDK Gaps (`M0` / `M1`)

| Gap                                                 | Detail                                                                                                                                                                                                                                                       | Target Milestone |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| **Register Convergence OAuth Client(s)**            | Register `f3-convergence-mobile` (public PKCE, custom URI scheme + universal link) and `f3-convergence-web` across **both Staging (`staging.auth`) and Production (`auth`)** and whitelist in `AUTH_TRUSTED_CLIENT_IDS` on `apps/api`.                       | `M0`             |
| **Optional `clientSecret` in `@f3nation/sso`**      | [`AuthClientConfig` in `packages/sso/src/index.ts`](../../packages/sso/src/index.ts#L7-L12) currently requires `clientSecret: string`. Make `clientSecret` optional for public PKCE mobile/SPA clients (or implement shared token-exchange/PKCE helper).     | `M0`             |
| **Serialized Refresh Mutex on Mobile**              | Because rotating refresh tokens revoke the entire family on concurrent replay, Convergence mobile/web auth storage must serialize refresh calls behind an in-flight promise mutex and persist tokens in `expo-secure-store` (native) / secure storage (web). | `M0`             |
| **App-Native FNG Signup vs. Web OAuth Redirect UX** | Align with `apps/auth` cleanup (`cvg 1.0`) on whether FNG registration uses the `apps/auth` hosted WebView (`ASWebAuthenticationSession` / Chrome Custom Tabs) or an API-assisted OTP flow bridged cleanly into Better Auth (`auth3`).                       | `M0` / `M1`      |

---

## 3. Users, FNG Lifecycle, Multi-Region Membership & Safety (`public.users`)

### Existing Assets in [`packages/db/drizzle/schema.ts`](../../packages/db/drizzle/schema.ts)

- `public.users`: `id`, `f3_name`, `first_name`, `last_name`, `email` (`citext` UNIQUE), `email_verified`, `phone`, `home_region_id` FK → `orgs.id`, `avatar_url`, `emergency_contact`, `emergency_phone`, `emergency_notes`, `status`.
- `users.meta` JSONB keys already in use across [`apps/me`](../../apps/me/) and [`apps/slackbot`](../../apps/slackbot/): `onboarding_completed`, `f3_name_origin`, `my_f3_why`, `brought_by`, `battle_buddy`, `start_date_override`, `user_emergency_info_dr_sharing`.
- Self-service endpoints in [`packages/api/src/router/me/index.ts`](../../packages/api/src/router/me/index.ts): `profile`, `updateProfile`, `regions`, `deletePosition`, `deleteRole`, `users` — plus strict home-region PII scoping in [`packages/api/src/router/user.ts`](../../packages/api/src/router/user.ts) and [`docs/specs/user-profile-access.md`](../../docs/specs/user-profile-access.md).

### Profile, FNG & Safety Gaps

| Gap                                            | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                              | Target Milestone |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| **First-Class Multi-Region & AO Memberships**  | `users` has only a single `home_region_id` today. Convergence needs a `user_region_memberships` table (`user_id`, `region_org_id`, `membership_role` [`home`/`subscribed`], `commz_status` [`pending_approval`/`approved`/`rejected`], `approved_by`, `approved_at`) plus optional `home_ao_id` / favorite AOs. Today Slack workspace membership implies region membership; without this table, region channels and Home hubs cannot scope members. | `M1` / `M4`      |
| **API-Backed FNG Intake & Auto-Verification**  | Today `/fng` lives only in [`apps/slackbot/features/fng.py`](../../apps/slackbot/features/fng.py) (direct SQLAlchemy insert + Slack invite email + Slack battle-buddy DMs). Convergence needs an API endpoint for FNG self-signup (`PENDING_APPROVAL`) and COT Q/battle-buddy FNG intake, plus automatic transition to `APPROVED` when a Q tags/logs the FNG in a Backblast (with Region Admin/Welcomer approval in `COMMZ-06` as fallback).        | `M1` / `M2`      |
| **Structured Notification & View Preferences** | Add `user_preferences` (default Map/Cal view, Commz DM/`@mention`/`@channel`/Event-Thread/All-Messages booleans, Home announcement & 48h Q reminder toggles, Terms of Use acceptance timestamp) rather than overloading untyped `users.meta`.                                                                                                                                                                                                       | `M1` / `M2`      |
| **Audited Emergency Contact Lookup API**       | [`apps/slackbot/features/emergency.py`](../../apps/slackbot/features/emergency.py) looks up a PAX's emergency contact in Slack and emails an audit alert to the PAX whose info was viewed. Port this exact capability into `packages/api` gated to Region Admins, AO Site Qs, or the Q of an active/upcoming workout the PAX HC'd to (respecting `user_emergency_info_dr_sharing` for downrange PAX).                                               | `M1`             |
| **PAX Email-Claim / Account-Merge Workflow**   | In [`packages/api/src/router/user.ts`](../../packages/api/src/router/user.ts), only Nation Admins can change `users.email`. For one-way Slack cutover (`M3`), PAX whose Slack workspace used a defunct work email need a verified secondary-email / Region Admin reconciliation flow to claim their historical `users.id` (preserving posts, Qs, and badges).                                                                                       | `M3`             |

---

## 4. Org Hierarchy, Event/Position RBAC & Region Settings (`orgs`, `positions`)

### Existing Assets

- Depth-agnostic 6-tier `orgs` table (`ao` → `region` → `area` → `territory` → `sector` → `nation`) and ancestor/descendant SQL helpers (`packages/api/src/org-tree.ts`, [ADR 0003](../../docs/adr/0003-depth-agnostic-org-hierarchy.md)).
- Code-defined `Permission` + `ROLE_PERMISSIONS` in [`packages/shared/src/app/permissions.ts`](../../packages/shared/src/app/permissions.ts) and `permissionProcedure` in [`packages/api/src/shared.ts`](../../packages/api/src/shared.ts) ([ADR 0002](../../docs/adr/0002-permission-based-authorization.md)).
- `positions` and `positions_x_orgs_x_users` (Site Q, Nant'an, Weasel Shaker, Comz Q, etc.).

### RBAC & Org Config Gaps

| Gap                                                                                                                     | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Target Milestone |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| **Event-Level & Position-Based Authorization ([ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md) Gap)** | Currently `eventInstance.crupdate`, `attendance.createActual`, `attendance.deleteActualForEvent`, and `attendance.assignQAndCoQs` either require `editor` on the org or fail to check whether the signed-in PAX is the workout's Q, Co-Q, or AO Site Q (`positions_x_orgs_x_users`), while `attendance.updateAttendanceTypes` lets a PAX self-assign `co_q`. Convergence users authenticate with their own OAuth JWT, so **these exact authorization rules must move into `packages/api`** before `M1` Preblasts/Backblasts can work for ordinary Qs! Also decide whether a Site Q position authorizes only their AO or the whole region. | `M1`             |
| **`comz` Role & Moderation Permissions**                                                                                | Add `comz` (already contemplated in ADR 0002) and moderation/announcement permissions (`messages.send`, `messages.moderate`, `channels.manage`) to `user_role` and `ROLE_PERMISSIONS`.                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `M2`             |
| **Region Settings & Explicit IANA `timezone` Off `slack_spaces.settings`**                                              | Region operational config (moleskin templates, custom backblast fields, weather toggle, reminder lead times, Q-lineup schedules, welcome copy, `@channel` policy) currently lives inside `slack_spaces.settings` JSONB, and `events.start_time` (`HHMM`) has no `timezone` column (`slackbot` assumes `US/Central` in several jobs). Create a native `region_settings` table (or typed columns on `orgs`/`locations`) **with explicit IANA `timezone`**.                                                                                                                                                                                  | `M1` / `M3`      |

---

## 5. Workouts, Portable Blasts & Media (`events`, `event_instances`, `attendance`)

### Existing Assets

- `events` (weekly/monthly recurring series) + automatic 4-year `event_instances` materialization & cascade service (`packages/api/src/lib/cascade-service.ts`).
- `attendance` table (`id`, `event_instance_id`, `user_id`, `is_planned`, `attendance_type` enum `["pax", "q", "co_q"]`) with partial unique index enforcing at most one planned `q` per `event_instance_id`.
- Existing procedures in [`packages/api/src/router/event-instance.ts`](../../packages/api/src/router/event-instance.ts) (`all`, `byId`, `crupdate`, `delete`, `getUpcomingQs`, `getPastQs`, `getEventsWithoutQ`, `calendarHomeSchedule`) and [`packages/api/src/router/attendance.ts`](../../packages/api/src/router/attendance.ts) (`getForEventInstance`, `createPlanned`, `removePlanned`, `takeQ`, `removeQ`, `updateAttendanceTypes`, `assignQAndCoQs`, `createActual`, `deleteActualForEvent`).

### Workout & Blast Gaps (`M1`)

| Gap                                                                  | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Platform-Neutral Blast Publication & Portable Rich Content**       | `getUpcomingQs`, `getPastQs`, `getEventsWithoutQ`, and `calendarHomeSchedule` currently treat `preblast_ts IS NULL` / `backblast_ts IS NULL` (Slack double-precision timestamps) as "unposted", and `preblast_rich` / `backblast_rich` store Slack Block Kit JSON. Add portable `preblast_posted_at` / `backblast_posted_at` timestamps (dual-reading legacy `*_ts`) and platform-neutral Markdown/structured moleskin fields.                                                                                                                                                                                |
| **Recommended Gear (`recommended_gear`)**                            | `event_instances` has no `recommended_gear` JSONB array yet for public Preblast gear chips (`EVT-01`, `EVT-02`) in `M1`. _(Note: private `q_plan` storage and strict Q/Co-Q/Site-Q field-level redaction move post-1.0 into `M5` `EPIC-M5-3` alongside the Q Planner suite.)_                                                                                                                                                                                                                                                                                                                                 |
| **Atomic Single-Transaction `backblast.submit` & `preblast.submit`** | Today [`apps/slackbot/features/backblast.py`](../../apps/slackbot/features/backblast.py) performs `13` direct SQLAlchemy writes (`apps/slackbot/tests/shared_table_writes_baseline.json`), and the existing TS API splits `eventInstance.crupdate`, `attendance.deleteActualForEvent`, and per-user `attendance.createActual`. Build transactional `preblast.submit` and `backblast.submit` endpoints handling header metadata, bulk actual roster (`q`, `co_q`, `pax`), named FNG intake (auto-verifying Commz), total `pax_count`/`fng_count`, weather fetch, media attachments, and Commz channel posting. |
| **Native Photo / Media Storage (`event_instance_media`)**            | Backblast photos currently live as Slack image URLs inside `backblast_rich`. Add `event_instance_media` backed by GCS signed/public uploads via [`packages/storage`](../../packages/storage/).                                                                                                                                                                                                                                                                                                                                                                                                                |

---

## 6. Home Hub: SLT Announcements & Special Events (`HOME-01`, `HOME-02`)

- **Reuses:** `event_instances` + `event_tags` + `attendance` (`is_planned = true`) for Region Special Events (Convergences, CSAUPs, 2nd/3rd F gatherings).
- **Missing (`M1` / `M2`):**
  - `announcements` table (`id`, `org_id`, `author_user_id`, `title`, `body_md`, `category_label`, `commz_thread_id`, `pinned_until`, `created`, `updated`, `is_active`).
  - `announcement_reads` (`announcement_id`, `user_id`, `read_at`) and `announcement_reactions` (`announcement_id`, `user_id`, `emoji`).
  - API router `announcement.*` gated by `Permission.MessagesSend` + org scope check for publishing, and region membership for reading/reacting.

---

## 7. Commz, Slack/Band Scope Charter, UGC & Unified Push (`ADR-0009`)

Today, [`packages/db/drizzle/schema.ts`](../../packages/db/drizzle/schema.ts) and [`packages/api`](../../packages/api/) contain **zero** native chat, DM, read-receipt, moderation, or mobile push-token tables. `apps/api` runs on Cloud Run across multiple stateless instances ([`docs/AI_GUARDRAILS.md`](../../docs/AI_GUARDRAILS.md)), so in-memory WebSocket state on a single API container will fail horizontally unless backed by a stateless realtime broker (e.g., Redis/Valkey pub-sub + WebSocket gateway, or managed realtime/Matrix server).

### Early `M0` Commz Scope & Slack/Band Parity Charter

Before committing to a Commz architecture in **`ADR-0009`**, `M0` must produce an explicit product scope charter (with the Regional Leader Advisory Group spanning Slack and Band regions) classifying candidate chat/community capabilities into **V1 In-Scope (`M2`/`M4`)**, **Optional Ideal Future State (`M5`)**, or **Out of Scope**:

- **Full-Text Message Search** (channel & DM history search vs. simple thread/topic browsing)
- **Rich-Text Editing & Formatting** (Markdown / inline code / quotes / multi-paragraph composition vs. plain text + links)
- **Band-Style Community Primitives** (in-channel polls, Band-style event RSVPs beyond workout HCs, shared photo albums/galleries)
- **Pinned Messages & File Attachments** (beyond workout/chat images)
- **Third-Party App Integrations & Webhooks** (incoming webhooks, calendar feeds, Google Drive/Form bots)
- **Bot Framework & MCP Support** (first-party slash commands, custom regional bots, external AI/MCP hooks)

Regardless of which engine **`ADR-0009`** selects (and with dedicated Staging + Production environments isolated from each other), the V1 backend contract must support:

1. **Channels & Hierarchy Rooms:** Core region channels (`#announcements`, `#special_events`, `#event_mumblechatter`), custom topic channels (`#1st-f`, `#mumblechatter`, `#3rd-f`), auto-provisioned AO rooms (`#ao-*`), and `M4` higher-level org rooms (`Area`, `Territory`, `Sector`, `Nation` derived from `orgs` parent chains).
2. **Workout-Linked Event Threads (`#event_mumblechatter`):**
   - Root messages tagged with `event_instance_id` + `post_type` (`PREBLAST` | `BACKBLAST` | `SPECIAL_EVENT` | `ANNOUNCEMENT`).
   - Fast `My Events` query filtering root posts by the user's `attendance` (`is_planned = true` or `false`).
   - Enforcement of the **FNG Single-Preblast Exception**: `PENDING_APPROVAL` verified-email users can read/reply ONLY on `PREBLAST` threads where they hold an active HC (`attendance.is_planned = true`), and are blocked everywhere else.
3. **Threaded Replies, Reactions, Mentions & `@channel` Policy:** Nested `thread_root_id`, `"Also send to channel"` fan-out, emoji reactions, `@channel` gated by `region_settings.at_channel_policy` (`slt_only` vs `all_pax`) and **hard-disabled** in `AREA` / `TERRITORY` / `SECTOR` / `NATION` rooms.
4. **Global 1:1 & Group DMs (`COMMZ-05`):** Cross-region direct conversations keyed on `users.id` with automatic `f3_name (home_region_short)` display resolution.
5. **Strict Global Unread Badge Semantics (`COMMZ-01`):** Unread cursor tracking (`last_read_message_id` / `last_read_at`) separating high-signal unreads (Announcements, `@mentions`, DMs) from muted `#event_mumblechatter` chatter.
6. **Unified Push Notification Pipeline:** `user_push_tokens` (FCM / APNs / Expo Push Token, platform, device ID) + central notification dispatcher evaluating `user_preferences` for **both** Commz events (DMs, `@mentions`, `@channel`, event threads, all messages) and operational alerts (Home announcements, 48h Q reminders, Preblast/Backblast nudges).
7. **App Store UGC Compliance (`M2` Mandatory):** `content_reports` (reporter, target message/user, reason, status, moderator action), `user_blocks` (hides messages & blocks DMs bidirectionally/from blocked user), `users.tos_accepted_at`, and an SLT moderation queue.

---

## 8. Slackbot Decoupling, One-Way Cutover & Non-Slack (Band) Onboarding

Cutting a Slack region over permanently halts [`apps/slackbot/scripts/hourly_runner.py`](../../apps/slackbot/scripts/hourly_runner.py) for that region, while Band and other non-Slack regions have no `slack_spaces` row at all. Below is the inventory of Slackbot automations and where each moves:

| Existing Slackbot Job / Feature                                           | Current Coupling                                          | Target Convergence Replacement                                                                                                                                               | Milestone                   |
| ------------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `preblast_reminders.py` & `backblast_reminders.py`                        | Slackbot hourly script + Slack DMs                        | Platform-neutral Cloud Run Job / Worker querying `event_instances` + dispatching Unified Push / Email                                                                        | `M3`                        |
| `auto_preblast_send.py` & `q_lineups.py`                                  | Slack channel posts & `q_lineup_settings`                 | Native `#ao-*` / `#event_mumblechatter` auto-post & weekly Open-Q digest push/card                                                                                           | `M3`                        |
| `award_achievements.py`                                                   | Runs inside `apps/slackbot` container, posts Slack wins   | Move achievement evaluator into shared backend worker (`apps/api` / TypeScript or `apps/analytics` job), post wins to Convergence `#announcements` / `#mumblechatter` + Push | `M3`                        |
| `fng.py` & `fng_reminders.py`                                             | Slack invite link emails & battle-buddy Slack DMs         | Native FNG intake API, Convergence deep-link email, & battle-buddy Push/In-app nudges                                                                                        | `M1` / `M3`                 |
| `emergency.py`                                                            | Slack slash command + Slack modal + SendGrid audit email  | Authenticated `packages/api` emergency lookup procedure + SendGrid audit email                                                                                               | `M1`                        |
| `calendar_images.py`                                                      | Playwright screenshot PNGs posted to Slack                | Superseded by native in-app `Map/Cal` view (`CAL-01`); optionally keep web share cards                                                                                       | `M3` (retired)              |
| `f3versary_announcements.py`, `monthly_reporting.py`, `kotter_reports.py` | Slackbot hourly scripts + `slackbot.f3versary_delivery_*` | Native Convergence F3versary channel posts, Site-Q Kotter MIA reports, & Monthly region summaries                                                                            | `M5` _(Ideal Future State)_ |
| `downrange.py`                                                            | Posts to Region A's Slack `downrange_channel`             | Native Downrange activity feed / Commz card (`M5`), plus optional one-way notice while hybrid                                                                                | `M5` _(Ideal Future State)_ |
| `strava.py`                                                               | Slack OAuth & Strava attachment                           | Native Strava OAuth in `PROF-05` + Backblast attach (`user_strava_credentials`)                                                                                              | `M5` _(Ideal Future State)_ |

### One-Way Region Cutover & Non-Slack Provisioning State Machine

Add `comm_mode` (`"slack_only" | "cutover_pending" | "convergence_native"`) and `cutover_completed_at` on `region_settings` / `orgs` — **never assuming `slack_spaces` exists**:

- **Slack Cutover Execution (`M3` CLI / `M4` Wizard):** Validates region timezone & `slack_spaces.settings` migration → generates `#ao-*` and core region channels → flags inactive/unmatched `slack_users` for email-claim → optionally posts a final read-only redirect banner in Slack → switches `comm_mode = "convergence_native"` → blocks future `apps/slackbot` writes/cron posts for that region.
- **Band / Non-Slack Region Onboarding (`M3` CLI / `M4` Wizard):** Creates `region_settings` with explicit IANA `timezone` from scratch, ensures AOs/locations/series exist (alongside `apps/admin`), provisions `#ao-*` & core region channels, imports/invites initial PAX emails if needed, and sets `comm_mode = "convergence_native"`.
- **Historical Archive (`M5`, Ideal Future State — prioritized closer to launch):** Optional `.zip` Slack export parser imports legacy messages into read-only Convergence channel archives using `slack_ts` deduplication.

---

## 9. V1 Personal Stats vs. Post-GA (`M5`) Resources, Q Planner & PAX Vault Analytics

### V1 Scope (`M3` — Minimal Backend Extensions)

- **Starter Help & FNG Intro (`EPIC-M3-3`, `FNG-03`, `RES-06`):** Captioned 90s intro video, starter lingo cards, Replay 4-Tab Tour, in-app Bug Reporter (attaching version/platform/build metadata), and outbound links (`codex.f3nation.com`, QSource, Q-Tips, `pax-vault.f3nation.com`) inside Convergence's 4-tab UI (`Home` / `Profile`) — zero new Codex or E-Book DB tables required in V1.
- **Personal PAX Vault Snapshot & Backblast Log (`EPIC-M3-4`, `PROF-01`, `PROF-02`):** Simple `user_id`-scoped queries in `packages/api` over existing `attendance` + `event_instances` tables returning **only the signed-in PAX's** `MTD` / `YTD` / `ALL-TIME` summary (`posts`, `qs`, `q_ratio`, weekly streak, top AO, unique AOs) and Recent Backblast Activity list + modal (`Moleskin`, attendee count), plus an outbound link to `pax-vault.f3nation.com` for full charts and region leaderboards. **No Phase 0 Ecosystem Data Consolidation ADR is needed for V1.**

### Deferred Post-GA Scope (`M5` Ideal Future State — Gated by Future `M5` ADR)

- **The Codex (`RES-05`, `EPIC-M5-2`):** [`packages/db-python/f3_data_models/models.py`](../../packages/db-python/f3_data_models/models.py#L1584-L1698) defines `CodexEntry`, `CodexTag`, `CodexEntryTag`, `CodexUserSubmission`, and `CodexReference` — none of which are in [`packages/db/drizzle/schema.ts`](../../packages/db/drizzle/schema.ts) yet. An `M5` Ecosystem Data Consolidation ADR will decide whether to promote them into `packages/db` + `packages/api` (plus full-text search) or federate `codex.f3nation.com`. (Downloadable offline Codex caching is optional in `EPIC-M5-12`.)
- **5th `Resources` Tab, QSource & LDP (`RES-01`, `RES-02`, `EPIC-M5-2`, `EPIC-M5-5`):** Versioned CDN/API JSON+Markdown manifest (`F1–F5`, `Q1–Q4`, Socratic questions, LDP playbooks, plus `Freed to Lead` + `43Feet` podcast audio metadata in `EPIC-M5-5`) with user bookmark/reading progress sync (offline packs optional in `EPIC-M5-12`).
- **Complete Q Planner Suite (`EVT-03`, `RES-03`, `RES-04`, `EPIC-M5-3`):** **All Q planning features defer to `M5`**: private `q_plan` column + Q/Co-Q/Site-Q field-level RBAC redaction, `📖 Open` High-Contrast Gloom Field View, `Q-Tips` & Beatdown Anatomy tabs, structured Beatdown Generator workout block JSON (`warmorama`, `thang`, `mary`, `cot` linked to Codex IDs, workout styles, formats like Dora/Tabata) saved per `event_instance_id` or template, Live Runner (`WakeLock`, elapsed/Tabata timers, Backblast Moleskin auto-fill), `3x5` Print/Export Weinke, and optional offline field runner (`EPIC-M5-12`).
- **Full PAX Vault Trend Charts, Badges Progress UI & Region Leaderboards (`PROF-02..04`, `EPIC-M5-4`):** While `award_achievements.py` moves off Slackbot in `M3` (`EPIC-M3-1`), interactive multi-year charts, `All`/`Earned`/`In Progress` badge `%` bars, and national/region/AO leaderboards (`Most Posts`, `Most Qs`, `Unique Q Load`, `Top AOs` — currently served only via [`apps/analytics`](../../apps/analytics/) Parquet exports) move to `M5`, gated by the `M5` Ecosystem Data Consolidation ADR comparing indexed Postgres materialized views vs. `apps/analytics` Parquet outputs.
