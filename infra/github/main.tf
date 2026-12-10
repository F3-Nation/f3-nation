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
    # The daily drift run plans as this environment's account. Its GitHub
    # App ID, installation ID and keys are set by hand with the app's secrets.
    "tofu-plan" = {
      reviewers         = []
      can_admins_bypass = true
      branches          = ["main"]
      tags              = []
      variables = {
        TOFU_PLAN_SA = "tofu-plan@f3-github.iam.gserviceaccount.com"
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

  # Only the branches and tags in deployment_rules may deploy.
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
