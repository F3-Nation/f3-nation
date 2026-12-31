# A repository's GitHub Actions environments: who approves a deploy, which
# branches and tags may deploy, and the plain variables each job reads.
# Secrets never reach state.

locals {
  deployment_rules = merge([
    for env, e in var.environments : merge(
      { for b in e.branches : "${env}/branch/${b}" => { environment = env, branch = b, tag = null } },
      { for t in e.tags : "${env}/tag/${t}" => { environment = env, branch = null, tag = t } },
    )
  ]...)

  variables = merge([
    for env, e in var.environments : {
      for name, value in e.variables : "${env}/${name}" => { environment = env, name = name, value = value }
    }
  ]...)
}

resource "github_repository_environment" "this" {
  for_each = var.environments

  repository          = var.repository
  environment         = each.key
  can_admins_bypass   = each.value.can_admins_bypass
  prevent_self_review = coalesce(each.value.prevent_self_review, length(each.value.reviewers) + length(each.value.reviewer_teams) > 0)

  dynamic "reviewers" {
    for_each = length(each.value.reviewers) + length(each.value.reviewer_teams) > 0 ? [1] : []
    content {
      users = [for login in each.value.reviewers : var.users[login]]
      teams = [for slug in each.value.reviewer_teams : var.teams[slug]]
    }
  }

  # Only refs matching the environment's custom rules may deploy, unless it
  # sets any_ref. Those are the rules in deployment_rules plus any added by
  # hand, which untracked_deployment_rules reports but this module doesn't
  # remove.
  dynamic "deployment_branch_policy" {
    for_each = each.value.any_ref ? [] : [1]
    content {
      protected_branches     = false
      custom_branch_policies = true
    }
  }
}

resource "github_repository_environment_deployment_policy" "this" {
  for_each = local.deployment_rules

  repository     = var.repository
  environment    = github_repository_environment.this[each.value.environment].environment
  branch_pattern = each.value.branch
  tag_pattern    = each.value.tag
}

resource "github_actions_environment_variable" "this" {
  for_each = local.variables

  repository    = var.repository
  environment   = github_repository_environment.this[each.value.environment].environment
  variable_name = each.value.name
  value         = each.value.value
}

# Report unexpected environments and extra variables or rules on managed
# environments without deleting them from GitHub.

# List environments directly because the provider's environment lister repeats
# the first page. The environments_listed check warns if the list is incomplete.
data "github_rest_api" "environments" {
  endpoint = "repos/${var.owner}/${var.repository}/environments?per_page=100"
}

data "github_actions_environment_variables" "live" {
  for_each = local.live_environments

  name        = var.repository
  environment = each.key
}

# Only an environment with custom rules has any to list: GitHub answers 404 for
# one open to any ref, which would fail the plan that restricts it.
data "github_repository_environment_deployment_policies" "live" {
  for_each = {
    for k, v in local.live_environments : k => v if contains(local.live_custom_policies_lower, lower(k))
  }

  repository  = var.repository
  environment = each.key
}

locals {
  live_environments_page = jsondecode(data.github_rest_api.environments.body)
  live_environment_names = [for e in local.live_environments_page.environments : e.name]
  # GitHub treats environment names as case-insensitive, so they are compared
  # in lower case.
  live_environment_names_lower = [for name in local.live_environment_names : lower(name)]

  # Declared environments that exist live. An environment added to the config
  # has nothing to read until it is applied, and GitHub answers 404.
  live_environments = {
    for k, v in var.environments : k => v
    if contains(local.live_environment_names_lower, lower(k))
  }
  live_custom_policies_lower = [
    for e in local.live_environments_page.environments : lower(e.name)
    if try(e.deployment_branch_policy.custom_branch_policies, false)
  ]

  # Approvers by environment, compared with the live listing because the
  # provider keeps the old reviewers in state when the whole approval rule is
  # removed, so the plan shows no change.
  live_reviewers = {
    for e in local.live_environments_page.environments : lower(e.name) => sort(flatten([
      for rule in try(e.protection_rules, []) : [
        for r in try(rule.reviewers, []) : "${r.type}/${r.reviewer.id}"
      ]
    ]))
  }
  changed_reviewers = sort([
    for env, e in local.live_environments : env
    if jsonencode(local.live_reviewers[lower(env)]) != jsonencode(sort(concat(
      [for login in e.reviewers : "User/${var.users[login]}"],
      [for slug in e.reviewer_teams : "Team/${var.teams[slug]}"],
    )))
  ])

  known_environments_lower = [
    for name in concat(keys(var.environments), var.unmanaged_environments) : lower(name)
  ]
  untracked_environments = sort([
    for name in local.live_environment_names : name if !contains(local.known_environments_lower, lower(name))
  ])
  untracked_environment_variables = sort(flatten([
    for env, d in data.github_actions_environment_variables.live : [
      for v in d.variables : "${env}/${v.name}" if !contains(concat(keys(var.environments[env].variables), var.environments[env].unmanaged_variables), v.name)
    ]
  ]))
  untracked_deployment_rules = sort(flatten([
    for env, d in data.github_repository_environment_deployment_policies.live : [
      for p in d.policies : "${env}/${lower(p.type)}/${p.pattern}"
      if !contains(lower(p.type) == "tag" ? var.environments[env].tags : var.environments[env].branches, p.pattern)
    ]
  ]))
}

check "environments_listed" {
  assert {
    condition     = local.live_environments_page.total_count <= length(local.live_environment_names)
    error_message = "${var.repository} has ${local.live_environments_page.total_count} environments but only ${length(local.live_environment_names)} were read, so untracked_environments missed some. Read every page in data.github_rest_api.environments."
  }
}

check "untracked_environments" {
  assert {
    condition     = length(local.untracked_environments) == 0
    error_message = "Environments in ${var.repository} not in the config: ${join(", ", local.untracked_environments)}. Add each to environments or unmanaged_environments, or delete it."
  }
}

check "environment_reviewers" {
  assert {
    condition     = length(local.changed_reviewers) == 0
    error_message = "Environments in ${var.repository} whose reviewers differ from the config: ${join(", ", local.changed_reviewers)}. If the plan shows no update to one, set its reviewers back in GitHub."
  }
}

check "untracked_environment_variables" {
  assert {
    condition     = length(local.untracked_environment_variables) == 0
    error_message = "Environment variables not in the config: ${join(", ", local.untracked_environment_variables)}. Add each to its environment's variables or unmanaged_variables, or delete it."
  }
}

check "untracked_deployment_rules" {
  assert {
    condition     = length(local.untracked_deployment_rules) == 0
    error_message = "Deployment branch and tag rules not in the config: ${join(", ", local.untracked_deployment_rules)}. Add each to its environment or delete it."
  }
}
