# This repository's own settings, managed through modules/github-repository.
# Every setting that affects how we work or what is protected is stated, even
# at GitHub's default. What no provider resource can set is listed in
# manual_settings, which plans check, and in MANUAL_SETTINGS.md.

locals {
  # GitHub App IDs.
  github_actions_app = 15368
  release_please_app = 3897987

  # Only Release Please and organization admins may write release refs.
  release_bypass_actors = [
    { actor_type = "Integration", actor_id = local.release_please_app, bypass_mode = "always" },
    { actor_type = "OrganizationAdmin", bypass_mode = "always" },
  ]
}

module "repository" {
  source = "../modules/github-repository"

  owner      = "F3-Nation"
  repository = local.repository

  settings = {
    description    = "F3 Nation Monorepo"
    homepage_url   = ""
    visibility     = "public"
    default_branch = "main"
    topics         = []
    is_template    = false
    archived       = false

    has_issues      = true
    has_discussions = true
    has_projects    = true
    has_wiki        = true
    allow_forking   = true

    # The main ruleset narrows these to squash merges for main, so squash
    # merging must stay on. The squash title and message apply to main too.
    allow_squash_merge          = true
    allow_merge_commit          = true
    allow_rebase_merge          = false
    allow_auto_merge            = true
    allow_update_branch         = true
    delete_branch_on_merge      = true
    squash_merge_commit_title   = "COMMIT_OR_PR_TITLE"
    squash_merge_commit_message = "COMMIT_MESSAGES"
    merge_commit_title          = "MERGE_MESSAGE"
    merge_commit_message        = "PR_TITLE"
    web_commit_signoff_required = false

    secret_scanning                 = true
    secret_scanning_push_protection = true
    # Dependabot alerts. Renovate opens the update PRs, so Dependabot's own
    # security PRs are off.
    vulnerability_alerts        = true
    dependabot_security_updates = false
  }

  actions = {
    enabled              = true
    allowed_actions      = "all"
    sha_pinning_required = false
    # What GITHUB_TOKEN may do in a workflow that declares no permissions.
    default_workflow_permissions     = "write"
    can_approve_pull_request_reviews = true
    # The Workload Identity pools match on GitHub's default subject claim.
    oidc_use_default_subject = true
  }

  pages = {
    cname          = "apps.f3nation.com"
    https_enforced = true
  }

  rulesets = {
    "main" = {
      target           = "branch"
      include          = ["~DEFAULT_BRANCH"]
      bypass_actors    = [{ actor_type = "OrganizationAdmin", bypass_mode = "always" }]
      creation         = true
      deletion         = true
      non_fast_forward = true

      pull_request = {
        allowed_merge_methods             = ["squash"]
        required_approving_review_count   = 1
        require_code_owner_review         = true
        require_last_push_approval        = true
        required_review_thread_resolution = true
        dismiss_stale_reviews_on_push     = false
        unmanaged = {
          require_extra_approval_for_unattributed_changes = true
          dismissal_restriction                           = { enabled = false, allowed_actors = [] }
        }
      }

      # Every workflow that waits on these checks keeps its own copy of the
      # list, which must change with this one (.github/AGENTS.md). The merge
      # queue tests each PR on top of main, so branches needn't be up to date.
      required_status_checks = {
        strict                   = false
        do_not_enforce_on_create = false
        integration_id           = local.github_actions_app
        contexts = [
          "format-check", "lint", "typecheck", "build", "test-coverage",
          "security-audit", "lint-title", "db-schema-sync", "release-steps",
        ]
      }

      merge_queue = {
        merge_method                      = "SQUASH"
        grouping_strategy                 = "ALLGREEN"
        check_response_timeout_minutes    = 30
        max_entries_to_build              = 5
        max_entries_to_merge              = 5
        min_entries_to_merge              = 1
        min_entries_to_merge_wait_minutes = 0
      }
    }

    # scripts/release-protections.sh checks these two against its own copy, so
    # a change here must be made there as well.
    "release-branches" = {
      target           = "branch"
      include          = ["refs/heads/release-please--*"]
      bypass_actors    = local.release_bypass_actors
      creation         = true
      update           = true
      deletion         = true
      non_fast_forward = true
    }
    "release-tags" = {
      target        = "tag"
      include       = ["refs/tags/*@*"]
      bypass_actors = local.release_bypass_actors
      creation      = true
      update        = true
      deletion      = true
    }
  }

  # Read access lets each team approve deploys and nothing more.
  teams = { for slug, id in local.teams : slug => { id = id, permission = "pull" } }

  variables = {
    POSTHOG_PROJECT_ID   = "499486"
    PREVIEW_WIF_PROVIDER = "projects/163365835674/locations/global/workloadIdentityPools/github/providers/github-oidc"
    PREVIEW_WIF_SA       = "github-deployer@f3-nation-dev.iam.gserviceaccount.com"
    PR_AUTHOR_NUDGE_LIVE = "true"
    TURBO_TEAM           = "f3-nation"
  }
  # Maps codeowners to their Slack accounts, so it follows group membership,
  # which is managed outside this repository.
  unmanaged_variables = ["CODEOWNERS_SLACK_IDS"]

  # MANUAL_SETTINGS.md says where to change each of these, except the Dependabot
  # updates, secret scanning and push protection entries: settings manages
  # those, and they repeat here because security_and_analysis is compared
  # whole. Change both together.
  manual_settings = {
    "" = {
      has_pull_requests            = true
      pull_request_creation_policy = "all"
      security_and_analysis = {
        dependabot_security_updates               = { status = "disabled" }
        secret_scanning                           = { status = "enabled" }
        secret_scanning_ai_detection              = { status = "enabled" }
        secret_scanning_delegated_alert_dismissal = { status = "enabled" }
        secret_scanning_delegated_bypass          = { status = "enabled" }
        secret_scanning_delegated_bypass_options  = { reviewers = [{ mode = "ALWAYS", reviewer_id = 1, reviewer_type = "ORG_ADMIN", security_configuration_id = 0 }] }
        secret_scanning_non_provider_patterns     = { status = "enabled" }
        secret_scanning_push_protection           = { status = "enabled" }
        secret_scanning_validity_checks           = { status = "enabled" }
      }
    }
    "private-vulnerability-reporting"                  = { enabled = true }
    "immutable-releases"                               = { enabled = false }
    "actions/permissions/fork-pr-contributor-approval" = { approval_policy = "first_time_contributors" }
    "actions/permissions/artifact-and-log-retention"   = { days = 90 }
    "actions/oidc/customization/sub"                   = { use_immutable_subject = false }
    "dependabot/runner-settings"                       = { runner_type = "standard" }
    "code-scanning/default-setup" = {
      state        = "configured"
      languages    = ["actions", "javascript", "javascript-typescript", "python", "typescript"]
      query_suite  = "default"
      threat_model = "remote"
      schedule     = "weekly"
    }
    "copilot/code-review/settings" = {
      custom_instructions_enabled = true
      mcp_enabled                 = true
      cross_repo_context_enabled  = true
    }
  }
}
