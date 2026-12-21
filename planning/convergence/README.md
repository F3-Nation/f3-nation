# Convergence — Product & Delivery Overview (PDR)

> **Status:** Unmerged Local Planning Suite ("On Paper" Master Plan — source input for GitHub Milestones, Epics, Phase 0 ADRs, and a GitHub Project v2 board; not for direct commit to `main`).
> **Codename:** `Convergence` (planned workspace: `apps/convergence` in `F3-Nation/f3-nation`)
> **Target Platforms:** iOS, Android, and Web (V1); Desktop wrapper (Ideal Future State)

---

## 1. Document Suite Index

| Document                                                                                           | Purpose                                                                                                                                       |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [`README.md`](README.md)                                                                           | Vision, strategic scope decisions, personas, team topology, governance, and planning assumptions                                              |
| [`01-stage-feature-matrix.md`](01-stage-feature-matrix.md)                                         | 4-stage rollout matrix (`M0`–`M5`), entry/exit gates, 4-tab V1 vs. 5th-tab `M5` allocation of all 36 wireframe screens, and FNG policy matrix |
| [`02-monorepo-gap-analysis.md`](02-monorepo-gap-analysis.md)                                       | Concrete reuse wins and gaps across `packages/db`, `packages/api`, `apps/auth`, `apps/slackbot`, and external apps                            |
| [`03-milestones-and-epics.md`](03-milestones-and-epics.md)                                         | Mermaid dependency graph plus 6 Milestones (`M0`–`M5`) and 36 Epics (`24` in `M0`–`M4` V1 + `12` in `M5` Ideal Future State)                  |
| [`04-documentation-and-github-board-blueprint.md`](04-documentation-and-github-board-blueprint.md) | 4-part repo-native doc strategy (`durable-docs`-compliant), 4 Phase 0 ADRs (`0008`–`0011`), feature spec queue, and GitHub Project v2 setup   |
| [`convergence-project-deck.html`](convergence-project-deck.html)                                   | Interactive 11-slide HTML presentation for the tech team (Dark/Light Map theme, Grid overview, landscape PDF export)                          |
| [`convergence-slt-one-pager.html`](convergence-slt-one-pager.html)                                 | Visual, jargon-free 1-page HTML executive overview for F3 Nation SLT (4-stage rollout & guardrails, 1-page landscape PDF)                     |

### Interactive Wireframe Prototypes (`wireframes/`)

> **Scope Note:** These 5 interactive HTML prototypes capture the full **5-tab** vision (including tech notes drafted during early exploration). They remain **unmodified visual references**: **V1 (`M0`–`M4`) ships 4 bottom tabs (`Home`, `Map/Cal`, `Commz`, `Profile`)** with `Q Planner`, the 5th `Resources` tab, and full `PAX Vault` charts/badges/leaderboards sequenced into **`M5`**, and **`ADR-0008`–`ADR-0011`** (not prototype tech notes) govern architectural decisions.

| Wireframe Prototype                                                                                                   | Screens (`36` total)                                           | V1 (`M0`–`M4`) vs. `M5` Scope                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [`f3_onboarding_wireframe_workbench.html`](wireframes/f3_onboarding_wireframe_workbench.html)                         | `FNG-01..06`, `PAX-01..04` (`10`)                              | **V1 (`M1`–`M3`):** Core onboarding, unauthenticated Map browse, FNG intake & naming, email-claim (`4-tab` tour in V1)         |
| [`f3_core_app_wireframe_home_map_cal_loop.html`](wireframes/f3_core_app_wireframe_home_map_cal_loop.html)             | `HOME-01..02`, `MAP-01`, `CAL-01`, `EVT-01..03`, `BB-01` (`8`) | **V1 (`M1`–`M2`):** Home, Map/Cal, HC/Q, public Preblasts & `<30s` Backblasts · **`M5`:** Private `q_plan` & `EVT-03` Q tools  |
| [`f3_commz_multi_region_chat_wireframe.html`](wireframes/f3_commz_multi_region_chat_wireframe.html)                   | `COMMZ-01..06` (`6`)                                           | **V1 (`M2`):** Single-region Commz, `#event_mumblechatter`, global DMs, admin setup · **`M4`:** Downrange & hierarchy channels |
| [`f3_resources_e_books_q_tools_codex_wireframe.html`](wireframes/f3_resources_e_books_q_tools_codex_wireframe.html)   | `RES-01..06` (`6`)                                             | **V1 (`M3`):** `RES-06` App Help & Bug Reporter (in `Profile`) + outbound links · **`M5`:** 5th tab, Codex, QSource & Q tools  |
| [`f3_profile_pax_vault_stats_settings_wireframe.html`](wireframes/f3_profile_pax_vault_stats_settings_wireframe.html) | `PROF-01..06` (`6`)                                            | **V1 (`M1`, `M3`):** `F3 Me`, safety lookup, settings, personal snapshot & blast log · **`M5`:** Charts, badges UI & boards    |

---

## 2. Vision & Strategic Goals

**Convergence** is F3 Nation's unified mobile and web platform designed to bring together the full daily lifecycle of an F3 member ("PAX") and region leadership team ("SLT") into one cohesive experience:

1. **Consistent Organization Across Regions:** Unify workouts, schedules, Hard Commits ("HCs"), Q sign-ups, Preblasts, Backblasts, announcements, and special events across all F3 regions on one platform.
2. **Guided Onboarding & Links to F3 Resources (`V1`) Leading to Native Hubs (`M5`):** Welcome Friendly New Guys ("FNGs") with clear expectations, intro video, and starter lingo plus quick outbound links to F3's Codex, QSource, and Q-Tips (`V1`), ahead of bringing native searchable Codex, QSource/LDP readers, Q Planner / Live Gloom Runner, and Print Weinke inside Convergence (`M5`, with optional offline mode also in `M5`).
3. **Engagement Through Activity Tracking & Reporting:** Provide immediate post-workout backblast logging (`<30` seconds from the HC roster) and personal posting/Q/streak snapshots and backblast history in `V1`, expanding to full PAX Vault interactive trend charts, activity badge progress UI, and region leaderboards in `M5` ("Data Over Vibes").
4. **Simplify Operational Burden for Region Administrators:** Replace fragmented Slack setups, custom bots, and manual scheduling workarounds with native, turnkey region communications and operations — allowing regions to execute a clean **one-way cutover off Slack** without sacrificing historical workout or badge data.

---

## 3. Core Scope Decisions & Explicit Non-Goals

Every item below reflects an aligned decision from product discovery and monorepo inspection:

### Settled Scope Decisions

- **Streamlined V1 Scope ("Daily Operational Loop + Commz + Core Profile") & 4-Tab Shell:**
  - **V1 (`M0`–`M4`) Focus:** Replicate the core daily Slackbot operational loop (Map/Cal discovery, HC/Q claiming, public Preblasts with gear + notes, `<30s` Backblasts, automated Q/blast reminders, and SLT announcements) paired with native Commz (region channels, `#event_mumblechatter`, global DMs, Downrange/hierarchy channels, Push, App Store UGC safety) and Core Profile (`F3 Me`, audited Emergency Safety lookup, and Personal PAX Vault Snapshot + Recent Backblast History).
  - **4 Bottom Tabs in V1:** Convergence V1 ships with **`Home`**, **`Map/Cal`**, **`Commz`**, and **`Profile`**. App Help, Bug Reporter, 4-Tab Tour replay, and outbound web links (`codex.f3nation.com`, QSource, Q-Tips, `pax-vault.f3nation.com`) live inside `Profile` / `Home` in V1.
  - **Moved to Ideal Future State (`M5`, Post-GA Backlog):** The **5th `Resources` bottom tab (`RES-01`)**, native Searchable Codex (`RES-05`), native QSource/LDP Reader (`RES-02`), the entire **Q Planner Suite** (private `q_plan` column/RBAC, `📖 Open` Gloom Field View, Q-Tips/Anatomy, Beatdown Generator, Live Gloom Runner, `3x5` Print Weinke), and full PAX Vault Analytics UI (Trend Charts, Badges Progress UI, Region Leaderboards) move cleanly into `M5`.
- **Universal App Baseline (`apps/convergence`):** Plan around a **single universal codebase** in `apps/convergence` using **Expo (React Native + Expo Web)** targeting iOS, Android, and Web, validated first via a Phase 0 Monorepo Spike & ADR (`ADR-0008`), with a 4-tab V1 shell cleanly extensible to 5 tabs in `M5`.
- **Online-First V1 (`M0`–`M4`); Offline Mode Optional in Ideal Future State (`M5`):** To control complexity and accelerate delivery, `M0`–`M4` are online-first using standard `@orpc/tanstack-query` network caching. True offline persistence (MMKV/SQLite caches, downloadable Codex/QSource/E-Book/podcast bundles, and queued offline Backblast/HC mutations) is scoped to **Ideal Future State (`M5`, `EPIC-M5-12`)**.
- **Single Undecided Backend Fork in Phase 0 (`ADR-0009` + Parity Charter); Ecosystem Data Consolidation Deferred to `M5`:**
  1. **Commz Product Scope & Slack/Band Parity Charter (`M0` Prerequisite) + Backend (`ADR-0009`):** Wireframe tech notes sketched Matrix as one possibility, while F3's 6-tier org permissions and `#event_mumblechatter` attendance joins live in Postgres. Before selecting a chat/push backend in `ADR-0009`, `M0` produces an explicit **Commz Scope & Slack/Band Parity Charter** (with the Regional Leader Advisory Group) classifying what is **V1 In-Scope (`M2`/`M4`)** vs. **Post-GA (`M5`)** vs. **Out of Scope** relative to Slack and Band — specifically evaluating full-text search, rich-text formatting, polls/RSVPs/shared photo albums, pinned posts/attachments, third-party app integrations/webhooks, and bot/MCP support. Downstream Commz UI epics remain engine-agnostic.
  2. **Ecosystem Data Consolidation (`M5` ADR — Deferred Post-GA):** Because Searchable Codex and full PAX Vault Trend Charts/Badges/Leaderboards move to `M5`, **The Codex** (`codex.f3nation.com`) and **PAX Vault** (`pax-vault.f3nation.com`) stay active as linked companion web apps during V1 (while Convergence `M3` personal stats read simple `user_id`-scoped queries from `packages/db`, and `M3` decouples `award_achievements` from Slackbot). The **Ecosystem Data Consolidation Audit & ADR** (evaluating unmigrated `codex_*` SQLAlchemy models in [`packages/db-python`](../../packages/db-python/f3_data_models/models.py) and [`apps/analytics`](../../apps/analytics/) vs. native Postgres/oRPC views) now runs when prioritizing `M5`.
- **One-Way Slack Cutover & Band / Non-Slack Region Onboarding:**
  - **No Bidirectional Slack Sync:** Regions cutting over from Slack do **not** run a bidirectional sync bridge (`SyncBot` / `Slackbot` live mirroring). Because `public.users` (keyed by `citext` email), `orgs`, `locations`, `events`, `event_instances`, `attendance`, `roles_x_users_x_org`, `positions_x_orgs_x_users`, and `achievements_x_users` already key on `users.id` in Postgres, historical workouts, Qs, roles, and badges carry over automatically. Regional Beta (`M3`) migrates operational settings (`slack_spaces.settings` + explicit IANA `timezone` + AO channels) and reconciles PAX identities, disables Slackbot posting for cutover regions, and leaves Slack chat history as a read-only archive. Optional `.zip` chat-history import is tracked in `M5`.
  - **First-Class Band & Non-Slack Support (`M3` onward):** Region provisioning (`region_settings`, `comm_mode = "convergence_native"`, `#ao-*` and core channel creation) never assumes `slack_spaces` exists. Starting in **`M3` Regional Beta**, pilot testing includes both **Slack cutover regions** and **Band / non-Slack regions** onboarding cleanly via AO/schedule/roster setup alongside `apps/admin`.
- **Full-Stack Staging Environment Parity:** Convergence requires a complete end-to-end **Staging environment** across every layer — dedicated `convergence-staging` web deploy (`staging.convergence.f3nation.com`), a separate EAS `staging` mobile app variant (distinct bundle/application ID on TestFlight & Play Internal so Staging and Production install side-by-side), and isolated Staging backends (`staging.api.f3nation.com`, `staging.auth.f3nation.com`, sanitized Staging Postgres, staging GCS bucket, and isolated Staging Commz + Push environments so test notifications never reach production PAX).
- **Pre-Convergence Monorepo Gates (`convergence-pre-dependency`):** Rather than creating a separate Pre-M0 Milestone that stalls parallel `M0` store/UX/ADR work, existing cross-cutting monorepo prerequisites are tracked with a `convergence-pre-dependency` label and wired directly as blockers to specific Convergence epics:
  - `apps/auth` architecture cleanup & Better Auth consolidation → gates `EPIC-M0-5` (SSO Walking Skeleton).
  - Permission-based authorization rollout in `packages/api` ([ADR 0002](../../docs/adr/0002-permission-based-authorization.md) & [ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md)) → gates `EPIC-M1-1` (Event/Q/Site-Q RBAC & Blast API) and `EPIC-M2-1` (Commz RBAC).
  - `apps/slackbot` shared-table direct-DB write migration to `apps/api` (`apps/slackbot/tests/shared_table_writes_baseline.json`) → gates `EPIC-M1-1` (shared blast writes) and `EPIC-M3-1` / `EPIC-M3-2` (Slackbot decoupling & cutover freeze).
- **Limited Support & Triage Posture for Overlapping Legacy Apps:** While Convergence is in active development, overlapping apps slated for replacement (`apps/map`, `apps/me`, `apps/slackbot`, `SyncBot`, and longer-term `PAX Vault`, `The Codex`, and `apps/admin`) shift to **limited / maintenance-focused support**: prioritize production bugs, security/reliability fixes, and `convergence-pre-dependency` backend/API/auth work while deferring net-new UI/feature requests into Convergence. Because **`The Codex` (`codex.f3nation.com`) and `PAX Vault` (`pax-vault.f3nation.com`)** stay outside V1 native tabs, Convergence links out to them through `M4` until replaced in `M5`.
- **Admin & Ecosystem Sunset Boundaries:**
  - Through Countrywide Launch (`M4`), heavy org/RBAC/location administration remains in [`apps/admin`](../../apps/admin/), public SEO directories remain in [`apps/region-pages`](../../apps/region-pages/), and Codex/PAX Vault charts & leaderboards stay linked out to `codex.f3nation.com` and `pax-vault.f3nation.com`. Convergence ships day-to-day operational SLT controls (SLT announcements, Commz setup/FNG approvals, quick `+ AO` or admin handoff, and migrated region settings).
  - In **Ideal Future State (`M5`)**, Convergence adds native Resources (5th tab), Q Planner, and full PAX Vault Analytics, absorbs `apps/admin` workflows on Web, and retires standalone frontends (`apps/map`, `apps/me`, `PAX Vault`, `The Codex`, `apps/slackbot`, `SyncBot`).
- **FNG Discovery & Commz Access Policy:**
  - **Unauthenticated Browsing:** Anyone can browse nearby workouts on Map/Calendar (`Skip for now: Just show workouts near me`) on both Mobile and Web without signing in.
  - **FNG Auto-Approval + Single-Preblast Exception:** Newly registered FNGs (`PENDING_APPROVAL`) are automatically verified for full Region Commz once tagged as an FNG in a published Backblast (or logged at COT), with manual Region Admin / Welcomer approval as a fallback. While still `PENDING_APPROVAL`, a verified-email FNG **may** read and comment in the **single Preblast event thread for a workout they have HC'd to** (so they can ask parking/gear questions before their first post), while all other Region channels and DMs remain locked.
- **6 Execution Milestones (`M0`–`M5`) Across 4 Development Stages:**
  - **Stage 1 (Initial Build & Alpha App Store Launches):** `M0` (Spikes, Commz Parity Charter, 4 ADRs `0008`–`0011`, Staging & 4-Tab Walking Skeleton), `M1` (Core Identity, Home, Map/Cal, **Public Preblasts**, `<30s` Backblasts, `F3 Me` Profile/Safety), and `M2` (Core Commz, Push & App Store UGC Compliance tested in a sandbox region).
  - **Stage 2 (Regional Beta):** `M3` (1–3 pilot regions mixing Slack cutover and Band/non-Slack onboarding; Slackbot decoupling; FNG Intro/Lingo + Profile App Help & outbound links; Personal PAX Vault Snapshot & Backblast Log).
  - **Stage 3 (Initial Countrywide Launch / V1 GA — Lean Core Loop + Multi-Region Commz):** `M4` (Self-service Slack cutover & Band/non-Slack onboarding wizard, Downrange & Org-Hierarchy Commz replacing SyncBot, Nationwide Scale & Staging Soak).
  - **Stage 4 (Ideal Future State — Post-GA Backlog, Prioritized Closer to Launch):** `M5` (Slack `.zip` importer, **5th `Resources` tab + Searchable Codex + QSource/LDP Reader**, **Complete Q Planner Suite [private `q_plan`, Gloom Field View, Q-Tips/Anatomy, Q Builder, Live Runner, Print Weinke]**, **Full PAX Vault Trend Charts / Badges Progress UI / Leaderboards**, `Freed to Lead` + `43Feet` audio, F3versary/Kotter/Monthly/Strava automations, `apps/admin` absorption & legacy sunsetting, Custom Challenges/CSAUP hubs, Desktop packaging, Wearables, Community Exicon videos/Q-School, and Optional Offline-First Field Mode).

### Explicit Non-Goals

- **No Bidirectional Slack Sync for Cutover Regions:** Avoids dual-brain state, Slack API rate-limit fragility, and bridge maintenance debt.
- **No AI-Generated Beatdown or Backblast Co-Pilots:** Explicitly excluded from V1 through Ideal Future State to keep Q leadership and Backblast moleskin authentically peer-led.
- **No Premature Deletion of Public Web Entry Points:** Existing web apps stay online while Convergence rolls out, and all share `apps/api` so sunsetting older frontends later is purely a frontend retirement.

---

## 4. User Personas & Wireframe Journeys

| Persona                         | Primary Entry & Needs                                                                                                                                                                                                                                                                                                                                                                      | Wireframe Flows Covered                                                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **FNG (Friendly New Guy)**      | Discovers nearby workout without account walls; enters hospital name + emergency contact; watches 90s intro video + starter lingo; HCs to first workout and asks questions in that workout's Preblast thread; gets named at COT and unlocks Region Commz.                                                                                                                                  | `FNG-01` – `FNG-06`, `MAP-01`, `CAL-01`, `EVT-01` (`M1`–`M3`)                                                                                                  |
| **Seasoned PAX**                | Signs in via centralized F3 SSO (`auth.f3nation.com`); scans Home SLT announcements; checks weekly Calendar to HC or claim an Open Q slot; updates public Preblasts & logs Backblasts in `<30s`; banters in `#event_mumblechatter`/`#mumblechatter`/global DMs; checks Personal Stats Snapshot & Backblast Log (`V1`), then unlocks Q Planner, 5th Resources tab, & full PAX Vault (`M5`). | `PAX-01` – `PAX-04`, `HOME-01..02`, `CAL-01`, `EVT-01..02`, `BB-01`, `COMMZ-01..05`, `PROF-01..02`, `PROF-05..06`; `M5`: `EVT-03`, `RES-01..05`, `PROF-03..04` |
| **Site Q & Region SLT / Admin** | Publishes top-down SLT announcements immune to chat noise; tracks open Q slots and Q load; accesses audited Emergency Contact safety info when needed at an AO; approves FNG Commz requests (fallback); configures `@channel` rules, AO channels, and region settings; executes one-way Slack cutover or Band onboarding.                                                                  | `HOME-01..02`, `MAP-01`, `EVT-02`, `COMMZ-06`, `PROF-05`, Regional Cutover & Onboarding Wizard (`M3`/`M4`)                                                     |

---

## 5. Team Topology, Roles & Decision Governance

This plan structures delivery around clear architectural boundaries (`Owner Seam`) so Platform Engineering, Backend/Realtime, and parallel UI workstreams can execute cleanly without blocking one another.

### Roles & Ownership Model

- **Product Owner / Project Lead:** Owns wireframes, stage scope gates ("not in M2/M3/V1"), milestone acceptance on real devices (testing behavior, not reviewing code), and pilot region coordination.
- **Lead Architect ("Code Q"):** Owns monorepo integrity (`packages/*`, `apps/api`), Phase 0 ADRs, AI tooling rules (`AGENTS.md`), and final PR review on schema/auth/shared-package changes. Protected from writing routine UI screens.
- **UX / UI Lead:** Owns the "Gloom Mode" & daylight design system (`EPIC-M0-4`), wireframe refinement for the 4-tab V1 layout, responsive Mobile + Web layout patterns, and design-review consistency across feature PRs.
- **Platform Engineering Workstream Lead / Owner _(Seeking/Assigning Dedicated Owner)_:** Owns foundational plumbing end-to-end (`EPIC-M0-1`, `EPIC-M0-3`, `EPIC-M0-5`: Expo universal scaffold, PKCE deep-links, EAS Staging/Prod build pipelines, and Staging environment wiring) alongside Code Q.
- **Backend / Realtime Workstream Lead / Owner _(Seeking/Assigning Dedicated Owner)_:** Owns Commz & Unified Push backend architecture and delivery (`ADR-0009`, `EPIC-M2-1`: channels, `#event_mumblechatter`, global DMs, push pipeline, and multi-instance Cloud Run scaling).
- **Volunteer Devs (Using AI Tools):** Own loosely coupled vertical slices with clear specs and wireframe references (Home Hub, Map/Cal views, Profile/Personal Stats Snapshot, FNG Intro/App Help, and post-GA `M5` Resources/Q Planner/PAX Vault slices).
- **Regional Leader Advisory Group (Technical + Non-Technical, Slack + Band Mix):** A handful of engaged regional leaders spanning technical and non-technical backgrounds and representing both **Slack and Band** regions, embedded from `M0` onward to help define the Commz Slack/Band parity charter, give continuous workflow/UX feedback, and champion `M3` Regional Beta pilots.
- **Early QA / 5:30 AM Gloom Testers (Non-Coding Volunteers):** Test weekly Staging and Alpha/Beta builds on real iOS/Android devices and Web in pre-dawn 5:30 AM conditions, verifying usability and dark-parking-lot contrast.

### Anti-Drift Governance Rules (AI-Assisted Development)

1. **Type 1 Decisions (One-Way Doors):** Architecture, DB schemas, RBAC/privacy, Commz/Push engine, major UX shifts — settled via a **72-hour GitHub Proposal/ADR** (`Context → Options → Recommendation`), with contested items resolved at the bi-weekly standup.
2. **Type 2 Decisions (Two-Way Doors):** Component layout, local helpers, minor UI polish — decided directly by contributor + PR reviewer.
3. **"Plan Before Prompt" & Spec-First Rule:** Per [`docs/AI_GUARDRAILS.md`](../../docs/AI_GUARDRAILS.md), contributors post a concise implementation checklist on the GitHub issue and author/confirm the feature spec's acceptance criteria before generating PR code.
4. **Cadence:**
   - **Weekly 15-min Triage:** PO + Code Q + active workstream leads — clear technical blockers and promote the top ready issues.
   - **Bi-Weekly 45–60 min Team Standup:** 10 min phone/web demos, 25 min contested Type 1 decisions, 15 min issue claiming.
   - **Monthly 20–30 min SLT Check-In:** Demo working software on device, confirm policy/pilot region readiness.
