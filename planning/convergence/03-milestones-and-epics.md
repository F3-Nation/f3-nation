# Convergence — Milestones (`M0`–`M6`) & Epics Catalog

> **Purpose:** Execution-ready hierarchy of **7 Milestones (`M0`–`M6`)** and **35 Epics** mapped to the 5 development stages, structured for 1:1 translation into GitHub Milestones, Parent `Epic` Issues, and Bite-Sized Sub-Issues.

---

## 1. Milestone & Critical-Path Dependency Graph

```mermaid
flowchart TD
    M0["M0: Foundation, Spikes, ADRs & Walking Skeleton (Stage 1)"] --> M1["M1: Core Identity, Home & Daily Workout Loop (Stage 1)"]
    M0 --> M2["M2: Core Commz, Unified Push & Alpha Store Gate (Stage 1)"]
    M1 --> M2
    M2 --> ALPHA["Alpha Gate: Sandbox Region TestFlight / Play Closed / Web Preview"]
    ALPHA --> M3["M3: Regional Beta & One-Way Slack Cutover (Stage 2: 1-3 Pilots)"]
    M3 --> M4["M4: Countrywide Launch / V1 GA (Stage 3)"]
    M4 --> M5["M5: Fast Follow: Slack .zip Import, Audio, Print, Automations (Stage 4)"]
    M5 --> M6["M6: Ideal Future State: Admin Sunset, CSAUP, Desktop, Wearables (Stage 5)"]

    subgraph M0_CRIT ["M0 Critical-Path Spikes & Plumbings"]
        A1["EPIC-M0-1: Apple / Google Store Orgs & EAS"]
        A2["EPIC-M0-2: Phase 0 ADRs (0008-0013) & Gap Audit"]
        A3["EPIC-M0-3: apps/convergence Expo Scaffold & Cache"]
        A4["EPIC-M0-4: Gloom Mode Design System"]
        A5["EPIC-M0-5: F3 SSO PKCE Walking Skeleton"]
        A2 --> A3
        A2 --> A5
        A1 --> A5
        A3 --> A5
        A4 --> M1
    end
```

---

## 2. Stage 1 — Milestone `M0`: Foundation, Spikes, ADRs & Walking Skeleton

**Goal:** Resolve undecided architectural forks (`ADR-0008`–`ADR-0013`), unlock Apple/Google organization store bureaucracy early, establish the "Gloom Mode" UI kit and AI constitution, and ship an authenticated "Walking Skeleton" to TestFlight, Google Play Internal Testing, and Convergence Web Preview within the first month.

### `EPIC-M0-1`: Apple, Google Play & Cloud Run Foundations

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: PO / Ops + Code Q`
- **Blocked By:** None (start Week 1)
- **Monorepo Touchpoints:** `infra/`, `.github/workflows/`, `release-please-config.json`
- **Starter Sub-Issues:**
  - Verify F3 Nation DUNS number and submit Apple Developer Program Organization + nonprofit fee waiver request.
  - Set up Google Play Organization Developer account and identity verification.
  - Provision Expo EAS organization, iOS/Android signing credentials (shared with 2+ F3 maintainers to avoid bus factor), and Convergence Web preview hosting (Cloud Run / static web target).
- **Exit Criteria:** Both Apple TestFlight and Google Play Internal Testing tracks can receive automated CI builds; at least two F3 Nation stewards hold documented admin access.

### `EPIC-M0-2`: Architecture Spikes & Phase 0 ADRs (`ADR-0008`–`ADR-0013`)

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: Monorepo` | `Owner Seam: Code Q + PO + Evaluators`
- **Blocked By:** None
- **Monorepo Touchpoints:** `docs/adr/`, [`packages/db/drizzle/schema.ts`](../../packages/db/drizzle/schema.ts), [`apps/api`](../../apps/api/)
- **Starter Sub-Issues:**
  - `ADR-0008`: Validate `apps/convergence` Expo Universal (iOS/Android/Web) + `pnpm` Metro symlinks + native/web styling library via 2-day prototype spike.
  - `ADR-0009`: Evaluate and decide **Commz & Unified Notification Backend** (F3-native Postgres/oRPC + stateless realtime broker vs. self-hosted Matrix/Mattermost vs. managed Chat SDK) against 6-tier org RBAC, `#event_mumblechatter` attendance joins, FNG single-Preblast exception, Cloud Run multi-instance constraints, and nonprofit cost.
  - `ADR-0010`: Complete **Ecosystem Data Consolidation Audit** for The Codex (`codex_*` models in [`packages/db-python`](../../packages/db-python/f3_data_models/models.py)), PAX Vault stats/leaderboards ([`apps/analytics`](../../apps/analytics/)), and Digital Weinke — choose native Postgres/oRPC consolidation vs. external federation.
  - `ADR-0011`: Define **Offline-First Caching & Sync Contract** (TanStack Query persisted to MMKV/SQLite + optimistic HC/Backblast write queue).
  - `ADR-0012`: Specify **Event/Q/Site-Q & FNG Commz Verification RBAC Model** (closing [ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md) API gaps).
  - `ADR-0013`: Define **One-Way Slack Cutover State Machine & Legacy Blast Compatibility** (`preblast_posted_at` / `backblast_posted_at` dual-read + `region_settings` + explicit IANA `timezone`).
- **Exit Criteria:** All 6 Phase 0 ADRs reviewed and merged into `docs/adr/`.

### `EPIC-M0-3`: `apps/convergence` Monorepo Scaffold, Offline Cache & AI Constitution

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: Code Q or MountainDev Plumbing Seam`
- **Blocked By:** `EPIC-M0-2` (`ADR-0008`, `ADR-0011`)
- **Monorepo Touchpoints:** `apps/convergence/`, `commitlint.config.mjs`, `packages/shared/src/common/enums.ts`, `apps/api/src/handler.ts`, `turbo.json`, `.greptile/files.json`
- **Starter Sub-Issues:**
  - Scaffold `apps/convergence` with Expo Router (iOS, Android, Web), strict TypeScript, ESLint, Prettier, Vitest, and Turborepo tasks (`pnpm ci:local` green).
  - Register `Client.F3_CONVERGENCE` in `packages/shared`, update `isOrpcClient` in `apps/api/src/handler.ts`, and add `"convergence"` to `commitlint.config.mjs`.
  - Wire typed `@orpc/client` + `@orpc/tanstack-query` with persisted offline storage (`ADR-0011`).
  - Author `apps/convergence/AGENTS.md` (AI Constitution) and register it in `.greptile/files.json`.
- **Exit Criteria:** Blank `apps/convergence` compiles cleanly for iOS, Android, and Web inside `pnpm ci:local` and calls `/v1/ping` on local/staging `apps/api`.

### `EPIC-M0-4`: "Gloom Mode" Visual Design System & Universal UI Primitives

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: Volunteer / Design Lead`
- **Blocked By:** `EPIC-M0-2` (`ADR-0008`)
- **Monorepo Touchpoints:** `apps/convergence/src/ui/` (or `packages/ui-native`), `apps/convergence/DESIGN_TOKENS.md`
- **Starter Sub-Issues:**
  - Define color, contrast, spacing, and typography tokens including high-contrast **5:30 AM Gloom Mode** (dark) and daylight (light) themes tested outdoors before dawn.
  - Build core primitives (Button, Card, Badge, Modal/Sheet, Form Field, Segmented Toggle, Chip, Toast) + persistent 5-tab navigation shell (`Home`, `Map/Cal`, `Commz`, `Resources`, `Profile`) with responsive Web layout rails.
  - Create 3–4 reference screens (e.g., Calendar Card, Preblast Sheet, Commz Row) so AI-assisted feature PRs stay visually uniform.
- **Exit Criteria:** Token catalog and primitive storybook/gallery screen viewable on iOS, Android, and Web; approved by PO + 5:30 AM QA volunteer.

### `EPIC-M0-5`: Native & Web F3 SSO Integration ("Walking Skeleton")

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence / Auth` | `Owner Seam: Code Q or MountainDev Plumbing Seam`
- **Blocked By:** `EPIC-M0-1`, `EPIC-M0-2` (`ADR-0008`), `EPIC-M0-3`
- **Monorepo Touchpoints:** [`apps/auth`](../../apps/auth/), [`packages/sso/src/index.ts`](../../packages/sso/src/index.ts), `apps/api` env (`AUTH_TRUSTED_CLIENT_IDS`), `apps/convergence`
- **Starter Sub-Issues:**
  - Make `clientSecret` optional in `@f3nation/sso` `AuthClientConfig` (or add public-client helper) and register `f3-convergence-mobile` & `f3-convergence-web` OAuth clients in `apps/auth` + `AUTH_TRUSTED_CLIENT_IDS`.
  - Implement OAuth 2.0 S256 PKCE login/logout flow in `apps/convergence` using native auth session (`expo-auth-session` / universal link) and Web redirect callback.
  - Implement serialized `offline_access` token refresh mutex + secure token persistence (preventing RFC 9700 refresh-token reuse revocation).
  - Deploy **Walking Skeleton** to TestFlight Internal, Google Play Internal, and Web Preview showing signed-in `/v1/me/profile` identity.
- **Exit Criteria:** Testers install Walking Skeleton from TestFlight / Play Internal / Web, sign in with F3 Email MFA, persist session across app restarts, and view their `f3Name`.

---

## 3. Stage 1 — Milestone `M1`: Core Identity, Home & Daily Workout Loop

**Goal:** Build the entire non-chat daily F3 operating loop end-to-end against real `packages/db` + `packages/api` endpoints (Onboarding, Home Announcements/Special Events, Map/Cal Discovery, HC/Q Claiming, Private Q Plan, 30-Second Backblasts, and F3 Me Profile + Emergency Safety).

### `EPIC-M1-1`: Event/Q/Site-Q Authorization & Portable Preblast/Backblast API

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: API / Database` | `Owner Seam: Code Q`
- **Blocked By:** `EPIC-M0-2` (`ADR-0012`, `ADR-0013`)
- **Monorepo Touchpoints:** [`packages/db/drizzle/schema.ts`](../../packages/db/drizzle/schema.ts), [`packages/api/src/router/event-instance.ts`](../../packages/api/src/router/event-instance.ts), [`packages/api/src/router/attendance.ts`](../../packages/api/src/router/attendance.ts), [`packages/storage`](../../packages/storage/)
- **Starter Sub-Issues:**
  - Migration: Add `preblast_posted_at`, `backblast_posted_at`, `recommended_gear` JSONB, `q_plan` text, `event_instance_media` table, `region_settings` (with IANA `timezone`), `user_region_memberships` (with `commz_status`), `user_preferences`, and `announcements` / `announcement_reads` / `announcement_reactions`.
  - Implement Q / Co-Q / Site-Q procedure guards in `packages/api` (per `ADR-0012` / closing `ADR-0006` gaps, plus blocking self-assignment of `co_q`).
  - Enforce field-level redaction so `q_plan` is returned **only** to the event's Q, Co-Q, AO Site Q, or Region Editor/Admin.
  - Implement single-transaction `preblast.submit` and `backblast.submit` procedures (bulk actual attendance, FNG auto-approval trigger, GCS photo upload URLs, dual-read/update `preblast_posted_at`/`backblast_posted_at`).
- **Exit Criteria:** Integration tests prove regular PAX who claim Q can update their Preblast, private `q_plan`, and submit a Backblast, while non-Q PAX are strictly denied (`UNAUTHORIZED`) and cannot read `q_plan`.

### `EPIC-M1-2`: Onboarding, Unauthenticated Discovery & FNG Lifecycle

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence / Auth / API` | `Owner Seam: Volunteer / Code Q`
- **Wireframes:** `FNG-01` – `FNG-06`, `PAX-01` – `PAX-04`
- **Blocked By:** `EPIC-M0-4`, `EPIC-M0-5`, `EPIC-M1-1`
- **Starter Sub-Issues:**
  - Build `FNG-01` / `PAX-01` Welcome Fork with `"Skip for now: Just show workouts near me"` unauthenticated Map/Cal access and locked `Commz` tap modal (`FNG-01`).
  - Build `FNG-02` Contact & Emergency Safety Intake (`hospitalName`, `email`, `phone`, `emergencyContact`) writing `is_fng: true` & `commz_status: "pending_approval"`.
  - Build `FNG-03` placeholder/starter Intro & Lingo step (upgraded to full video + Codex in `M3`/`M4`), `FNG-04` local region detection + HC as FNG + membership request, and `FNG-05`/`PAX-04` 5-tab tour + notification preferences.
  - Build `FNG-06` Claim F3 Name + Naming AO flow and `PAX-02`/`PAX-03` Existing PAX SSO link confirmation.
- **Exit Criteria:** Unauthenticated visitor finds workouts on Mobile & Web; new FNG registers, HCs, and auto-unlocks `APPROVED` state when tagged in a test Backblast (or approved by admin).

### `EPIC-M1-3`: Home Hub — SLT Announcements, Special Events & Region Card

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: Medium` | `App: Convergence / API` | `Owner Seam: Volunteer-Friendly UI Slice`
- **Wireframes:** `HOME-01`, `HOME-02`
- **Blocked By:** `EPIC-M0-4`, `EPIC-M1-1`
- **Starter Sub-Issues:**
  - Implement `announcement.*` oRPC endpoints (`listByRegion`, `markRead`, `toggleReaction`, `create`/`update` gated by `Permission.MessagesSend`).
  - Build `HOME-01` Region Hub (Region selector, unread counter badge, SLT Announcements feed, Upcoming Special Events list w/ HC counts, About Region & SLT leadership roster from `positions_x_orgs_x_users`).
  - Build `HOME-02` SLT Message Detail (auto-mark-read, interactive reactions) & Special Event Detail (HC toggle; Commz thread slot wired in `M2`).
  - Build SLT Announcement composer modal/screen for Region SLT.
- **Exit Criteria:** SLT publishes announcement; PAX opens Home, sees unread badge decrement on open, toggles reactions, and HCs to a Special Event.

### `EPIC-M1-4`: Merged Map & Calendar Discovery, Filters, HC & Q Claiming

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence / API` | `Owner Seam: Volunteer-Friendly UI Slice`
- **Wireframes:** `MAP-01`, `CAL-01`
- **Blocked By:** `EPIC-M0-4`, `EPIC-M0-5`, `EPIC-M1-1`
- **Starter Sub-Issues:**
  - Build persistent segmented `Map | Calendar` switcher (defaulting `map` for FNGs, `calendar` for verified PAX, persisted to user preferences).
  - Build `MAP-01` Map View (cross-platform Mapbox/Google Maps + Web map, search by AO/Zip/City, `All / Bootcamp / Running / Rucking / Tomorrow` chips, interactive pin cards, Region Admin `+ AO` quick modal/handoff to `admin` or `request` API).
  - Build `CAL-01` Calendar View (`◀ Prev` / `Next ▶` week pagination, day strip, `Filter ▾` modal with `All`, `My Events Only`, `My Subscribed AOs`, `Event Type`, `Open Q Slots Only`).
  - Wire one-tap `+ HC / ✓ HC'd` toggle (`createPlanned`/`removePlanned`) and `⚠️ OPEN Q — Tap to Take Q` (`takeQ`) with optimistic offline-aware updates.
- **Exit Criteria:** Anonymous and signed-in users switch seamlessly between Map and Calendar, filter Open Qs across future weeks, toggle HC, and claim an Open Q slot.

### `EPIC-M1-5`: Workout Preblast, Private Q Plan & 30-Second Backblast Flow

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: Core Feature Dev`
- **Wireframes:** `EVT-01`, `EVT-02`, `EVT-03`, `BB-01`
- **Blocked By:** `EPIC-M1-1`, `EPIC-M1-4`
- **Starter Sub-Issues:**
  - Build `EVT-01` Member Preblast View (recommended gear chips, Preblast notes, HC roster — strictly omitting Edit, Private Plan, and Log Backblast).
  - Build `EVT-02` Q / Leader Preblast View (visible only to Q, Co-Q, Site Q, Region Admin) + `EVT-03` Edit Preblast & Plain-Text Private `The Plan` editor with `📖 Open` High-Contrast Gloom Field View modal (`WakeLock`).
  - Build `BB-01` `<30s` Backblast Form: pre-checked HC roster, walk-up PAX search, FNG counter + FNG naming/matching, Title + Moleskin, GCS photo upload, and atomic Publish confirmation.
- **Exit Criteria:** Non-Q cannot see private `The Plan` or `Log Backblast`; Q edits Preblast & Plan, previews in Gloom Field View, and submits a complete Backblast with photo in under 30 seconds.

### `EPIC-M1-6`: Core PAX Profile (`F3 Me` Parity), Preferences & Audited Safety Lookup

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: Medium` | `App: Convergence / API` | `Owner Seam: Volunteer-Friendly UI Slice`
- **Wireframes:** `PROF-01` (header/safety), `PROF-05`, `PROF-06`
- **Blocked By:** `EPIC-M0-5`, `EPIC-M1-1`
- **Starter Sub-Issues:**
  - Build `PROF-01` Identity Card & `PROF-05` Edit Profile (`F3 Name`, `Hospital Name`, `Home Region`, `Home AO`, GCS Avatar upload, Emergency Contact/Phone/Medical notes synced via `/v1/me/profile`).
  - Build `PROF-06` App Settings (Default Map/Cal view, Notification preference matrix, Service Status link to `/status`, Sign Out).
  - Build **Audited Emergency Contact Lookup API & Modal** (accessible to AO Site Qs, assigned workout Qs, and Region Admins; writes audit trail and triggers email alert to the viewed PAX via `@acme/mail`).
- **Exit Criteria:** PAX edits F3 Me profile & emergency info cleanly; authorized Q views an attendee's emergency info in a test drill and the target PAX receives the security audit email.

---

## 4. Stage 1 — Milestone `M2`: Core Region Commz, Unified Push & Alpha Store Gate

**Goal:** Deliver the `ADR-0009` Commz + Unified Push backbone for single Home Regions and Global DMs, enforce the FNG single-Preblast exception, satisfy all Apple/Google UGC safety requirements, and ship **Stage 1 Alpha** to TestFlight External, Google Play Closed Testing, and Web Preview for F3 Tech/SLT sandbox dogfooding.

### `EPIC-M2-1`: Commz Backend Engine & Unified Push Notification Pipeline

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: API / Convergence` | `Owner Seam: Code Q or MountainDev Seam`
- **Blocked By:** `EPIC-M0-2` (`ADR-0009`), `EPIC-M1-1`
- **Starter Sub-Issues:**
  - Implement Commz service/schema per `ADR-0009`: region core/topic/AO rooms, `event_instance_id`-linked root posts, nested threads, reactions, global 1:1 & group DMs, unread cursor tracking, and `event_mumblechatter` exclusion from global unread counts.
  - Enforce server-side authorization: Region membership gate, FNG `PENDING_APPROVAL` single-HC'd-Preblast exception, and `@channel` policy (`slt_only` vs `all_pax`).
  - Implement `user_push_tokens` registration API and Unified Push Dispatcher (APNs/FCM/Expo Push + Web Push) evaluating `user_preferences` for both Commz alerts and Home/HC events.
- **Exit Criteria:** Real-time messages, reactions, threads, DMs, and push payloads deliver across multiple stateless `apps/api` / realtime worker instances with server-enforced FNG & `@channel` isolation.

### `EPIC-M2-2`: Core Region Commz UI, `#event_mumblechatter` & Admin Setup

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: Convergence` | `Owner Seam: Core Feature Dev`
- **Wireframes:** `COMMZ-01` (Single Region), `COMMZ-02`, `COMMZ-03`, `COMMZ-04`, `COMMZ-06`, plus Commz links in `HOME-02` & `EVT-01/02`
- **Blocked By:** `EPIC-M1-3`, `EPIC-M1-5`, `EPIC-M2-1`
- **Starter Sub-Issues:**
  - Build `COMMZ-01` Single Home Region directory (`#announcements`, `#special_events`, `#event_mumblechatter` unbadged, topic pills, `#ao-*` rooms) + bottom nav strict unread badge.
  - Build `COMMZ-02` `#event_mumblechatter` stream (`All Events`, `My Events`, `Preblasts`, `Backblasts` filter tabs) & `COMMZ-04` threaded conversation (`"Also send to #event_mumblechatter"` checkbox).
  - Build `COMMZ-03` Channel Stream (author role badges, emoji picker, `@mention` & `@channel` picker respecting policy, GCS image attachment).
  - Wire `[💬 Discuss in Commz]` on `HOME-02` and live embedded threads on `HOME-02` (Special Events) and `EVT-01`/`EVT-02` (including FNG HC'd-Preblast thread access).
  - Build `COMMZ-06` Region Admin Commz Setup (`#ao-*` auto-create toggle, `@channel` SLT vs All PAX toggle, custom topic channel creator, Pending FNG Approvals queue).
- **Exit Criteria:** Preblasts, Backblasts, and SLT Announcements auto-link to Commz threads; FNGs can chat only inside their HC'd workout's Preblast until approved.

### `EPIC-M2-3`: Global 1:1 & Group Direct Messages with Region Suffixes

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: Core Feature Dev`
- **Wireframes:** `COMMZ-01` (DM section), `COMMZ-05`
- **Blocked By:** `EPIC-M2-1`
- **Starter Sub-Issues:**
  - Build `COMMZ-05` Global DM & Group DM inbox and composer with `F3 Name (HomeRegion)` participant labels.
  - Build `+ New DM` cross-region PAX directory search (respecting user block lists and verified-PAX status).
- **Exit Criteria:** Verified PAX across regions start 1:1 and multi-PAX group DMs with region suffixes and receive push notifications per `user_preferences`.

### `EPIC-M2-4`: App Store UGC Safety & Moderation Compliance

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence / API` | `Owner Seam: Code Q + PO`
- **Blocked By:** `EPIC-M2-1`
- **Starter Sub-Issues:**
  - Implement in-app **Report Content / Message** flow (`content_reports` DB table + API + UI action sheet).
  - Implement **Block User** (`user_blocks` table + API; immediately hides blocked user's messages across channels and refuses DMs).
  - Implement mandatory **Community Guidelines / Terms of Use acceptance gate** on first Commz entry (`users.tos_accepted_at`) and public moderation policy URL for App Store Review.
  - Add Region Admin / Nation Admin moderation queue to review/delete flagged messages (`is_active = false` soft delete).
- **Exit Criteria:** Every UGC compliance item required by Apple App Review Guideline 1.2 and Google Play UGC policy is live and demonstrable in an App Review test video.

### `EPIC-M2-5`: Sandbox Region Alpha Dogfooding & Store Approval

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: PO + QA Volunteer + Code Q`
- **Blocked By:** `EPIC-M1-2` – `EPIC-M1-6`, `EPIC-M2-2`, `EPIC-M2-3`, `EPIC-M2-4`
- **Starter Sub-Issues:**
  - Provision dedicated F3 Sandbox Region with realistic AOs, series, SLT roles, and synthetic PAX.
  - Submit and obtain Apple App Store (TestFlight External Review) and Google Play (Closed Testing) approvals, including UGC demo credentials for reviewers.
  - Run 2-week internal dogfooding sprint across F3 Tech, Code Q, QA Volunteer, and Pilot SLT leads; triage defects before Regional Beta.
- **Exit Criteria:** Stage 1 Alpha builds live on External TestFlight, Google Play Closed Testing, and Web Preview; zero P0/P1 blockers on auth, workouts, Commz, or push.

---

## 5. Stage 2 — Milestone `M3`: Regional Beta & One-Way Slack Cutover

**Goal:** Decouple critical region operational automations from [`apps/slackbot`](../../apps/slackbot/), equip 1–3 real volunteer Pilot Regions with one-way cutover and PAX email-claim tooling, deliver starter Resources & basic personal PAX Vault snapshot/logs, and validate daily 05:30 AM operations without Slack.

### `EPIC-M3-1`: Decouple Region Settings, Timezones, Core Reminders & Badge Auto-Awards from Slackbot

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: API / Slackbot` | `Owner Seam: Code Q`
- **Blocked By:** `EPIC-M1-1`, `EPIC-M2-1`
- **Monorepo Touchpoints:** [`apps/slackbot/scripts/hourly_runner.py`](../../apps/slackbot/scripts/hourly_runner.py), `preblast_reminders.py`, `backblast_reminders.py`, `auto_preblast_send.py`, `q_lineups.py`, `award_achievements.py`, [`packages/db`](../../packages/db/)
- **Starter Sub-Issues:**
  - Build platform-neutral scheduled Cloud Run Job / Worker for **48h Q Reminders** (`PAX-04` / `PROF-06` promise), **Missing Preblast/Backblast Nudges**, **Auto-Preblasts**, and **Weekly Open-Q Lineup Digests**, respecting each region's explicit IANA `timezone`.
  - Extract [`award_achievements.py`](../../apps/slackbot/scripts/award_achievements.py) out of the Slackbot runtime so badge awards run platform-neutrally and notify winners via Convergence Push / Commz.
  - Expose Region Workout & Reminder Settings management UI for Region Admins (migrated off `/f3-nation-settings`).
- **Exit Criteria:** A region running `comm_mode = "convergence_native"` receives all Q reminders, Preblast/Backblast nudges, Q lineups, and badge awards without any Slackbot execution.

### `EPIC-M3-2`: One-Way Region Cutover Tooling, PAX Email-Claim & Slackbot Freeze Guard

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: API / Slackbot / Convergence` | `Owner Seam: Code Q + PO`
- **Blocked By:** `EPIC-M2-5`, `EPIC-M3-1`
- **Starter Sub-Issues:**
  - Build Operator CLI / Admin API to execute **one-way cutover** for a pilot region: import `slack_spaces.settings` + IANA timezone → create `#ao-*` & core channels → verify `slack_users` email parity → flip `comm_mode = "convergence_native"`.
  - Build **PAX Email-Claim / Account-Merge Flow** (Region Admin + secondary-email OTP verification) for migrating PAX whose Slack email was an old/work address so historical `users.id` stats remain intact.
  - Add `comm_mode === "convergence_native"` guard to [`apps/slackbot`](../../apps/slackbot/) handlers and crons so cutover regions cannot accept new Slack HCs/Qs/Backblasts, plus a one-time Slack channel redirect notice helper.
- **Exit Criteria:** Dry-run cutover on staging copy of a real pilot region completes cleanly; pilot PAX with mismatched emails successfully claim their historical profiles.

### `EPIC-M3-3`: Starter Resources — Intro Video/Lingo, Q-Tips & App Help/Bug Reporter

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: Low` | `App: Convergence` | `Owner Seam: Volunteer-Friendly Slice (GFI Candidates)`
- **Wireframes:** `FNG-03` (video/lingo), `RES-01` (starter hub), `RES-03` (`Q Tips` & `Instructions` tabs), `RES-06`
- **Blocked By:** `EPIC-M0-4`, `EPIC-M1-2`
- **Starter Sub-Issues:**
  - `[GFI]` Implement `FNG-03` captioned 90-second F3 Intro Video player + Starter Lingo & Packing Checklist cards.
  - `[GFI]` Build `RES-03` static `💡 Q Tips` (First-Time Q Checklist) and `📐 Instructions` (45-Minute Beatdown Anatomy) tabs.
  - `[GFI]` Build `RES-06` App Help screen (Interactive Walkthrough cards, FAQ accordion, `Replay App Tour` trigger, and `Report a Bug` form attaching app version/platform/build metadata).
- **Exit Criteria:** FNGs view captioned intro video & starter lingo; Qs access Q Tips/Anatomy offline; beta testers submit structured bug reports with build diagnostics.

### `EPIC-M3-4`: Personal PAX Vault Snapshot & Recent Backblast History

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: Medium` | `App: API / Convergence` | `Owner Seam: Volunteer-Friendly Slice`
- **Wireframes:** `PROF-01` (PAX Vault card), `PROF-02` (Backblast log + modal)
- **Blocked By:** `EPIC-M1-1`, `EPIC-M1-6`
- **Starter Sub-Issues:**
  - Implement `paxStats.personalSummary` (`MTD`, `YTD`, `ALL-TIME`: posts, Qs, Q ratio, weekly streak, top AO, unique AOs) and `paxStats.recentBackblasts` in [`packages/api`](../../packages/api/).
  - Build `PROF-01` PAX Vault Summary Card with `MTD / YTD / ALL-TIME` switcher.
  - Build `PROF-02` Recent Workout Activity list and Backblast Detail Modal (`Moleskin / Recap`, attendance count).
- **Exit Criteria:** Pilot PAX stats match [`apps/analytics`](../../apps/analytics/) Parquet counts for `MTD`, `YTD`, and `All-Time`; tapping any workout shows its full Backblast modal.

### `EPIC-M3-5`: Regional Beta Rollout & Soak (1–3 Pilot Regions)

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: PO + QA Volunteer + Code Q`
- **Blocked By:** `EPIC-M3-1`, `EPIC-M3-2`, `EPIC-M3-3`, `EPIC-M3-4`
- **Starter Sub-Issues:**
  - Execute staggered one-way Slack cutover for Pilot Regions 1, 2, and 3 (onboarding SLTs + FNG welcomers).
  - Run 2–4 week live soak monitoring Cloud Run error rates, push delivery latency, `<30s` Backblast completion rate, and 05:30 AM offline behavior.
  - Triage and ship Beta fixes before unlocking Countrywide GA.
- **Exit Criteria:** 1–3 pilot regions operate daily workouts, FNG welcomes, SLT announcements, and Commz exclusively in Convergence for >=2 consecutive weeks with zero P0/P1 incidents.

---

## 6. Stage 3 — Milestone `M4`: Initial Countrywide Launch (V1 GA)

**Goal:** Deliver the complete, compelling V1 GA feature set across iOS App Store, Google Play Store, and Web GA — including self-service Region Cutover, Cross-Region Downrange & Org-Hierarchy Commz (replacing SyncBot), Offline Codex + QSource/LDP Reader, Structured Q Builder + Live Gloom Runner, and Full PAX Vault Charts/Badges/Leaderboards.

### `EPIC-M4-1`: Self-Service Region Cutover Wizard & Playbook

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence / API / Admin` | `Owner Seam: Code Q + Core Dev`
- **Blocked By:** `EPIC-M3-5`
- **Starter Sub-Issues:**
  - Build step-by-step **Region Cutover Wizard** for Region Admins (Pre-flight readiness check: timezone, AO channel map, unmatched Slack emails → Dry-run summary → Post Slack farewell banner → Confirm irreversible one-way cutover).
  - Add clear status indicator in `apps/admin` / `apps/convergence` showing whether a region is `Slack`, `Cutover Ready`, or `Convergence Native`.
- **Exit Criteria:** Any Region Admin can migrate their region off Slack independently without engineering intervention.

### `EPIC-M4-2`: Multi-Region Downrange Subscriptions & Higher-Level Org Channels

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: Convergence / API` | `Owner Seam: Core Feature Dev`
- **Wireframes:** `COMMZ-01` (Region switcher, `+ Region`, `+ Levels / Browse`), `COMMZ-03` (`#area-*` stream & suffixes), `PROF-05` (`+ Add Region`)
- **Blocked By:** `EPIC-M2-2`, `EPIC-M3-5`
- **Starter Sub-Issues:**
  - Implement Multi-Region Subscriptions API + `COMMZ-01` Region Switcher pills and `+ Region` nearby discovery modal (also wired in `PROF-05`).
  - Auto-provision and expose **Org Hierarchy Channels** (`Area` enabled by default; `Territory`, `Sector`, `Nation` discoverable via `+ Levels / Browse`) using [`packages/api/src/org-tree.ts`](../../packages/api/src/org-tree.ts) ancestor walks.
  - Enforce automatic `Name (HomeRegion)` display suffixes and hard-disable `@channel` broadcasts across all `AREA / TERRITORY / SECTOR / NATION` channels (`COMMZ-03`).
- **Exit Criteria:** Traveling PAX subscribe to downrange regions; Area/Territory/Sector/Nation channels replace SyncBot cross-workspace rooms with strict no-`@channel` protection.

### `EPIC-M4-3`: Searchable Offline Codex (Exicon/Lexicon) & Offline QSource / LDP Reader

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: Convergence / API` | `Owner Seam: Volunteer-Friendly Slice`
- **Wireframes:** `RES-01`, `RES-02` (`QSource` mode), `RES-05`
- **Blocked By:** `EPIC-M0-2` (`ADR-0010`), `EPIC-M3-3`
- **Starter Sub-Issues:**
  - Implement Codex backend integration/tables per `ADR-0010` + offline-cached JSON/SQLite index for **The Exicon** (`1,240+` exercises, category chips: `Coupon`, `Partner`, `Core`, `Upper`, `Cardio`, media badges) and **The Lexicon** (`380+` lingo terms).
  - Build `RES-01` full Resources Hub (Q Tools, Codex, E-Books `Offline Ready`, Individual LDP [`Whetstone`, `Shield Lock`, `8-Block`] & Regional LDP [`New Region/AO`, `Region Accelerate`] playbooks).
  - Build `RES-02` `QSource` E-Book Reader (`Foundations F1–F5`, `Q1–Q4`, Socratic questions & spurs, Dark Reader mode, bookmark sync, and `Share Topic to Commz (#3rd-f) →`).
- **Exit Criteria:** Exicon, Lexicon, QSource, and LDP guides search and render reliably in Airplane Mode; QSource topics share directly to `#3rd-f`.

### `EPIC-M4-4`: Structured Q Builder (Beatdown Generator) & Live Gloom Mode Workout Runner

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: Convergence` | `Owner Seam: High-Value Volunteer Slice`
- **Wireframes:** `EVT-03` (`⚡ Prepare` hook), `RES-03` (`⚡ Q Builder` tab), `RES-04`
- **Blocked By:** `EPIC-M1-5`, `EPIC-M4-3`
- **Starter Sub-Issues:**
  - Build structured `RES-03` `Q Builder`: Workout Style (`Bootcamp`, `Running`, `Ruck/Coupon`), Thang Format (`Dora 1-2-3`, etc.), `🎲 Auto-Generate` template assembler, `+ Exicon` picker from `RES-05`, offline SQLite plan storage, and bidirectional `⚡ Prepare` / `💾 Save to Preblast` sync with `EVT-02/03`.
  - Build `RES-04` **Live Gloom Mode Workout Runner**: screen `KeepAwake` / `WakeLock`, Workout Elapsed timer, interactive Tabata/Round timer, 4-phase stepper (`Warm`, `Thang`, `Mary`, `COT` checklist), and tap-to-check exercise rows.
  - Wire `🏁 Finish Workout & Log Backblast →` to pre-populate `BB-01` Backblast Moleskin cleanly from completed exercises.
- **Exit Criteria:** Q selects `⚡ Prepare` from an upcoming Preblast, builds a beatdown using Exicon exercises offline, runs it at 05:30 AM with screen awake and timers running, and finishes straight into a pre-filled Backblast.

### `EPIC-M4-5`: Full PAX Vault Trend Charts, Activity Badges UI & Region Leaderboards

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: Medium` | `App: Convergence / API` | `Owner Seam: Volunteer-Friendly Slice`
- **Wireframes:** `PROF-02` (charts & AO breakdown), `PROF-03`, `PROF-04`
- **Blocked By:** `EPIC-M0-2` (`ADR-0010`), `EPIC-M3-4`
- **Starter Sub-Issues:**
  - Implement `packages/api` queries/views (per `ADR-0010`) for posting cadence time buckets (`MTD`/`YTD`/`ALL`), AO % breakdown, earned & in-progress badge progress (`achievements_x_users` + thresholds), and Region/AO leaderboards (`Most Posts`, `Most Qs`, `Top AOs`, `Active PAX`, `Unique Q Load %`).
  - Build `PROF-02` Posting Cadence stacked Posts/Qs bar chart & AO breakdown strip.
  - Build `PROF-03` Activity Badges & Milestones UI (`All / Earned / Progress` tabs with progress bars).
  - Build `PROF-04` Region Leaderboards screen with Region Switcher and metric tabs (`Posts`, `Qs`, `Top AOs`).
- **Exit Criteria:** PAX inspect multi-year charts, badge progress bars, and live region/AO leaderboards on mobile and web with verified accuracy against `apps/analytics`.

### `EPIC-M4-6`: Nationwide Scale, Offline Sync Hardening & Public V1 GA Release

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Monorepo / Convergence / API` | `Owner Seam: Code Q + PO + QA`
- **Blocked By:** `EPIC-M4-1` – `EPIC-M4-5`
- **Starter Sub-Issues:**
  - Load-test multi-instance Cloud Run `apps/api` and Commz realtime fan-out at nationwide concurrent 05:30–06:30 AM peak load; add DB indexes / query caps per [`docs/AI_GUARDRAILS.md`](../../docs/AI_GUARDRAILS.md).
  - Audit offline write queue conflict recovery (queued HCs, Backblasts, and Q-plan edits reconnecting cleanly).
  - Finalize App Store / Google Play public store listings, screenshots, privacy nutrition labels, and Production GA release.
- **Exit Criteria:** Public App Store, Google Play Store, and Convergence Web GA live nationwide; load & offline recovery checks green.

---

## 7. Stage 4 — Milestone `M5`: Fast Follow

**Goal:** Deliver high-value post-GA enhancements that reduce migration friction for long-tenured Slack regions and complete remaining wireframe/automation polish.

### `EPIC-M5-1`: Optional Slack Workspace Export (`.zip`) Chat-History Importer

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: High` | `App: Convergence / API / Database` | `Owner Seam: Code Q / Core Dev`
- **Blocked By:** `EPIC-M4-1`
- **Starter Sub-Issues:**
  - Build background ingestion job accepting a Slack workspace export `.zip`, mapping channels (`#ao-*`, `#mumblechatter`, `#announcements`), matching senders to `users.id` via email/`slack_users`, and preserving thread links & timestamps with `slack_ts` idempotency.
  - Surface Region Admin upload & import progress/report UI.
- **Exit Criteria:** Cutover regions wanting historical Slack channel messages in Convergence can import a `.zip` export cleanly without duplicate messages or cross-region leaks.

### `EPIC-M5-2`: `Freed to Lead` E-Book, `43Feet` Podcast Audio & Print Weinke

- **Metadata:** `Type: Epic` | `Priority: Low` | `Effort: Medium` | `App: Convergence` | `Owner Seam: Volunteer-Friendly Slice`
- **Wireframes:** `EVT-03` (`🖨️ Print`), `RES-02` (`Freed to Lead` + Audio player)
- **Blocked By:** `EPIC-M4-3`, `EPIC-M4-4`
- **Starter Sub-Issues:**
  - Add `Freed to Lead` E-Book chapter pagination & bookmarks to `RES-02`.
  - Add embedded `43Feet` Podcast audio player (`RES-02`) with background playback and offline episode caching.
  - Implement `🖨️ Print / Export Weinke` (`EVT-03`) generating a clean `3x5` index card / clipboard-ready PDF/print sheet from Q Builder or plain `q_plan`.
- **Exit Criteria:** PAX read `Freed to Lead`, listen to linked `43Feet` episodes in QSource, and print/export a `3x5` Weinke card on Web or Mobile share sheet.

### `EPIC-M5-3`: Culture & Leadership Automations + Strava Sync

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: Medium` | `App: API / Convergence / Slackbot` | `Owner Seam: Code Q / Volunteer`
- **Blocked By:** `EPIC-M3-1`, `EPIC-M4-5`
- **Monorepo Touchpoints:** [`apps/slackbot/scripts/f3versary_announcements.py`](../../apps/slackbot/scripts/f3versary_announcements.py), `monthly_reporting.py`, `kotter_reports.py`, `features/downrange.py`, `features/strava.py`, `user_strava_credentials`
- **Starter Sub-Issues:**
  - Port **F3versary Announcements** to Convergence `#announcements` / `#mumblechatter` + Push notifications.
  - Port **Kotter MIA PAX Reports** (inactive member outreach nudges to Site Qs/SLT) and **Monthly Region Summary** cards natively.
  - Port **Downrange Cross-Post Notifications** and **Strava OAuth / Backblast Activity Attach** (`user_strava_credentials`) into `PROF-05` & `BB-01`.
- **Exit Criteria:** Remaining Slackbot culture/reporting scripts operate natively for Convergence regions; PAX can connect Strava and attach workout metrics to Backblasts.

---

## 8. Stage 5 — Milestone `M6`: Ideal Future State

**Goal:** Complete full F3 tech ecosystem consolidation by absorbing `apps/admin` and retiring legacy standalone web apps and bots, while expanding into CSAUP/Challenge hubs, Desktop packaging, Wearables, and community video/Q-School content.

> **Scope Guardrail:** AI-assisted beatdown generators or AI-drafted Backblasts are **explicitly excluded** from `M6` to preserve peer-led F3 leadership culture.

### `EPIC-M6-1`: Ecosystem Consolidation — Absorb `apps/admin` & Retire Standalone Apps

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: High` | `App: Convergence / Monorepo` | `Owner Seam: Code Q + Core Devs`
- **Blocked By:** `EPIC-M4-6`, `EPIC-M5-3`
- **Starter Sub-Issues:**
  - Build responsive Web power-tables in Convergence Web for full Org Tree, Location, Series, Event Type/Tag, Position, Role/RBAC, API Key, OAuth Client, and Map Update Request review workflows (`apps/admin` parity).
  - Execute graceful HTTP redirects & sunsetting plans for `apps/map`, `apps/me`, `PAX Vault`, `The Codex`, `Digital Weinke`, `SyncBot`, and `apps/slackbot` (once remaining regions finish one-way migration).
- **Exit Criteria:** Region & Nation Admins manage 100% of administrative workflows inside Convergence Web; legacy standalone apps can be decommissioned cleanly.

### `EPIC-M6-2`: Custom Challenges & CSAUP Event Hubs

- **Metadata:** `Type: Epic` | `Priority: Low` | `Effort: High` | `App: Convergence / API` | `Owner Seam: Feature Volunteers`
- **Starter Sub-Issues:**
  - Build configurable **Challenge Engine** (IronPAX / custom regional challenges) with rule templates, self-logged scores, and dedicated challenge scoreboards.
  - Build **CSAUP Event Hubs** supporting team signups, multi-stage schedules, participant checklists, and optional waiver acknowledgement.
- **Exit Criteria:** Regions launch IronPAX or local CSAUPs natively inside Convergence without external spreadsheets or forms.

### `EPIC-M6-3`: Desktop App Packaging (Tauri / Electron)

- **Metadata:** `Type: Epic` | `Priority: Low` | `Effort: Medium` | `App: Convergence` | `Owner Seam: Volunteer`
- **Starter Sub-Issues:**
  - Evaluate and package Convergence Web inside a lightweight desktop shell (Tauri or Electron) for macOS, Windows, and Linux with native OS notification badges, deep-links, and keyboard-first Commz navigation.
- **Exit Criteria:** Signed desktop installers publish automatically for macOS and Windows with working F3 SSO deep-linking and native OS Commz notifications.

### `EPIC-M6-4`: Wearable Companion Integrations (Apple Watch / Garmin)

- **Metadata:** `Type: Epic` | `Priority: Low` | `Effort: High` | `App: Convergence` | `Owner Seam: Specialized Volunteer`
- **Starter Sub-Issues:**
  - Build companion timer & next-exercise cue sync between `RES-04` Live Workout Runner and Apple Watch / Garmin watch faces so Qs can run beatdowns hands-free without pulling out their phone in rain or cold.
- **Exit Criteria:** A Q starting a Live Runner beatdown controls phase progression and timers from an Apple Watch or Garmin wearable.

### `EPIC-M6-5`: Community Exicon Videos, Custom Region Resource Pages & Q-School

- **Metadata:** `Type: Epic` | `Priority: Low` | `Effort: Medium` | `App: Convergence / API` | `Owner Seam: Feature Volunteers`
- **Starter Sub-Issues:**
  - Add moderated **Community-Submitted Exicon Demo Videos** (building on `codex_user_submissions` + GCS/stream transcoding + moderator review).
  - Add **Custom Region Resource Pages** for local welcome guides, AO parking maps, and regional traditions.
  - Add **Interactive Q-School Modules** with progress tracking for new Qs and Site Qs.
- **Exit Criteria:** Regions publish custom local resource pages; approved PAX video demos appear inside `RES-05` Exicon cards; new Qs complete interactive Q-School tracks.
