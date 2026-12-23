# Convergence — Documentation Suite & GitHub Project v2 Blueprint

> **Purpose:** Defines the exact 4-part repo-native documentation system (respecting [`durable-docs`](../../.agents/skills/durable-docs/SKILL.md), [`docs/AI_GUARDRAILS.md`](../../docs/AI_GUARDRAILS.md), [`docs/specs/README.md`](../../docs/specs/README.md), and [`docs/adr/README.md`](../../docs/adr/README.md)) and provides the operational blueprint for turning [`03-milestones-and-epics.md`](03-milestones-and-epics.md) into GitHub Milestones, Parent Epics, Sub-Issues, and a managed GitHub Project v2 board.

---

## 1. Repo-Native 4-Part Documentation Architecture

This repository enforces a strict boundary between **standing repo truth** and **upcoming roadmap plans**:

- **Roadmap & Milestone plans** live in GitHub Milestones, Epics, Issues, and this local `planning/convergence/` pack — **never** committed as unbuilt feature specs to `main`.
- **Committed docs on `main`** stay durable (`durable-docs`: present tense, zero issue/PR links, zero change history, zero references to unmerged code).

| Part                                                 | Location in Repo                                                                               | When Written & Merged                                                                                                                                              | Owner                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| **1. Master PDR & Milestone/Epic Plan ("On Paper")** | Local `planning/convergence/*.md`, HTML decks, & `planning/convergence/wireframes/*.html`      | Drafted now; converted into GitHub Issues & Project Board before `M0` kick-off (local files remain unmerged)                                                       | PO + Code Q                 |
| **2. Architecture Decision Records (ADRs)**          | `docs/adr/0008-*.md` – `0011-*.md` (from [`docs/adr/TEMPLATE.md`](../../docs/adr/TEMPLATE.md)) | Written during **Phase 0 (`M0`) spikes** and merged via PR as each irreversible architectural fork is settled                                                      | Code Q + Workstream Leads   |
| **3. Just-in-Time Feature Specs**                    | `docs/specs/convergence-*.md` (from [`docs/specs/README.md`](../../docs/specs/README.md))      | Written and human-approved **before** generating feature code, **merged in the same PR** as the feature, and registered in `.greptile/files.json`                  | Feature Owner + PO + Code Q |
| **4. App AI Constitution & Design Tokens**           | `apps/convergence/AGENTS.md` + `apps/convergence/DESIGN_TOKENS.md`                             | Merged alongside `apps/convergence` scaffold (`EPIC-M0-3`) and Gloom Mode tokens (`EPIC-M0-4`), registered in [`.greptile/files.json`](../../.greptile/files.json) | Code Q + UX / UI Lead       |

---

## 2. Phase 0 ADR Queue (`docs/adr/0008` – `0011`) + Deferred `M5` ADRs

Currently [`docs/adr/`](../../docs/adr/) ends at `0007-attendance-type-as-a-column.md`. Phase 0 captures the **4 foundational decisions** needed for V1 (`0008`–`0011`):

| ADR        | Working Title                                 | Core Decision / Undecided Options to Evaluate                                                                                                                                                                                                                                                                                                                                      | Primary Evaluation Criteria                                                                                                                                                                                                                                         | Target Owner                                         |
| ---------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **`0008`** | `convergence-universal-client-stack`          | Validate single Expo universal app (`apps/convergence`: React Native + Expo Web + Expo Router) vs. splitting mobile/web, plus Metro + `pnpm` workspace resolution, universal styling library (NativeWind / Tamagui / StyleSheet tokens), and the 4-tab V1 nav shell extensible to 5 tabs in `M5`.                                                                                  | Monorepo `pnpm` compatibility, 5:30 AM Gloom Mode token parity across iOS/Android/Web, bundle speed, AI-agent TypeScript ergonomics, Staging vs. Prod build variants                                                                                                | Code Q + Platform Engineering Lead                   |
| **`0009`** | `convergence-commz-and-push-architecture`     | **Sole Phase 0 Undecided Backend Fork (informed by `M0` Commz Slack/Band Parity Charter):** Compare **(A)** F3-native Postgres + `packages/api` oRPC + stateless realtime pub-sub (Redis/Valkey + WS/SSE gateway), **(B)** Self-hosted Matrix (Synapse/Dendrite) or Mattermost, vs. **(C)** Managed Chat SDK (Stream, etc.), paired with one **Unified Push Pipeline**.            | Parity with agreed Slack/Band scope (search, rich text, polls/albums, attachments, integrations/bots), 6-tier `orgs` RBAC, `#event_mumblechatter` attendance joins, FNG single-Preblast exception, Cloud Run statelessness, isolated Staging support, nonprofit TCO | Code Q + PO + Backend/Realtime Lead + Advisory Group |
| **`0010`** | `convergence-event-rbac-and-fng-verification` | Close [ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md) API gaps: formalize Q / Co-Q / AO Site Q permissions (`packages/api`), block self-assignment of `co_q`, govern audited emergency lookup rules, and lock the **FNG auto-approval + single HC'd Preblast thread** security boundary.                                                                        | Zero privilege escalation across orgs, clear RBAC matrix testable in Vitest, audited Emergency Contact access rules                                                                                                                                                 | Code Q + PO                                          |
| **`0011`** | `convergence-region-cutover-and-onboarding`   | Define `region_settings` (with explicit IANA `timezone`), `preblast_posted_at`/`backblast_posted_at` dual-read compatibility with `preblast_ts`/`backblast_ts`, `comm_mode` state machine supporting **both** Slack one-way cutover and Band/non-Slack provisioning (with zero `slack_spaces` requirement), PAX email-claim/merge protocol, and Slackbot write-freeze enforcement. | Zero data loss of historical attendance/badges, clean reversible Staging dry-runs for both Slack & Band regions, zero dual-brain Slack/Convergence writes post-cutover                                                                                              | Code Q + Slackbot Maintainers + Advisory Group       |

> [!NOTE]
> **Deferred `M5` ADRs (Drafted Only When Prioritized Closer to GA):**
>
> 1. **`M5` Ecosystem Data Consolidation ADR:** Audit **The Codex** (unmigrated `codex_*` models in [`packages/db-python`](../../packages/db-python/f3_data_models/models.py)) and national **PAX Vault** trend charts/leaderboards ([`apps/analytics`](../../apps/analytics/)) to choose native Postgres/oRPC consolidation vs. REST/Parquet federation when `EPIC-M5-2` and `EPIC-M5-4` are scheduled.
> 2. **`M5` Offline Field Mode & Local Sync ADR:** Define persisted local cache encryption, conflict resolution, and mutation replay before `EPIC-M5-12` (`Optional Offline-First Field Mode`).

---

## 3. Just-in-Time Feature Spec Queue (`docs/specs/convergence-*.md`)

Per [`docs/specs/README.md`](../../docs/specs/README.md), every feature spec uses the repo's 8-section template (`Summary`, `Context & links`, `User stories`, `AC-1..N`, `Roles & authorization (RBAC)`, `Out of scope`, `Critical-path test cases`, `Observability`), **merges with its implementation PR** (never ahead of code), and is added to [`.greptile/files.json`](../../.greptile/files.json) in the same PR so `scripts/check-review-links.mjs` (`pnpm lint`) passes.

| Milestone | Planned Spec Slug                                   | Primary Modules & Critical RBAC Assertions                                                                                                           |
| --------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `M0`      | `docs/specs/convergence-sso-session.md`             | PKCE login/logout, serialized refresh-token rotation, sign-out (`personalUserProcedure`)                                                             |
| `M1`      | `docs/specs/convergence-event-blast-rbac.md`        | Q / Co-Q / Site Q permissions, public Preblast (`recommended_gear` + notes), atomic `backblast.submit`, GCS media                                    |
| `M1`      | `docs/specs/convergence-onboarding-fng.md`          | Unauthenticated Map/Cal skip, FNG signup (`PENDING_APPROVAL`), Backblast auto-approval, Admin approval fallback                                      |
| `M1`      | `docs/specs/convergence-home-announcements.md`      | SLT announcement publish (`Permission.MessagesSend` + org check), read cursors, reactions, Special Events                                            |
| `M1`      | `docs/specs/convergence-map-calendar-hc.md`         | Map/Cal view toggle persistence, filters, Open Q claim, HC toggle, quick `+ AO` handoff                                                              |
| `M1`      | `docs/specs/convergence-emergency-safety.md`        | Self-edit emergency contact + audited Q/Site-Q/Admin lookup with mandatory PAX alert email & downrange opt-in guard                                  |
| `M2`      | `docs/specs/convergence-commz-channels-threads.md`  | Core/Topic/AO rooms, `#event_mumblechatter` `My Events` filter, **FNG single HC'd-Preblast exception**, `@channel` policy                            |
| `M2`      | `docs/specs/convergence-commz-global-dms.md`        | Cross-region 1:1 & group DMs, `Name (Region)` formatting, blocklist enforcement                                                                      |
| `M2`      | `docs/specs/convergence-ugc-moderation-push.md`     | Report content, Block user, ToS gate, SLT moderation queue, unified push rules                                                                       |
| `M3`      | `docs/specs/convergence-region-cutover.md`          | One-way Slack config/timezone import + Band/non-Slack provisioning, PAX email-claim/merge, Slackbot freeze guard, decoupled reminders & badge awards |
| `M3`      | `docs/specs/convergence-pax-personal-stats.md`      | Signed-in PAX `MTD`/`YTD`/`ALL-TIME` summary snapshot & Recent Backblast History (`user_id`-scoped) + outbound `pax-vault.f3nation.com` links        |
| `M4`      | `docs/specs/convergence-org-hierarchy-commz.md`     | Multi-region Downrange subscriptions + `Area`/`Territory`/`Sector`/`Nation` rooms (`@channel` hard-disabled)                                         |
| `M5`      | `docs/specs/convergence-slack-zip-importer.md`      | Idempotent `.zip` channel archive import & Admin progress status _(all `M5` specs drafted only when prioritized closer to GA launch)_                |
| `M5`      | `docs/specs/convergence-resources-codex-qsource.md` | 5th `Resources` tab (`RES-01`), Searchable Codex (`RES-05`), and QSource/LDP Reader (`RES-02`) _(drafted only when `EPIC-M5-2` is prioritized)_      |
| `M5`      | `docs/specs/convergence-q-planner-runner.md`        | Private `q_plan` RBAC redaction, `📖 Open` Field View, Q-Tips/Anatomy, Q Builder templates, Live Gloom Runner & Print Weinke (`EPIC-M5-3`)           |
| `M5`      | `docs/specs/convergence-pax-vault-analytics.md`     | Interactive Posting Cadence Trend Charts (`PROF-02`), Activity Badges Progress UI (`PROF-03`), & Region Leaderboards (`PROF-04`) (`EPIC-M5-4`)       |
| `M5`      | `docs/specs/convergence-offline-field-mode.md`      | Optional local cache persistence, downloadable content packs, and queued mutation sync _(drafted only if `EPIC-M5-12` is prioritized)_               |

---

## 4. Monorepo & Full-Stack Staging Wiring Checklist (`M0`)

Complete every item below in the `M0` scaffolding PRs so CI, Staging parity, commit hooks, code review bots, and release automation stay consistent with [`AGENTS.md`](../../AGENTS.md), [`docs/GCP_APP_SETUP.md`](../../docs/GCP_APP_SETUP.md), [`docs/STAGING_REFRESH.md`](../../docs/STAGING_REFRESH.md), and [`docs/RELEASE_PROCESS.md`](../../docs/RELEASE_PROCESS.md#adding-a-new-app-to-release-please):

1. **API & Shared Constants:**
   - Add `Client.F3_CONVERGENCE = "f3-convergence"` in [`packages/shared/src/common/enums.ts`](../../packages/shared/src/common/enums.ts).
   - Add `Client.F3_CONVERGENCE` to `isOrpcClient` in [`apps/api/src/handler.ts`](../../apps/api/src/handler.ts).
   - Register `f3-convergence-mobile` and `f3-convergence-web` OAuth client IDs in **both Staging (`staging.auth`) and Production (`auth`)**, and whitelist them in `AUTH_TRUSTED_CLIENT_IDS` on `apps/api`.
2. **Full-Stack Staging Environment Parity:**
   - Stand up `convergence-staging` (`staging.convergence.f3nation.com`) paired with `convergence-production` per [`docs/GCP_APP_SETUP.md`](../../docs/GCP_APP_SETUP.md).
   - Configure an isolated **EAS `staging` mobile build profile** (distinct bundle/application ID and `"Convergence Staging"` display badge) targeting `staging.api.f3nation.com`, `staging.auth.f3nation.com`, sanitized Staging Postgres, staging GCS bucket, and isolated Staging Commz + Push environments so test notifications never reach production PAX.
3. **Repo Governance & AI Tooling:**
   - Add `"convergence"` to `scope-enum` in [`commitlint.config.mjs`](../../commitlint.config.mjs).
   - Author `apps/convergence/AGENTS.md` (Expo/RN rules, Gloom Mode token usage, online-first `@orpc/tanstack-query` cache rules, no `console.*` in production code, auth refresh mutex warning) and add it — along with every new `docs/specs/convergence-*.md` — to [`.greptile/files.json`](../../.greptile/files.json) (`pnpm lint` runs `scripts/check-review-links.mjs`, which fails if a nested `AGENTS.md` or spec is missing).
   - Author `apps/convergence/DESIGN_TOKENS.md` alongside `EPIC-M0-4`.
4. **Release, Local Ports & Issue Routing:**
   - Add local Convergence port defaults to [`scripts/lib/local-ports.sh`](../../scripts/lib/local-ports.sh) if serving web locally in slotted worktrees.
   - Add `Convergence (apps/convergence)` to [`.github/ISSUE_TEMPLATE/bug_report.yml`](../../.github/ISSUE_TEMPLATE/bug_report.yml), [`.github/ISSUE_TEMPLATE/feature_request.yml`](../../.github/ISSUE_TEMPLATE/feature_request.yml), [`.github/workflows/label-issues-by-app.yml`](../../.github/workflows/label-issues-by-app.yml), and the F3-Nation GitHub Org `App` issue field.
   - Add Convergence entries to [`release-please-config.json`](../../release-please-config.json), [`.release-please-manifest.json`](../../.release-please-manifest.json), and EAS / Web deploy workflows when ready to cut versioned releases.

---

## 5. GitHub Project v2 & Issue Conversion Blueprint

When you are ready to convert [`03-milestones-and-epics.md`](03-milestones-and-epics.md) into live GitHub tracking objects, follow the repository's exact rules in [`AGENTS.md`](../../AGENTS.md#writing-to-github) and [`.agents/skills/issue-triage/SKILL.md`](../../.agents/skills/issue-triage/SKILL.md).

### 5.1 GitHub Project v2 Board Setup

- **Status Columns:**
  1. `Backlog`
  2. `Needs ADR / Spec` _(blocked on Phase 0 ADR, an open pre-Convergence gate, or unapproved `docs/specs/` acceptance criteria)_
  3. `Ready for Dev` _(ADR/Spec settled, wireframe linked, 3-bullet DoD complete)_
  4. `In Progress`
  5. `In Review`
  6. `Done`
- **Custom & Native Project Fields (on top of Org `Type`, `Priority`, `Effort`, `App`):**
  - `Stage` (`Stage 1: Alpha`, `Stage 2: Regional Beta`, `Stage 3: Countrywide GA`, `Stage 4: Ideal Future State`)
  - `Milestone` (`M0`..`M5`, also synced to GitHub Repository Milestones)
  - `Owner Seam` (`Code Q`, `UX / UI`, `Platform Engineering`, `Backend / Realtime`, `Volunteer Dev`, `Advisory Group`, `PO / Ops`, `QA`)
  - `Start Date` & `Target Date` (date fields powering the native Roadmap timeline view)
  - `Sub-issues progress` (built-in rollup field displaying `completed / total` and `%` progress bars on every `Epic`)
- **Convergence Labels:**
  - **`cvg 1.0`**: required for the 1.0 release (`M0`–`M4`). It covers the pre-Convergence gates and any other existing issue 1.0 depends on. Apply it to the existing monorepo prerequisite epics and their child issues (`apps/auth` cleanup, `packages/api` permission-based authorization rollout, `apps/slackbot` shared-table API migration) and pull those existing issues onto the Convergence Project v2 board (no duplicate tracking issues needed).
  - **`cvg future`**: eventually needed for Convergence, but not for 1.0. An issue carries one of the two labels, never both.
- **Recommended Saved Views:**
  1. **Executive Roadmap (Epics Only)** (Roadmap layout filtered strictly to `Type = Epic`, plotted on `Start Date` / `Target Date`, displaying `Sub-issues progress` bars, grouped by `Stage`, and color-coded by `Status` or `Priority`)
  2. **Active Milestone Kanban** (Board layout filtered to the current Milestone, grouped by `Status`)
  3. **Volunteer Pick-Up Queue** (`Status = Ready for Dev` AND `Owner Seam = Volunteer Dev` or label `good first issue`)
  4. **Needs Decision / Pre-Dependencies** (`Status = Needs ADR / Spec` OR label `cvg 1.0` with `Type = Epic`, which surfaces the gate epics without listing every 1.0 issue)
  5. **Platform & Backend Workstreams View** (`Owner Seam in [Platform Engineering, Backend / Realtime]` — isolates self-contained foundational and Commz deliverables)

### 5.2 Executive Visibility & Reporting Cadence (No Commercial Tools Required)

Staying natively on **GitHub Issues + GitHub Projects v2** avoids multi-tool login friction for volunteers and keeps the repo's AI skills (`implement-issue`, `issue-triage`, `deliver-issue`) connected to a single source of truth, while verified 501(c)(3) organizations can also claim free GitHub Team perks via **GitHub for Nonprofits**:

- **Monthly SLT Briefing via Native Status Updates:** Use the built-in **Project Status Updates** panel (`On Track`, `At Risk`, `Off Track`, `Complete`) ahead of every monthly SLT check-in to capture a short narrative of wins, active priorities, and blockers without forcing stakeholders to parse ticket boards.
- **Insights & Burn-Up Charts:** Configure native GitHub Project **Insights** charts for _Burn-up over time_, _Items by Status per Milestone_, and _Priority distribution_, while observing three built-in platform guardrails:
  1. **Do not archive completed items:** GitHub Insights omits archived or deleted items from historical chart queries, which distorts burn-up curves; keep completed issues unarchived under `Done` (use view filters instead of archiving).
  2. **Keep sub-issues uniformly sized (2–6 hours):** Because native burn-up charts count items rather than weighted story points, splitting sub-issues into consistent 2–6 hour slices keeps completion velocity curves accurate.
  3. **Track cross-epic order via `blocked by`:** GitHub's Roadmap layout does not draw visual dependency arrows between timeline bars, so record ordering constraints using native GitHub `blocked by` issue links alongside milestone grouping (including links to the pre-Convergence gate epics).
- **Zero-Login Executive Digest Escape Hatch (Optional):** If non-technical SLT stakeholders want zero-login visibility during `M1`/`M2`, add a lightweight read-only GitHub GraphQL script (or GitHub Action) that exports Milestone `%` completion, Epic `Sub-issues progress`, open Phase 0 ADRs, and top blockers to a monthly summary doc or static web view—keeping GitHub Projects v2 as the authoritative database.

### 5.3 Legacy App Support & Triage Posture During Build

Convergence V1 targets replacement of `apps/map`, `apps/me`, `apps/slackbot` (for cutover regions), and `SyncBot`, while **`The Codex` (`codex.f3nation.com`) and `PAX Vault` (`pax-vault.f3nation.com`) stay active as linked companion web apps during V1** until superseded in `M5`, and heavy org administration stays in `apps/admin` until `M5`. Issue triage across overlapping legacy apps adopts a **limited, maintenance-focused posture** during Convergence development:

- **Prioritize:** Production bugs, security/privacy fixes, reliability incidents, and `cvg 1.0` backend/API/auth cleanups that unblock Convergence.
- **Defer or Redirect:** Net-new standalone UI enhancements or overlapping feature requests on apps slated for retirement should be deferred or captured as Convergence requirements (`cvg 1.0` for `V1`, `cvg future` for `M5`) rather than built twice.

### 5.4 Repo-Compliant Issue & Epic Creation Protocol

1. **Pre-Flight Check:** Always verify GitHub CLI connectivity and write access first:
   ```bash
   bash scripts/gh-check.sh --require-write
   ```
2. **Inspect Live Org Triage Options:** Never guess org field names from memory; run:
   ```bash
   bash .agents/skills/issue-triage/scripts/issue-fields.sh options
   ```
   _(If `Convergence` is not yet listed under `App`, add it at the org level or leave `App` unset until added per `issue-triage` rules rather than substituting a neighboring app.)_
3. **Create GitHub Repository Milestones (`M0`–`M5`)** matching the exact milestone names and exit gates from [`03-milestones-and-epics.md`](03-milestones-and-epics.md), plus apply `cvg 1.0` or `cvg future` to the existing issues Convergence depends on.
4. **Create Parent Epics & Link Child Sub-Issues:**
   - Open one issue per Epic with links to the matching `planning/convergence/wireframes/*.html` prototype and acceptance gates, ending the body with `_written by <model_name>_`.
   - Set its native GitHub Issue Type to `Epic` and attach child sub-issues using the REST sub-issues endpoint (`POST .../issues/<parent_number>/sub_issues` with the child issue's numeric `id`, not its issue number, per [`AGENTS.md`](../../AGENTS.md#filing-issues)).
5. **Triage & `good first issue` Discipline:**
   - Apply `Type` (`Epic`, `Story`, `Task`, `Bug`, `Discussion`), `Priority`, `Effort`, and `App` via `issue-fields.sh set` / `apply`.
   - Apply the `good first issue` label **strictly** only when **every** condition in [`.agents/skills/issue-triage/SKILL.md`](../../.agents/skills/issue-triage/SKILL.md#good-first-issue) holds: `Effort = Low`, `Type` is `Bug`/`Story`/`Task`, exact files/screens and expected output are specified, zero auth/RBAC/migrations/CI/secrets scope, testable in local Docker without Staging/Prod access, and no unfinished blockers. _(Most `M0`/`M1` backend work fails GFI; UI slices like `EPIC-M3-3` FNG intro/App Help/outbound link cards are prime GFI candidates once `apps/convergence` exists.)_
