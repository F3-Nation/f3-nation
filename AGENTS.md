# Repository Guidelines

## AI-Assisted Development

Most contributors work with AI assistants. This file (`AGENTS.md`) is the
**canonical, tool-agnostic source of truth**; each assistant's own instruction
file is a thin pointer back here so guidance never drifts. When adding durable
guidance, put it in `AGENTS.md` (or `docs/` for deep topics and link it) and
keep those pointer files thin. Per-app specifics belong in that app's
`AGENTS.md`.

Writing rules are scoped by directory: each area's own `AGENTS.md`
(`apps/AGENTS.md` for the Next.js apps, `packages/api`, `packages/db`,
`apps/auth`, `apps/slackbot`, `apps/analytics`, `.github`, …) applies to the
files beneath it.

Code-review rules live in [`REVIEW.md`](REVIEW.md): review priorities,
critical checks, reviewer conduct and "do not flag" decisions. **When you
review a diff** (any assistant or tool), apply `REVIEW.md` together with the
`AGENTS.md` files above each changed file. Claude Code Review reads
`REVIEW.md` natively, and Qodo does through `enable_review_md` in
[`.pr_agent.toml`](.pr_agent.toml);
Copilot, CodeRabbit and Greptile are pointed at it by
[`.github/copilot-instructions.md`](.github/copilot-instructions.md),
[`.coderabbit.yaml`](.coderabbit.yaml) and
[`.greptile/files.json`](.greptile/files.json). `pnpm lint` runs
`scripts/check-review-links.mjs`, which fails if a `REVIEW.md` link breaks or
a nested `AGENTS.md` is missing from the Greptile list.

When writing agent guidance: short imperative bullets checkable from a diff,
each rule in one place, no version numbers or issue/PR references. Add a rule
when reviewers catch the same mistake twice, and delete rules that no longer
match the code. Leave out what a formatter fixes by itself, but keep a rule
that a lint rule or check enforces as one plain sentence: assistants in every
tool read it before they write the code, and the check only runs afterwards.
`pnpm lint` runs `scripts/check-repo-rules.mjs`, which enforces some of the
rules that can be read from file paths and contents, so a pass doesn't cover the
rest; each of its messages names the `AGENTS.md` that states the rule.

In its default instruction mode, Claude Code reads `AGENTS.md` files directly
when no `CLAUDE.md` exists, so there is no `CLAUDE.md` (a `claude-md`-only
mode would skip this file). Don't add one: a `CLAUDE.md` or `CLAUDE.local.md` in the
working directory or above it makes Claude Code skip `AGENTS.md` entirely.

Deeper guidance lives in [`docs/`](docs/) — scan the directory and read a doc's
intro to judge relevance. Two are not optional: read
[`docs/AI_GUARDRAILS.md`](docs/AI_GUARDRAILS.md) and
[`docs/AI_DEVELOPMENT_GUIDE.md`](docs/AI_DEVELOPMENT_GUIDE.md) before
security-, auth-, or reliability-sensitive work. Read the relevant
[`docs/specs/`](docs/specs/) file before feature work — specs are the source of truth for
**what** a feature does, who may do it, and how it's verified.

### Agent skills

Reusable agent skills (procedural runbooks in the
[Agent Skills](https://agentskills.io) `SKILL.md` format) live in
[`.agents/skills/`](.agents/skills/). Add or edit skills there only. Claude
Code doesn't read `.agents/`, so a `SessionStart` hook in
`.claude/settings.json` runs `.claude/scripts/sync-agent-skills.mjs` to copy
them into `.claude/skills/`, which is generated and gitignored — never commit
anything under it. Quote any skill frontmatter value that contains ` #` or
`: `: YAML drops everything after an unquoted ` #` as a comment, and an
unquoted `: ` makes YAML reject the whole frontmatter. `pnpm lint` runs
`scripts/check-skill-frontmatter.mjs` to catch both.

To implement a GitHub issue — from the issue number through to a draft pull
request — follow
[`.agents/skills/implement-issue/SKILL.md`](.agents/skills/implement-issue/SKILL.md).
To go on from there without further approvals — mark the PR ready, fix CI failures
and merge conflicts, and answer review comments until the PR is merged or closed —
follow [`.agents/skills/deliver-issue/SKILL.md`](.agents/skills/deliver-issue/SKILL.md).
Approval at `implement-issue`'s publishing gate covers those pushes and replies, and
resolving the threads `address-pr-comments` fully addressed, and nothing more: the skill
never merges or force-pushes, and changes code only for comments from repository
members, collaborators and the review apps `address-pr-comments` names.

A skill listed in [`skills-lock.json`](skills-lock.json) is vendored from an
upstream repository with the [`skills`](https://github.com/vercel-labs/skills)
CLI. Never edit its files: put repo-specific guidance in the skill that calls
it. Where a vendored skill conflicts with this file or `docs/`, the repo's
rule wins. Where it names a skill or file this repo doesn't have, or a skill
whose name matches a repo skill that does something else, skip that pointer and work from the repo's own sources: the feature spec, ADRs and the
surrounding code. `pnpm skills:update` updates every vendored skill; review the diff
like any other dependency bump. It does not undo a local edit: revert that
commit instead. Add a newly vendored skill's directory to `.prettierignore`.
The `vendored-skills` workflow opens an issue when upstream has moved or a
vendored file was edited.

When asked for a **release plan** or a **Staging test plan** for a merged
release-please PR, follow
[`.agents/skills/release/SKILL.md`](.agents/skills/release/SKILL.md)
— even if your tool does not load skills automatically. Likewise, follow
[`.agents/skills/db-migration/SKILL.md`](.agents/skills/db-migration/SKILL.md)
for any change to the database schema or migrations.

Every comment, and every line of a committed markdown file, that you write or
edit follows
[`.agents/skills/durable-docs/SKILL.md`](.agents/skills/durable-docs/SKILL.md),
even when the task isn't about docs and even if your tool does not load skills
automatically. Before each commit, check what the diff adds or changes against
its writing mode. When you review a PR, apply its review mode to every comment
and markdown line the PR adds or changes; [`REVIEW.md`](REVIEW.md) makes that
part of every review.

To review a PR with inline comments, or to test one hands-on, follow
[`.agents/skills/pr-review-inline/SKILL.md`](.agents/skills/pr-review-inline/SKILL.md)
or
[`.agents/skills/pr-local-test/SKILL.md`](.agents/skills/pr-local-test/SKILL.md).
`pr-local-test` runs the user's own PR in a local sandbox and anyone else's on a
throwaway GitHub machine. Never check out, install or run someone else's PR on
the user's computer: its code would have their files and saved logins in reach.
Who runs each of them, and when, is set by
[`docs/PR_REVIEW_PROCESS.md`](docs/PR_REVIEW_PROCESS.md).
To run both on someone else's PR in one unattended pass — wait for the review
bots, review inline, wait while the author resolves every thread, re-review and
test, and test again after a failed test — follow
[`.agents/skills/review-pr/SKILL.md`](.agents/skills/review-pr/SKILL.md).
Starting it approves everything those two skills post; it never resolves
threads, approves the PR or queues it for merging.
`pr-review-inline`'s reviewer prompts are bundled with it, so every assistant
runs the same prompts, and its `--dry-run` option reviews your own draft PR
without posting anything.

To set an issue's Type, Priority, Effort and App, decide whether it gets
the `good first issue` label or a Convergence label (`cvg 1.0`, `cvg future`),
or re-prioritize issues — one issue, or the open backlog — follow
[`.agents/skills/issue-triage/SKILL.md`](.agents/skills/issue-triage/SKILL.md),
even if your tool does not load skills automatically.

To post the report of open security advisories and their fix PRs to the
private #security-managers Slack channel, follow
[`.agents/skills/security-advisory-report/SKILL.md`](.agents/skills/security-advisory-report/SKILL.md).

To post the top `cvg 1.0` issues that are ready to pick up to the
#project-convergence Slack channel, follow
[`.agents/skills/convergence-road-report/SKILL.md`](.agents/skills/convergence-road-report/SKILL.md).

To address, respond to, or work through review feedback on a pull request,
follow
[`.agents/skills/address-pr-comments/SKILL.md`](.agents/skills/address-pr-comments/SKILL.md).

## Project Structure & Module Organization

- Deployable apps live in `apps/`, shared code in `packages/`, config in `tooling/`, Turbo generators in `turbo/`, and OpenTofu infrastructure in `infra/` ([`infra/AGENTS.md`](infra/AGENTS.md)).
- `packages/health/package.json` uses source-first entrypoints for monorepo workspace consumers and a `publishConfig` override for published `dist` artifacts. Do not remove `publishConfig` unless the workspace build orchestration guarantees `dist` artifacts exist before any consumer resolves the package.

## Environment Setup

- **Cross-platform:** All shell scripts use `#!/usr/bin/env bash` and are tested on **macOS** and **WSL 2** (Ubuntu). Windows developers must use WSL 2 — do not run scripts in native Windows shells (cmd, PowerShell). Never write macOS-only commands (`brew`, `open`, `launchctl`) or Windows-only paths without a Linux fallback.
- Node and pnpm are managed via NVM. The pnpm binary lives at `~/.nvm/versions/node/$(node --version)/bin/pnpm` under the currently active Node version. If `pnpm` is not on `PATH`, prepend that directory to `PATH` or run `. ~/.nvm/nvm.sh && nvm use` before running pnpm commands.
- The recommended local dev environment uses Docker. Run `pnpm local:setup` once after cloning; see [docs/LOCAL_DEV_DOCKER.md](docs/LOCAL_DEV_DOCKER.md) for setup instructions covering both macOS and WSL 2.

## Build, Test, and Development Commands

- **First-time setup:** `pnpm local:setup` — copies per-directory `.env` files, starts Docker services, runs migrations, and seeds the database. See [docs/LOCAL_DEV_DOCKER.md](docs/LOCAL_DEV_DOCKER.md) for the full guide.
- **Second checkout or worktree:** if your tool creates and tracks worktrees itself, let it. Otherwise run `git worktree add .claude/worktrees/<name> <branch>` from the main checkout, never into a sibling folder (`..`). A sandboxed agent can only write inside the repo; that folder is gitignored, is excluded from the Docker build context, and is where Claude Code puts its own. A skill whose worktree only lives for one run and is deleted at the end may use `/tmp` instead. Then `pnpm local:setup --slot N` (N = 1–9) gives the worktree its own ports, containers, and database so it can run next to the main one. See [Running several checkouts at once](docs/LOCAL_DEV_DOCKER.md#running-several-checkouts-at-once-git-worktrees).
- **Docker services:** `pnpm docker:up` to start (Postgres, Adminer, GCS emulator, Mailpit), `pnpm docker:down` to stop.
- Each app, and each package whose scripts load one through `with-env`, has its own `.env` file (copied from its `.env.example` by `pnpm local:setup`). Never commit `.env` files.
- Code quality: always run `pnpm lint:fix` (whole repo only; it takes no arguments) and `pnpm format:fix` (whole repo only; do not append `--filter`) to ensure your code passes all lint and formatting checks. Also run `pnpm typecheck` to validate types.
- `pnpm lint` does **not** cover dead-code detection: CI's `lint` job runs `pnpm lint` and `pnpm lint:unused` (knip) as two separate steps, so run `pnpm lint:unused` as well before pushing.
- `pnpm ci:local` chains the whole CI sequence (`format` → `lint` → `lint:unused` → `typecheck` → `build` → `test`) and is the closest local predictor of the CI gate.
- Database helpers: `pnpm db:pull`, `pnpm db:push`, and `pnpm reset-test-db`.
- Every other build/dev/test command is a standard Turborepo invocation — see the root `package.json` scripts.
- Python checks also run through pnpm/Turbo. See [How Python is checked](apps/slackbot/AGENTS.md#how-python-is-checked) for task discovery, local `uv` skips, CI behavior, and CodeQL.

## Coding Style & Naming Conventions

- Use Prettier (`@acme/prettier-config`) and ESLint (`@acme/eslint-config` base/next/react) as the source of truth.
- Name React components in PascalCase, prefix hooks with `use`, and use kebab-case for files/directories (e.g., `apps/map/src`).
- Co-locate feature-specific assets and tests near their sources (e.g., `apps/map/src/app/(feature)/`).
- Comments and docs are durable and true: no change history, issue/PR links or one-time instructions, and every factual claim (what a library throws, what calls this, a default or limit) matches the code. Rules: [`durable-docs`](.agents/skills/durable-docs/SKILL.md).
- Existing `react-hooks/refs` and `react-hooks/set-state-in-effect` violations are baselined in each workspace's `eslint-suppressions.json`. Fix them when you touch the file; never add entries (no `--suppress-rule`/`--suppress-all`); `pnpm lint` fails when a baseline grows. A stale entry fails `pnpm lint`; `pnpm lint:fix` and the pre-commit hook prune it.

## Logging

- Never `console.*`. Use the `log*` helpers (`logTrace`…`logFatal`) from
  [`@acme/logger`](packages/logger/README.md), imported via the app's
  `lib/logging`. Reserve the raw `logger` for request-scoped children
  (`logger.child({ requestId })`).
  - One carve-out: the error-reporting pipeline's own failure paths —
    `@acme/observability`, and map's browser-only `report-client-error.ts`
    (called from its error boundaries), where pino does not run. `logError` there would re-enter the reporter
    that just failed, so those sites use `console.error` deliberately and
    each says so in a comment. No other runtime code gets this exemption; see
    [`docs/OBSERVABILITY_PLAN.md`](docs/OBSERVABILITY_PLAN.md).
  - Developer/operator CLIs are not runtime code: `scripts/`,
    `tooling/scripts/`, `apps/*/scripts/`, `packages/db` CLIs (`migrate*`,
    `reset`) and `*.verify.ts` harnesses print with `console.*` and may read
    `process.env` directly.
- Signature is `(event, ctx, err)` — **`event` first**, unlike pino's native
  methods. `event` is a fixed dot-namespaced literal
  (`<area>.<feature>.<outcome>`, `snake_case` segments); per-occurrence data goes
  in `ctx`: `logError("api.rpc.handler_error", { orgId }, err)`.
- **Never log secrets or PII.**
- Details: [`docs/LOGGING.md`](docs/LOGGING.md) (primer, `LOG_LEVEL`, event
  naming), [`packages/logger/README.md`](packages/logger/README.md) (API
  reference), [`docs/AI_DEVELOPMENT_GUIDE.md`](docs/AI_DEVELOPMENT_GUIDE.md#secrets--sensitive-data)
  (what counts as sensitive).

## Docker build platform

Rules for files under `.github/` live in [`.github/AGENTS.md`](.github/AGENTS.md).

- **Set the Docker target platform at build time, not in the `Dockerfile`.** Cloud Run only runs `linux/amd64`. The app `Dockerfile` `FROM` lines must **not** pin `--platform` (BuildKit's `FromPlatformFlagConstDisallowed` lint, and it forces emulation on arm64 dev machines). Instead pass the platform at the build invocation: `platforms: linux/amd64` on `docker/build-push-action` (CI) and `--platform=linux/amd64` on `docker build` (deploy). Building a **deployable** image locally on Apple Silicon therefore requires an explicit `docker build --platform=linux/amd64 …`. Do **not** switch to `$BUILDPLATFORM` cross-builds — `sharp`'s native binaries are platform-specific and would break in the amd64 runtime.

## Scripts and operator CLIs

- JS/TS operator CLIs may use `console.*` and `process.env` (see Logging). The runtime exceptions are `apps/slackbot/scripts/*.py` (Cloud Run Job code) and `apps/slackbot/app_startup.sh`.
- Local-dev scripts in `scripts/` run on macOS bash 3.2 and WSL (no `declare -A`, `readlink -f`, `mapfile` or GNU-only flags); the `cloud-run-env*.sh` helpers require bash 4+.
- Exit non-zero on any real failure; `|| true` only for best-effort teardown. Never print secrets, DB URLs or row values.
- Install an `EXIT` trap before claiming a resource, use `mktemp` (never fixed `/tmp` paths), check a flag's value exists before `shift 2`, and resolve user-supplied relative paths against the caller's directory (`$INIT_CWD`).
- Local-dev scripts are slot-aware: derive ports and container names from `F3_*_PORT` / `F3_CONTAINER_PREFIX` (`scripts/lib/local-ports.sh`); never hard-code `f3-postgres` or `:5433`.
- Anything that listens on a developer's computer binds to `127.0.0.1`: `next dev` and `next start` scripts pass `-H 127.0.0.1`, and Docker publishes `127.0.0.1:<port>:<port>`. The default for both is every network interface, which lets any device on the same Wi-Fi in.
- Before loading an env file, clear inherited vars it's meant to supply: `dotenv` never overrides an exported var, and `source` leaves any var the file omits at its inherited value.
- A new helper with branching logic ships a paired `*.test.sh` wired into `scripts/lint.sh` that fails (not skips) when a required tool is missing in CI. A hand-run, top-to-bottom operator script may skip tests if the PR says why.
- Cloud Run env helpers (`apps/*/scripts/cloud-run-env*.sh`): pass unset optional vars to `--remove-env-vars` (`--update-env-vars` never removes keys), join values with gcloud's `^DELIM^` syntax and reject values containing the delimiter, validate the whole argument before pushing any secret or IAM binding, never rotate a secret another service shares, and require `F3_CHANNEL` / `NEXT_PUBLIC_CHANNEL` to equal `--env` before any cloud call.

## Dependencies and environment variables

- Every dependency version lives in the root `pnpm-workspace.yaml` catalog; `package.json` files use `catalog:` and internal deps `workspace:*`. Caret ranges are the default; keep lockstep families (`@better-auth/*`, `@orpc/*`) on one range. Each package declares every dependency and binary its own scripts use.
- Never downgrade a dependency, runtime or tool to satisfy a resolver; upgrade the other side. Security overrides cover the advisory's full vulnerable range, with the advisory ids in the PR. `minimumReleaseAge: 0` is intentional (the `recent-package-watch` job covers new releases).
- A Node or pnpm bump updates every pin together: `.nvmrc`, root `engines`/`packageManager` and every Dockerfile. Docker base images use `name:version@sha256:`. Major or runtime bumps list upstream behavior changes in the PR and are checked in `packages/ui` and in a built image that actually starts.
- Cloud Run services read `PORT` at runtime (it overrides a Dockerfile's `ENV PORT`); don't hard-code a port.
- Adding, renaming or removing an env var updates, in the same PR: the `env.ts` schema, `.env.example` (saying what unset does), the app's `apps/<app>/infra/` stacks if it has them or else its `.env.cloud-run.example` and `scripts/cloud-run-env.sh`, the `ci.yml` mock env, `turbo.json` (build-affecting vars in `globalEnv`, test-only vars in that task's `env`, per-commit values like `GITHUB_SHA` only in `globalPassThroughEnv`), and any doc that lists it. Prefer existing config (`F3_CHANNEL`) over a new variable. A local-dev-only switch that a package script sets (never `.env` or a deployed env) is exempt; document it in the app `README.md` and list it in `turbo.json`.
- Required production vars fail fast with no silent `localhost` fallback; URL vars use `z.url()`. `apps/api` uses `@t3-oss/env-core` with every var in `runtimeEnvStrict`; the Next apps use `@t3-oss/env-nextjs`.
- New packages use `AGPL-3.0-or-later`. Registering or removing an app or package: [`docs/RELEASE_PROCESS.md` § Adding a New App to Release Please](docs/RELEASE_PROCESS.md#adding-a-new-app-to-release-please).

## Testing Guidelines

- Use Vitest for unit and integration tests; name test files `*.test.ts[x]` and place under or near source code or in `__tests__`.
- Suites that mutate the database run against a reset test DB. `packages/api`'s Vitest global setup resets it on every run, as does `apps/api`'s characterization suite with its default target (see [`packages/api/AGENTS.md`](packages/api/AGENTS.md) and [`docs/testing.md`](docs/testing.md)); other suites need `pnpm reset-test-db` (or `pnpm -C packages/db reset-test-db`) first.
- Prefer fixtures in `apps/map/tests` or `packages/*/__mocks__` instead of live service calls.
- A test must fail if the line it guards is deleted: assert values and persisted state (not `200` or `toBeDefined()`), assert the specific error code (`rejects.toMatchObject({ code })`), and cover both sides of every guard, including a cross-org authorization case. Details and isolation rules: [`docs/testing.md` § Writing tests that can fail](docs/testing.md#writing-tests-that-can-fail).
- **Coverage thresholds ratchet upward.** `vitest.config.ts` being rewritten by a
  test run is expected — commit it. Never set `thresholds.autoUpdate` to `false`
  or delete the key, and never lower a threshold to make a suite pass; add tests
  instead. Enforced in `pnpm lint` and `pre-commit`. How coverage is measured and
  why: [`docs/testing.md`](docs/testing.md).

### Driving auth-bounded flows in local dev

Apps that require sign-in (e.g. `apps/map`, `apps/me`) authenticate via `apps/auth`, which uses email-based MFA. **No real inbox is involved** — outbound mail is caught by Mailpit (default `http://localhost:8025`; in a slotted checkout use `F3_MAILPIT_UI_PORT` from the root `.env`; started by `pnpm docker:up`), and agents drive the full sign-in flow headlessly by reading the 6-digit code from its REST API.

The full recipe lives in [`apps/auth/AGENTS.md`](apps/auth/AGENTS.md). Assistants that scan nested `AGENTS.md` files, Claude Code included, pick it up when they work under `apps/auth`.

## Commit Message Convention

This repo enforces [Conventional Commits](https://www.conventionalcommits.org/) via commitlint + Lefthook. Every commit message **must** follow:

```
<type>(<scope>): <subject>
```

**Scope is required.** The Lefthook `commit-msg` hook will reject commits that omit it or use an unrecognized scope.

### Types

Use standard Conventional Commit types: `feat`, `fix`, `chore`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `revert`.

### Scopes

The allowed scopes are the `scope-enum` array in
[`commitlint.config.mjs`](commitlint.config.mjs) — read them there rather than
from a copy that can drift. **When adding a new workspace**, add its scope to
that array.

**Multiple scopes are allowed**, separated by a comma (`,`), a slash (`/`), or a
backslash — e.g. `feat(map,api): add beatdown filter`. Every scope in the list
must be in the enum; one unrecognized entry rejects the whole message.

**Choosing a scope:**

- Use the app or package the change primarily affects (e.g., `fix(db): correct migration`)
- Use several when a change genuinely spans workspaces: `refactor(ui,map): extract shared card`
- For dependency updates: `chore(deps): bump next to 15.1`
- For CI/GitHub Actions: `ci(ci): add deploy workflow`
- For root config, monorepo tooling, or multi-package changes: `chore(repo): update turbo pipeline`
- The `main` scope is reserved for Release Please's own release commits — never hand-write it.

How a commit type drives version bumps and changelogs — including the
non-obvious rule that Release Please attributes a commit by **which files it
changed, not by its scope** — is documented in
[`docs/RELEASE_PROCESS.md`](docs/RELEASE_PROCESS.md).

## Writing to GitHub

These rules cover everything an AI assistant writes to GitHub — issues, pull requests, comments, and review replies:

- **Pre-flight:** run `bash scripts/gh-check.sh` before reading through `gh`, and `bash scripts/gh-check.sh --require-write` before writing. It confirms `gh` is signed in and can reach the repository with the access needed; set `GH_REPO=<owner>/<name>` to check a repository other than the current checkout. If it fails, show the user its message and stop. In a checkout of someone else's PR, the PR may have changed the script, so run the one on `origin/main` instead: `check="$(git show refs/remotes/origin/main:scripts/gh-check.sh)" && bash -c "$check" gh-check.sh`, with `--require-write` at the end for the write check. A CI workflow that grants its agent access through job `permissions:` skips both checks: a failed `gh` call fails the run, and the write check tests push access, which a token limited to the writes it needs doesn't have.
- **Signature:** end every issue body, PR body, and comment with `_written by <model_name>_`, exactly once, as its final line. Name the actual model or agent (`Claude Opus 5.5`, `Codex`), not a generic label like `AI`. A footer your tool adds on its own goes above it.
- **Migration label:** When opening or updating a PR, check its full diff against the base branch. If any path under `packages/db/drizzle/` changed, add the `db:migrate` label with `gh pr edit <number> --repo <owner>/<name> --add-label db:migrate`, naming the repository the PR targets. If an update leaves no such path in the diff, remove the label with `gh pr edit <number> --repo <owner>/<name> --remove-label db:migrate`. The label flags Drizzle changes for release and migration coordination: the release may need a migration, and merging the PR may mean other open migration PRs must be updated. Labels need only triage access, so try this edit even when the `--require-write` pre-flight fails for lack of push access. If GitHub refuses it (common for a PR from a fork), carry on and tell the user to ask a maintainer to change the label. Every other write still stops on a failed pre-flight.
- **Draft PRs:** open pull requests with `gh pr create --draft`; the author marks them ready for review. The hosted review apps skip drafts and start once a PR is marked ready, so work in progress doesn't use up their review runs.
- **Never resolve review threads**, except in two cases. Resolving them is the PR author's responsibility; see [`docs/PR_REVIEW_PROCESS.md`](docs/PR_REVIEW_PROCESS.md#addressing-feedback). The `address-pr-comments` skill resolves a thread it fully addressed, under the conditions in [its Step 5d](.agents/skills/address-pr-comments/SKILL.md#5d--resolve-fully-addressed-threads). A hosted review app posting as its own `[bot]` account may resolve the threads it opened, once a reply or a later commit settles them.
- **Reply to every review comment you act on**, in its thread, whether you changed code or decided not to, saying what you did and why. A suggestion accepted as is needs no why: the comment already gave it.
- **When the comment proposes specific code** (a `suggestion` block or a code snippet), open the reply with how much of it you used. A person reads every reply to close the thread and has already read the comment, so the reply holds only what they don't know yet: how much of the code went in, what you changed from it and why, and the commit. Never re-explain the problem or the suggestion; an accepted suggestion gets nothing after `Accepted as is.` but the commit and the signature:
  - `Accepted as is. Fixed in <sha>.`
  - `Accepted in part: I changed <what> because <why>. Fixed in <sha>.`
  - `Suggested change not used; I addressed the concern by <how>. Fixed in <sha>.`
  - `Not changed: <why>.` when you decline both the code and the concern. For an out-of-scope finding, put the tracking issue link in `<why>`.

  A reply that asks a question, or leaves the decision to a maintainer, doesn't use these forms; it says that no decision has been made yet.

## Filing Issues

These apply to every issue an agent opens, for any reason. The full rule and its rationale are in [`docs/CONTRIBUTING.md` § Filing issues](docs/CONTRIBUTING.md#filing-issues).

- One objective per issue, as small as is reasonable. A task list holds only requirements for that objective, never a batch of independent findings.
- An audit or review that finds several problems files one issue per problem; being related doesn't make them an Epic. A parent issue of type **Epic** is only for a large, cohesive effort whose issues together deliver one outcome. To set one up through the REST API: `PATCH .../issues/<n>` with `type` set to `Epic`, and `POST .../issues/<n>/sub_issues` with `sub_issue_id` set to the child's numeric `id` (not its issue number).
- Before filing, search open and closed issues for a duplicate; then use an issue template and lead with the plain-language impact before the root cause and fix.
- Right after filing, in the same reply, propose any Type, Priority, Effort and App the issue lacks and whether it should get the `good first issue` label or a Convergence label, using the [`issue-triage`](.agents/skills/issue-triage/SKILL.md) skill, and set them once the user approves. This applies even when the user only asked for the issue.

## Pull Request Guidelines

- Every pull request should:
  - Fill in the PR template with a plain-language TL;DR first, related issue(s) (`Closes #<n>` or `Part of #<n>`), commands run, and DB and env-var impact. Remove template placeholders, and keep the body true to the diff as scope changes.
  - Put everything someone must do by hand when the change ships (scripts or SQL to run, settings, secrets or grants to change, deploy order between apps) under the template's `### 🚀 Release steps` heading, and nowhere else; write `None` when there's nothing. The release plan is built from that section, and the [PR Release Steps](.github/workflows/pr-release-steps.yml) check fails while it's missing or empty.
  - Add screenshots or screen recordings for UI changes in `apps/map`.
  - Highlight any new migrations or environment variables.
  - Never include secrets.
- Keep PRs small enough to review in one sitting (review bots skip very large PRs), with mechanical sweeps (lint, renames, dependency bumps) separate from behavior changes.
- Before opening a pull request, run `pnpm ci:local` (at minimum `pnpm lint` and `pnpm format`) and commit any coverage-threshold rewrite.
- Reply to every review thread with what changed (commit SHA) or why not; out-of-scope findings get a tracking issue linked in the reply. AI agents sign what they write `_written by <model>_`, and resolve threads only as [Writing to GitHub](#writing-to-github) allows.
- File pre-existing bugs found along the way as separate issues (see [Filing Issues](#filing-issues)), not PR scope creep.

## Security & Environment

- Store all secrets in per-directory `.env` files (one per app and per package whose scripts load one through `with-env`). Package scripts load their `.env` through the `with-env` script prefix; app code reads configuration through its validated `env.ts` module. Never commit `.env` files to the repo.
- Scope PostHog/analytics keys per environment and rotate if leaked. Run production DB changes only through scripts in `packages/db`.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->

<posthog>

## PostHog

Use `hog`, the PostHog CLI, for PostHog tasks, such as querying data or managing feature flags. Prefer it over direct MCP tool calls whenever it is available.

- [`posthog.json`](posthog.json) sets the PostHog host and project, so don't pass them. It never holds keys.
- `hog commands -o json` lists every command, with its options and the scopes it needs.
- `hog api search <pattern>` finds a PostHog API tool, `hog api info <tool>` shows its input, and `hog api call <tool>` runs it.
- Before starting a PostHog task, run `hog skills search <keywords>` to find a step-by-step guide for it. If one matches, run `hog skills read <skill>` and follow it.
- If a command requires a login or additional scopes, use `hog auth` to inspect or update your credentials.

</posthog>

Most contributors have no access to F3's PostHog project. If `hog` is not installed or `hog auth status` shows no login (a stored one, or `HOG_PERSONAL_API_KEY`), skip the steps above: don't install it, log in, or ask the user to. Use PostHog MCP if it is connected; otherwise tell the user the task needs PostHog access.
