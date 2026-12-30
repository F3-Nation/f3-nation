# GitHub settings managed by hand

This stack declares the settings of `F3-Nation/f3-nation` that the
[GitHub provider](https://search.opentofu.org/provider/integrations/github/latest)
can manage: the repository's features, merge options and scanning, GitHub
Actions policy, Pages, rulesets, team access, environments and variables. This
file lists the settings that affect how we work or what is protected and that
the stack doesn't manage, with where to change each one.

Who belongs to the organization and to each team is managed in GitHub on
purpose. The stack declares which teams reach the repository and which team
approves each deploy; their members are never in code.

## Checked by every plan

`manual_settings` and `pull_request.unmanaged` in
[`repository.tf`](repository.tf) hold the expected values. A plan warns when a
live value differs, and the daily drift run reports it. To change one, change
it in GitHub and update its expected value in a PR. Deploy keys have no
expected value to update: the module's `untracked_deploy_keys` check allows
none.

Paths start at the repository's **Settings** tab.

| Setting                                                                                               | Where to change it                    |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Pull requests on or off, and who may open them                                                        | General → Features → Pull requests    |
| Secret scanning: AI detection, non-provider patterns, validity checks                                 | Advanced Security → Secret Protection |
| Secret scanning: who may bypass push protection, and who may dismiss alerts                           | Advanced Security → Secret Protection |
| Private vulnerability reporting                                                                       | Advanced Security                     |
| Code scanning (CodeQL) default setup: languages, query suite, threat model, schedule                  | Advanced Security → Code scanning     |
| Dependabot runner type                                                                                | Advanced Security → Dependabot        |
| Immutable releases                                                                                    | General → Releases                    |
| Which outside contributors' workflow runs need approval                                               | Actions → General                     |
| How long workflow artifacts and logs are kept                                                         | Actions → General                     |
| Whether the OIDC subject claim uses immutable IDs, which the Google Cloud trust would have to match   | Actions → General                     |
| Deploy keys: none may exist                                                                           | Deploy keys                           |
| Copilot code review: custom instructions, MCP servers, context from other repositories                | Copilot → Code review                 |
| `main` ruleset: the extra approval for unattributed changes, and the limit on who may dismiss reviews | Rules → Rulesets → `main`             |

An apply that updates the `main` ruleset sends it without the last row's two
parameters, which could switch them off until someone sets them back. So make a
change to that ruleset in GitHub first, then in `repository.tf`, and apply only
once the plan shows no update to it.

## Not checked

No plan compares these, so none reports a change to them. Some hold a secret or a
person's details, some need a permission the drift run's app doesn't have, and
the rest have no check. Compare them with this list by hand when you review
the repository's settings.

### Repository

| Setting                                                         | Expected                                                                                                                   | Where to change it                      |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Direct collaborators and invitations                            | Membership, so managed in GitHub. Prefer a team to a person                                                                | Collaborators and teams                 |
| Webhooks                                                        | One, for issue, pull request and review events, with SSL verification on. Its URL is private                               | Webhooks                                |
| Autolink references                                             | None                                                                                                                       | Autolink references                     |
| Interaction limits                                              | None                                                                                                                       | Moderation options → Interaction limits |
| Limit on each person's open pull requests                       | Off                                                                                                                        | Moderation options                      |
| Custom secret scanning patterns                                 | None                                                                                                                       | Advanced Security → Secret Protection   |
| Actions cache size and retention                                | GitHub's defaults                                                                                                          | Actions → General                       |
| Self-hosted runners                                             | None                                                                                                                       | Actions → Runners                       |
| Use the PR title for squash merges (the deprecated API setting) | Off; the stack sets the squash title and message                                                                           | API only                                |
| Copilot cloud agent                                             | Firewall on with GitHub's recommended allowlist; every validation tool on; its workflow runs need approval; no MCP servers | Copilot → Cloud agent                   |
| Social preview image                                            | None                                                                                                                       | General                                 |

### Variables

| Variable               | On         | Why the stack leaves it alone                      |
| ---------------------- | ---------- | -------------------------------------------------- |
| `CODEOWNERS_SLACK_IDS` | Repository | Maps people to Slack accounts, so it is membership |

Plans read every live variable to find undeclared ones, so these values are in
the private state bucket.

### Secrets

Set a repository secret with `gh secret set <name>`, an environment's by adding
`--env <environment>`, and the organization's by adding `--org F3-Nation` and
the repositories that may read it. The value never goes in this repository or
in OpenTofu state.

| Scope                               | Secrets                                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository                          | `POSTHOG_KEY`, `POSTHOG_PERSONAL_API_KEY`, `PREVIEW_GOOGLE_MAPS_API_KEY`, `PREVIEW_POSTHOG_KEY`, `SLACK_CODEOWNERS_WEBHOOK_URL`, `SLACK_MONOREPO_WEBHOOK_URL`, `TURBO_TOKEN`          |
| `posthog-production` environment    | `POSTHOG_ALERTS_API_KEY`                                                                                                                                                              |
| `pr-sandbox-test` environment       | `MAPS_TEST_KEY`                                                                                                                                                                       |
| `release-please` environment        | `RELEASE_PLEASE_APP_ID`, `RELEASE_PLEASE_APP_PRIVATE_KEY`; the key must exist nowhere else ([Who can release and approve](../../docs/RELEASE_PROCESS.md#who-can-release-and-approve)) |
| `tofu-plan` environment             | `CLOUDFLARE_API_TOKEN`, `GH_APP_PRIVATE_KEY` ([GitHub and Cloudflare](../README.md#github-and-cloudflare))                                                                            |
| Organization, shared with this repo | `AGENT_SKILLS_APP_ID`, `AGENT_SKILLS_APP_PRIVATE_KEY`                                                                                                                                 |

### Organization

These belong to the `F3-Nation` organization and reach every repository in it,
so a stack for one repository doesn't manage them. An organization owner
changes them under the organization's **Settings**.

| Setting                                                                                   | Why it matters here                                                                               |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Members, teams and team members                                                           | They decide who approves deploys and who reviews code                                             |
| Members' base permission on repositories                                                  | Gives every member at least that access to this repository                                        |
| Two-factor authentication requirement                                                     | Protects every account that can merge or deploy                                                   |
| What members may do: create repositories, change visibility, delete, invite collaborators | Can override what the repository allows                                                           |
| Actions policy and default workflow permissions                                           | A stricter organization policy overrides this repository's                                        |
| Whether repositories may have deploy keys                                                 | Overrides the repository                                                                          |
| Organization rulesets                                                                     | Add to the repository's own                                                                       |
| The `WIF_PROVIDER` variable                                                               | Every deploy signs in to Google Cloud through it                                                  |
| Installed GitHub Apps, their permissions and their repositories                           | An app can write here without a person. The Release Please app also bypasses the release rulesets |
| OAuth app access and personal access token policies                                       | Decide which outside tools can act as a member                                                    |

## What the drift run can't see

The drift run's GitHub App has read access only. Of the settings
this stack declares, GitHub hides two from such a token: the repository's merge options, and who may bypass each ruleset.
[`drift-unreadable.json`](drift-unreadable.json) lists those attributes, and
the drift run ignores a change to them alone, including one that is merged but
not yet applied. A plan with a repository
admin's token reads and compares everything, so run one (`tofu plan`, as in
[GitHub and Cloudflare](../README.md#github-and-cloudflare)) when you review
these settings.

A ruleset added to `repository.tf` needs its `bypass_actors` listed there too.
