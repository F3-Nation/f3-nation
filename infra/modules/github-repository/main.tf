# A repository's settings: features and merge options, security scanning,
# GitHub Actions policy, Pages, rulesets, team access and repository-wide
# variables. Settings the provider can't write are checked against the
# expected values in manual_settings, so a change to one still shows in a
# plan.

resource "github_repository" "this" {
  name         = var.repository
  description  = var.settings.description
  homepage_url = var.settings.homepage_url
  visibility   = var.settings.visibility
  topics       = var.settings.topics
  is_template  = var.settings.is_template
  archived     = var.settings.archived

  has_issues      = var.settings.has_issues
  has_discussions = var.settings.has_discussions
  has_projects    = var.settings.has_projects
  has_wiki        = var.settings.has_wiki

  allow_forking               = var.settings.allow_forking
  allow_squash_merge          = var.settings.allow_squash_merge
  allow_merge_commit          = var.settings.allow_merge_commit
  allow_rebase_merge          = var.settings.allow_rebase_merge
  allow_auto_merge            = var.settings.allow_auto_merge
  allow_update_branch         = var.settings.allow_update_branch
  delete_branch_on_merge      = var.settings.delete_branch_on_merge
  squash_merge_commit_title   = var.settings.squash_merge_commit_title
  squash_merge_commit_message = var.settings.squash_merge_commit_message
  merge_commit_title          = var.settings.merge_commit_title
  merge_commit_message        = var.settings.merge_commit_message
  web_commit_signoff_required = var.settings.web_commit_signoff_required

  # The provider's schema also takes AI detection and non-provider patterns
  # here, but it neither reads nor sends them, so setting them would do
  # nothing. They belong in manual_settings.
  security_and_analysis {
    secret_scanning {
      status = var.settings.secret_scanning ? "enabled" : "disabled"
    }
    secret_scanning_push_protection {
      status = var.settings.secret_scanning_push_protection ? "enabled" : "disabled"
    }
  }

  # Without this, destroying the resource deletes the repository.
  archive_on_destroy = true

  lifecycle {
    prevent_destroy = true
  }
}

resource "github_branch_default" "this" {
  repository = var.repository
  branch     = var.settings.default_branch
}

resource "github_repository_vulnerability_alerts" "this" {
  repository = var.repository
  enabled    = var.settings.vulnerability_alerts
}

resource "github_repository_dependabot_security_updates" "this" {
  repository = var.repository
  enabled    = var.settings.dependabot_security_updates
}

resource "github_actions_repository_permissions" "this" {
  repository           = var.repository
  enabled              = var.actions.enabled
  allowed_actions      = var.actions.allowed_actions
  sha_pinning_required = var.actions.sha_pinning_required
}

resource "github_workflow_repository_permissions" "this" {
  repository                       = var.repository
  default_workflow_permissions     = var.actions.default_workflow_permissions
  can_approve_pull_request_reviews = var.actions.can_approve_pull_request_reviews
}

# The subject claim in each workflow's OIDC token, which cloud trust policies
# match on.
resource "github_actions_repository_oidc_subject_claim_customization_template" "this" {
  repository  = var.repository
  use_default = var.actions.oidc_use_default_subject
}

resource "github_repository_pages" "this" {
  repository     = var.repository
  build_type     = "workflow"
  cname          = var.pages.cname
  https_enforced = var.pages.https_enforced
}

resource "github_repository_ruleset" "this" {
  for_each = var.rulesets

  repository  = var.repository
  name        = each.key
  target      = each.value.target
  enforcement = "active"

  conditions {
    ref_name {
      include = each.value.include
      exclude = each.value.exclude
    }
  }

  dynamic "bypass_actors" {
    for_each = each.value.bypass_actors
    content {
      actor_type  = bypass_actors.value.actor_type
      actor_id    = bypass_actors.value.actor_id
      bypass_mode = bypass_actors.value.bypass_mode
    }
  }

  rules {
    creation         = each.value.creation
    update           = each.value.update
    deletion         = each.value.deletion
    non_fast_forward = each.value.non_fast_forward

    dynamic "pull_request" {
      for_each = each.value.pull_request[*]
      content {
        allowed_merge_methods             = pull_request.value.allowed_merge_methods
        required_approving_review_count   = pull_request.value.required_approving_review_count
        require_code_owner_review         = pull_request.value.require_code_owner_review
        require_last_push_approval        = pull_request.value.require_last_push_approval
        required_review_thread_resolution = pull_request.value.required_review_thread_resolution
        dismiss_stale_reviews_on_push     = pull_request.value.dismiss_stale_reviews_on_push
      }
    }

    dynamic "required_status_checks" {
      for_each = each.value.required_status_checks[*]
      content {
        strict_required_status_checks_policy = required_status_checks.value.strict
        do_not_enforce_on_create             = required_status_checks.value.do_not_enforce_on_create

        dynamic "required_check" {
          for_each = required_status_checks.value.contexts
          content {
            context        = required_check.value
            integration_id = required_status_checks.value.integration_id
          }
        }
      }
    }

    dynamic "merge_queue" {
      for_each = each.value.merge_queue[*]
      content {
        merge_method                      = merge_queue.value.merge_method
        grouping_strategy                 = merge_queue.value.grouping_strategy
        check_response_timeout_minutes    = merge_queue.value.check_response_timeout_minutes
        max_entries_to_build              = merge_queue.value.max_entries_to_build
        max_entries_to_merge              = merge_queue.value.max_entries_to_merge
        min_entries_to_merge              = merge_queue.value.min_entries_to_merge
        min_entries_to_merge_wait_minutes = merge_queue.value.min_entries_to_merge_wait_minutes
      }
    }
  }
}

resource "github_team_repository" "this" {
  for_each = var.teams

  repository = var.repository
  team_id    = tostring(each.value.id)
  permission = each.value.permission
}

resource "github_actions_variable" "this" {
  for_each = var.variables

  repository    = var.repository
  variable_name = each.key
  value         = each.value
}

# The checks below read GitHub directly instead of the resources above, so
# they also catch what the provider doesn't read: the settings it can't manage,
# and rulesets, teams and variables nobody declared.

data "github_rest_api" "manual_settings" {
  for_each = var.manual_settings

  endpoint = trimsuffix("repos/${var.owner}/${var.repository}/${each.key}", "/")

  # The provider returns GitHub's error object as the body on a 404.
  lifecycle {
    postcondition {
      condition     = self.code == 200
      error_message = "GitHub answered ${self.code} for ${self.endpoint}, so it couldn't be checked."
    }
  }
}

data "github_rest_api" "rulesets" {
  endpoint = "repos/${var.owner}/${var.repository}/rulesets?includes_parents=false&per_page=100"
}

data "github_rest_api" "ruleset" {
  for_each = local.live_ruleset_ids

  endpoint = "repos/${var.owner}/${var.repository}/rulesets/${each.value}"
}

data "github_rest_api" "teams" {
  endpoint = "repos/${var.owner}/${var.repository}/teams?per_page=100"
}

data "github_rest_api" "deploy_keys" {
  endpoint = "repos/${var.owner}/${var.repository}/keys?per_page=100"

  # The provider returns GitHub's error object as the body on a 404.
  lifecycle {
    postcondition {
      condition     = self.code == 200
      error_message = "GitHub answered ${self.code} for ${self.endpoint}, so it couldn't be checked."
    }
  }
}

data "github_actions_variables" "live" {
  name = var.repository
}

locals {
  live_settings = { for path, d in data.github_rest_api.manual_settings : path => jsondecode(d.body) }

  # Values are compared as JSON, so lists compare whole. An object is compared
  # by the members declared, since GitHub returns others it may add to.
  changed_manual_settings = sort(flatten([
    for path, fields in var.manual_settings : [
      for name, want in fields : trimprefix("${path} ${name}", " ")
      if can(keys(want)) ? anytrue([
        for member, value in want : jsonencode(try(local.live_settings[path][name][member], null)) != jsonencode(value)
      ]) : jsonencode(try(local.live_settings[path][name], null)) != jsonencode(want)
    ]
  ]))

  live_rulesets = jsondecode(data.github_rest_api.rulesets.body)
  # Declared rulesets that exist live, by name. One added to the config has
  # nothing to read until it is applied.
  live_ruleset_ids = { for r in local.live_rulesets : r.name => r.id if contains(keys(var.rulesets), r.name) }

  # Each ruleset as a flat map of "<rule>.<parameter>" => JSON value, for
  # what is declared and what is live. bypass_actors is left out: GitHub
  # returns it only to a token that can edit the ruleset.
  declared_rules = {
    for name, r in var.rulesets : name => merge(
      {
        enforcement = jsonencode("active")
        target      = jsonencode(r.target)
        include     = jsonencode(sort(r.include))
        exclude     = jsonencode(sort(r.exclude))
        rules = jsonencode(sort(concat(
          [for rule, on in {
            creation = r.creation, update = r.update, deletion = r.deletion, non_fast_forward = r.non_fast_forward
          } : rule if on],
          [for rule, on in {
            pull_request           = r.pull_request != null
            required_status_checks = r.required_status_checks != null
            merge_queue            = r.merge_queue != null
          } : rule if on],
        )))
      },
      r.pull_request == null ? {} : {
        for k, v in merge({ for k, v in r.pull_request : k => v if k != "unmanaged" }, r.pull_request.unmanaged) :
        "pull_request.${k}" => jsonencode(v)
      },
      r.required_status_checks == null ? {} : {
        "required_status_checks.strict_required_status_checks_policy" = jsonencode(r.required_status_checks.strict)
        "required_status_checks.do_not_enforce_on_create"             = jsonencode(r.required_status_checks.do_not_enforce_on_create)
        "required_status_checks.required_status_checks" = jsonencode(sort([
          for c in r.required_status_checks.contexts : "${c} from app ${r.required_status_checks.integration_id}"
        ]))
      },
      r.merge_queue == null ? {} : { for k, v in r.merge_queue : "merge_queue.${k}" => jsonencode(v) },
    )
  }
  live_rules = {
    for name, d in data.github_rest_api.ruleset : name => merge(concat(
      [
        for r in [jsondecode(d.body)] : {
          enforcement = jsonencode(r.enforcement)
          target      = jsonencode(r.target)
          include     = jsonencode(sort(r.conditions.ref_name.include))
          exclude     = jsonencode(sort(r.conditions.ref_name.exclude))
          rules       = jsonencode(sort([for rule in r.rules : rule.type]))
        }
      ],
      [
        for rule in jsondecode(d.body).rules : {
          for k, v in try(rule.parameters, {}) : "${rule.type}.${k}" =>
          k == "required_status_checks" ? jsonencode(sort([
            for c in v : "${c.context} from app ${coalesce(try(c.integration_id, null), "any")}"
          ])) : jsonencode(v)
        }
      ],
    )...)
  }
  # A live parameter the config doesn't declare counts too, so one GitHub adds
  # is noticed. required_reviewers is left to the resource, which reads it.
  changed_rules = sort(flatten([
    for name, live in local.live_rules : [
      for k in setunion(keys(local.declared_rules[name]), keys(live)) : "${name} ${k}"
      if try(live[k], null) != try(local.declared_rules[name][k], null) && k != "pull_request.required_reviewers"
    ]
  ]))
  untracked_rulesets = sort([for r in local.live_rulesets : r.name if !contains(keys(var.rulesets), r.name)])

  live_teams = { for t in jsondecode(data.github_rest_api.teams.body) : t.slug => t.permission }
  changed_teams = sort([
    for slug, permission in local.live_teams : slug
    if contains(keys(var.teams), slug) && try(var.teams[slug].permission, null) != permission
  ])
  untracked_teams = sort([for slug in keys(local.live_teams) : slug if !contains(keys(var.teams), slug)])

  untracked_repository_variables = sort([
    for v in data.github_actions_variables.live.variables : v.name
    if !contains(concat(keys(var.variables), var.unmanaged_variables), v.name)
  ])
}

# Each listing is read as one page of 100, so a full page may have left some out.
check "listings_complete" {
  assert {
    condition = alltrue([
      for d in [data.github_rest_api.rulesets, data.github_rest_api.teams, data.github_rest_api.deploy_keys] :
      length(jsondecode(d.body)) < 100
    ])
    error_message = "${var.repository} may have more rulesets, teams or deploy keys than were read, so the untracked checks may have missed some. Read every page of each listing."
  }
}

check "manual_settings" {
  assert {
    condition     = length(local.changed_manual_settings) == 0
    error_message = "Settings of ${var.repository} that differ from manual_settings: ${join(", ", local.changed_manual_settings)}. Set each back in GitHub, or change its expected value."
  }
}

check "ruleset_rules" {
  assert {
    condition     = length(local.changed_rules) == 0
    error_message = "Ruleset rules in ${var.repository} that differ from the config: ${join(", ", local.changed_rules)}. An apply can set the ones the provider supports, but updating a ruleset may drop its pull_request.unmanaged parameters; set those in GitHub."
  }
}

check "untracked_rulesets" {
  assert {
    condition     = length(local.untracked_rulesets) == 0
    error_message = "Rulesets in ${var.repository} not in the config: ${join(", ", local.untracked_rulesets)}. Add each to rulesets or delete it."
  }
}

check "team_permissions" {
  assert {
    condition     = length(local.changed_teams) == 0
    error_message = "Teams whose permission on ${var.repository} differs from the config: ${join(", ", local.changed_teams)}. Change the config or apply it."
  }
}

check "untracked_teams" {
  assert {
    condition     = length(local.untracked_teams) == 0
    error_message = "Teams with access to ${var.repository} not in the config: ${join(", ", local.untracked_teams)}. Add each to teams or remove its access."
  }
}

check "untracked_deploy_keys" {
  assert {
    condition     = length(jsondecode(data.github_rest_api.deploy_keys.body)) == 0
    error_message = "${var.repository} has deploy keys, which give access tied to no person and which this module doesn't declare. Delete each."
  }
}

check "untracked_repository_variables" {
  assert {
    condition     = length(local.untracked_repository_variables) == 0
    error_message = "Repository-wide variables in ${var.repository} not in the config: ${join(", ", local.untracked_repository_variables)}. Add each to variables or unmanaged_variables, or delete it."
  }
}
