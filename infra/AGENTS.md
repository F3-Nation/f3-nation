# infra (OpenTofu)

These rules apply to files under `infra/` and to each app's stacks under
`apps/<app>/infra/`. How the stacks fit together and how to run them:
[`README.md`](README.md).

- Declare everything a stack owns, IAM included. Never make or ask for a
  change by hand (`gcloud`, the console) that a stack could make; a resource
  of a kind [`modules/project`](modules/project/main.tf)'s untracked-resource
  checks cover warns in every plan and stays in the drift issue until it is
  imported. The
  [incident procedure](README.md#changing-something-by-hand-in-an-incident) is
  for a person handling an incident; an agent follows it only to bring such a
  change back into the config.
- When a stack starts managing a GCP project, add the project to the
  [Projects in scope](README.md#projects-in-scope) table in the same change.
- Set whole IAM policies (`*_iam_policy` with a `google_iam_policy` data
  source) on resources the stack owns, and list in them each project role the
  service agent of an API the stack enables holds. Use `*_iam_member` only on a resource another stack or project owns.
- Grant people access only through Google security groups, never `user:`
  members: an app's stacks grant `group:gcp.managers.<app>@f3nation.com`.
  Owners reach app projects through organization-level roles granted to
  `gcp.owners@f3nation.com`, so an app stack's `roles/owner` lists only its
  apply account. Keep the `roles/owner` grant to that group in `bootstrap/`:
  the state bucket's policy gives access to that project's owners. The
  repository is public, and a Workspace admin manages who
  is in each group. A stack that names a new group lists creating it under
  the PR's Release steps.
- Adopt existing resources with `import` blocks in the stack's `imports.tf`,
  never `tofu import` on the command line, so a fresh state can be rebuilt
  from the config.
- Keep secret values out of state: declare `google_secret_manager_secret`
  and its IAM, and add values with `gcloud secrets versions add`.
  [`scripts/secret-check.sh`](scripts/secret-check.sh), which `check.sh` and
  each release apply run, fails on any block that would store a secret value,
  such as a secret version, a service account key or an access token.
- Give every root a `backend "gcs"` in the `f3-tofu-state` bucket with its own
  `prefix`, and commit its `.terraform.lock.hcl` locked for `linux_amd64`,
  `darwin_arm64` and `darwin_amd64`
  (`tofu providers lock -platform=linux_amd64 -platform=darwin_arm64 -platform=darwin_amd64`).
- Give an app's Cloud Run environments one stack each, in
  `apps/<app>/infra/staging` and `apps/<app>/infra/production`, built on
  [`modules/cloud-run-app`](modules/cloud-run-app/main.tf), so Release Please
  counts a change to them as a change to the app. Each takes a `release`
  variable, outputs it and passes its version as the module's `image_tag`,
  and is marked `released: true` in the drift matrix. Add its apply account
  to `apply_accounts` in [`bootstrap/main.tf`](bootstrap/main.tf), list that
  account as an owner in the stack, set each GitHub environment's
  `TOFU_APPLY_SA` variable to its account from bootstrap's
  `tofu_apply_service_accounts` output, add the app's release tag pattern
  to the `tofu-plan` environment's `tags` so its release can plan
  production before approval, and pass `infra_stack` to the app's
  deploy workflow. An owner applies each new stack once by hand, with
  `placeholder_image` set while its repository holds no release image yet
  and `release` set to the app's newest tag, then adds its secrets' values
  before its first release. The drift run reports the stack as an error
  until that release's apply records a tag that has the stack. For an app
  that sets `cloudsql_instances`, add each environment's runtime account to
  `cloudsql_clients` in `bootstrap/main.tf`. An owner applies bootstrap once
  the account exists and before a revision that connects to the database
  runs as it: for a new app, between the stack's first apply, whose
  placeholder revision doesn't connect, and its first release; for a
  service the stack adopts, after creating the account alone with
  `-target=module.app.google_service_account.runtime`.
- A production app stack sets `alert_metrics`, imports its project's
  existing alert counters in `imports.tf`, and removes the project from
  [`scripts/monitoring/setup-prod-alerts.sh`](../scripts/monitoring/setup-prod-alerts.sh)
  in the same change. A new production project also goes into
  `other_production_projects` in [`monitoring/main.tf`](monitoring/main.tf),
  and, until it has its own stack, into `tofu_plan_watched_project` in
  [`bootstrap/main.tf`](bootstrap/main.tf).
- When an app stack stops mounting a secret (`env_secrets`), add it to the
  stack's `retained_secrets` in the same change, so earlier revisions that
  mount it can still start. Remove it from that list only with the secret
  itself.
- Put a new app's GitHub environments in [`github/`](github/main.tf) and its
  DNS records in [`cloudflare/`](cloudflare/main.tf), never in the app's
  stacks: those two roots are applied by an owner, not by a release.
- A module's behavior (a check, a computed policy) gets a `tofu test` in its
  `tests/` directory with mocked providers.
- Put the output of [`scripts/plan-summary.sh`](scripts/plan-summary.sh) for
  every changed stack into the PR body, never raw plan text: the repository
  is public, and plans print IAM members and attribute values. CI plans only
  merged code.
