# infra (OpenTofu)

These rules apply to files under `infra/`. How the stacks fit together and how
to run them: [`README.md`](README.md).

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
  source) on resources the stack owns, and list Google's service agents in
  them. Use `*_iam_member` only on a resource another stack or project owns.
- Adopt existing resources with `import` blocks in the stack's `imports.tf`,
  never `tofu import` on the command line, so a fresh state can be rebuilt
  from the config.
- Keep secret values out of state: declare `google_secret_manager_secret`
  and its IAM, never a `google_secret_manager_secret_version` with the value.
- Give every root a `backend "gcs"` in the `f3-tofu-state` bucket with its own
  `prefix`, and commit its `.terraform.lock.hcl` locked for `linux_amd64`,
  `darwin_arm64` and `darwin_amd64`
  (`tofu providers lock -platform=linux_amd64 -platform=darwin_arm64 -platform=darwin_amd64`).
- Add each new root to the `drift` job's `matrix.root` and `outputs`, and to
  the `drift-issue` job's `ROOTS`, in
  [`.github/workflows/infra.yml`](../.github/workflows/infra.yml).
- A module's behavior (a check, a computed policy) gets a `tofu test` in its
  `tests/` directory with mocked providers.
- Put the output of [`scripts/plan-summary.sh`](scripts/plan-summary.sh) for
  every changed stack into the PR body, never raw plan text: the repository
  is public, and plans print IAM members and attribute values. CI plans only
  merged code.
