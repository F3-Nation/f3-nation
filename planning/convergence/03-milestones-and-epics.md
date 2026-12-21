# Convergence — Milestones (`M0`–`M5`) & Epics Catalog

> **Purpose:** Execution-ready hierarchy of **6 Milestones (`M0`–`M5`)** and **36 Epics** (`24` in V1 `M0`–`M4` + `12` in Post-GA `M5` Ideal Future State) mapped to the **4 development stages**, structured for 1:1 translation into GitHub Milestones, Parent `Epic` Issues, and Bite-Sized Sub-Issues.
>
> **Wireframe Prototypes (`wireframes/`):** [Onboarding](wireframes/f3_onboarding_wireframe_workbench.html) · [Home & Map/Cal](wireframes/f3_core_app_wireframe_home_map_cal_loop.html) · [Commz](wireframes/f3_commz_multi_region_chat_wireframe.html) · [Resources (`M5` except `RES-06`)](wireframes/f3_resources_e_books_q_tools_codex_wireframe.html) · [Profile & PAX Vault](wireframes/f3_profile_pax_vault_stats_settings_wireframe.html) _(unmodified 5-tab reference mockups; V1 ships 4 tabs and defers Q Planner, 5th tab, & charts/leaderboards to `M5`)_.

---

## 1. Milestone & Critical-Path Dependency Graph

```mermaid
flowchart TD
    M0["M0: Foundation, Spikes, Parity Charter, 4 ADRs & Staging Skeleton (Stage 1)"] --> M1["M1: Core Identity, Home & Daily Workout Loop (Stage 1)"]
    M0 --> M2["M2: Core Commz, Unified Push & Alpha Store Gate (Stage 1)"]
    M1 --> M2
    M2 --> ALPHA["Alpha Gate: Sandbox Region TestFlight / Play Closed / Staging & Web Preview"]
    ALPHA --> M3["M3: Regional Beta: Slack Cutover, Band Onboarding & Personal Snapshot (Stage 2)"]
    M3 --> M4["M4: Countrywide Launch / V1 GA: Cutover Wizard, Downrange & Org Channels (Stage 3)"]
    M4 --> M5["M5: Ideal Future State (Stage 4 Post-GA Backlog: 5th Resources Tab, Q Planner, Full PAX Vault, Offline)"]

    subgraph PRE_GATES ["Pre-Convergence Monorepo Gates (Label: convergence-pre-dependency)"]
        P1["Pre-Gate: apps/auth Cleanup & Better Auth Consolidation"]
        P2["Pre-Gate: packages/api Permission RBAC Rollout"]
        P3["Pre-Gate: apps/slackbot Shared-Table Migration to API"]
    end

    subgraph M0_CRIT ["M0 Critical-Path Foundation"]
        A1["EPIC-M0-1: Store Orgs, EAS & Full-Stack Staging"]
        A2["EPIC-M0-2: Commz Parity Charter & Phase 0 ADRs (0008-0011)"]
        A3["EPIC-M0-3: apps/convergence Expo Scaffold & Staging Wiring"]
        A4["EPIC-M0-4: Gloom Mode Design System & 4-Tab Shell (UX/UI Lead)"]
        A5["EPIC-M0-5: F3 SSO PKCE Walking Skeleton"]
        A2 --> A3
        A1 --> A5
        A3 --> A5
        P1 --> A5
        A4 --> M1
    end

    P2 --> M1
    P3 --> M1
    P3 --> M3
```

### Pre-Convergence Monorepo Gates (`convergence-pre-dependency`)

Existing repo prerequisites run in parallel with `M0` store/UX/ADR kickoff and are tracked via the `convergence-pre-dependency` label rather than blocking inside a separate Pre-M0 milestone:

| Gate                       | Monorepo Workstream                                                                                                                                                                               | Convergence Epics Gated                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Auth Cleanup**           | `apps/auth` architecture cleanup & Better Auth (`auth3`) consolidation                                                                                                                            | `EPIC-M0-5` (SSO Walking Skeleton)                                                                  |
| **Permission RBAC**        | Permission-based authorization rollout in `packages/api` ([ADR 0002](../../docs/adr/0002-permission-based-authorization.md) & [ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md)) | `EPIC-M1-1` (Event/Q/Site-Q RBAC), `EPIC-M2-1` (Commz RBAC)                                         |
| **Slackbot API Migration** | Move direct SQLAlchemy writes in [`apps/slackbot`](../../apps/slackbot/) (`apps/slackbot/tests/shared_table_writes_baseline.json`) onto `apps/api`                                                | `EPIC-M1-1` (shared blast writes), `EPIC-M3-1` & `EPIC-M3-2` (Slackbot decoupling & cutover freeze) |

---

## 2. Stage 1 — Milestone `M0`: Foundation, Spikes, ADRs & Walking Skeleton

**Goal:** Align on Commz scope vs. Slack/Band with the Regional Leader Advisory Group, settle the 4 Phase 0 architectural decisions (`ADR-0008`–`ADR-0011`), stand up full-stack **Staging** across all Convergence services, establish the 4-tab "Gloom Mode" design system and AI constitution, and ship an authenticated "Walking Skeleton" to Staging / TestFlight / Google Play Internal / Web Preview.

### `EPIC-M0-1`: Apple, Google Play, Cloud Run & Full-Stack Staging Foundations

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: PO / Ops + Platform Engineering (Seeking Lead)`
- **Blocked By:** None (start Week 1)
- **Monorepo Touchpoints:** `infra/`, `.github/workflows/`, `release-please-config.json`, [`docs/GCP_APP_SETUP.md`](../../docs/GCP_APP_SETUP.md)
- **Starter Sub-Issues:**
  - Verify F3 Nation DUNS number and submit Apple Developer Program Organization + nonprofit fee waiver request; set up Google Play Organization Developer account.
  - Provision Expo EAS organization, shared iOS/Android signing credentials (2+ F3 maintainers), and distinct **EAS `staging` vs. `production` app variants** (unique bundle IDs + `"Staging"` label so testers install Staging & Prod side-by-side).
  - Provision `convergence-staging` (`staging.convergence.f3nation.com`) and `convergence-production` web targets plus **isolated Staging backends** (`staging.api`, `staging.auth`, sanitized Staging Postgres, staging GCS bucket, and isolated Staging Commz/Push credentials).
- **Exit Criteria:** Automated CI deploys Convergence Staging builds cleanly across iOS, Android, and Web against isolated Staging services; 2+ F3 stewards hold documented store/EAS admin access.

### `EPIC-M0-2`: Commz Parity Charter, Architecture Spikes & Phase 0 ADRs (`ADR-0008`–`ADR-0011`)

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: Monorepo` | `Owner Seam: Code Q + PO + Advisory Group + Backend Lead`
- **Blocked By:** None
- **Monorepo Touchpoints:** `docs/adr/`, [`packages/db/drizzle/schema.ts`](../../packages/db/drizzle/schema.ts), [`apps/api`](../../apps/api/)
- **Starter Sub-Issues:**
  - **Commz Scope & Slack/Band Parity Charter (with Regional Leader Advisory Group):** Classify candidate features into **V1 In-Scope**, **Optional `M5`**, or **Out of Scope** relative to Slack and Band — specifically full-text search, rich-text formatting, polls/RSVPs/shared albums, pinned posts/attachments, third-party integrations/webhooks, and bot/MCP support.
  - `ADR-0008`: Validate `apps/convergence` Expo Universal (iOS/Android/Web) + `pnpm` Metro symlinks + universal styling library via 2-day prototype spike (supporting a 4-tab V1 nav shell extensible to 5 tabs in `M5`).
  - `ADR-0009`: Evaluate and decide **Commz & Unified Notification Backend** (F3-native Postgres/oRPC + stateless realtime broker vs. self-hosted Matrix/Mattermost vs. managed Chat SDK) against the Commz Parity Charter, 6-tier org RBAC, `#event_mumblechatter` joins, FNG single-Preblast exception, Cloud Run statelessness, isolated Staging support, and nonprofit cost.
  - `ADR-0010`: Specify **Event/Q/Site-Q & FNG Commz Verification RBAC Model** (closing [ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md) API gaps, blocking `co_q` self-assignment, and defining audited emergency lookup + FNG verification boundaries).
  - `ADR-0011`: Define **Region Cutover & Non-Slack Onboarding State Machine** (`preblast_posted_at`/`backblast_posted_at` dual-read, `region_settings` + explicit IANA `timezone`, Slack one-way cutover, and Band/non-Slack region provisioning without `slack_spaces` assumptions).
- **Exit Criteria:** Commz Parity Charter signed off by PO & Advisory Group; all 4 Phase 0 ADRs (`0008`–`0011`) reviewed and merged into `docs/adr/`.

### `EPIC-M0-3`: `apps/convergence` Monorepo Scaffold, Standard Query Cache & AI Constitution

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: Platform Engineering (Seeking/Assigning Lead)`
- **Blocked By:** `EPIC-M0-1`, `EPIC-M0-2` (`ADR-0008`)
- **Monorepo Touchpoints:** `apps/convergence/`, `commitlint.config.mjs`, `packages/shared/src/common/enums.ts`, `apps/api/src/handler.ts`, `turbo.json`, `.greptile/files.json`
- **Starter Sub-Issues:**
  - Scaffold `apps/convergence` with Expo Router (iOS, Android, Web), environment profiles (`local`, `staging`, `production`), strict TypeScript, ESLint, Prettier, Vitest, and Turborepo tasks (`pnpm ci:local` green).
  - Register `Client.F3_CONVERGENCE` in `packages/shared`, update `isOrpcClient` in `apps/api/src/handler.ts`, and add `"convergence"` to `commitlint.config.mjs`.
  - Wire typed `@orpc/client` + `@orpc/tanstack-query` with standard online-first network caching (leaving local persistence/offline sync deferred to `EPIC-M5-12`).
  - Author `apps/convergence/AGENTS.md` (AI Constitution) and register it in `.greptile/files.json`.
- **Exit Criteria:** Blank `apps/convergence` compiles cleanly for iOS, Android, and Web inside `pnpm ci:local` and calls `/v1/ping` on both local and Staging `apps/api`.

### `EPIC-M0-4`: "Gloom Mode" Visual Design System & Universal 4-Tab Shell

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: UX / UI Lead`
- **Blocked By:** `EPIC-M0-2` (`ADR-0008`)
- **Monorepo Touchpoints:** `apps/convergence/src/ui/` (or `packages/ui-native`), `apps/convergence/DESIGN_TOKENS.md`
- **Starter Sub-Issues:**
  - Define color, contrast, spacing, and typography tokens including high-contrast **5:30 AM Gloom Mode** (dark) and daylight (light) themes tested outdoors before dawn.
  - Build core primitives (Button, Card, Badge, Modal/Sheet, Form Field, Segmented Toggle, Chip, Toast) + persistent **4-tab V1 navigation shell (`Home`, `Map/Cal`, `Commz`, `Profile`)** with responsive Web layout rails and clean extensibility for a 5th `Resources` tab in `M5`.
  - Create 3–4 reference screens (e.g., Calendar Card, Preblast Sheet, Commz Row) with UX/UI Lead & Regional Advisory Group review so Volunteer Dev PRs stay visually uniform.
- **Exit Criteria:** Token catalog, primitive gallery, and 4-tab shell viewable on iOS, Android, and Web; signed off by UX/UI Lead, PO, and 5:30 AM QA volunteers.

### `EPIC-M0-5`: Native & Web F3 SSO Integration ("Walking Skeleton")

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence / Auth` | `Owner Seam: Platform Engineering (Seeking/Assigning Lead)`
- **Blocked By:** `EPIC-M0-1`, `EPIC-M0-2` (`ADR-0008`), `EPIC-M0-3`, **Pre-Gate (`apps/auth` cleanup)**
- **Monorepo Touchpoints:** [`apps/auth`](../../apps/auth/), [`packages/sso/src/index.ts`](../../packages/sso/src/index.ts), `apps/api` env (`AUTH_TRUSTED_CLIENT_IDS`), `apps/convergence`
- **Starter Sub-Issues:**
  - Make `clientSecret` optional in `@f3nation/sso` `AuthClientConfig` (or add public-client helper) and register `f3-convergence-mobile` & `f3-convergence-web` OAuth clients in **both Staging (`staging.auth`) and Production (`auth`)** + `AUTH_TRUSTED_CLIENT_IDS`.
  - Implement OAuth 2.0 S256 PKCE login/logout flow in `apps/convergence` using native auth session (`expo-auth-session` / universal link) and Web redirect callback.
  - Implement serialized `offline_access` token refresh mutex + secure token persistence (preventing RFC 9700 refresh-token reuse revocation).
  - Deploy **Walking Skeleton** to Staging (`convergence-staging` Web + EAS Staging TestFlight/Play Internal) showing signed-in `/v1/me/profile` identity.
- **Exit Criteria:** Testers install the Staging Walking Skeleton on iOS, Android, and Web, sign in with Staging F3 Email MFA, persist session across app restarts, and view their `f3Name`.

---

## 3. Stage 1 — Milestone `M1`: Core Identity, Home & Daily Workout Loop

**Goal:** Build the entire non-chat daily F3 operating loop end-to-end against real `packages/db` + `packages/api` endpoints (Onboarding, Home Announcements/Special Events, Map/Cal Discovery, HC/Q Claiming, public Preblasts, 30-Second Backblasts, and F3 Me Profile + Emergency Safety).

### `EPIC-M1-1`: Event/Q/Site-Q Authorization & Portable Preblast/Backblast API

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: API / Database` | `Owner Seam: Code Q`
- **Blocked By:** `EPIC-M0-2` (`ADR-0010`, `ADR-0011`), **Pre-Gates (`packages/api` permission RBAC rollout & `apps/slackbot` shared-table API migration)**
- **Monorepo Touchpoints:** [`packages/db/drizzle/schema.ts`](../../packages/db/drizzle/schema.ts), [`packages/api/src/router/event-instance.ts`](../../packages/api/src/router/event-instance.ts), [`packages/api/src/router/attendance.ts`](../../packages/api/src/router/attendance.ts), [`packages/storage`](../../packages/storage/)
- **Starter Sub-Issues:**
  - Migration: Add `preblast_posted_at`, `backblast_posted_at`, `recommended_gear` JSONB, `event_instance_media` table, `region_settings` (with IANA `timezone`), `user_region_memberships` (with `commz_status`), `user_preferences`, and `announcements` / `announcement_reads` / `announcement_reactions`. _(Private `q_plan` column deferred to `M5` `EPIC-M5-3`.)_
  - Implement Q / Co-Q / Site-Q procedure guards in `packages/api` (per `ADR-0010` / closing [ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md) gaps, plus blocking self-assignment of `co_q`).
  - Implement single-transaction `preblast.submit` and `backblast.submit` procedures (bulk actual attendance, FNG auto-approval trigger, GCS photo upload URLs, dual-read/update `preblast_posted_at`/`backblast_posted_at`).
- **Exit Criteria:** Integration tests prove regular PAX who claim Q can publish/update their public Preblast and submit a Backblast, while non-Q PAX are strictly denied (`UNAUTHORIZED`).

### `EPIC-M1-2`: Onboarding, Unauthenticated Discovery & FNG Lifecycle

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence / Auth / API` | `Owner Seam: Volunteer Dev / Code Q`
- **Wireframes:** [`FNG-01` – `FNG-06`, `PAX-01` – `PAX-04`](wireframes/f3_onboarding_wireframe_workbench.html)
- **Blocked By:** `EPIC-M0-4`, `EPIC-M0-5`, `EPIC-M1-1`
- **Starter Sub-Issues:**
  - Build `FNG-01` / `PAX-01` Welcome Fork with `"Skip for now: Just show workouts near me"` unauthenticated Map/Cal access and locked `Commz` tap modal (`FNG-01`).
  - Build `FNG-02` Contact & Emergency Safety Intake (`hospitalName`, `email`, `phone`, `emergencyContact`) writing `is_fng: true` & `commz_status: "pending_approval"`.
  - Build `FNG-03` placeholder/starter Intro & Lingo step (upgraded with hosted video & outbound Codex link in `M3`), `FNG-04` local region detection + HC as FNG + membership request, and `FNG-05`/`PAX-04` **4-tab tour** + notification preferences.
  - Build `FNG-06` Claim F3 Name + Naming AO flow and `PAX-02`/`PAX-03` Existing PAX SSO link confirmation.
- **Exit Criteria:** Unauthenticated visitor finds workouts on Mobile & Web; new FNG registers, HCs, and auto-unlocks `APPROVED` state when tagged in a test Backblast (or approved by admin).

### `EPIC-M1-3`: Home Hub — SLT Announcements, Special Events & Region Card

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: Medium` | `App: Convergence / API` | `Owner Seam: Volunteer-Friendly UI Slice`
- **Wireframes:** [`HOME-01`, `HOME-02`](wireframes/f3_core_app_wireframe_home_map_cal_loop.html)
- **Blocked By:** `EPIC-M0-4`, `EPIC-M1-1`
- **Starter Sub-Issues:**
  - Implement `announcement.*` oRPC endpoints (`listByRegion`, `markRead`, `toggleReaction`, `create`/`update` gated by `Permission.MessagesSend`).
  - Build `HOME-01` Region Hub (Region selector, unread counter badge, SLT Announcements feed, Upcoming Special Events list w/ HC counts, About Region & SLT leadership roster from `positions_x_orgs_x_users`).
  - Build `HOME-02` SLT Message Detail (auto-mark-read, interactive reactions) & Special Event Detail (HC toggle; Commz thread slot wired in `M2`).
  - Build SLT Announcement composer modal/screen for Region SLT.
- **Exit Criteria:** SLT publishes announcement; PAX opens Home, sees unread badge decrement on open, toggles reactions, and HCs to a Special Event.

### `EPIC-M1-4`: Merged Map & Calendar Discovery, Filters, HC & Q Claiming

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence / API` | `Owner Seam: Volunteer-Friendly UI Slice`
- **Wireframes:** [`MAP-01`, `CAL-01`](wireframes/f3_core_app_wireframe_home_map_cal_loop.html)
- **Blocked By:** `EPIC-M0-4`, `EPIC-M0-5`, `EPIC-M1-1`
- **Starter Sub-Issues:**
  - Build persistent segmented `Map | Calendar` switcher (defaulting `map` for FNGs, `calendar` for verified PAX, persisted to user preferences).
  - Build `MAP-01` Map View (cross-platform Mapbox/Google Maps + Web map, search by AO/Zip/City, `All / Bootcamp / Running / Rucking / Tomorrow` chips, interactive pin cards, Region Admin `+ AO` quick modal/handoff to `admin` or `request` API).
  - Build `CAL-01` Calendar View (`◀ Prev` / `Next ▶` week pagination, day strip, `Filter ▾` modal with `All`, `My Events Only`, `My Subscribed AOs`, `Event Type`, `Open Q Slots Only`).
  - Wire one-tap `+ HC / ✓ HC'd` toggle (`createPlanned`/`removePlanned`) and `⚠️ OPEN Q — Tap to Take Q` (`takeQ`) with optimistic UI updates.
- **Exit Criteria:** Anonymous and signed-in users switch seamlessly between Map and Calendar, filter Open Qs across future weeks, toggle HC, and claim an Open Q slot.

### `EPIC-M1-5`: Workout Preblast & 30-Second Backblast Flow

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: Core Feature Dev`
- **Wireframes:** [`EVT-01`, `EVT-02`, `BB-01`](wireframes/f3_core_app_wireframe_home_map_cal_loop.html)
- **Blocked By:** `EPIC-M1-1`, `EPIC-M1-4`
- **Starter Sub-Issues:**
  - Build `EVT-01` Member Preblast View (recommended gear chips, public Preblast notes, HC roster — strictly omitting Edit and Log Backblast).
  - Build `EVT-02` Q / Leader Preblast View (visible only to Q, Co-Q, Site Q, Region Admin) with public Preblast editing (`recommended_gear` + public notes) and `[📋 Log Backblast →]`. _(Private `The Plan` / Gloom Field View defer to `M5` `EPIC-M5-3`.)_
  - Build `BB-01` `<30s` Backblast Form: pre-checked HC roster, walk-up PAX search, FNG counter + FNG naming/matching, Title + Moleskin, GCS photo upload, and atomic Publish confirmation.
- **Exit Criteria:** Non-Q cannot edit Preblast or log Backblast; Q updates public Preblast gear/notes and submits a complete Backblast with photo in under 30 seconds.

### `EPIC-M1-6`: Core PAX Profile (`F3 Me` Parity), Preferences & Audited Safety Lookup

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: Medium` | `App: Convergence / API` | `Owner Seam: Volunteer-Friendly UI Slice`
- **Wireframes:** [`PROF-01` (header/safety), `PROF-05`, `PROF-06`](wireframes/f3_profile_pax_vault_stats_settings_wireframe.html)
- **Blocked By:** `EPIC-M0-5`, `EPIC-M1-1`
- **Starter Sub-Issues:**
  - Build `PROF-01` Identity Card & `PROF-05` Edit Profile (`F3 Name`, `Hospital Name`, `Home Region`, `Home AO`, GCS Avatar upload, Emergency Contact/Phone/Medical notes synced via `/v1/me/profile`).
  - Build `PROF-06` App Settings (Default Map/Cal view, Notification preference matrix, Service Status link to `/status`, Sign Out).
  - Build **Audited Emergency Contact Lookup API & Modal** (accessible to AO Site Qs, assigned workout Qs, and Region Admins; writes audit trail and triggers email alert to the viewed PAX via `@acme/mail`).
- **Exit Criteria:** PAX edits F3 Me profile & emergency info cleanly; authorized Q views an attendee's emergency info in a test drill and the target PAX receives the security audit email.

---

## 4. Stage 1 — Milestone `M2`: Core Region Commz, Unified Push & Alpha Store Gate

**Goal:** Deliver the `ADR-0009` Commz + Unified Push backbone for single Home Regions and Global DMs (following the `M0` Slack/Band Parity Charter across isolated Staging and Sandbox environments), enforce the FNG single-Preblast exception, satisfy all Apple/Google UGC safety requirements, and ship **Stage 1 Alpha** to TestFlight External, Google Play Closed Testing, and Web Preview for internal & Advisory Group dogfooding.

### `EPIC-M2-1`: Commz Backend Engine & Unified Push Notification Pipeline

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: API / Convergence` | `Owner Seam: Backend / Realtime (Seeking/Assigning Lead)`
- **Blocked By:** `EPIC-M0-2` (`ADR-0009`, `ADR-0010` & Commz Parity Charter), `EPIC-M1-1`
- **Starter Sub-Issues:**
  - Implement Commz service/schema per `ADR-0009` and the `M0` Slack/Band Parity Charter: region core/topic/AO rooms, `event_instance_id`-linked root posts, nested threads, reactions, global 1:1 & group DMs, unread cursor tracking, and `event_mumblechatter` exclusion from global unread counts.
  - Enforce server-side authorization: Region membership gate, FNG `PENDING_APPROVAL` single-HC'd-Preblast exception, and `@channel` policy (`slt_only` vs `all_pax`).
  - Implement `user_push_tokens` registration API and Unified Push Dispatcher (APNs/FCM/Expo Push + Web Push) evaluating `user_preferences` for both Commz alerts and Home/HC events, wired cleanly to **isolated Staging vs. Production environments**.
- **Exit Criteria:** Real-time messages, reactions, threads, DMs, and push payloads deliver across multiple stateless `apps/api` / realtime worker instances on Staging with server-enforced FNG & `@channel` isolation and zero cross-talk to production push channels.

### `EPIC-M2-2`: Core Region Commz UI, `#event_mumblechatter` & Admin Setup

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: Convergence` | `Owner Seam: Core Feature Dev`
- **Wireframes:** [`COMMZ-01` (Single Region), `COMMZ-02`, `COMMZ-03`, `COMMZ-04`, `COMMZ-06`](wireframes/f3_commz_multi_region_chat_wireframe.html), plus Commz links in [`HOME-02` & `EVT-01/02`](wireframes/f3_core_app_wireframe_home_map_cal_loop.html)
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
- **Wireframes:** [`COMMZ-01` (DM section), `COMMZ-05`](wireframes/f3_commz_multi_region_chat_wireframe.html)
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

### `EPIC-M2-5`: Sandbox Region Alpha Dogfooding, Staging Soak & Store Approval

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: PO + QA + Advisory Group + Code Q`
- **Blocked By:** `EPIC-M1-2` – `EPIC-M1-6`, `EPIC-M2-2`, `EPIC-M2-3`, `EPIC-M2-4`
- **Starter Sub-Issues:**
  - Provision dedicated F3 Sandbox Region on Staging with realistic AOs, series, SLT roles, and synthetic PAX.
  - Submit and obtain Apple App Store (TestFlight External Review) and Google Play (Closed Testing) approvals, including UGC demo credentials for reviewers.
  - Run 2-week Staging & Alpha dogfooding sprint across F3 Tech, Code Q, UX/UI Lead, QA Volunteers, and the Regional Leader Advisory Group (Slack + Band perspectives); triage defects before Regional Beta.
- **Exit Criteria:** Stage 1 Alpha builds live on External TestFlight, Google Play Closed Testing, and Staging/Preview Web; zero P0/P1 blockers on auth, workouts, Commz, or push.

---

## 5. Stage 2 — Milestone `M3`: Regional Beta (Slack Cutover & Band Onboarding)

**Goal:** Decouple critical region operational automations from [`apps/slackbot`](../../apps/slackbot/), equip 1–3 Pilot Regions (**mixing Slack cutover regions and Band/non-Slack regions**) with clean region/AO onboarding and PAX email-claim tooling, ship FNG Intro/Lingo + Profile App Help/outbound resource links + Personal PAX Vault Snapshot & Backblast History, and validate daily 05:30 AM operations end-to-end.

### `EPIC-M3-1`: Decouple Region Settings, Timezones, Core Reminders & Badge Auto-Awards from Slackbot

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: API / Slackbot` | `Owner Seam: Code Q`
- **Blocked By:** `EPIC-M1-1`, `EPIC-M2-1`, **Pre-Gate (`apps/slackbot` shared-table API migration)**
- **Monorepo Touchpoints:** [`apps/slackbot/scripts/hourly_runner.py`](../../apps/slackbot/scripts/hourly_runner.py), `preblast_reminders.py`, `backblast_reminders.py`, `auto_preblast_send.py`, `q_lineups.py`, `award_achievements.py`, [`packages/db`](../../packages/db/)
- **Starter Sub-Issues:**
  - Build platform-neutral scheduled Cloud Run Job / Worker for **48h Q Reminders** (`PAX-04` / `PROF-06` promise), **Missing Preblast/Backblast Nudges**, **Auto-Preblasts**, and **Weekly Open-Q Lineup Digests**, respecting each region's explicit IANA `timezone` (with zero dependency on `slack_spaces`).
  - Extract [`award_achievements.py`](../../apps/slackbot/scripts/award_achievements.py) out of the Slackbot runtime so badge awards run platform-neutrally and notify winners via Convergence Push / Commz.
  - Expose Region Workout & Reminder Settings management UI for Region Admins (migrated off `/f3-nation-settings`).
- **Exit Criteria:** Both Slack-migrated and Band-onboarded regions running `comm_mode = "convergence_native"` receive all Q reminders, Preblast/Backblast nudges, Q lineups, and badge awards without any Slackbot execution.

### `EPIC-M3-2`: One-Way Slack Cutover & Band / Non-Slack Region Onboarding Tooling

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: API / Slackbot / Convergence` | `Owner Seam: Code Q + PO`
- **Blocked By:** `EPIC-M2-5`, `EPIC-M3-1`, **Pre-Gate (`apps/slackbot` shared-table API migration)**
- **Starter Sub-Issues:**
  - Build Operator CLI / Admin API supporting **both** onboarding paths cleanly (never assuming `slack_spaces` exists):
    - **Slack One-Way Cutover:** Import `slack_spaces.settings` + explicit IANA timezone → create `#ao-*` & core channels → verify `slack_users` email parity → flip `comm_mode = "convergence_native"`.
    - **Band / Non-Slack Provisioning:** Create `region_settings` + explicit IANA timezone → verify AOs/locations/schedules (alongside `apps/admin`) → provision `#ao-*` & core channels → import/invite initial PAX roster → flip `comm_mode = "convergence_native"`.
  - Build **PAX Email-Claim / Account-Merge Flow** (Region Admin + secondary-email OTP verification) for migrating PAX whose existing account/Slack email was an old/work address so historical `users.id` stats remain intact.
  - Add `comm_mode === "convergence_native"` guard to [`apps/slackbot`](../../apps/slackbot/) handlers and crons so Slack-cutover regions cannot accept new Slack HCs/Qs/Backblasts, plus a one-time Slack channel redirect notice helper.
- **Exit Criteria:** Staging dry-runs succeed for both a real Slack region cutover and a Band/non-Slack region setup; pilot PAX with mismatched emails successfully claim their historical profiles.

### `EPIC-M3-3`: FNG Intro Video/Lingo, App Help (`Profile`) & Outbound F3 Resource Links

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: Low` | `App: Convergence` | `Owner Seam: Volunteer-Friendly Slice (GFI Candidates)`
- **Wireframes:** [`FNG-03` (video/lingo)](wireframes/f3_onboarding_wireframe_workbench.html), [`RES-06` (housed in `Profile` / `Home` within V1's 4-tab shell)](wireframes/f3_resources_e_books_q_tools_codex_wireframe.html)
- **Blocked By:** `EPIC-M0-4`, `EPIC-M1-2`, `EPIC-M1-6`
- **Starter Sub-Issues:**
  - `[GFI]` Implement `FNG-03` captioned 90-second F3 Intro Video player + Starter Lingo & Packing Checklist cards.
  - `[GFI]` Build `RES-06` App Help screen inside `Profile` (Interactive Walkthrough cards, FAQ accordion, `Replay 4-Tab Tour` trigger, and `Report a Bug` form attaching app version/platform/build metadata).
  - `[GFI]` Add curated **Outbound F3 Links** inside `Profile` / `Home` (`The Codex` `codex.f3nation.com`, `QSource`, `Q-Tips`, and `PAX Vault` `pax-vault.f3nation.com`) with in-app browser / external link handling so V1 avoids a half-built 5th tab.
- **Exit Criteria:** FNGs view captioned intro video & starter lingo; PAX open outbound Codex/QSource/Q-Tips/PAX Vault links cleanly and submit structured bug reports with build diagnostics.

### `EPIC-M3-4`: Personal PAX Vault Snapshot & Recent Backblast History

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: Medium` | `App: API / Convergence` | `Owner Seam: Volunteer-Friendly Slice`
- **Wireframes:** [`PROF-01` (PAX Vault card), `PROF-02` (Backblast log + modal)](wireframes/f3_profile_pax_vault_stats_settings_wireframe.html)
- **Blocked By:** `EPIC-M1-1`, `EPIC-M1-6`
- **Starter Sub-Issues:**
  - Implement `user_id`-scoped `paxStats.personalSummary` (`MTD`, `YTD`, `ALL-TIME`: posts, Qs, Q ratio, weekly streak, top AO, unique AOs) and `paxStats.recentBackblasts` in [`packages/api`](../../packages/api/) querying `attendance` + `event_instances`.
  - Build `PROF-01` PAX Vault Summary Card with `MTD / YTD / ALL-TIME` switcher + outbound `Open PAX Vault Web` link (for full trend charts & leaderboards until `M5`).
  - Build `PROF-02` Recent Workout Activity list and Backblast Detail Modal (`Moleskin / Recap`, attendance count).
- **Exit Criteria:** Pilot PAX personal stats match [`apps/analytics`](../../apps/analytics/) Parquet counts for `MTD`, `YTD`, and `All-Time`; tapping any workout shows its full Backblast modal.

### `EPIC-M3-5`: Regional Beta Rollout & Soak (1–3 Slack + Band Pilot Regions)

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence` | `Owner Seam: PO + QA + Advisory Group + Code Q`
- **Blocked By:** `EPIC-M3-1`, `EPIC-M3-2`, `EPIC-M3-3`, `EPIC-M3-4`
- **Starter Sub-Issues:**
  - Execute staggered Beta onboarding for 1–3 Pilot Regions (ideally **at least 1 Slack one-way cutover region and 1 Band/non-Slack region**, supported by Regional Advisory Group champions).
  - Run 2–4 week live soak monitoring Cloud Run error rates, push delivery latency, `<30s` Backblast completion rate, and 05:30 AM field usability.
  - Triage and ship Beta fixes (first validated on Staging) before unlocking Countrywide GA.
- **Exit Criteria:** Pilot regions (Slack-migrated and Band-onboarded) operate daily workouts, FNG welcomes, SLT announcements, and Commz exclusively in Convergence for >=2 consecutive weeks with zero P0/P1 incidents.

---

## 6. Stage 3 — Milestone `M4`: Initial Countrywide Launch (V1 GA)

**Goal:** Ship a focused, rock-solid **V1 GA** across iOS App Store, Google Play Store, and Web GA delivering the daily operational loop + Commz + Core Profile/Personal Stats nationwide, adding Self-Service Region Cutover & Band Onboarding and Multi-Region Downrange / Org-Hierarchy Commz (`Area`→`Nation`, replacing SyncBot) — while keeping native Resources (5th tab), Q Planner, and full PAX Vault Charts/Badges/Leaderboards cleanly in `M5`.

### `EPIC-M4-1`: Self-Service Region Cutover & Non-Slack Onboarding Wizard

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Convergence / API / Admin` | `Owner Seam: Code Q + Core Dev`
- **Blocked By:** `EPIC-M3-5`
- **Starter Sub-Issues:**
  - Build step-by-step **Region Cutover & Onboarding Wizard** for Region Admins supporting both flows:
    - **Slack Cutover Path:** Pre-flight readiness check (timezone, AO channel map, unmatched Slack emails) → Dry-run summary → Post Slack farewell banner → Confirm irreversible one-way cutover.
    - **Band / Non-Slack Onboarding Path:** Configure timezone, verify AOs/locations/schedules (with `apps/admin`), auto-create `#ao-*` & core channels, and invite/import PAX.
  - Add clear status indicator in `apps/admin` / `apps/convergence` showing whether a region is `Slack`, `Cutover Ready`, or `Convergence Native`.
- **Exit Criteria:** Any Slack or Band/non-Slack Region Admin can onboard their region independently without engineering intervention.

### `EPIC-M4-2`: Multi-Region Downrange Subscriptions & Higher-Level Org Channels

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: Convergence / API` | `Owner Seam: Core Feature Dev`
- **Wireframes:** [`COMMZ-01` (Region switcher, `+ Region`, `+ Levels / Browse`), `COMMZ-03` (`#area-*` stream & suffixes)](wireframes/f3_commz_multi_region_chat_wireframe.html), [`PROF-05` (`+ Add Region`)](wireframes/f3_profile_pax_vault_stats_settings_wireframe.html)
- **Blocked By:** `EPIC-M2-2`, `EPIC-M3-5`
- **Starter Sub-Issues:**
  - Implement Multi-Region Subscriptions API + `COMMZ-01` Region Switcher pills and `+ Region` nearby discovery modal (also wired in `PROF-05`).
  - Auto-provision and expose **Org Hierarchy Channels** (`Area` enabled by default; `Territory`, `Sector`, `Nation` discoverable via `+ Levels / Browse`) using [`packages/api/src/org-tree.ts`](../../packages/api/src/org-tree.ts) ancestor walks.
  - Enforce automatic `Name (HomeRegion)` display suffixes and hard-disable `@channel` broadcasts across all `AREA` / `TERRITORY` / `SECTOR` / `NATION` channels (`COMMZ-03`).
- **Exit Criteria:** Traveling PAX subscribe to downrange regions; Area/Territory/Sector/Nation channels replace SyncBot cross-workspace rooms with strict no-`@channel` protection.

### `EPIC-M4-3`: Nationwide Scale, Staging Soak & Public V1 GA Release

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: Medium` | `App: Monorepo / Convergence / API` | `Owner Seam: Code Q + PO + QA`
- **Blocked By:** `EPIC-M4-1`, `EPIC-M4-2`
- **Starter Sub-Issues:**
  - Load-test multi-instance Cloud Run `apps/api` and Commz realtime fan-out at nationwide concurrent 05:30–06:30 AM peak load on Staging; add DB indexes / query caps per [`docs/AI_GUARDRAILS.md`](../../docs/AI_GUARDRAILS.md).
  - Run full end-to-end Staging soak across `staging.convergence.f3nation.com`, EAS Staging builds, `staging.api`, `staging.auth`, and Staging Commz/Push.
  - Finalize App Store / Google Play public store listings, screenshots, privacy nutrition labels, and Production GA release.
- **Exit Criteria:** Public App Store, Google Play Store, and Convergence Web GA live nationwide; Staging soak & peak-load tests green.

---

## 7. Stage 4 — Milestone `M5`: Ideal Future State (Post-GA Backlog)

**Goal:** Capture high-value post-1.0 capabilities — the **5th `Resources` tab (Codex & QSource/LDP)**, **Complete Q Planner Suite**, **Full PAX Vault Charts/Badges/Leaderboards**, audio/E-Book media, culture automations, full `apps/admin` absorption & legacy app sunsetting, **optional offline-first field support**, and ecosystem expansions — **with all items prioritized and sequenced closer to Countrywide Launch (`M4`)** rather than promised as V1 commitments.

> **Scope Guardrail:** AI-assisted beatdown generators or AI-drafted Backblasts are **explicitly excluded** from `M5` to preserve peer-led F3 leadership culture.

### `EPIC-M5-1`: Optional Slack Workspace Export (`.zip`) Chat-History Importer

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: High` | `App: Convergence / API / Database` | `Owner Seam: Code Q / Core Dev`
- **Blocked By:** `EPIC-M4-1`
- **Starter Sub-Issues:**
  - Build background ingestion job accepting a Slack workspace export `.zip`, mapping channels (`#ao-*`, `#mumblechatter`, `#announcements`), matching senders to `users.id` via email/`slack_users`, and preserving thread links & timestamps with `slack_ts` idempotency.
  - Surface Region Admin upload & import progress/report UI.
- **Exit Criteria:** Cutover regions wanting historical Slack channel messages in Convergence can import a `.zip` export cleanly without duplicate messages or cross-region leaks.

### `EPIC-M5-2`: 5th `Resources` Tab — Searchable Codex (Exicon/Lexicon) & QSource / LDP Reader

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: Convergence / API` | `Owner Seam: Volunteer-Friendly Slice`
- **Wireframes:** [`RES-01` (5th bottom tab), `RES-02` (`QSource` mode), `RES-05`](wireframes/f3_resources_e_books_q_tools_codex_wireframe.html)
- **Blocked By:** `EPIC-M3-3`, `EPIC-M4-3`, plus `M5` **Ecosystem Data Consolidation ADR**
- **Starter Sub-Issues:**
  - Author the **`M5` Ecosystem Data Consolidation ADR** auditing `codex_*` SQLAlchemy models in [`packages/db-python`](../../packages/db-python/f3_data_models/models.py) vs. federating `codex.f3nation.com`, then promote/integrate **The Exicon** (`1,240+` exercises, category chips, media badges) and **The Lexicon** (`380+` lingo terms).
  - Activate the **5th `Resources` bottom tab (`RES-01`)** in `apps/convergence` (expanding the 4-tab tour to 5 tabs) hosting Codex, QSource, Q Tools, and Individual & Regional LDP (`Whetstone`, `Shield Lock`, `8-Block`, `New Region/AO`, `Region Accelerate`) playbooks.
  - Build `RES-02` `QSource` E-Book Reader (`Foundations F1–F5`, `Q1–Q4`, Socratic questions & spurs, Dark Reader mode, bookmark sync, and `Share Topic to Commz (#3rd-f) →`).
- **Exit Criteria:** 5th `Resources` tab ships cleanly; Exicon, Lexicon, QSource, and LDP guides search and render on Mobile & Web; QSource topics share directly to `#3rd-f`.

### `EPIC-M5-3`: Q Planner Suite — Private `q_plan`, Q Builder, Live Gloom Runner & Print Weinke

- **Metadata:** `Type: Epic` | `Priority: High` | `Effort: High` | `App: Convergence / API / Database` | `Owner Seam: Volunteer-Friendly Slice`
- **Wireframes:** [`EVT-03` (Private Plan, `📖 Open`, `⚡ Prepare`, `🖨️ Print`)](wireframes/f3_core_app_wireframe_home_map_cal_loop.html), [`RES-03`, `RES-04`](wireframes/f3_resources_e_books_q_tools_codex_wireframe.html)
- **Blocked By:** `EPIC-M1-5`, `EPIC-M5-2` (for Exicon exercise picker)
- **Starter Sub-Issues:**
  - Migration + RBAC: Add `q_plan` text + structured `q_plan_blocks` JSONB columns to `event_instances` with strict field-level redaction in `packages/api` (returned **only** to the event's Q, Co-Q, AO Site Q, or Region Editor/Admin), plus reusable Q Plan templates.
  - Build `EVT-03` Private `The Plan` editor + `📖 Open` High-Contrast Gloom Field View (`WakeLock`) and `RES-03` `💡 Q Tips` / `📐 Instructions` (45-Minute Beatdown Anatomy) tabs.
  - Build structured `RES-03` **`Q Builder`**: Workout Style (`Bootcamp`, `Running`, `Ruck/Coupon`), Thang Format (`Dora 1-2-3`, etc.), template assembler, `+ Exicon` picker from `RES-05`, and `⚡ Prepare` / `💾 Save to Preblast` sync with `EVT-03`.
  - Build `RES-04` **Live Gloom Mode Workout Runner**: screen `KeepAwake`/`WakeLock`, client-side Elapsed & Tabata timers, 4-phase stepper (`Warm`, `Thang`, `Mary`, `COT`), and `🏁 Finish Workout & Log Backblast →` pre-populating `BB-01` Moleskin; plus `🖨️ Print / Export Weinke` (`3x5` index card / clipboard / PDF).
- **Exit Criteria:** Non-Q never sees `q_plan`; Q prepares a beatdown from Exicon, runs it live at 05:30 AM with screen awake and timers running, prints/exports a `3x5` Weinke card if desired, and pre-fills their Backblast.

### `EPIC-M5-4`: Full PAX Vault Trend Charts, Activity Badges Progress UI & Region Leaderboards

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: High` | `App: Convergence / API` | `Owner Seam: Volunteer-Friendly Slice`
- **Wireframes:** [`PROF-02` (charts & AO breakdown), `PROF-03`, `PROF-04`](wireframes/f3_profile_pax_vault_stats_settings_wireframe.html)
- **Blocked By:** `EPIC-M3-4`, `EPIC-M4-3`, plus `M5` **Ecosystem Data Consolidation ADR**
- **Starter Sub-Issues:**
  - Implement `packages/api` queries/materialized views or [`apps/analytics`](../../apps/analytics/) federation (per the `M5` Ecosystem Data Consolidation ADR) for multi-year cadence buckets (`MTD`/`YTD`/`ALL`), AO % breakdown, earned/in-progress badge threshold percentages, and Region/AO leaderboards (`Most Posts`, `Most Qs`, `Top AOs`, `Active PAX`, `Unique Q Load %`).
  - Build `PROF-02` Posting Cadence stacked Posts/Qs bar chart & AO breakdown strip.
  - Build `PROF-03` Activity Badges & Milestones UI (`All / Earned / Progress` tabs with progress bars).
  - Build `PROF-04` Region Leaderboards screen with Region Switcher and metric tabs (`Posts`, `Qs`, `Top AOs`).
- **Exit Criteria:** PAX inspect multi-year charts, badge progress bars, and live region/AO leaderboards inside Convergence matching `apps/analytics` Parquet figures.

### `EPIC-M5-5`: `Freed to Lead` E-Book & `43Feet` Podcast Audio Player

- **Metadata:** `Type: Epic` | `Priority: Low` | `Effort: Medium` | `App: Convergence` | `Owner Seam: Volunteer-Friendly Slice`
- **Wireframes:** [`RES-02` (`Freed to Lead` + Audio player)](wireframes/f3_resources_e_books_q_tools_codex_wireframe.html)
- **Blocked By:** `EPIC-M5-2`
- **Starter Sub-Issues:**
  - Add `Freed to Lead` E-Book chapter pagination, Dark Reader parity & bookmarks to `RES-02`.
  - Add embedded `43Feet` Podcast audio player (`RES-02`) with background playback and chapter/episode links from QSource/LDP modules.
- **Exit Criteria:** PAX read `Freed to Lead` and listen to linked `43Feet` episodes natively inside the `Resources` tab.

### `EPIC-M5-6`: Culture & Leadership Automations + Strava Sync

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: Medium` | `App: API / Convergence / Slackbot` | `Owner Seam: Code Q / Volunteer Dev`
- **Blocked By:** `EPIC-M3-1`, `EPIC-M4-3`
- **Monorepo Touchpoints:** [`apps/slackbot/scripts/f3versary_announcements.py`](../../apps/slackbot/scripts/f3versary_announcements.py), `monthly_reporting.py`, `kotter_reports.py`, `features/downrange.py`, `features/strava.py`, `user_strava_credentials`
- **Starter Sub-Issues:**
  - Port **F3versary Announcements** to Convergence `#announcements` / `#mumblechatter` + Push notifications.
  - Port **Kotter MIA PAX Reports** (inactive member outreach nudges to Site Qs/SLT) and **Monthly Region Summary** cards natively.
  - Port **Downrange Cross-Post Notifications** and **Strava OAuth / Backblast Activity Attach** (`user_strava_credentials`) into `PROF-05` & `BB-01`.
- **Exit Criteria:** Remaining Slackbot culture/reporting scripts operate natively for Convergence regions; PAX can connect Strava and attach workout metrics to Backblasts.

### `EPIC-M5-7`: Ecosystem Consolidation — Absorb `apps/admin` & Retire Standalone Apps

- **Metadata:** `Type: Epic` | `Priority: Medium` | `Effort: High` | `App: Convergence / Monorepo` | `Owner Seam: Code Q + Core Devs`
- **Blocked By:** `EPIC-M4-3`, `EPIC-M5-2`, `EPIC-M5-4`, `EPIC-M5-6`
- **Starter Sub-Issues:**
  - Build responsive Web power-tables in Convergence Web for full Org Tree, Location, Series, Event Type/Tag, Position, Role/RBAC, API Key, OAuth Client, and Map Update Request review workflows (`apps/admin` parity).
  - Execute graceful HTTP redirects & sunsetting plans for `apps/map`, `apps/me`, `PAX Vault`, `The Codex`, `SyncBot`, and `apps/slackbot` (once remaining regions finish one-way migration).
- **Exit Criteria:** Region & Nation Admins manage 100% of administrative workflows inside Convergence Web; legacy standalone apps can be decommissioned cleanly.

### `EPIC-M5-8`: Custom Challenges & CSAUP Event Hubs

- **Metadata:** `Type: Epic` | `Priority: Low` | `Effort: High` | `App: Convergence / API` | `Owner Seam: Volunteer Devs`
- **Blocked By:** `EPIC-M4-3`, `EPIC-M5-4`
- **Starter Sub-Issues:**
  - Build configurable **Challenge Engine** (IronPAX / custom regional challenges) with rule templates, self-logged scores, and dedicated challenge scoreboards.
  - Build **CSAUP Event Hubs** supporting team signups, multi-stage schedules, participant checklists, and optional waiver acknowledgement.
- **Exit Criteria:** Regions launch IronPAX or local CSAUPs natively inside Convergence without external spreadsheets or forms.

### `EPIC-M5-9`: Desktop App Packaging (Tauri / Electron)

- **Metadata:** `Type: Epic` | `Priority: Low` | `Effort: Medium` | `App: Convergence` | `Owner Seam: Volunteer Dev`
- **Blocked By:** `EPIC-M4-3`
- **Starter Sub-Issues:**
  - Evaluate and package Convergence Web inside a lightweight desktop shell (Tauri or Electron) for macOS, Windows, and Linux with native OS notification badges, deep-links, and keyboard-first Commz navigation.
- **Exit Criteria:** Signed desktop installers publish automatically for macOS and Windows with working F3 SSO deep-linking and native OS Commz notifications.

### `EPIC-M5-10`: Wearable Companion Integrations (Apple Watch / Garmin)

- **Metadata:** `Type: Epic` | `Priority: Low` | `Effort: High` | `App: Convergence` | `Owner Seam: Specialized Volunteer Dev`
- **Blocked By:** `EPIC-M5-3`
- **Starter Sub-Issues:**
  - Build companion timer & next-exercise cue sync between `RES-04` Live Workout Runner and Apple Watch / Garmin watch faces so Qs can run beatdowns hands-free without pulling out their phone in rain or cold.
- **Exit Criteria:** A Q starting a Live Runner beatdown controls phase progression and timers from an Apple Watch or Garmin wearable.

### `EPIC-M5-11`: Community Exicon Videos, Custom Region Resource Pages & Q-School

- **Metadata:** `Type: Epic` | `Priority: Low` | `Effort: Medium` | `App: Convergence / API` | `Owner Seam: Volunteer Devs`
- **Blocked By:** `EPIC-M5-2`
- **Starter Sub-Issues:**
  - Add moderated **Community-Submitted Exicon Demo Videos** (building on `codex_user_submissions` + GCS/stream transcoding + moderator review).
  - Add **Custom Region Resource Pages** for local welcome guides, AO parking maps, and regional traditions.
  - Add **Interactive Q-School Modules** with progress tracking for new Qs and Site Qs.
- **Exit Criteria:** Regions publish custom local resource pages; approved PAX video demos appear inside `RES-05` Exicon cards; new Qs complete interactive Q-School tracks.

### `EPIC-M5-12`: Optional Offline-First Field Mode & Content Sync

- **Metadata:** `Type: Epic` | `Priority: Low` | `Effort: High` | `App: Convergence` | `Owner Seam: Platform Engineering`
- **Blocked By:** `EPIC-M4-3`, `EPIC-M5-2`, `EPIC-M5-3` (plus a dedicated `M5` Offline Field Mode ADR defining local storage, conflict resolution, and cached PII encryption)
- **Starter Sub-Issues:**
  - Add persisted TanStack Query cache (MMKV / `expo-sqlite` on native, IndexedDB on Web) for Home, Map/Cal, HC rosters, and private Q Plans.
  - Add downloadable offline content packs for **The Codex**, **QSource / LDP**, **`Freed to Lead`**, and **`43Feet` podcast episodes**.
  - Support zero-signal 05:30 AM **Q Builder / Live Workout Runner** execution and queued HC / Backblast mutation sync with conflict recovery on reconnect.
- **Exit Criteria:** Qs run Live Workout Runner, inspect HC rosters/Codex/QSource in Airplane Mode, and automatically reconcile queued Backblasts/HCs upon reconnecting without duplicating records.
