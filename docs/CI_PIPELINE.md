# CI Pipeline — Gate Audit

> What must pass before code reaches `main`, `staging`, and `production`, in order;
> plus the two reserved rungs (per-PR preview environments and a blocking E2E
> tier) that will be added later. This document describes the pipeline as it
> exists today — it changes when the workflows change, and any drift is a bug
> in this doc.

## The chain at a glance

```
PR opened/updated
  │
  ├─ pr-title.yml ······· Conventional-Commit PR title lint [required to merge]
  ├─ pr-release-steps.yml  PR description has a Release steps section
  ├─ pr-impact-review.yml  fails while the PR is under impact review
  │                        (re-runs when the description is edited) [required to merge]
  └─ ci.yml
       ├─ format-check ·· pnpm format (Prettier)             [required to merge]
       ├─ lint ·········· pnpm lint (ESLint)                 [required to merge]
       ├─ typecheck ····· pnpm typecheck (tsc)               [required to merge]
       ├─ build ········· pnpm build (Turbo)                 [required to merge]
       ├─ test-coverage · passes when both test jobs pass    [required to merge]
       │   ├─ test-suites ·········· pnpm test + API characterization (postgres:18)
       │   └─ test-slackbot-postgres  Slackbot suites vs disposable postgres:18
       ├─ security-audit  pnpm audit --prod --level=high    [required to merge]
       ├─ db-schema-sync · Drizzle migration drift check    [required to merge]
       ├─ docker-select · picks the images the PR affects   [advisory]
       │   └─ docker-build  app + job images (matrix)      [advisory]
       ├─ recent-package-watch · npm publish-date report    [advisory, comment]
       │
       ├─ (reserved) preview-env ·· per-PR Cloud Run deploy, opt-in label
       └─ (reserved) e2e-blocking · Playwright critical paths vs preview env
  │
merge queue ("Merge when ready"; PR + every PR queued ahead of it on main)
  ├─ pr-title.yml ······· reports green without linting (title linted on the PR)
  ├─ pr-release-steps.yml  reports green without checking (description checked on the PR)
  ├─ pr-impact-review.yml  reports green (a PR under review can't be queued)
  └─ ci.yml ············· full-workspace required checks; a failure ejects the PR
  │
merge to main (ruleset "main": PR required, merge queue required, the nine
  │            checks above required, no force-push, no deletion)
  ├─ ci.yml ············· full-workspace required checks
  ├─ docker-cache-refresh per-app GHCR cache repair/refresh
  └─ posthog-alerts.yml ·· apply alert-config changes; daily drift check files an issue
  │
release-please.yml ····· accumulates merges into per-app release PRs
  │
tag push (e.g. map@1.2.3) → deploy-<app>.yml → _deploy-cloudrun.yml
       ├─ ci-gate ······· tag must be on main, then waits for the required
       │                  CI checks matched by check-regexp on its SHA
       ├─ deploy-staging  after the staging approval: builds the image once,
       │                  pushes it, deploys Cloud Run (staging project)
       │                  [+ cache revalidate]
       ├─ plan-prod ····· apps with stacks only: publishes the prod plan's
       │                  change list before the prod approval
       └─ deploy-prod ··· needs staging success; Cloud Run (prod project)
```

## Gate-by-gate

The required checks run on `pull_request` (any target branch), on `merge_group`
(each merge-queue entry) and on `push` to `main`. Every required check needs a
`merge_group` trigger: a check that never reports on a queue entry holds the
queue until the check times out. Every job checks out with `persist-credentials: false`; Node-based jobs
use the shared `.github/actions/setup` for pnpm and Node from `.nvmrc`. The five
Turbo-backed jobs enable that action's GitHub Actions-backed remote cache;
unrelated setup callers do not start the cache server. Third-party actions are
SHA-pinned. The advisory Docker path is event-specific: PRs validate images with
read-only access to the GHCR cache, while a separate `main`-only job refreshes
it with package-write permission.

The five Turbo-backed required checks (`format-check`, `lint`, `typecheck`,
`build`, and `test-coverage` through its `test-suites` job) add `--affected` on pull requests, selecting
changed workspaces and their dependents. Their checkouts include the complete
Git history needed for the comparison. Setup pins Turbo's affected calculation
to the pull request's exact base and head SHAs, while the tasks themselves run
against GitHub's checked-out synthetic merge commit. Merge-queue runs and pushes
to `main` omit the flag and validate the full workspace from a shallow checkout. Setup also runs
the full workspace when the pull request's base/head SHAs are unavailable,
Turbo selects no runnable task for the specific gate, receives no task name,
or fails to calculate or parse the affected set — `scripts/select-turbo-scope.sh`
implements these fallbacks and `scripts/select-turbo-scope.test.sh` (run from
the `lint` job) covers each one, including that a missing SHA is caught before
Turbo ever runs rather than silently falling through to Turbo's own
default `main`-vs-`HEAD` comparison. Each gate therefore verifies that it
schedules at least one task before `--affected` is enabled. The non-Turbo
safeguards in the `lint` job (`lint:ws`, coverage-threshold validation, Python
task validation, Turbo scope-selection validation, and `lint:unused`) remain
repository-wide on every run.

The `pnpm lint` step in [`ci.yml`](../.github/workflows/ci.yml) passes Turbo a
`--concurrency` limit to reduce peak memory from simultaneous type-aware ESLint
processes on cold runs. This limits scheduling, not workspace selection: all
selected tasks still run. Local `pnpm lint` keeps Turbo's default concurrency;
pass the same `--concurrency` value as that step to match CI.

The Turbo cache adapter runs on localhost within each job and stores task
artifacts in GitHub Actions cache. Relative cache paths make cache versions
portable across runners whose temporary checkout paths differ. Docker layers
for these CI jobs live separately in GHCR, so they do not consume the Actions
cache budget. The pnpm store remains a smaller co-tenant with Turbo artifacts
in that budget and is still subject to GitHub's normal least-recently-used
eviction. Cache adapter startup is non-blocking: if it fails, Turbo runs without
remote caching rather than failing a required check and emits a workflow
warning.

Remote caching is enabled only for the five required CI checks during this
rollout. Preview and deploy workflows continue to build without this adapter so
their behavior is unchanged. A matching successful cache-enabled `test` task may be replayed
instead of re-executed; that is standard Turbo cache behavior, so post-rollout
validation should confirm useful hit rates and continue treating flaky tests as
test defects rather than relying on reruns. It should also inspect Actions cache
usage and key composition, confirm Turbo artifacts do not repeatedly evict the
pnpm store, and watch for upload throttling or rapid least-recently-used churn.
Legacy Docker cache entries from before the GHCR migration should age out; they
can be deleted manually if they create capacity pressure during the transition.

Two pieces of Turbo configuration keep that selection honest, so CI needs no
blocklist of its own:

- `packages/db-python` carries a `package.json` and `apps/slackbot` depends on
  it, mirroring the `f3-data-models` edge already declared in
  `apps/slackbot/pyproject.toml`. Without it Turbo cannot see the Python
  workspace, and a change touching both Python and TypeScript would schedule
  the TypeScript gates while silently dropping ruff, mypy, pytest, and the
  Python formatter.
- `globalDependencies` in [`turbo.json`](../turbo.json) declares shared task
  inputs that no workspace owns. They contribute to cache hashing and affected
  selection, so a change to one marks every workspace affected. `.nvmrc` is one
  because every affected job takes its Node version from it. The CI workflow
  and the Docker image list are there because Slackbot's Docker contract tests
  read them; edits to either must select those tests. The app Dockerfiles
  cover the same tests' cross-app file-existence checks.
  [`scripts/select-turbo-scope.sh`](../scripts/select-turbo-scope.sh) adds two
  guards that force full-workspace test selection without marking anything
  else affected. A deleted app Dockerfile triggers one: Turbo's package-level
  affected plan can otherwise omit the cross-app tests even though their cache
  key changes. A changed deploy workflow (`_deploy-cloudrun.yml` or
  `deploy-*.yml`), which the same contract tests read, triggers the other. As a
  global dependency it would also rebuild every Docker image and rerun every
  task.

Python tasks routed through [`scripts/python-task.sh`](../scripts/python-task.sh)
disable result caching in their per-package `turbo.json`, extending the root
configuration so shared task settings remain inherited. New wrapper tasks need
`cache: false` in their package configuration. A successful local missing-tool
skip must not hide checks after `uv` becomes available. These tasks
execute whenever selected, including in CI, while unrelated tasks retain caching.

This deliberately changes the PR guarantee: a green PR proves the workspaces
selected by Turbo's declared dependency graph, not every workspace in the
repository. The merge queue's full-workspace run tests the PR combined with
`main` and every PR queued ahead of it, so a break between combined changes
ejects the PR instead of reaching `main`. It does not catch undeclared
cross-workspace coupling: a task whose declared inputs are unchanged replays its
cached result, in the queue and on `main` alike, so a missing dependency edge
surfaces only on a cache miss. Declare the edge (a workspace dependency or the
task's `inputs`) so Turbo re-runs the dependent. A red full run on `main` still
blocks deploys until corrected. The
zero-selection and detection-failure fallbacks above protect against an empty
or unavailable affected set, but they cannot infer dependencies missing from
the graph or detect a plausible nonempty selection that differs from the
checked-out merge tree.

| #   | Gate                   | What it runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | What it catches                                                                                               | Merge-blocking (`main` ruleset) |
| --- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| 1   | `format-check`         | `pnpm format` (affected workspaces and dependents on PRs; full workspace in the merge queue and on `main`)                                                                                                                                                                                                                                                                                                                                                                         | Prettier drift                                                                                                | ✅                              |
| 2   | `lint`                 | `pnpm lint` (affected workspaces and dependents plus repository-wide safeguards on PRs; full workspace in the merge queue and on `main`)                                                                                                                                                                                                                                                                                                                                           | ESLint violations (incl. security rules)                                                                      | ✅                              |
| 3   | `typecheck`            | `pnpm typecheck` (affected workspaces and dependents on PRs; full workspace in the merge queue and on `main`)                                                                                                                                                                                                                                                                                                                                                                      | Type errors in changed workspaces and their consumers                                                         | ✅                              |
| 4   | `build`                | `pnpm build` (affected workspaces and dependents on PRs; full workspace in the merge queue and on `main`)                                                                                                                                                                                                                                                                                                                                                                          | Build breakage in changed workspaces and their consumers                                                      | ✅                              |
| 5   | `test-coverage`        | `pnpm test` for affected workspaces and dependents on PRs or the full workspace in the merge queue and on `main`, plus the full API characterization suite and the disposable PostgreSQL Slackbot suites, against `postgres:18`, in parallel jobs                                                                                                                                                                                                                                  | Unit/integration regressions and API parity drift                                                             | ✅                              |
| 6   | `security-audit`       | `pnpm audit --prod --audit-level=high`                                                                                                                                                                                                                                                                                                                                                                                                                                             | Known high/critical vulns in prod deps                                                                        | ✅                              |
| 7   | `db-schema-sync`       | Regenerates Drizzle migrations from the schema and diffs them against committed output                                                                                                                                                                                                                                                                                                                                                                                             | Schema/migration drift                                                                                        | ✅                              |
| 8   | `docker-build`         | Docker image builds for the images the PR affects (app Dockerfiles plus the Slackbot scripts and staging-refresh job images; matrix chosen by `docker-select`, `linux/amd64`, no image push, per-image GHCR layer cache)                                                                                                                                                                                                                                                           | Dockerfile-specific breakage, including the Slackbot scripts image's Python, system and Chromium dependencies | ❌ advisory                     |
| 9   | `docker-cache-refresh` | Per-app Docker validation plus GHCR layer-cache export (`main` pushes only)                                                                                                                                                                                                                                                                                                                                                                                                        | Refreshes the read-only cache consumed by PR builds                                                           | ❌ advisory                     |
| 10  | `recent-package-watch` | npm publish-time report for all workspace deps (same-repo PRs only)                                                                                                                                                                                                                                                                                                                                                                                                                | Supply-chain freshness signal — flags deps published in the last 3 days; upserts a PR comment                 | ❌ advisory                     |
| —   | `pr-title.yml`         | PR title lint (`lint-title`)                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Non-Conventional-Commit squash titles                                                                         | ✅ (separate workflow)          |
| —   | `pr-release-steps.yml` | PR description check (`release-steps`): a Release steps section that says None or lists steps                                                                                                                                                                                                                                                                                                                                                                                      | Manual release steps written where the release plan would miss them                                           | ✅ (separate workflow)          |
| —   | `pr-impact-review.yml` | `impact-review`: fails while the PR carries the `impact review` label ([impact review](PR_REVIEW_PROCESS.md#impact-review))                                                                                                                                                                                                                                                                                                                                                        | A change that needs a codeowner's decision merging without one                                                | ❌ (separate workflow)          |
| —   | `infra.yml`            | `check`: `tofu fmt -check`, then `tofu validate` in each `infra/` and `apps/*/infra/` directory with a `.tf` file and `tofu test` where it has tests, with no credentials (PRs, and pushes to `main`, touching them or `infra.yml`)                                                                                                                                                                                                                                                | OpenTofu syntax, formatting and module-test regressions                                                       | ❌ advisory (path-filtered)     |
| —   | `posthog-alerts.yml`   | Push to `main` changing `scripts/posthog/alerts.config.json` or `alerts.mjs`, and `workflow_dispatch` from `main`: `plan` then `apply`, skipping only when `main`'s tip has a newer `alerts.config.json` or `alerts.mjs` than the run (the log warns which file). An unrelated commit on `main` still applies. Daily `plan --check` on its own concurrency group opens or updates a GitHub issue on failure. Environment `posthog-production`. No `pull_request` or `merge_group`. | A re-run writing an older PostHog alert config, and live settings that no longer match the committed config   | ❌ advisory (path-filtered)     |
| —   | `pr-sandbox-test.yml`  | Started by hand from `main` for one pull request and commit: installs and starts the PR's apps on a throwaway machine and runs a reviewer's check script against them ([how it works](../.agents/skills/pr-local-test/sandbox.md)). Holds no login and can't write to `main`'s cache                                                                                                                                                                                               | Bugs a reviewer would otherwise have to look for by running someone else's code on their own computer         | ❌ started by hand              |

Local equivalents before pushing: `pnpm format`, `pnpm lint`, `pnpm typecheck`,
`pnpm build`, `pnpm test` (see [`AGENTS.md`](../AGENTS.md#build-test-and-development-commands)).

The `test-coverage` check is a small job that passes only when the jobs it
needs all succeed, so their suites run in parallel and the check takes as long
as the slowest one:

- `test-suites` runs `pnpm test` and then both API characterization legs
  against its `postgres:18` service.
- `test-slackbot-postgres` always runs every Slackbot test marked `postgres`,
  with `SLACKBOT_POSTGRES_TESTS=1`, independently of affected-workspace
  selection. A test that uses the shared database fixture without the marker
  fails collection, so it can't be left out unnoticed.
  Its `SLACKBOT_POSTGRES_IMAGE` override selects the same pinned GHCR mirror as
  the `test-suites` service. The fixture starts one container per pytest
  session and gives each test its own database, created before the test and
  dropped after it.

A new job that must gate merges joins `test-coverage`'s `needs` list instead of
becoming another required check, so the `main` ruleset stays unchanged; the
gate step checks every entry in `needs`. The job is also added to each deploy
workflow's `check-regexp` and to `rebuild-staging-refresh.yml`'s required
list. A job waiting on `needs` has no check run until it starts, and the deploy
gates wait only on checks that already exist, so without those entries a
deploy could pass its gate before `test-coverage` appears.

## Deploy pipeline (per app)

Merges to `main` don't deploy anything directly. `release-please.yml` maintains
per-app release PRs; merging one pushes a tag like `map@1.2.3`, which triggers
that app's thin `deploy-<app>.yml` caller into the shared
[`_deploy-cloudrun.yml`](../.github/workflows/_deploy-cloudrun.yml):

1. **`ci-gate`** — fails unless the tag points at a commit on `main`, then
   waits (does not re-run) for the CI checks matched by its `check-regexp` to
   succeed on the tagged SHA. That is every required check except
   `lint-title` and `release-steps`, plus the jobs in `test-coverage`'s
   `needs` (see above). Those two check PR metadata, run only on pull
   requests and so never report on a tagged commit. The gate fails if a matching check concludes anything
   other than `success` (including `failure` or `skipped`), or if no check
   matches at all. A required check that is missing on its own does not fail
   it, so redeploying a tag cut before a required check was added passes on
   the checks that ran at that commit. The same `check-regexp` appears in
   [`_deploy-cloudrun.yml`](../.github/workflows/_deploy-cloudrun.yml),
   [`_deploy-cloudrun-job.yml`](../.github/workflows/_deploy-cloudrun-job.yml)
   and [`deploy-homepage.yml`](../.github/workflows/deploy-homepage.yml), and
   is maintained separately from the `main` ruleset. Other workflows that wait
   on the required checks keep their own copies; see
   [workflow conventions](../.github/AGENTS.md#workflow-conventions) for
   keeping them in step.
2. **`deploy-staging`** — waits for a reviewer of the app's staging
   environment, then builds the deploy image once, pushes it to Artifact
   Registry and deploys it to Cloud Run in the staging project; optional
   post-deploy cache revalidation. The build is part of this job because the
   staging deploy account trusts only jobs in that environment, and each job
   in an environment with reviewers waits for its own approval.
3. **`plan-prod`** — only for an app deployed by its OpenTofu stacks: plans
   the production stack with no approval and publishes its change list in the
   run summary
   ([`infra/README.md` § App stacks and releases](../infra/README.md#app-stacks-and-releases)).
4. **`deploy-prod`** — requires staging success (and `plan-prod`'s, for an app
   with stacks), then Cloud Run in the prod project.

Deploy gates match emitted check-run names across workflows on the tagged
commit. Keep those names distinct from the CI checks matched by `check-regexp`,
so a skipped deploy check cannot replace a successful CI result and block the
gate. Reusable-workflow jobs include the caller in their check names, such as
`deploy / deploy-staging`, so a reusable job ID never collides with a CI check
of the same name.

The [Homepage workflow](../.github/workflows/deploy-homepage.yml) publishes to
GitHub Pages through `ci-check` → `build-homepage` → `deploy`. Only `deploy`
runs in the `github-pages` environment, so a release waits for a required
reviewer to approve it before anything is published. Its top-level build check
is named `build-homepage` to stay distinct from CI's `build`.

## Observations

- `docker-build` builds only the images a PR affects.
  [`scripts/select-docker-images.sh`](../scripts/select-docker-images.sh)
  compares the PR head with its merge base, as Turbo's `--affected` does, and
  selects an image when Turbo marks one of its packages affected, or when a
  changed file is one of the extra inputs its Dockerfile copies; both lists
  live in [`.github/docker-images.json`](../.github/docker-images.json). Every
  image is built when a changed file matches the selector's global-input
  pattern (build inputs several images share, such as lockfiles and toolchain
  pins, plus any Dockerfile and the selector's own inputs), when an image-list
  entry no longer names a workspace or file (reported as a warning), and when
  detection fails. A PR that no image reads (docs only, for example) skips
  `docker-build`. If `docker-select` itself fails, `docker-build` is skipped
  and the red `docker-select` check is the only signal. Adding an image means
  adding it to the image list, to `docker-cache-refresh`'s matrix and to
  `ALL_IMAGES` in
  [`test_ci_docker_build.py`](../apps/slackbot/tests/scripts/test_ci_docker_build.py).
  A Next.js app built from [`apps/Dockerfile.nextjs`](../apps/Dockerfile.nextjs)
  also goes in that test's `NEXTJS_APPS` and its deploy mapping, and its
  deploy workflow passes `app:`.
- `docker-build` is **not** in the `main` ruleset's
  required checks — an image-only breakage can merge. `docker-cache-refresh`
  reports it on the push to `main`, and the deploy's `deploy-staging` job
  fails on it at release time, after the staging approval (staging-refresh has no deploy build; only the manually run
  `rebuild-staging-refresh.yml` workflow builds it).
- The `slackbot-scripts` entry builds
  [`apps/slackbot/scripts/Dockerfile`](../apps/slackbot/scripts/Dockerfile)
  from the repository root, matching the scheduled-job release build. CI builds
  the image without running its hourly job. Its cache is separate from the
  Slackbot service image: `f3-nation-ci-cache-slackbot-scripts` is refreshed by
  the existing `main`-only cache job, while PRs only import it. The cache-refresh
  matrix builds every image, so each push to `main` validates all of them.
- PR builds receive only `packages: read`: they may import each app's shared
  GHCR cache but cannot update it. Only the `docker-cache-refresh` job on pushes
  to `main` receives `packages: write` and exports new layers. If login or cache
  import fails (including a fork PR without package access), the build retries
  without importing cache, so cache availability remains an optimization
  rather than a correctness dependency. On first rollout, PR builds may run
  uncached until the first merged `main` build creates the cache packages. Fork
  PRs without read access to the base repository's private GHCR packages remain
  uncached permanently and use the same safe fallback.
- The workflow concurrency group serializes pushes to `main`, so
  `docker-cache-refresh` writers cannot overlap on the mutable per-app tags.
  If importing or exporting an existing cache fails, the workflow attempts a
  clean repair. A failed repair emits a warning and performs one final uncached
  image validation, keeping the cache optional without hiding the outage or
  allowing a real image-build failure to pass.
- GHCR retains package versions outside this workflow. Repository maintainers
  should configure and periodically review a package retention policy; this
  workflow does not delete registry data because retention duration and
  recovery requirements are human-owned operational decisions.
- The active `main` ruleset permits squash merges only and requires the merge
  queue, with "require branches to be up to date" off: the queue tests each PR
  against current `main` instead. The squash creates a new commit SHA whose
  push-to-`main` CI run performs full-workspace validation, so deploy gates on
  that full run rather than a PR-scoped `--affected` run.
- Queue entries run `ci.yml` but not `docker-build`, which is PR-only, so an
  image breakage that appears only once two PRs combine is not caught before
  merge. The push-to-`main` `docker-cache-refresh` job (advisory) surfaces it.
- Merge-queue runs execute the PR's code in this repository, including code
  from forks, after a codeowner approves it and someone with write access
  queues it. `ci.yml` reads no
  repository secrets, and every job that runs on `merge_group` gets a
  `GITHUB_TOKEN` limited to `contents: read` and at most `packages: read`; the
  jobs with write grants (`recent-package-watch`, `docker-cache-refresh`) are
  gated to `pull_request` and `push`, so a queued fork PR can only read. Giving
  a merge-queue job a secret or a write grant gives it to every queued PR's
  code as well.
- The two reserved rungs below are the planned homes for end-to-end
  verification, which today has no rung at all.

## Reserved rungs (planned, not yet implemented)

These do not exist yet and are documented for future reference:

- **`preview-env`** — per-PR Cloud Run preview environment, opt-in via a
  `preview` label; scale-to-zero; own seeded database; torn down on PR
  close/merge plus a daily TTL reaper. Slots in as a PR job alongside the
  existing gates.
  Add the `preview-snapshot` label as well to build the database from the
  sanitized dev snapshot instead (map tables only, trimmed by
  `.github/preview/trim-snapshot.sql`, with the local seed on top), for
  reviewing map changes on real-shaped data. The blocking E2E tier fails on
  purpose while that label is on; remove it to run the tier before merge.
  The advisory tier is skipped while the label is on. The label only works
  while the published snapshot matches `main`'s schema: when `main` drops a
  table the snapshot still lists, "Build seeded database dump" fails with
  "The snapshot predates the removal of …" until a newer snapshot is
  published (see "Publishing a snapshot" in `docs/STAGING_REFRESH.md`).
- **`e2e-blocking`** — a deliberately small Playwright suite (the
  critical-path cases from each feature spec in [`docs/specs/`](specs/), plus an
  RBAC matrix) running against the preview environment, with traces/video on
  failure. Blocking: red means no merge. Everything beyond the critical paths
  runs as a separate **advisory** E2E tier that never blocks.
