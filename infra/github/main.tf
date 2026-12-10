# The repository's GitHub Actions environments: who approves a deploy, which
# branches and tags may deploy, and the plain variables each job reads.
# Secrets are added by hand (infra/README.md) and never reach state.

locals {
  repository = "f3-nation"

  # Reviewers by login => GitHub user ID; the API takes the ID.
  users = {
    BigGillyStyle  = 1938508
    evanpetzoldt   = 48631145
    michaeldpotter = 6589130
    taterhead247   = 26818765
  }

  environments = {
    "me-staging" = {
      reviewers         = []
      can_admins_bypass = true
      branches          = ["main"]
      tags              = ["me@*"]
      variables = {
        WIF_SA        = "github-actions-deploy@f3-me-app-staging.iam.gserviceaccount.com"
        TOFU_APPLY_SA = "tofu-me-staging@f3-github.iam.gserviceaccount.com"
      }
    }
    "me-production" = {
      reviewers         = ["BigGillyStyle", "evanpetzoldt", "michaeldpotter", "taterhead247"]
      can_admins_bypass = false
      branches          = ["main"]
      tags              = ["me@*"]
      variables = {
        WIF_SA        = "github-actions-deploy@f3-me-app.iam.gserviceaccount.com"
        TOFU_APPLY_SA = "tofu-me-production@f3-github.iam.gserviceaccount.com"
      }
    }
    # The daily drift run plans as this environment's account, and reads the
    # "F3 Nation Tofu Plan" app's private key and the Cloudflare read token
    # from secrets set by hand (infra/README.md).
    "tofu-plan" = {
      reviewers         = []
      can_admins_bypass = true
      branches          = ["main"]
      tags              = []
      variables = {
        TOFU_PLAN_SA = "tofu-plan@f3-github.iam.gserviceaccount.com"
        GH_APP_ID    = "6144110"
      }
    }
  }

  deployment_rules = merge([
    for env, e in local.environments : merge(
      { for b in e.branches : "${env}/branch/${b}" => { environment = env, branch = b, tag = null } },
      { for t in e.tags : "${env}/tag/${t}" => { environment = env, branch = null, tag = t } },
    )
  ]...)

  variables = merge([
    for env, e in local.environments : {
      for name, value in e.variables : "${env}/${name}" => { environment = env, name = name, value = value }
    }
  ]...)
}

resource "github_repository_environment" "this" {
  for_each = local.environments

  repository          = local.repository
  environment         = each.key
  can_admins_bypass   = each.value.can_admins_bypass
  prevent_self_review = length(each.value.reviewers) > 0

  dynamic "reviewers" {
    for_each = length(each.value.reviewers) > 0 ? [1] : []
    content {
      users = [for login in each.value.reviewers : local.users[login]]
    }
  }

  # Only refs matching the environment's custom rules may deploy. Those are
  # the rules in deployment_rules plus any added by hand, which
  # untracked_deployment_rules reports but this root doesn't remove.
  deployment_branch_policy {
    protected_branches     = false
    custom_branch_policies = true
  }
}

resource "github_repository_environment_deployment_policy" "this" {
  for_each = local.deployment_rules

  repository     = local.repository
  environment    = github_repository_environment.this[each.value.environment].environment
  branch_pattern = each.value.branch
  tag_pattern    = each.value.tag
}

resource "github_actions_environment_variable" "this" {
  for_each = local.variables

  repository    = local.repository
  environment   = github_repository_environment.this[each.value.environment].environment
  variable_name = each.value.name
  value         = each.value.value
}

# Untracked-resource checks: anything live that this root doesn't declare
# warns in every plan and stays in the drift issue until it is added here.

# List environments directly because the provider's environment lister repeats
# the first page. The environments_listed check warns if the list is incomplete.
data "github_rest_api" "environments" {
  endpoint = "repos/F3-Nation/${local.repository}/environments?per_page=100"
}

data "github_actions_environment_variables" "live" {
  for_each = local.live_environments

  name        = local.repository
  environment = each.key
}

data "github_repository_environment_deployment_policies" "live" {
  for_each = local.live_environments

  repository  = local.repository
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
    for k, v in local.environments : k => v
    if contains(local.live_environment_names_lower, lower(k))
  }

  # Environments this root doesn't manage yet: other apps' (each app's own
  # adoption adds them to local.environments) and the release and docs
  # workflows'. Listing them keeps a new environment from going unnoticed.
  unmanaged_environments = [
    "admin-production", "admin-staging", "analytics-nonprod", "analytics-production",
    "api-production", "api-staging", "auth-production", "auth-staging",
    "auth3-production", "auth3-staging", "copilot", "github-pages",
    "map-production", "map-staging", "region-pages-production", "region-pages-staging",
    "release-plan", "release-please", "slackbot-production", "slackbot-staging",
    "staging-refresh",
  ]

  known_environments_lower = [
    for name in concat(keys(local.environments), local.unmanaged_environments) : lower(name)
  ]
  untracked_environments = sort([
    for name in local.live_environment_names : name if !contains(local.known_environments_lower, lower(name))
  ])
  untracked_environment_variables = sort(flatten([
    for env, d in data.github_actions_environment_variables.live : [
      for v in d.variables : "${env}/${v.name}" if !contains(keys(local.environments[env].variables), v.name)
    ]
  ]))
  untracked_deployment_rules = sort(flatten([
    for env, d in data.github_repository_environment_deployment_policies.live : [
      for p in d.policies : "${env}/${lower(p.type)}/${p.pattern}"
      if !contains(lower(p.type) == "tag" ? local.environments[env].tags : local.environments[env].branches, p.pattern)
    ]
  ]))
}

check "environments_listed" {
  assert {
    condition     = local.live_environments_page.total_count <= length(local.live_environment_names)
    error_message = "${local.repository} has ${local.live_environments_page.total_count} environments but only ${length(local.live_environment_names)} were read, so untracked_environments missed some. Read every page in data.github_rest_api.environments."
  }
}

check "untracked_environments" {
  assert {
    condition     = length(local.untracked_environments) == 0
    error_message = "Environments in ${local.repository} not in this root: ${join(", ", local.untracked_environments)}. Add each to local.environments or delete it."
  }
}

check "untracked_environment_variables" {
  assert {
    condition     = length(local.untracked_environment_variables) == 0
    error_message = "Environment variables not in this root: ${join(", ", local.untracked_environment_variables)}. Add each to its environment's variables or delete it."
  }
}

check "untracked_deployment_rules" {
  assert {
    condition     = length(local.untracked_deployment_rules) == 0
    error_message = "Deployment branch and tag rules not in this root: ${join(", ", local.untracked_deployment_rules)}. Add each to its environment or delete it."
  }
}
