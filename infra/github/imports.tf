# Keep these imports so an empty state adopts the live environments instead
# of failing to create them. Variables added after adoption have no import.

import {
  for_each = toset([
    "me-staging", "me-production", "tofu-plan", "api-staging", "api-production",
    "admin-staging", "admin-production", "analytics-nonprod", "analytics-production",
    "auth-staging", "auth-production", "auth3-staging", "auth3-production", "copilot", "github-pages",
    "map-staging", "map-production", "posthog-production", "region-pages-staging", "region-pages-production",
    "release-please", "slackbot-staging", "slackbot-production", "staging-refresh",
  ])
  to = module.environments.github_repository_environment.this[each.key]
  id = "${local.repository}:${each.key}"
}

locals {
  adopted_deployment_rules = {
    "me-staging/branch/main"                     = 66274333
    "me-staging/tag/me@*"                        = 66274334
    "me-production/branch/main"                  = 67483893
    "me-production/tag/me@*"                     = 67483896
    "tofu-plan/branch/main"                      = 70051834
    "api-staging/branch/main"                    = 66274320
    "api-staging/tag/api@*"                      = 66274321
    "api-production/branch/main"                 = 67483859
    "api-production/tag/api@*"                   = 67483860
    "admin-staging/branch/main"                  = 66274310
    "admin-staging/tag/admin@*"                  = 66274311
    "admin-production/branch/main"               = 67483844
    "admin-production/tag/admin@*"               = 67483845
    "analytics-nonprod/branch/main"              = 66274314
    "analytics-nonprod/tag/analytics@*"          = 66274315
    "analytics-production/branch/main"           = 67483850
    "analytics-production/tag/analytics@*"       = 67483852
    "auth-staging/branch/main"                   = 66274326
    "auth-staging/tag/auth@*"                    = 66274327
    "auth-staging/tag/auth3@*"                   = 66274328
    "auth-production/branch/main"                = 67483871
    "auth-production/tag/auth@*"                 = 67483873
    "github-pages/branch/main"                   = 50730877
    "github-pages/tag/homepage@*"                = 50740002
    "map-staging/branch/main"                    = 66274329
    "map-staging/tag/map@*"                      = 66274330
    "map-production/branch/main"                 = 67483883
    "map-production/tag/map@*"                   = 67483886
    "posthog-production/branch/main"             = 70960177
    "region-pages-staging/branch/main"           = 66274336
    "region-pages-staging/tag/region-pages@*"    = 66274337
    "region-pages-production/branch/main"        = 67483904
    "region-pages-production/tag/region-pages@*" = 67483906
    "release-please/branch/main"                 = 66761246
    "slackbot-staging/branch/main"               = 66274338
    "slackbot-staging/tag/slackbot@*"            = 66274339
    "slackbot-production/branch/main"            = 67483909
    "slackbot-production/tag/slackbot@*"         = 67483910
    "staging-refresh/branch/main"                = 66350477
  }
  adopted_variables = [
    "me-staging/WIF_SA", "me-production/WIF_SA", "tofu-plan/TOFU_PLAN_SA", "tofu-plan/GH_APP_ID",
    "api-staging/WIF_SA", "api-production/WIF_SA",
    "admin-staging/WIF_SA",
    "admin-production/WIF_SA",
    "analytics-nonprod/WIF_SA",
    "analytics-production/WIF_SA",
    "auth-staging/WIF_SA",
    "auth-production/WIF_SA",
    "auth3-staging/WIF_SA",
    "auth3-production/WIF_SA",
    "map-staging/WIF_SA",
    "map-production/WIF_SA",
    "region-pages-staging/WIF_SA",
    "region-pages-production/WIF_SA",
    "slackbot-staging/WIF_SA",
    "slackbot-production/WIF_SA",
  ]
}

import {
  for_each = local.adopted_deployment_rules
  to       = module.environments.github_repository_environment_deployment_policy.this[each.key]
  id       = "${local.repository}:${split("/", each.key)[0]}:${each.value}"
}

import {
  for_each = toset(local.adopted_variables)
  to       = module.environments.github_actions_environment_variable.this[each.key]
  id       = "${local.repository}:${replace(each.key, "/", ":")}"
}

import {
  to = module.repository.github_repository.this
  id = local.repository
}

import {
  to = module.repository.github_branch_default.this
  id = local.repository
}

import {
  to = module.repository.github_repository_vulnerability_alerts.this
  id = local.repository
}

import {
  to = module.repository.github_repository_dependabot_security_updates.this
  id = local.repository
}

import {
  to = module.repository.github_actions_repository_permissions.this
  id = local.repository
}

import {
  to = module.repository.github_workflow_repository_permissions.this
  id = local.repository
}

import {
  to = module.repository.github_actions_repository_oidc_subject_claim_customization_template.this
  id = local.repository
}

import {
  to = module.repository.github_repository_pages.this
  id = local.repository
}

import {
  for_each = { "main" = 8088554, "release-branches" = 27686667, "release-tags" = 27686665 }
  to       = module.repository.github_repository_ruleset.this[each.key]
  id       = "${local.repository}:${each.value}"
}

import {
  for_each = local.teams
  to       = module.repository.github_team_repository.this[each.key]
  id       = "${each.value}:${local.repository}"
}

import {
  for_each = toset(["POSTHOG_PROJECT_ID", "PREVIEW_WIF_PROVIDER", "PREVIEW_WIF_SA", "PR_AUTHOR_NUDGE_LIVE", "TURBO_TEAM"])
  to       = module.repository.github_actions_variable.this[each.key]
  id       = "${local.repository}:${each.key}"
}
