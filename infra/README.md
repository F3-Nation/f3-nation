# Infrastructure (OpenTofu)

Every piece of F3's cloud infrastructure that a stack here owns, from APIs to
IAM, is declared in this directory and changed only through
[OpenTofu](https://opentofu.org). A resource that exists but isn't declared is
a bug, and for the kinds of resource [Untracked resources](#untracked-resources)
lists, the plan fails on it.

## Layout

| Path                                   | What it owns                                                                                                                          | Who applies it                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| [`bootstrap/`](bootstrap/)             | The `f3-github` project: the GitHub Actions Workload Identity pool, the `f3-tofu-state` bucket, and the read-only `tofu-plan` account | A project owner, from their own machine |
| [`modules/project/`](modules/project/) | One project's enabled APIs, its whole IAM policy, and the untracked-resource checks                                                   | Used by every stack                     |

State for every stack lives in the `f3-tofu-state` bucket, one prefix per
stack. The bucket keeps old versions of each state file, so a corrupted or
lost one can be restored; restoring state doesn't undo changes an apply made
to live resources.

`bootstrap/` is applied by a person because it grants the accounts CI runs
as: if CI could apply it, CI could grant itself anything.

## Working on a stack

Install the OpenTofu version in [`.opentofu-version`](.opentofu-version),
`gcloud` and `jq`, and sign in twice: `gcloud auth login` for the
untracked-API check, which lists APIs through `gcloud`, and
`gcloud auth application-default login` for the providers. Then from the
stack's directory:

```bash
tofu init
tofu plan -out=tfplan
bash ../scripts/plan-summary.sh . tfplan   # from infra/<stack>; adjust the path for deeper stacks
```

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

## IAM is authoritative

Stacks set whole IAM policies (`google_project_iam_policy`,
`google_*_iam_policy`), never single members, on everything they own. An
apply removes any grant made outside tofu, so a grant someone needs goes into
the config. On a resource another team or project owns, a stack adds only its
own members (`google_*_iam_member`).

Google's service agents (`service-<number>@gcp-sa-*` and similar) hold roles
on each project they serve. A project's policy lists them; dropping one breaks
the service it belongs to.

## Untracked resources

[`modules/project/`](modules/project/) fails the plan, naming each offender,
while a project has an enabled API, a service account, a Secret Manager secret
or a Cloud Storage bucket that its stack doesn't declare. Either import it
into the stack or delete it. Listing service accounts needs the IAM API, so every
stack declares `iam.googleapis.com` in its services; the plan fails while it is
neither enabled nor declared.

The names the check allows (`service_accounts`, `secrets`, `buckets`) are kept
apart from the resources a stack manages, so deleting a managed one takes two
changes. First remove its resource block and apply, leaving its name in the
list: the account, secret or bucket still exists while that plan is made, and
a name already gone from the list would fail it. Then remove the name.

The daily drift run (the `drift` job in
[`.github/workflows/infra.yml`](../.github/workflows/infra.yml)) plans every
stack and opens an issue on any difference or failure.

## Bootstrapping a new state bucket

The state bucket has to exist before `bootstrap/` can store its own state in
it. To rebuild the state after the bucket is lost (the `f3-github` project and
its Workload Identity pool and provider must still exist), as a project owner
on `f3-github`:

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
  `tofu validate` and `tofu test` in every directory, with no credentials.
- **`drift`**, daily and on demand from `main`: plans each stack as
  `tofu-plan` in the `tofu-plan` GitHub environment, which deploys only from
  `main`. `drift-issue` opens or comments on the drift issue.
