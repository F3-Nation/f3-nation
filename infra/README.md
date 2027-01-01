# Infrastructure (OpenTofu)

Every piece of F3's cloud infrastructure that a stack owns, from APIs to IAM,
is declared in this directory, or for an app's environments in
`apps/<app>/infra/`, and changed only through
[OpenTofu](https://opentofu.org). A resource that exists but isn't declared is
a bug: for the kinds of resource [Untracked resources](#untracked-resources)
lists, the plan warns about it and the daily drift run reports it.

## Projects in scope

These GCP projects are managed here, each whole: its APIs, IAM, and the
resources its stack declares. Any other project is not yet managed by tofu.

| Project               | Stack                                                         |
| --------------------- | ------------------------------------------------------------- |
| `f3-github`           | [`bootstrap/`](bootstrap/)                                    |
| `f3-me-app-staging`   | [`apps/me/infra/staging/`](../apps/me/infra/staging/)         |
| `f3-me-app`           | [`apps/me/infra/production/`](../apps/me/infra/production/)   |
| `f3-api-app-staging`  | [`apps/api/infra/staging/`](../apps/api/infra/staging/)       |
| `f3-api-app`          | [`apps/api/infra/production/`](../apps/api/infra/production/) |
| `f3nation-monitoring` | [`monitoring/`](monitoring/)                                  |

`bootstrap/` also adds its own members to the policy of `f3data`, which holds
the shared Cloud SQL instances: `roles/cloudsql.client` for the runtime
account of each app stack that connects to one, limited to its own
environment's instance, and `roles/iam.securityReviewer` for `tofu-plan`, so
drift runs can read those grants. It also grants `tofu-plan` `roles/browser`
on each production project the alerts watch that has no stack of its own, so
drift runs of `monitoring/` can look the project up. The rest of `f3data`, including the access
of services that no stack manages, is not managed here.

## Layout

| Path                                                           | What it owns                                                                                                                                                                                                                                                                              | Who applies it                                                                         |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [`bootstrap/`](bootstrap/)                                     | The `f3-github` project: the GitHub Actions Workload Identity pool, the `f3-tofu-state` bucket, the read-only `tofu-plan` account, and the account each app environment's stack is applied as                                                                                             | An owner, from their own machine                                                       |
| [`modules/project/`](modules/project/)                         | One project's enabled APIs, its whole IAM policy, and the untracked-resource checks                                                                                                                                                                                                       | Used by every stack                                                                    |
| [`modules/cloud-run-app/`](modules/cloud-run-app/)             | One app environment's project: its Cloud Run service with the release's image and every setting, its deploy and runtime accounts, image repository, secrets and domain                                                                                                                    | Used by every app stack                                                                |
| [`modules/github-environments/`](modules/github-environments/) | A repository's GitHub Actions environments, their deployment rules and plain variables, and the checks for live ones the config doesn't declare                                                                                                                                           | Used by `github/`                                                                      |
| [`modules/github-repository/`](modules/github-repository/)     | A repository's own settings, rulesets, team access and plain variables, and the checks for settings the provider can't manage and live objects the config doesn't declare                                                                                                                 | Used by `github/`                                                                      |
| [`modules/log-metrics/`](modules/log-metrics/)                 | The log-based counters the production alerts read, in one project                                                                                                                                                                                                                         | Used by `modules/cloud-run-app` when a production stack sets `alert_metrics`           |
| [`modules/prod-alerts/`](modules/prod-alerts/)                 | The production alerts: a metrics scope over every production project, the `#prod-alerts` Slack channel, and the alert policies                                                                                                                                                            | Used by `monitoring/`                                                                  |
| [`modules/cloudflare-records/`](modules/cloudflare-records/)   | DNS records in one Cloudflare zone, with a precondition that stops a plan against any other zone                                                                                                                                                                                          | Used by `cloudflare/`                                                                  |
| `apps/<app>/infra/staging/`, `apps/<app>/infra/production/`    | One app environment each                                                                                                                                                                                                                                                                  | The app's release deploy job (see [App stacks and releases](#app-stacks-and-releases)) |
| [`github/`](github/)                                           | This repository's GitHub settings: features, merge options, security scanning, Actions policy, Pages, rulesets, team access, plain variables, and each environment's reviewers and deployment rules. [`MANUAL_SETTINGS.md`](github/MANUAL_SETTINGS.md) lists the settings it can't manage | An owner, from their own machine (see [GitHub and Cloudflare](#github-and-cloudflare)) |
| [`cloudflare/`](cloudflare/)                                   | The `f3nation.com` zone's DNS records for the apps                                                                                                                                                                                                                                        | An owner, from their own machine (see [GitHub and Cloudflare](#github-and-cloudflare)) |
| [`monitoring/`](monitoring/)                                   | The `f3nation-monitoring` project and the production alerts in it                                                                                                                                                                                                                         | An owner, from their own machine (see [Production alerts](#production-alerts))         |

State for every stack lives in the `f3-tofu-state` bucket, one prefix per
stack. The bucket keeps old versions of each state file, so a corrupted or
lost one can be restored; restoring state doesn't undo changes an apply made
to live resources.

`bootstrap/` is applied by a person because it grants the accounts CI runs
as: if CI could apply it, CI could grant itself anything. Each account an app
stack is applied as trusts one GitHub environment's jobs, and can write only
its own stack's state.

## Working on a stack

Install the OpenTofu version in [`.opentofu-version`](.opentofu-version),
`gcloud` and `jq`, and sign in twice: `gcloud auth login` for the
[untracked-resource checks](#untracked-resources) that list through `gcloud`, and
`gcloud auth application-default login` for the providers. Then from the
stack's directory:

```bash
tofu init
tofu plan -out=tfplan
bash ../scripts/plan-summary.sh . tfplan   # from infra/<stack>; adjust the path for deeper stacks
```

An app stack also takes the release whose config is applied:
`tofu plan -var release="$(tofu output -raw release)" -out=tfplan` plans your
local config as if the release last applied had shipped it.

`tofu plan` only reads, but it takes the state lock; use `-lock=false` for a
look while someone else may be applying. Read the full plan yourself, then put
only the output of [`scripts/plan-summary.sh`](scripts/plan-summary.sh) (each
change's action and resource address) for every stack your PR changes into
the PR body. This repository is public, and full plan text prints IAM
members and attribute values, so it never goes into a PR, issue or comment,
and saved plan files are never committed or uploaded. CI never plans PR code
with credentials, so that list is the only plan reviewers see before merge;
a reviewer who needs the full diff runs the plan themselves.

To adopt something that already exists, declare it and add an `import` block
in the stack's `imports.tf`; the next plan shows it as imported, with any
difference between the config and live as a change.

## App stacks and releases

An app's release deploys its image by applying its stacks, so config and
code reach each environment together:

- The **staging** deploy job, once a reviewer approves the staging
  deployment, builds the image, then applies `apps/<app>/infra/staging`.
- The **plan-prod** job, which needs no approval, plans
  `apps/<app>/infra/production` as `tofu-plan` and publishes its change list
  in the run summary, so the reviewer reads what the production deploy will
  change before approving it.
- The **production** deploy job, once a reviewer approves the production
  deployment, copies the image to production's registry, then applies
  `apps/<app>/infra/production`.

Each deploy job applies the stack at the release commit with
[`scripts/release-apply.sh`](scripts/release-apply.sh), as the environment's
`TOFU_APPLY_SA`, and lists the changes in the run summary. Every job runs the
`infra/scripts` of the deploy workflow's own commit, so a release tagged
before a script change can still be redeployed. The stack runs the
image tagged with the release's version, by the digest the tag points to, so
the image and its settings start together in one new revision, in either
direction: deploying an earlier release gets that release's settings with
its image, unless a later release added a resource (see below), and
redeploying a release whose image was rebuilt deploys the rebuild. If the
revision can't start, the apply fails and the previous revision keeps
serving.

The plan-prod plan takes no state lock and sets a placeholder image, since
the release's image reaches production's registry only after approval. Its
tag is one no service runs, not even a stack's first-apply placeholder, so the
plan always lists the service's `update`, as the release's own image does. The production
deploy applies only a plan whose change list equals the published one, and
otherwise stops before applying anything and lists the difference. The one
exception is a published service `update` its plan lacks, as when a retry
after a partial apply deploys the image the service already runs. To deploy the new plan, re-run the plan-prod job: GitHub
re-runs the production deploy after it, and that waits for a new approval.

A release whose plan deletes or replaces a resource fails before applying
anything, unless the only such changes replace log-based metrics: that is how
one gains a label, and it loses just the counter's history. An owner reviews that plan and applies it by hand from the release
tag's checkout, with `-var release=<the tag being deployed>`, then re-runs
the failed deploy job (in production, the plan-prod job, which runs the same
check); the stack then plans no deletes, so the re-run
applies. In production that check runs alongside the staging deploy and
before the production deploy copies the image, so the owner first waits for
staging to succeed (finishing its own recovery if it stopped the same way),
then copies the release image from staging's registry to
production's, as the deploy job's promotion step does (`docker pull`,
`docker tag`, `docker push`): the stack looks the image up there. Production's job needs staging's, so when staging stops here,
production deploys only once that re-run passes. A plan that deletes or
replaces the service, or a secret not listed in `deletable_secrets`, can't be
applied even by hand, since both are deletion-protected: keep the resource
declared and fix forward in a new release. To remove a secret on purpose,
first list it in `deletable_secrets` in each stack that declares it and doesn't
mount it, and release those environments while the secret is still declared,
which turns its protection off. Before the next step, confirm that no revision
that serves traffic or may be rolled back to mounts the secret, including
revisions from before the stack; until then, keep the secret and its readers.
Then remove it from `secrets`, `retained_secrets`, `deletable_secrets`
and the import lists in the stack's `imports.tf` in one change: an import
whose target isn't declared fails the plan. That release's plan deletes the
secret, so an owner applies it by hand as above. From then on, an earlier
release whose `imports.tf` imports the secret can't be redeployed. The
service's protection has no such switch: removing the service is a module
change of its own.

Release Please counts files under `apps/<app>/` as part of the app, so a
`fix` or `feat` change to an app's stacks alone makes a release of its own,
the way a code change does (see
[`docs/RELEASE_PROCESS.md`](../docs/RELEASE_PROCESS.md)). A change to a shared
module reaches an app's environments at the app's next release. Re-running a
deploy for an older release tag deploys that release's image and config,
unless a later release added a resource: that plan deletes it, so the
deploy stops before applying. A release whose `imports.tf` imports an API
that has since been disabled fails its plan until that API is enabled again.
A release from before the app had stacks can't be redeployed, since its commit has no
stack to apply.

Each apply records its release tag as the stack's `release` output, and the
drift run plans the stack with that release's config, so a change merged but
not yet released isn't reported as drift.

A secret's value is never in a stack. Add one with
`printf '%s' "$VALUE" | gcloud secrets versions add <secret> --project=<project> --data-file=-`;
each instance reads the latest version when it starts, so new instances get
it at once and running ones keep the old value until they're replaced; deploy
to move every instance onto it.

The runtime account reads only the secrets the service mounts
(`env_secrets`) and those in `retained_secrets`. A change that stops mounting
a secret moves it to `retained_secrets` in the same change, so a rollback or
a deploy that fails partway can still start the revisions that mount it. It
leaves that list when the secret itself is removed.

## GitHub and Cloudflare

`github/` and `cloudflare/` are applied by an owner, since they decide who
may approve a deploy and where each domain points. Each adds an app's
entries to one map: a new app's environments go in `github/`, its records in
`cloudflare/`. Apply with your own credentials, from the stack's directory:
for `github/`, your `gh` login as a repository admin; for `cloudflare/`, a
token with DNS edit on the zone in `CLOUDFLARE_EDIT_TOKEN`.

```bash
GITHUB_TOKEN="$(gh auth token)" tofu apply                                    # github/
CLOUDFLARE_API_TOKEN="${CLOUDFLARE_EDIT_TOKEN:?set the Cloudflare edit token}" tofu apply  # cloudflare/
```

`github/` holds the repository's settings too, in
[`github/repository.tf`](github/repository.tf): change one there and
apply it, except the `main` ruleset, which is
[changed in GitHub first](github/MANUAL_SETTINGS.md#checked-by-every-plan).
[`github/MANUAL_SETTINGS.md`](github/MANUAL_SETTINGS.md) lists the settings and
secrets that are set by hand instead.

To adopt an environment that already exists, also
list it, its deployment rules and its variables in `github/imports.tf`'s
import lists (`gh api repos/F3-Nation/f3-nation/environments/<name>/deployment-branch-policies`
gives the rules' IDs). Then
check that the plan imports each one and changes nothing you didn't mean to.
An import of something that no longer exists fails the plan: remove a deleted
environment's entries from those lists, and the apply creates it again.

To stop managing something here without deleting it, remove its config and its
import entry, then run `tofu state rm '<address>'` before the next apply. An
apply without that step deletes it from GitHub, and a deleted environment
takes its secrets with it. Reverting a change that adopted something needs the
same step.

The GitHub root reports environments, rulesets, repository variables and teams
with access that it doesn't declare. It checks for undeclared variables and deployment
rules only in managed environments that already exist, and warns separately
if the environment listing is incomplete.

The drift run plans both with read-only credentials, stored on the
`tofu-plan` environment:

- **GitHub:** the "F3 Nation Tofu Plan" GitHub App, owned by the organization and
  installed only on this repository, with no webhook and these permissions,
  each read-only: **Actions**, **Administration**, **Environments**, **Pages**
  and **Variables** on the repository, and **Members** on the organization.
  `github/` sets its App ID as the `GH_APP_ID` variable. A private key is the
  `GH_APP_PRIVATE_KEY` secret; delete the downloaded key once it's stored.
  The run mints a token limited to those reads: GitHub puts reading environments and their deployment rules
  under Actions, their variables under Environments, a team's access under
  Members, and most other settings under Administration.
  [What the drift run can't see](github/MANUAL_SETTINGS.md#what-the-drift-run-cant-see)
  lists what stays hidden from it.
- **Cloudflare:** a custom API token with **Zone → DNS → Read** on the
  `f3nation.com` zone only, stored as the `CLOUDFLARE_API_TOKEN` secret.

With `GH_APP_KEY_FILE` set to the downloaded key's path:

```bash
gh secret set GH_APP_PRIVATE_KEY --env tofu-plan --repo F3-Nation/f3-nation < "${GH_APP_KEY_FILE:?set the path to the downloaded .pem}"
gh secret set CLOUDFLARE_API_TOKEN --env tofu-plan --repo F3-Nation/f3-nation
```

## Production alerts

[`monitoring/`](monitoring/) owns the `f3nation-monitoring` project, whose
alert policies page `#prod-alerts` in Slack about every production project
(what they catch: [`docs/ALERTING.md`](../docs/ALERTING.md#google-cloud-monitoring)).
An owner applies it from their own machine, since it decides what pages the
on-call channel. The Slack channel is connected once in the console, because
that runs Slack's OAuth, and then imported.

The policies read three log-based counters in each production project. An
app's production stack declares them by setting `alert_metrics` on
`modules/cloud-run-app`, so its release applies them. A production project
not yet in tofu gets them from
[`scripts/monitoring/setup-prod-alerts.sh`](../scripts/monitoring/setup-prod-alerts.sh),
which reads the same definitions. When a production stack starts setting
`alert_metrics`, import the project's existing counters in its `imports.tf`
and remove the project from the script's list in the same change; the
script's test fails while a project is in both or neither. The alerts see a
new production project once it is in `other_production_projects` in
[`monitoring/main.tf`](monitoring/main.tf) and an owner applies that stack.
Until the project has its own stack, also add it to
`tofu_plan_watched_project` in [`bootstrap/main.tf`](bootstrap/main.tf) and
apply bootstrap first, or drift runs of `monitoring/` fail to look it up.

## IAM is authoritative

Stacks set whole IAM policies (`google_project_iam_policy`,
`google_*_iam_policy`), never single members, on everything they own. An
apply removes any grant made outside tofu, so a grant someone needs goes into
the config. On a resource another team or project owns, a stack adds only its
own members (`google_*_iam_member`).

Google's service agents (`service-<number>@gcp-sa-*` and similar) hold roles
on each project they serve. Not every API has an agent that needs
a project role. A project's policy lists each role held by the agent of an API
in its stack's `services`; dropping one breaks the service it belongs to. An
agent of an API the project doesn't enable is left out, and the apply removes
its grant.

## Untracked resources

[`modules/project/`](modules/project/) warns in the plan, naming each
offender, while a project has an enabled API, a service account, a Secret
Manager secret, a Cloud Storage bucket or a log-based metric that its stack
doesn't declare. The
warning doesn't block an apply. Import each one into the stack or delete it.
Listing service accounts needs the IAM API, so every stack declares
`iam.googleapis.com` in its services; while that API is neither enabled nor
declared, the `iam_api_enabled` check warns that accounts weren't checked.

To delete a managed account or bucket, remove its resource block, its
`import` block if it has one, and its name from the stack's list
(`service_accounts`, `buckets`) in the same change. An `import` block whose
resource block is gone fails the plan. That change's plan warns about the
resource, since it still exists until the apply deletes it. A secret is
deletion-protected, so removing one takes two releases: see
[App stacks and releases](#app-stacks-and-releases).

`prevent_destroy` doesn't stop such a deletion: it is part of the resource
block, so removing the block removes it too. Never delete a resource marked
`prevent_destroy`, such as the `f3-tofu-state` bucket, by removing its block.

The daily drift run (the `drift` job in
[`.github/workflows/infra.yml`](../.github/workflows/infra.yml)) plans every
stack and keeps one issue open while any stack has changes, untracked
resources, another failed check or a failed plan. The issue lists only which kinds of resource are
untracked; run `tofu plan` locally to see their names.

## Changing something by hand in an incident

Make the change in the console or with `gcloud`; nothing in tofu stops it.
Then bring the stack back in line before anyone next applies it:

- A setting or grant on a resource tofu manages is reverted by the next apply.
  Change the config to match, or decide to let the apply put it back.
- A new API, account, secret, bucket or log-based metric shows up as a
  warning, and in the
  drift issue. Import it with an `import` block, or delete it.

## Bootstrapping a new state bucket

The state bucket has to exist before `bootstrap/` can store its own state in
it. To rebuild the state after the bucket is lost, as a member of
`gcp.owners@f3nation.com`, whose `roles/admin` on the organization covers
`f3-github` and its bucket, run the commands below. Everything else
[`bootstrap/imports.tf`](bootstrap/imports.tf) imports must still exist: the
`f3-github` project, its Workload Identity pool and provider, the `tofu-plan`
account and its APIs. An `import` block for something that no longer exists
fails the plan, so comment out the block of anything that is gone and the
apply creates it.

```bash
gcloud storage buckets create gs://f3-tofu-state \
  --project=f3-github --location=US \
  --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update gs://f3-tofu-state --versioning
cd infra/bootstrap && tofu init && tofu apply
```

The `import` blocks in [`bootstrap/imports.tf`](bootstrap/imports.tf) adopt
the bucket, the Workload Identity pool and provider, the `tofu-plan` account,
and the project's APIs and IAM policy.

## CI

[`.github/workflows/infra.yml`](../.github/workflows/infra.yml):

- **`check`**, on PRs and pushes to `main`: `tofu fmt -check`, then
  [`scripts/check.sh`](scripts/check.sh), which runs
  [`scripts/secret-check.sh`](scripts/secret-check.sh) to fail on any block
  that would store a secret value in state, then runs `tofu validate` in every directory
  under `infra/` and `apps/*/infra/` and `tofu test` where there are tests,
  with no credentials. Then
  [`scripts/drift-roots.sh`](scripts/drift-roots.sh) fails when a stack
  isn't in the `drift` job's matrix or outputs, or in the drift issue's list.
- **`drift`**, daily and on demand from `main`: plans each stack as
  `tofu-plan` in the `tofu-plan` GitHub environment with
  [`scripts/drift-plan.sh`](scripts/drift-plan.sh): an app stack at the release it last applied, every other stack as on `main`. `github/`
  and `cloudflare/` plan with the read-only credentials in
  [GitHub and Cloudflare](#github-and-cloudflare).
  [`scripts/drift-result.sh`](scripts/drift-result.sh) classifies each
  plan and writes the run summary, and the `drift-issue` job runs
  [`scripts/drift-issue.sh`](scripts/drift-issue.sh), which opens or comments
  on the drift issue and closes it when every stack is clean. Both scripts
  have tests that `pnpm lint` runs.
