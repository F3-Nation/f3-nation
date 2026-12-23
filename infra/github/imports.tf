# Keep these imports so an empty state adopts the live environments instead
# of failing to create them. Variables added after adoption have no import.

import {
  for_each = toset(["me-staging", "me-production", "tofu-plan", "api-staging", "api-production", "github-pages"])
  to       = module.environments.github_repository_environment.this[each.key]
  id       = "${local.repository}:${each.key}"
}

locals {
  adopted_deployment_rules = {
    "me-staging/branch/main"      = 66274333
    "me-staging/tag/me@*"         = 66274334
    "me-production/branch/main"   = 67483893
    "me-production/tag/me@*"      = 67483896
    "tofu-plan/branch/main"       = 70051834
    "api-staging/branch/main"     = 66274320
    "api-staging/tag/api@*"       = 66274321
    "api-production/branch/main"  = 67483859
    "api-production/tag/api@*"    = 67483860
    "github-pages/branch/main"    = 50730877
    "github-pages/tag/homepage@*" = 50740002
  }
  adopted_variables = [
    "me-staging/WIF_SA", "me-production/WIF_SA", "tofu-plan/TOFU_PLAN_SA", "tofu-plan/GH_APP_ID",
    "api-staging/WIF_SA", "api-production/WIF_SA",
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
