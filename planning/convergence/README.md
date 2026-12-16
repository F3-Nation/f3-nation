# Convergence — Product & Delivery Overview (PDR)

> **Status:** Unmerged Local Planning Suite ("On Paper" Master Plan — source input for GitHub Milestones, Epics, Phase 0 ADRs, and a GitHub Project v2 board; not for direct commit to `main`).
> **Codename:** `Convergence` (planned workspace: `apps/convergence` in `F3-Nation/f3-nation`)
> **Target Platforms:** iOS, Android, and Web (V1); Desktop wrapper (Ideal Future State)

---

## 1. Document Suite Index

| Document                                                                                           | Purpose                                                                                                                        |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [`README.md`](README.md)                                                                           | Vision, strategic scope decisions, personas, team topology, governance, and planning assumptions                               |
| [`01-stage-feature-matrix.md`](01-stage-feature-matrix.md)                                         | 4-stage rollout matrix (`M0`–`M5`), entry/exit gates, all 36 wireframe screen allocations, and FNG policy matrix               |
| [`02-monorepo-gap-analysis.md`](02-monorepo-gap-analysis.md)                                       | Concrete reuse wins and gaps across `packages/db`, `packages/api`, `apps/auth`, `apps/slackbot`, and external apps             |
| [`03-milestones-and-epics.md`](03-milestones-and-epics.md)                                         | Mermaid dependency graph plus 6 Milestones (`M0`–`M5`) and 35 Epics with starter sub-issues and DoD                            |
| [`04-documentation-and-github-board-blueprint.md`](04-documentation-and-github-board-blueprint.md) | 4-part repo-native doc strategy (`durable-docs` compliant), Phase 0 ADR queue, feature spec queue, and GitHub Project v2 setup |

---

## 2. Vision & Strategic Goals

**Convergence** is F3 Nation's unified mobile and web platform designed to bring together the full daily lifecycle of an F3 member ("PAX") and region leadership team ("SLT") into one cohesive experience:

1. **Consistent Organization Across Regions:** Unify workouts, schedules, Hard Commits ("HCs"), Q sign-ups, Preblasts, Backblasts, announcements, and special events across all F3 regions on one platform.
2. **Helpful Resources for New & Existing PAX:** Welcome Friendly New Guys ("FNGs") with clear expectations, intro video, and starter lingo, while putting The Codex (Exicon & Lexicon), QSource, Q Tips, Q Builder, and Leadership Development Playbooks ("LDP") at every member's fingertips — including offline at 05:30 AM in parks with poor reception.
3. **Engagement Through Activity Tracking & Reporting:** Provide immediate post-workout backblast logging (`<30` seconds from the HC roster), personal posting trends, streaks, activity badges, and region leaderboards ("Data Over Vibes").
4. **Simplify Operational Burden for Region Administrators:** Replace fragmented Slack setups, custom bots, and manual scheduling workarounds with native, turnkey region communications and operations — allowing regions to execute a clean **one-way cutover off Slack** without sacrificing historical workout or badge data.

---

## 3. Core Scope Decisions & Explicit Non-Goals

Every item below reflects an aligned decision from product discovery and monorepo inspection:

### Settled Scope Decisions

- **Universal App Baseline (`apps/convergence`):** Plan around a **single universal codebase** in `apps/convergence` using **Expo (React Native + Expo Web)** targeting iOS, Android, and Web, validated first via a Phase 0 Monorepo Spike & ADR (`ADR-0008`).
- **Two Undecided Backend Architectural Forks (Gated by Phase 0 ADRs — Never Prematurely Locked):**
  1. **Commz & Unified Notification Backend (`ADR-0009`):** Wireframe tech notes sketched Matrix as one possibility, while F3's 6-tier org permissions and `#event_mumblechatter` attendance joins live in Postgres. The plan explicitly treats Commz + Push backend selection as an **M0 evaluation spike & ADR** comparing F3-native Postgres/oRPC + realtime pub-sub, self-hosted open-source chat (Matrix/Mattermost), and managed Chat SaaS/SDKs. All downstream Commz UI epics remain engine-agnostic.
  2. **Ecosystem Data Consolidation (`ADR-0010`):** Today **The Codex** (`codex.f3nation.com`), **PAX Vault** (`pax-vault.f3nation.com` fed by [`apps/analytics`](../../apps/analytics/)), and **Digital Weinke** run outside `packages/db` / `packages/api` (though [`packages/db-python`](../../packages/db-python/f3_data_models/models.py) defines unmigrated `codex_*` models). M0 includes an **Ecosystem Data Consolidation Audit & ADR** before choosing full native migration into `packages/db` + `packages/api` vs. initial API/Parquet federation.
- **One-Way Slack Cutover (Zero Bidirectional Slack Sync):** Regions cutting over from Slack do **not** run a bidirectional sync bridge (`SyncBot` / `Slackbot` live mirroring). Because `public.users` (keyed by `citext` email), `orgs`, `locations`, `events`, `event_instances`, `attendance`, `roles_x_users_x_org`, `positions_x_orgs_x_users`, and `achievements_x_users` already key on `users.id` in Cloud SQL Postgres, historical workouts, Qs, roles, and badges carry over automatically. Regional Beta (`M3`) migrates operational settings (`slack_spaces.settings` + explicit IANA `timezone` + AO channels) and reconciles PAX identities, then disables Slackbot posting for cutover regions while leaving Slack chat history as a read-only archive. Optional `.zip` chat-history import is tracked in Ideal Future State (`M5`, prioritized closer to launch).
- **Admin & Ecosystem Sunset Boundaries:**
  - Through Countrywide Launch (`M4`), heavy org/RBAC/location administration remains in [`apps/admin`](../../apps/admin/) and public SEO directories remain in [`apps/region-pages`](../../apps/region-pages/). Convergence ships day-to-day operational SLT controls (SLT announcements, Commz setup/FNG approvals, quick `+ AO` or admin handoff, and migrated region settings).
  - In **Ideal Future State (`M5`)**, Convergence Web absorbs full `apps/admin` workflows and F3 sunsets standalone frontends (`apps/map`, `apps/me`, `PAX Vault`, `The Codex`, `Digital Weinke`, `apps/slackbot`, `SyncBot`).
- **FNG Discovery & Commz Access Policy:**
  - **Unauthenticated Browsing:** Anyone can browse nearby workouts on Map/Calendar (`Skip for now: Just show workouts near me`) on both Mobile and Web without signing in.
  - **FNG Auto-Approval + Single-Preblast Exception:** Newly registered FNGs (`PENDING_APPROVAL`) are automatically verified for full Region Commz once tagged as an FNG in a published Backblast (or logged at COT), with manual Region Admin / Welcomer approval as a fallback. While still `PENDING_APPROVAL`, a verified-email FNG **may** read and comment in the **single Preblast event thread for a workout they have HC'd to** (so they can ask parking/gear questions before their first post), while all other Region channels and DMs remain locked.
- **6 Execution Milestones (`M0`–`M5`) Across 4 Development Stages:**
  - **Stage 1 (Initial Build & Alpha App Store Launches):** Split into `M0` (Spikes, ADRs & Walking Skeleton), `M1` (Core Identity, Home & Workout Loop), and `M2` (Core Commz, Push & App Store UGC Compliance tested in a sandbox region).
  - **Stage 2 (Regional Beta):** `M3` (1–3 real pilot regions executing one-way Slack cutover).
  - **Stage 3 (Initial Countrywide Launch / V1 GA):** `M4` (Self-service cutover, Downrange & Org-Hierarchy Commz, Codex, QSource/LDP, Q Builder + Live Gloom Runner, full PAX Vault charts/badges/leaderboards).
  - **Stage 4 (Ideal Future State — Post-GA Backlog, Prioritized Closer to Launch):** `M5` (Slack `.zip` importer, `Freed to Lead` + `43Feet` audio + Print Weinke, F3versary/Kotter/Monthly automations, Strava, `apps/admin` absorption & legacy sunsetting, Custom Challenges/CSAUP hubs, Desktop packaging, Wearables, Community Exicon videos & Q-School).

### Explicit Non-Goals

- **No Bidirectional Slack Sync for Cutover Regions:** Avoids dual-brain state, Slack API rate-limit fragility, and bridge maintenance debt.
- **No AI-Generated Beatdown or Backblast Co-Pilots:** Explicitly excluded from V1 through Ideal Future State to keep Q leadership and Backblast moleskin authentically peer-led.
- **No Premature Deletion of Public Web Entry Points:** Existing web apps stay online while Convergence rolls out, and all share `apps/api` so sunsetting older frontends later is purely a frontend retirement.

---

## 4. User Personas & Wireframe Journeys

| Persona                         | Primary Entry & Needs                                                                                                                                                                                                                                                                                                                                 | Wireframe Flows Covered                                                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **FNG (Friendly New Guy)**      | Discovers nearby workout without account walls; enters hospital name + emergency contact; watches 90s intro video + starter lingo; HCs to first workout and asks questions in that workout's Preblast thread; gets named at COT and unlocks Region Commz.                                                                                             | `FNG-01` – `FNG-06`, `MAP-01`, `CAL-01`, `EVT-01`, `RES-05`                                                                                             |
| **Seasoned PAX**                | Signs in via centralized F3 SSO (`auth.f3nation.com`); scans Home SLT announcements; checks weekly Calendar to HC or claim an Open Q slot; plans private Q workout (and runs it in 5:30 AM Gloom Mode); logs Backblast in `<30s`; banters in `#event_mumblechatter` / `#mumblechatter` / global DMs; tracks stats, streaks, badges, and leaderboards. | `PAX-01` – `PAX-04`, `HOME-01` – `HOME-02`, `CAL-01`, `EVT-01` – `EVT-03`, `BB-01`, `COMMZ-01` – `COMMZ-05`, `RES-01` – `RES-06`, `PROF-01` – `PROF-06` |
| **Site Q & Region SLT / Admin** | Publishes top-down SLT announcements immune to chat noise; tracks open Q slots and Q load; accesses audited Emergency Contact safety info when needed at an AO; approves FNG Commz requests (fallback); configures `@channel` rules, AO channels, and region settings; executes one-way Slack cutover.                                                | `HOME-01` – `HOME-02`, `MAP-01`, `EVT-02`, `COMMZ-06`, `PROF-04`, `PROF-05`, Regional Cutover Wizard (`M3`/`M4`)                                        |

---

## 5. Team Topology, Roles & Decision Governance

This plan structures delivery around clear architectural boundaries (`Owner Seam`) so Platform Engineering, Backend/Realtime, and parallel UI workstreams can execute cleanly without blocking one another.

### Roles & Ownership Model

- **Product Owner / Project Lead:** Owns wireframes, stage scope gates ("not in M2/M3"), milestone acceptance on real devices (testing behavior, not reviewing code), and pilot region coordination.
- **Lead Architect ("Code Q"):** Owns monorepo integrity (`packages/*`, `apps/api`), Phase 0 ADRs, AI tooling rules (`AGENTS.md`), and final PR review on schema/auth/shared-package changes. Protected from writing routine UI screens.
- **Volunteer Feature Contributors (4–5 Hobbyist Devs using AI tools):** Own loosely coupled vertical slices with clear specs and wireframe references (Home Hub, Map/Cal views, Codex/QSource Reader, Q Builder/Live Runner, Profile/PAX Vault charts & badges).
- **Early QA / 5:30 AM Gloom Tester (Non-Coding Volunteer):** Tests weekly TestFlight / Google Play Internal builds on real phones in pre-dawn outdoor conditions, verifying offline resilience and readability.
- **Platform Engineering & Backend/Realtime Workstreams (`EPIC-M0-3`, `EPIC-M0-5`, `EPIC-M2-1`):** Self-contained foundational workstreams (Expo monorepo scaffold, PKCE deep-links, offline query cache, EAS build pipelines, and the Commz/Push backend engine) structured around clear API/architecture contracts, milestone deliverables, and frequent small PRs.

### Anti-Drift Governance Rules (AI-Assisted Development)

1. **Type 1 Decisions (One-Way Doors):** Architecture, DB schemas, RBAC/privacy, Commz/Push engine, major UX shifts — settled via a **72-hour GitHub Proposal/ADR** (`Context → Options → Recommendation`), with contested items resolved at the bi-weekly standup.
2. **Type 2 Decisions (Two-Way Doors):** Component layout, local helpers, minor UI polish — decided directly by contributor + PR reviewer.
3. **"Plan Before Prompt" & Spec-First Rule:** Per [`docs/AI_GUARDRAILS.md`](../../docs/AI_GUARDRAILS.md), contributors post a concise implementation checklist on the GitHub issue and author/confirm the feature spec's acceptance criteria before generating PR code.
4. **Cadence:**
   - **Weekly 15-min Triage:** PO + Code Q + active workstream leads — clear technical blockers and promote the top ready issues.
   - **Bi-Weekly 45–60 min Team Standup:** 10 min phone/web demos, 25 min contested Type 1 decisions, 15 min issue claiming.
   - **Monthly 20–30 min SLT Check-In:** Demo working software on device, confirm policy/pilot region readiness.
