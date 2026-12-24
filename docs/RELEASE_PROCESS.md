# Release Process

This document describes how code merged to `main` becomes a tagged release and triggers a production deployment.

---

## Overview

```
feature branch → PR → main
                         ↓
                  Release Please runs
                         ↓
               release PR opened/updated
               (version bump + CHANGELOG)
                         ↓
                  you merge the PR
                         ↓
              Release Please creates a tag
              (e.g. me@1.2.0, admin@1.1.0)
                         ↓
              deploy-me.yml / deploy-admin.yml
              / deploy-auth.yml / deploy-slackbot.yml fires on that tag
                         ↓
         a reviewer approves the Staging deployment
                         ↓
                app is deployed to staging
                         ↓
                Admin manually approves Action
                         ↓
                app is deployed to prod
```

---

## Step-by-Step

### 1. Develop and merge feature PRs normally

Write commits using [Conventional Commits](https://www.conventionalcommits.org/) — this is already enforced by commitlint. The commit type determines how the version is bumped:

| Commit type                                                 | Version bump                   |
| ----------------------------------------------------------- | ------------------------------ |
| `fix(me): ...`                                              | patch — `1.1.0` → `1.1.1`      |
| `feat(me): ...`                                             | minor — `1.1.0` → `1.2.0`      |
| `feat(me)!: ...` or `BREAKING CHANGE:` footer               | major — `1.1.0` → `2.0.0`      |
| `chore`, `docs`, `test`, `ci`, `style`, `build`, `refactor` | no bump, hidden from changelog |

Release Please attributes a commit to a component based on **which files were changed**, not the commit scope. The scope is informational only. A commit is included in `apps/me`'s changelog only if at least one file under `apps/me/` was modified.

This matters for shared packages: a `fix(api): ...` commit that only touches `packages/api/` will not appear in `apps/me`'s changelog and will not bump its version. To get a shared package change to trigger an app release, you must also touch a file in the app's directory — typically bumping the workspace dependency version in `apps/me/package.json` — in the same commit or a follow-up commit.

The shared Next.js Dockerfile, [`apps/Dockerfile.nextjs`](../apps/Dockerfile.nextjs), sits outside every app's directory, so the same applies to it: a change to it releases only the apps whose directories that commit or a follow-up also touches.

### 2. Release Please opens a PR automatically

After a push to `main`, the `release-please.yml` workflow runs. It:

- Scans commits to `main` since the last release for each app
- Determines the appropriate semver bump per app
- Opens (or updates) a PR titled something like `chore(main): release me 1.2.0` that:
  - Bumps the version in `apps/me/package.json`
  - Generates/updates `apps/me/CHANGELOG.md`

After Release Please opens or updates a release PR, the same workflow runs
`uv lock` on the PR branch in a job without secrets, then a second job commits
any `uv.lock` change to the PR with the GitHub App token. This keeps Docker's
`uv sync --locked ...` build step aligned with Release Please's version bump
to `apps/slackbot/pyproject.toml`.

If multiple PRs are merged to `main` before the Release Please PR is merged, Release Please accumulates all of them — the PR is updated in place, never duplicated.

### 3. Review and merge the Release Please PR

The PR is purely mechanical (version + changelog). Review the changelog entries to make sure they're accurate. When ready, merge it into `main`.

When the release PR merges, [`release-please.yml`](../.github/workflows/release-please.yml) starts [`release-plan.yml`](../.github/workflows/release-plan.yml), which runs the [`release`](../.agents/skills/release/SKILL.md) skill unattended with Claude Code. It files the Staging release plan and, when the release ships an app, the Staging test plan, linked to each other. The Staging deploys wait for approval, which the release plan's deploy step gives in the order its migration needs, then checks that Staging runs the release. A run that ends without those plans, linked, fails and comments on the release PR with a link to it. Run **Release Plan** again from the Actions page: it plans only the latest merged release PR, never refiles a plan that release already has, and files a missing release plan or link. It doesn't file a test plan for a release plan that already exists; have an agent run the skill for that. After the Staging go/no-go, have an agent run the same skill for the Production release plan; nothing files that one automatically. The skill works only from a merged release PR, never an open one, which is only a running changelog.

Manual work a change needs when it ships goes in its PR's **Release steps** section, which the PR Release Steps check (`release-steps`) requires on every PR except Release Please's. Each release plan gets one step per PR in the release whose section lists steps, or whose body predates the section and asks for some. A plan drafted interactively rebuilds those steps as checked commands in the plan itself. An unattended run, which nobody checks while it drafts, links the PR as one step for the Release lead to check against its diff.

The workflow runs in the `release-plan` environment, which accepts runs from `main` alone. It authenticates to the Claude API with [workload identity federation](https://platform.claude.com/docs/en/manage-claude/workload-identity-federation): the job exchanges its GitHub OIDC token for a short-lived token that acts as a Claude Console service account, so the workflow reads no stored Claude credential. The federation rule is set up on the Console's [Workload identity](https://platform.claude.com/settings/workload-identity-federation) page and acts as a service account (the Console's Service accounts page) that is a member of the workflow's workspace. The rule, organization, service account and workspace IDs are the `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID` and `ANTHROPIC_WORKSPACE_ID` variables on the `release-plan` environment. The rule accepts only the subject `repo:F3-Nation/f3-nation:environment:release-plan`, so only a run in that environment, and therefore only from `main`, gets a token; renaming the repository or the environment means updating that subject in the Console. The service account belongs to a workspace with a spend limit that nothing else uses, so the limit caps only this workflow. When a run can't sign in, the Claude step fails and the run shows a warning; start from that step's log. If the token exchange reached the Console, the Authentication events tab on the Workload identity page also shows the rejected exchange and its reason. A failure before the exchange, such as a job that got no GitHub OIDC token, leaves no event there. What the run may do is set in [`release-plan.yml`](../.github/workflows/release-plan.yml): its `--allowedTools` list and each job's `permissions:`.

### 4. Release Please creates the tag

On merge of the Release Please PR, the workflow runs again and this time creates the tag (e.g. `me@1.2.0`). This is why the GitHub App token is required — see the [GitHub App section](#github-app) below.

### 5. Deploy workflow fires

The tag triggers the corresponding deploy workflow:

| Tag pattern   | Workflow                                 | Environments                                 |
| ------------- | ---------------------------------------- | -------------------------------------------- |
| `me@*`        | `.github/workflows/deploy-me.yml`        | `me-staging` → `me.f3nation.com`             |
| `admin@*`     | `.github/workflows/deploy-admin.yml`     | `admin-staging` → `admin.f3nation.com`       |
| `auth@*`      | `.github/workflows/deploy-auth.yml`      | `auth-staging` → `auth.f3nation.com`         |
| `slackbot@*`  | `.github/workflows/deploy-slackbot.yml`  | `slackbot-staging` → `slackbot-production`   |
| `analytics@*` | `.github/workflows/deploy-analytics.yml` | `analytics-nonprod` → `analytics-production` |

Each deploy workflow:

1. Waits for CI checks to pass on the tagged commit
2. Waits for a reviewer to approve the staging deployment
3. Builds the Docker image, pushes it to GCP Artifact Registry and deploys it
   to the staging Cloud Run service
4. Waits for a reviewer to approve the production deployment, then promotes
   the image and deploys to production

Each app's staging and production environments require the same GitHub team,
`deployment-reviewers-<app>`. A reviewer may approve a staging deployment
they started, but not a production one.

An app with OpenTofu stacks (`apps/<app>/infra/`) deploys each environment by
applying its stack for the release, which sets the release's image and every
other service setting in one new revision; see
[`infra/README.md` § App stacks and releases](../infra/README.md#app-stacks-and-releases).
If the new revision can't start, the apply fails and the previous revision
keeps serving. Re-deploying an earlier release tag deploys that
release's image and config together, unless a later release added a
resource: that plan deletes it, so the deploy stops before applying. The stack declares the runtime account
and its secret grants, so the same apply creates them.

Before the production approval, such an app's `plan-prod` job plans its
production stack and lists the changes in the run summary. Read that list
before approving: the production deploy applies only a plan with the same
changes. If its plan differs, it stops before applying anything and lists the
difference; re-run `plan-prod`, read its new list, and approve production
again.

A manual re-deploy (**Run workflow** with an existing tag) builds the tag's
commit with the workflow file from the branch chosen under **Use workflow
from**. The build fails when that workflow names a Dockerfile the tag's commit
doesn't have, so choose the tag itself there; each `*-production` environment
accepts its app's release tags. `deploy-auth3.yml` is the exception: its
`auth3@*` tags aren't release tags `auth-production` accepts, so it runs only
from `main`, and it can re-deploy only an `auth3@*` tag whose commit has the
Dockerfile the workflow on `main` names. A tag's own workflow runs its own
deploy jobs, so a tag cut before an app's deploy had `plan-prod` deploys
production with no published change list to read or check.

A workflow that pins a runtime service account (`--service-account` in its
`staging_flags` / `prod_flags`) deploys each revision as that account. The
deploy fails, and the previous revision keeps serving, when the account doesn't
exist in that environment's project or can't read a secret the service
references. Create the account and its grants before the first release that
pins it: for a new app, [GCP app setup § 4](GCP_APP_SETUP.md#4-create-runtime-service-accounts-and-cloud-run-services);
for a service that already runs, [move an existing service to its own runtime account](GCP_APP_SETUP.md#move-an-existing-service-to-its-own-runtime-account).

For `slackbot@*`, the workflow runs two deploy tracks from one tag:

1. Main Slackbot Cloud Run service deploy (`f3-slackbot` in `f3-slackbot-staging` and `f3-slackbot`)
2. Scripts Cloud Run Job deploy (`f3-slackbot-scripts` in `f3-slackbot-staging` and `f3-slackbot`)

For `analytics@*`, the workflow deploys Cloud Run jobs in project `f3data`, in
this order, each production step waiting for its own `analytics-production`
approval:

1. Publisher job: `analytics-etl-nonprod`, then `analytics-etl`
2. Release cleanup job, with the publisher's image digest:
   `analytics-release-gc-nonprod`, then `analytics-release-gc`

A cleanup step finishes without updating its job, and logs a warning, when the
release has no `apps/analytics/release-gc-job.args` (its CLI predates
scheduled cleanup) or when the environment's publisher job no longer runs this
release's digest (another release deployed it since). Deploying a job doesn't
run it; see
[Release cleanup operator](ANALYTICS_GCP_PROVISIONING.md#release-cleanup-operator).

The [Map deploy workflow](../.github/workflows/deploy-map.yml) uploads the
map's client and server source maps to PostHog while it builds the image, so
production stack traces resolve to source. It reads the `POSTHOG_PROJECT_ID`
variable and the `POSTHOG_PERSONAL_API_KEY` secret (a personal key scoped to
error-tracking writes). Set the project ID as a repository or organization
variable: `deploy-map.yml` evaluates it as a workflow input before the
`deploy-staging` job enters `map-staging`, so a variable set only on that
environment arrives empty. The key can be a repository secret or a
`map-staging` environment secret: the image is built in that environment, and an environment secret of
the same name takes precedence over the repository one.
The key reaches `docker build` only as a BuildKit secret: it is never a build
arg, an image layer or a Cloud Run setting. With both unset the build skips
the upload. With only one set, or when PostHog rejects the upload, the build
fails and nothing deploys. See
[Map source maps](../apps/map/README.md#source-maps).

The [API's stacks](../apps/api/infra/) configure an HTTP liveness probe on
`/live`, independently of the TCP startup probe. Its
[database recovery contract](specs/api-database-recovery.md) distinguishes the
restart signal from `/health` dependency status. Roll the API back by shifting
traffic to an earlier revision, which keeps that revision's image and probe
configuration. First confirm that the revision's runtime account can still read
every secret it mounts: a revision that can't starts no new instances. A release applies its own commit's stack, so a release older
than the stacks can't be redeployed.

The [Homepage workflow](../.github/workflows/deploy-homepage.yml) publishes
directly to GitHub Pages. Its emitted check names must stay distinct from the CI
checks its gate waits on; see
[Deploy pipeline (per app)](CI_PIPELINE.md#deploy-pipeline-per-app).

#### Overlapping deploys

Each deploy job is serialized by its **target**, not by its release tag. The
reusable workflows (`_deploy-cloudrun.yml`, `_deploy-cloudrun-job.yml`) put
`deploy-staging` and `deploy-prod` in a concurrency group named after the GCP
project, region, and Cloud Run service or job, with `cancel-in-progress: false`.
So two tags for the same app (for example a release and a manual re-deploy of
an older tag) can never deploy the same service at the same time, while
unrelated services, and `f3-auth` and `f3-auth3`, still deploy in parallel.

What this does not guarantee:

- **Newest wins.** Serialization stops overlap, not regressions: an older tag
  dispatched after a newer one still deploys last. Re-dispatch the newer tag
  to fix it.
- **A current `plan-prod` list.** For an app with stacks, `plan-prod` isn't
  serialized with production deploys, so a run's `plan-prod` may plan before
  or after an earlier run's production deploy applies. When it plans before,
  and that earlier deploy changes which resources the second run's plan
  touches, the second run's production deploy stops: re-run its `plan-prod`
  and approve again. When it changes only their values, as two releases that
  each update just the service do, the change lists match and the second
  deploy applies: a change list names actions and addresses, not values.
- **Every queued run.** A group holds one running job and at most one pending
  job. A third run arriving while one is pending replaces it, and the replaced
  run shows as cancelled. A job waiting for approval, in Staging or
  Production, may hold its group until it is approved or rejected.
- **Matching jobs across groups.** Jobs that must run the same image sit in
  separate groups. The Analytics cleanup deploy checks the publisher job's
  digest just before updating, which leaves a short window in which another
  release can deploy the publisher. Reject a pending approval from an older
  run rather than approving it after a newer one.

The workflow-level `concurrency` in each Cloud Run `deploy-*.yml` caller is
still keyed by tag; it only stops the same tag from building twice at once.

The [Homepage workflow](../.github/workflows/deploy-homepage.yml) is the
exception: it has no reusable deploy job, and its workflow-level group is the
fixed name `deploy-homepage` rather than one keyed by tag. Every release tag
publishes the same GitHub Pages site, so all Homepage runs, for any tag,
queue in one group with `cancel-in-progress: false`. The two limits above
apply to it as well.

#### Who can release and approve

A release tag is what ships code, so these protections keep a production
deploy behind reviewed code and a second person:

- **Release tags.** The `release-tags` tag ruleset limits who can create, move
  or delete release tags to the release automation and org admins;
  [`scripts/release-protections.sh`](../scripts/release-protections.sh) sets
  the exact pattern and bypass list. A writer can't tag an unreviewed commit
  and trigger a deploy workflow.
- **Release PR branch.** The `release-branches` ruleset limits who can create,
  push to or delete Release Please's `release-please--*` branches to the
  release automation and org admins. The release workflow runs `uv lock` on
  that branch, which can run the branch's build backends, so it must hold only
  Release Please's own output. To change a release PR, change `main`; Release
  Please rebuilds the PR on the next push.
- **Release app key.** The Release Please app's private key is stored only in
  the `release-please` environment, which accepts runs from `main` alone, so a
  workflow on another branch can't read it and tag through the app.
- **Tag on `main`.** Each deploy's CI gate fails unless the tag points at a
  commit already on `main`, including a `workflow_dispatch` re-deploy. The
  gate runs before staging, so a tag cut from an unmerged branch can't deploy,
  even to staging.
- **Production environments.** Each `*-production` environment accepts deploys
  only from its app's release tags (`api@*` for `api-production`) or `main`,
  where `workflow_dispatch` re-deploys run. Admins can't bypass it, and a
  required reviewer can't approve a deploy they started, so give each one at
  least two people who can approve: two reviewers, or a reviewer team with at
  least two members.
- **Staging environments.** Each app's staging environment has the same
  rules, except that a reviewer may approve a deploy they started, so every
  Staging deploy waits for an approval too.

The ruleset and environment settings live in GitHub.
[`scripts/release-protections.sh`](../scripts/release-protections.sh) checks
them and exits non-zero on drift; a repo admin runs it with `--apply` to set
them, keeping each environment's reviewers. `--apply` can't move a secret, so
an admin moves the app key into the `release-please` environment by hand. It
also stops with an error, before touching the production and staging environments, if the
`release-please` environment has required reviewers or a wait timer; an admin
removes them and re-runs it. When you add a production or staging environment,
add it to the script's `PROD_ENVIRONMENTS` or `STAGING_ENVIRONMENTS` list too;
its test fails while those lists and the deploy workflows' `prod_environment`
and `staging_environment` inputs disagree.

---

## Changelog Format

Only these commit types appear in the generated `CHANGELOG.md`:

- **Features** — `feat`
- **Bug Fixes** — `fix`
- **Performance Improvements** — `perf`
- **Reverts** — `revert`

Breaking changes appear in a dedicated **⚠ BREAKING CHANGES** section regardless of type. Each entry links to the originating commit SHA.

The changelogs live alongside each app's source and can be referenced during release PR review.

---

## Configuration Files

| File                                   | Purpose                                                                                             |
| -------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `.github/workflows/release-please.yml` | Runs on push to `main`; creates/updates release PRs and tags                                        |
| `.github/workflows/release-plan.yml`   | Started by `release-please.yml` when a release is cut; files the Staging test plan and release plan |
| `release-please-config.json`           | Defines which packages are tracked, tag format, changelog sections                                  |
| `.release-please-manifest.json`        | Tracks the last-released version of each app; updated automatically by Release Please               |

**Do not manually edit `.release-please-manifest.json`.** Release Please owns this file.

---

## Adding a New App to Release Please

1. Add an entry to the `packages` object in `release-please-config.json`
2. Add the current version to `.release-please-manifest.json`
3. Make sure the deploy workflow for that app triggers on the correct tag pattern (e.g. `newapp@*`)
4. Add `newapp` to the `scope-enum` array in `commitlint.config.mjs`
5. Add it to CI, the local port defaults in `scripts/lib/local-ports.sh` (if it runs locally), and the issue-form app options (a plain-language name ending in `(apps/newapp)`, the path the labeler reads) and `label-issues-by-app.yml`

Removing an app cleans up the same places. A new package needs only the commitlint scope, plus release-please entries if it is versioned and released. Remove a `release-as` override in the release that consumes it, and use `fix`/`feat` when a change should deploy: `chore` and the other hidden types don't bump a version.

---

<details>
<summary><strong>GitHub App — why it exists, how it's set up, and where the secrets are</strong></summary>

### Why a GitHub App is required

GitHub has a security rule: **workflows triggered by `GITHUB_TOKEN` cannot themselves trigger other workflows.** This prevents infinite loops, but it also means that if Release Please used `GITHUB_TOKEN` to create a tag like `me@1.2.0`, the `deploy-me.yml` workflow (which triggers on `me@*` tags) would never fire. The release would be silently created with no deployment.

A **GitHub App** token is not subject to this restriction. Tags and commits pushed with a GitHub App's token do trigger downstream workflows normally.

A PAT (Personal Access Token) would also work technically, but PATs are tied to an individual GitHub account. If that person leaves the org, the token stops working and deployments break silently. A GitHub App is owned by the **F3-Nation organization** and is not tied to any individual contributor.

### How the GitHub App is set up

The app is configured at the organization level:

1. **Created at**: `github.com/organizations/F3-Nation/settings/apps`
2. **Name**: `f3-nation-release-please` (or similar)
3. **Webhooks**: disabled (not needed)
4. **Repository permissions granted**:
   - Contents: Read & Write (to create commits, tags, and update files)
   - Pull requests: Read & Write (to open and update release PRs)
   - Issues: Read & Write (for edge cases in release tracking)
5. **Installed on**: the `F3-Nation/f3-nation` repository only

During each workflow run, `actions/create-github-app-token@v1` exchanges the App ID and private key for a **short-lived installation token** that expires when the workflow ends. No long-lived credential is ever used at runtime.

### Where the secrets are stored

Two secrets are set in the `release-please` environment at **Settings → Environments → release-please** on the `F3-Nation/f3-nation` repo. The private key lives only there: repository and organization secrets can be read by a workflow on any branch, which could then tag an unreviewed commit through the app.

| Secret name                      | Value                                                                 |
| -------------------------------- | --------------------------------------------------------------------- |
| `RELEASE_PLEASE_APP_ID`          | The numeric App ID shown on the GitHub App's settings page            |
| `RELEASE_PLEASE_APP_PRIVATE_KEY` | The full PEM-encoded private key generated on the App's settings page |

To rotate the private key: generate a new key on the GitHub App settings page, update the `RELEASE_PLEASE_APP_PRIVATE_KEY` secret in the `release-please` environment, then delete the old key from the App. No code changes are needed.

To view or manage the App: any F3-Nation org admin can go to `github.com/organizations/F3-Nation/settings/apps`.

</details>
