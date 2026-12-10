# Convergence — Documentation Suite & GitHub Project v2 Blueprint

> **Purpose:** Defines the exact 4-part repo-native documentation system (respecting [`durable-docs`](../../.agents/skills/durable-docs/SKILL.md), [`docs/AI_GUARDRAILS.md`](../../docs/AI_GUARDRAILS.md), [`docs/specs/README.md`](../../docs/specs/README.md), and [`docs/adr/README.md`](../../docs/adr/README.md)) and provides the operational blueprint for turning [`03-milestones-and-epics.md`](03-milestones-and-epics.md) into GitHub Milestones, Parent Epics, Sub-Issues, and a managed GitHub Project v2 board.

---

## 1. Repo-Native 4-Part Documentation Architecture

This repository enforces a strict boundary between **standing repo truth** and **upcoming roadmap plans**:

- **Roadmap & Milestone plans** live in GitHub Milestones, Epics, Issues, and this local `planning/convergence/` pack — **never** committed as unbuilt feature specs to `main`.
- **Committed docs on `main`** stay durable (`durable-docs`: present tense, zero issue/PR links, zero change history, zero references to unmerged code).

| Part                                                 | Location in Repo                                                                               | When Written & Merged                                                                                                                            | Owner                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| **1. Master PDR & Milestone/Epic Plan ("On Paper")** | Local `planning/convergence/*.md` + GitHub Project v2 / Milestones / Epics                     | Drafted now; converted into GitHub Issues & Project Board before `M0` kick-off (local files remain unmerged)                                     | PO + Code Q                 |
| **2. Architecture Decision Records (ADRs)**          | `docs/adr/0008-*.md` – `0013-*.md` (from [`docs/adr/TEMPLATE.md`](../../docs/adr/TEMPLATE.md)) | Written during **Phase 0 (`M0`) spikes** and merged via PR as each irreversible architectural fork is settled                                    | Code Q + Evaluators         |
| **3. Just-in-Time Feature Specs**                    | `docs/specs/convergence-*.md` (from [`docs/specs/README.md`](../../docs/specs/README.md))      | Written and human-approved **before** generating feature code, and **merged in the same PR** as the working feature                              | Feature Owner + PO + Code Q |
| **4. App AI Constitution & Design Tokens**           | `apps/convergence/AGENTS.md` + `apps/convergence/DESIGN_TOKENS.md`                             | Merged alongside `apps/convergence` scaffold in `EPIC-M0-3` / `EPIC-M0-4` and registered in [`.greptile/files.json`](../../.greptile/files.json) | Code Q + Design Lead        |

---

## 2. Phase 0 ADR Queue (`docs/adr/0008` – `0013`)

Currently [`docs/adr/`](../../docs/adr/) ends at `0007-attendance-type-as-a-column.md`. Number Convergence foundational decisions sequentially starting at `0008`:

| ADR        | Working Title                                 | Core Decision / Undecided Options to Evaluate                                                                                                                                                                                                                                                                                                               | Primary Evaluation Criteria                                                                                                                                                                                                   | Target Owner                           |
| ---------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| **`0008`** | `convergence-universal-client-stack`          | Validate single Expo universal app (`apps/convergence`: React Native + Expo Web + Expo Router) vs. splitting mobile/web, plus Metro + `pnpm` workspace resolution and universal styling library (NativeWind / Tamagui / StyleSheet tokens).                                                                                                                 | Monorepo `pnpm` compatibility, 5:30 AM Gloom Mode token parity across iOS/Android/Web, bundle speed, AI-agent TypeScript ergonomics                                                                                           | Code Q + `M0` Spike Lead               |
| **`0009`** | `convergence-commz-and-push-architecture`     | **Undecided Fork:** Compare **(A)** F3-native Postgres + `packages/api` oRPC + stateless realtime pub-sub (Redis/Valkey + WS/SSE gateway), **(B)** Self-hosted Matrix (Synapse/Dendrite) or Mattermost, vs. **(C)** Managed Chat SDK (Stream, etc.), paired with one **Unified Push Pipeline** (Expo Push / FCM / APNs + Web Push).                         | Integration with 6-tier `orgs` RBAC, `#event_mumblechatter` attendance joins, FNG single-Preblast exception, Cloud Run multi-instance statelessness, moderation/UGC tools, 300+-region nonprofit TCO & operational simplicity | Code Q + PO + Backend Leads            |
| **`0010`** | `convergence-ecosystem-data-consolidation`    | **Undecided Fork:** Audit **The Codex** (unmigrated `codex_*` models in [`packages/db-python`](../../packages/db-python/f3_data_models/models.py)), **PAX Vault** stats/leaderboards ([`apps/analytics`](../../apps/analytics/)), and **Digital Weinke** — decide native Postgres + `packages/api` oRPC consolidation vs. external REST/Parquet federation. | Offline mobile bundle support, query cost at national scale (`docs/AI_GUARDRAILS.md`), long-term sunsetting of standalone apps, duplication risk                                                                              | Code Q + Analytics / Codex Maintainers |
| **`0011`** | `convergence-offline-caching-and-sync`        | Define local persistence layer (TanStack Query persisted to MMKV / `expo-sqlite` + IndexedDB on Web), offline Q-plan/Codex/QSource sync cadence, and optimistic HC/Backblast write queue reconciliation.                                                                                                                                                    | 05:30 AM dead-zone reliability, conflict behavior when 2 Qs/Site Qs edit a workout, storage encryption for cached roster data                                                                                                 | Code Q                                 |
| **`0012`** | `convergence-event-rbac-and-fng-verification` | Close [ADR 0006](../../docs/adr/0006-first-party-app-acts-for-a-user.md) API gaps: formalize Q / Co-Q / AO Site Q permissions (`packages/api`), block self-assignment of `co_q`, define private `q_plan` field security, and lock the **FNG auto-approval + single HC'd Preblast thread** security boundary.                                                | Zero privilege escalation across orgs, clear RBAC matrix testable in Vitest, audited Emergency Contact access rules                                                                                                           | Code Q + PO                            |
| **`0013`** | `convergence-one-way-slack-cutover`           | Define `region_settings` (with explicit IANA `timezone`), `preblast_posted_at`/`backblast_posted_at` dual-read compatibility with `preblast_ts`/`backblast_ts`, `comm_mode` cutover state machine, PAX email-claim/merge protocol, and Slackbot write-freeze enforcement.                                                                                   | Zero data loss of historical attendance/badges, clean reversible staging dry-runs, zero dual-brain Slack/Convergence writes post-cutover                                                                                      | Code Q + Slackbot Maintainers          |

---

## 3. Just-in-Time Feature Spec Queue (`docs/specs/convergence-*.md`)

Per [`docs/specs/README.md`](../../docs/specs/README.md), every feature spec uses the repo's 8-section template (`Summary`, `Context & links`, `User stories`, `AC-1..N`, `Roles & authorization (RBAC)`, `Out of scope`, `Critical-path test cases`, `Observability`) and **merges with its implementation PR** — never ahead of code.

| Milestone | Planned Spec Slug                                  | Primary Modules & Critical RBAC Assertions                                                                                |
| --------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `M0`      | `docs/specs/convergence-sso-session.md`            | PKCE login/logout, serialized refresh-token rotation, sign-out (`personalUserProcedure`)                                  |
| `M1`      | `docs/specs/convergence-event-blast-rbac.md`       | Q / Co-Q / Site Q permissions, private `q_plan` redaction, atomic `backblast.submit`, GCS media                           |
| `M1`      | `docs/specs/convergence-onboarding-fng.md`         | Unauthenticated Map/Cal skip, FNG signup (`PENDING_APPROVAL`), Backblast auto-approval, Admin approval fallback           |
| `M1`      | `docs/specs/convergence-home-announcements.md`     | SLT announcement publish (`Permission.MessagesSend` + org check), read cursors, reactions, Special Events                 |
| `M1`      | `docs/specs/convergence-map-calendar-hc.md`        | Map/Cal view toggle persistence, filters, Open Q claim, HC toggle, quick `+ AO` handoff                                   |
| `M1`      | `docs/specs/convergence-emergency-safety.md`       | Self-edit emergency contact + audited Q/Site-Q/Admin lookup with mandatory PAX alert email & downrange opt-in guard       |
| `M2`      | `docs/specs/convergence-commz-channels-threads.md` | Core/Topic/AO rooms, `#event_mumblechatter` `My Events` filter, **FNG single HC'd-Preblast exception**, `@channel` policy |
| `M2`      | `docs/specs/convergence-commz-global-dms.md`       | Cross-region 1:1 & group DMs, `Name (Region)` formatting, blocklist enforcement                                           |
| `M2`      | `docs/specs/convergence-ugc-moderation-push.md`    | Report content, Block user, ToS gate, SLT moderation queue, unified push rules                                            |
| `M3`      | `docs/specs/convergence-region-cutover.md`         | One-way Slack config/timezone import, PAX email-claim/merge, Slackbot freeze guard, decoupled reminders & badge awards    |
| `M4`      | `docs/specs/convergence-org-hierarchy-commz.md`    | Multi-region Downrange subscriptions + `Area`/`Territory`/`Sector`/`Nation` rooms (`@channel` hard-disabled)              |
| `M4`      | `docs/specs/convergence-resources-q-builder.md`    | Offline Codex search, QSource/LDP reader, Q Builder templates, Live Gloom Runner → Backblast pre-fill                     |
| `M4`      | `docs/specs/convergence-pax-vault-stats.md`        | Personal MTD/YTD/ALL summaries, Backblast log, trend charts, badges progress, Region/AO leaderboards                      |
| `M5`      | `docs/specs/convergence-slack-zip-importer.md`     | Idempotent `.zip` channel archive import & Admin progress status                                                          |

---

## 4. Monorepo Wiring Checklist (When `apps/convergence` Is Created in `M0`)

Complete every item below in the `M0` scaffolding PRs so CI, commit hooks, code review bots, and release automation stay consistent with [`AGENTS.md`](../../AGENTS.md) and [`docs/RELEASE_PROCESS.md`](../../docs/RELEASE_PROCESS.md#adding-a-new-app-to-release-please):

1. **API & Shared Constants:**
   - Add `Client.F3_CONVERGENCE = "f3-convergence"` in [`packages/shared/src/common/enums.ts`](../../packages/shared/src/common/enums.ts).
   - Add `Client.F3_CONVERGENCE` to `isOrpcClient` in [`apps/api/src/handler.ts`](../../apps/api/src/handler.ts).
   - Register `f3-convergence-mobile` and `f3-convergence-web` OAuth client IDs in `apps/auth` and `AUTH_TRUSTED_CLIENT_IDS` on `apps/api`.
2. **Repo Governance & AI Tooling:**
   - Add `"convergence"` to `scope-enum` in [`commitlint.config.mjs`](../../commitlint.config.mjs).
   - Author `apps/convergence/AGENTS.md` (Expo/RN rules, Gloom Mode token usage, offline query rules, no `console.*` in production code, auth refresh mutex warning) and add it to [`.greptile/files.json`](../../.greptile/files.json) (`pnpm lint` runs `scripts/check-review-links.mjs`, which fails if a nested `AGENTS.md` is missing from Greptile's list).
   - Author `apps/convergence/DESIGN_TOKENS.md` alongside `EPIC-M0-4`.
3. **Release, Local Ports & Issue Routing:**
   - Add local Convergence port defaults to [`scripts/lib/local-ports.sh`](../../scripts/lib/local-ports.sh) if serving web locally in slotted worktrees.
   - Add `Convergence (apps/convergence)` to [`.github/ISSUE_TEMPLATE/bug_report.yml`](../../.github/ISSUE_TEMPLATE/bug_report.yml), [`.github/ISSUE_TEMPLATE/feature_request.yml`](../../.github/ISSUE_TEMPLATE/feature_request.yml), [`.github/workflows/label-issues-by-app.yml`](../../.github/workflows/label-issues-by-app.yml), and the F3-Nation GitHub Org `App` issue field.
   - Add Convergence entries to [`release-please-config.json`](../../release-please-config.json), [`.release-please-manifest.json`](../../.release-please-manifest.json), and EAS / Web deploy workflows when ready to cut versioned releases.

---

## 5. GitHub Project v2 & Issue Conversion Blueprint

When you are ready to convert [`03-milestones-and-epics.md`](03-milestones-and-epics.md) into live GitHub tracking objects, follow the repository's exact rules in [`AGENTS.md`](../../AGENTS.md#writing-to-github) and [`.agents/skills/issue-triage/SKILL.md`](../../.agents/skills/issue-triage/SKILL.md).

### 5.1 GitHub Project v2 Board Setup

- **Status Columns:**
  1. `Backlog`
  2. `Needs ADR / Spec` _(blocked on Phase 0 ADR or unapproved `docs/specs/` acceptance criteria)_
  3. `Ready for Dev` _(ADR/Spec settled, wireframe linked, 3-bullet DoD complete)_
  4. `In Progress`
  5. `In Review`
  6. `Done`
- **Custom Project Fields (on top of Org `Type`, `Priority`, `Effort`, `App`):**
  - `Stage` (`Stage 1: Alpha`, `Stage 2: Regional Beta`, `Stage 3: Countrywide GA`, `Stage 4: Fast Follow`, `Stage 5: Future State`)
  - `Milestone` (`M0`..`M6`, also synced to GitHub Repository Milestones)
  - `Owner Seam` (`Code Q`, `Platform Engineering`, `Backend / Realtime`, `Volunteer`, `PO / Ops`, `QA`)
- **Recommended Saved Views:**
  1. **Active Milestone Kanban** (filtered to current Milestone, grouped by `Status`)
  2. **Roadmap by Stage & Milestone** (Roadmap / Table view showing `M0`–`M6` Epics)
  3. **Volunteer Pick-Up Queue** (`Status = Ready for Dev` AND `Owner Seam = Volunteer` or label `good first issue`)
  4. **Needs Decision / Blocked** (`Status = Needs ADR / Spec` + open ADRs)
  5. **Platform & Backend Workstreams View** (`Owner Seam in [Platform Engineering, Backend / Realtime]` — isolates self-contained foundational and Commz deliverables)

### 5.2 Repo-Compliant Issue & Epic Creation Protocol

1. **Pre-Flight Check:** Always verify GitHub CLI connectivity and write access first:
   ```bash
   bash scripts/gh-check.sh --require-write
   ```
2. **Inspect Live Org Triage Options:** Never guess org field names from memory; run:
   ```bash
   bash .agents/skills/issue-triage/scripts/issue-fields.sh options
   ```
   _(If `Convergence` is not yet listed under `App`, add it at the org level or leave `App` unset until added per `issue-triage` rules rather than substituting a neighboring app.)_
3. **Create GitHub Repository Milestones (`M0`–`M6`)** matching the exact milestone names and exit gates from [`03-milestones-and-epics.md`](03-milestones-and-epics.md).
4. **Create Parent Epics & Link Child Sub-Issues:**
   - Open one issue per Epic with links to the relevant wireframes and acceptance gates, ending the body with `_written by <model_name>_`.
   - Set its native GitHub Issue Type to `Epic` and attach child sub-issues using the REST sub-issues endpoint (`POST .../issues/<parent_number>/sub_issues` with the child issue's numeric `id`, not its issue number, per [`AGENTS.md`](../../AGENTS.md#filing-issues)).
5. **Triage & `good first issue` Discipline:**
   - Apply `Type` (`Epic`, `Story`, `Task`, `Bug`, `Discussion`), `Priority`, `Effort`, and `App` via `issue-fields.sh set` / `apply`.
   - Apply the `good first issue` label **strictly** only when **every** condition in [`.agents/skills/issue-triage/SKILL.md`](../../.agents/skills/issue-triage/SKILL.md#good-first-issue) holds: `Effort = Low`, `Type` is `Bug`/`Story`/`Task`, exact files/screens and expected output are specified, zero auth/RBAC/migrations/CI/secrets scope, testable in local Docker without Staging/Prod access, and no unfinished blockers. _(Most `M0`/`M1` backend work fails GFI; UI slices like `EPIC-M3-3` starter help/Q-tips cards are prime GFI candidates once `apps/convergence` exists.)_
