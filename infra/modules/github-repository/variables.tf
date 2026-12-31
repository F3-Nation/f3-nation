variable "owner" {
  description = "The account that owns the repository."
  type        = string
}

variable "repository" {
  description = "The repository this module manages."
  type        = string
}

variable "settings" {
  description = "The repository's own settings. None is optional, so a value left at GitHub's default is still written down and checked."
  type = object({
    description                     = string
    homepage_url                    = string
    visibility                      = string
    default_branch                  = string
    topics                          = list(string)
    is_template                     = bool
    archived                        = bool
    has_issues                      = bool
    has_discussions                 = bool
    has_projects                    = bool
    has_wiki                        = bool
    allow_forking                   = bool
    allow_squash_merge              = bool
    allow_merge_commit              = bool
    allow_rebase_merge              = bool
    allow_auto_merge                = bool
    allow_update_branch             = bool
    delete_branch_on_merge          = bool
    squash_merge_commit_title       = string
    squash_merge_commit_message     = string
    merge_commit_title              = string
    merge_commit_message            = string
    web_commit_signoff_required     = bool
    secret_scanning                 = bool
    secret_scanning_push_protection = bool
    vulnerability_alerts            = bool
    dependabot_security_updates     = bool
  })
}

variable "actions" {
  description = "GitHub Actions policy: which actions may run, whether each must be pinned to a commit SHA, and what the workflow token (GITHUB_TOKEN) may do by default. allowed_actions is all or local_only; selected needs a list this module doesn't take."
  type = object({
    enabled                          = bool
    allowed_actions                  = string
    sha_pinning_required             = bool
    default_workflow_permissions     = string
    can_approve_pull_request_reviews = bool
    oidc_use_default_subject         = bool
  })

  validation {
    condition     = contains(["all", "local_only"], var.actions.allowed_actions)
    error_message = "allowed_actions must be all or local_only."
  }
}

variable "pages" {
  description = "The GitHub Pages site, published by a workflow."
  type = object({
    cname          = string
    https_enforced = bool
  })
}

variable "rulesets" {
  description = "Ruleset name => what it protects, who may bypass it, and its rules. pull_request.unmanaged holds rule parameters the provider can't set, by their GitHub API names: they are only checked."
  type = map(object({
    target  = string
    include = list(string)
    exclude = optional(list(string), [])
    bypass_actors = list(object({
      actor_type  = string
      actor_id    = optional(number)
      bypass_mode = string
    }))
    creation         = optional(bool, false)
    update           = optional(bool, false)
    deletion         = optional(bool, false)
    non_fast_forward = optional(bool, false)
    pull_request = optional(object({
      allowed_merge_methods             = list(string)
      required_approving_review_count   = number
      require_code_owner_review         = bool
      require_last_push_approval        = bool
      required_review_thread_resolution = bool
      dismiss_stale_reviews_on_push     = bool
      unmanaged = object({
        require_extra_approval_for_unattributed_changes = bool
        dismissal_restriction = object({
          enabled        = bool
          allowed_actors = list(string)
        })
      })
    }))
    required_status_checks = optional(object({
      strict                   = bool
      do_not_enforce_on_create = bool
      integration_id           = number
      contexts                 = list(string)
    }))
    merge_queue = optional(object({
      merge_method                      = string
      grouping_strategy                 = string
      check_response_timeout_minutes    = number
      max_entries_to_build              = number
      max_entries_to_merge              = number
      min_entries_to_merge              = number
      min_entries_to_merge_wait_minutes = number
    }))
  }))
}

variable "teams" {
  description = "Team slug => its GitHub team ID and its permission on the repository. Who is in a team is managed in GitHub."
  type = map(object({
    id         = number
    permission = string
  }))
}

variable "variables" {
  description = "Repository-wide GitHub Actions variables."
  type        = map(string)
}

variable "unmanaged_variables" {
  description = "Live repository-wide variables this module leaves alone. Any other live variable not in variables fails untracked_repository_variables."
  type        = list(string)
  default     = []
}

variable "manual_settings" {
  description = "Settings the provider can't manage: API path under the repository (empty for the repository itself) => the fields to check and their expected values. Fields not listed, and members not listed in an object, aren't checked."
  type        = any
  default     = {}
}
