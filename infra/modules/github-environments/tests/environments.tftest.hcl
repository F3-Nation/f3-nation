# Every live object matches the config unless a run overrides it. Two live
# names differ from the config only in case: the managed "Prod" and the
# unmanaged "Other".
mock_provider "github" {
  mock_data "github_rest_api" {
    defaults = { body = "{\"total_count\": 3, \"environments\": [{\"name\": \"Prod\"}, {\"name\": \"staging\"}, {\"name\": \"Other\"}]}" }
  }
  mock_data "github_actions_environment_variables" {
    defaults = { variables = [] }
  }
  mock_data "github_repository_environment_deployment_policies" {
    defaults = { policies = [] }
  }
}

variables {
  owner      = "o"
  repository = "r"
  users      = { alice = 1 }
  environments = {
    prod    = { reviewers = ["alice"], can_admins_bypass = false, branches = ["main"], tags = ["app@*"], variables = { SA = "a" } }
    staging = { reviewers = [], can_admins_bypass = true, branches = ["main"], tags = [], variables = {} }
  }
  unmanaged_environments = ["other"]
}

run "passes_when_live_matches_the_config" {
  command = plan

  assert {
    condition     = toset(keys(local.live_environments)) == toset(["prod", "staging"])
    error_message = "A declared environment whose live name differs only in case should still be read."
  }

  assert {
    condition     = length(github_repository_environment.this["prod"].reviewers) == 1 && github_repository_environment.this["prod"].reviewers[0].users == toset([1])
    error_message = "Production must require approval from user 1."
  }

  assert {
    condition     = github_repository_environment.this["prod"].prevent_self_review
    error_message = "Production must stop a reviewer from approving their own deployment."
  }

  assert {
    condition     = length(github_repository_environment.this["staging"].reviewers) == 0
    error_message = "Staging must not require reviewers."
  }

  assert {
    condition     = !github_repository_environment.this["prod"].can_admins_bypass
    error_message = "Production must not let administrators skip required approvals."
  }

  assert {
    condition     = github_repository_environment.this["staging"].can_admins_bypass
    error_message = "Staging must let administrators skip approvals."
  }

  assert {
    condition = alltrue([
      for env in ["prod", "staging"] :
      github_repository_environment.this[env].deployment_branch_policy[0].custom_branch_policies
      && !github_repository_environment.this[env].deployment_branch_policy[0].protected_branches
    ])
    error_message = "Every environment must deploy only through its custom rules, never protected branches."
  }

  assert {
    condition = toset(keys(github_repository_environment_deployment_policy.this)) == toset([
      "prod/branch/main",
      "prod/tag/app@*",
      "staging/branch/main",
    ])
    error_message = "Deployment rules must be generated from each environment's branches and tags."
  }

  assert {
    condition     = github_repository_environment_deployment_policy.this["prod/tag/app@*"].tag_pattern == "app@*"
    error_message = "Production must keep its app@* tag rule."
  }
}

run "plans_a_declared_environment_that_doesnt_exist_yet" {
  command = plan

  variables {
    environments = {
      prod    = { reviewers = ["alice"], can_admins_bypass = false, branches = ["main"], tags = ["app@*"], variables = { SA = "a" } }
      staging = { reviewers = [], can_admins_bypass = true, branches = ["main"], tags = [], variables = {} }
      new     = { reviewers = [], can_admins_bypass = true, branches = ["main"], tags = [], variables = {} }
    }
  }

  assert {
    condition     = !contains(keys(local.live_environments), "new") && contains(keys(github_repository_environment.this), "new")
    error_message = "A new environment should be planned without reading its variables or rules."
  }
}

run "warns_when_the_environment_list_is_incomplete" {
  command = plan

  override_data {
    target = data.github_rest_api.environments
    values = { body = "{\"total_count\": 4, \"environments\": [{\"name\": \"Prod\"}, {\"name\": \"staging\"}, {\"name\": \"Other\"}]}" }
  }

  expect_failures = [check.environments_listed]
}

run "warns_on_an_environment_not_declared" {
  command = plan

  override_data {
    target = data.github_rest_api.environments
    values = { body = "{\"total_count\": 4, \"environments\": [{\"name\": \"Prod\"}, {\"name\": \"staging\"}, {\"name\": \"Other\"}, {\"name\": \"rogue\"}]}" }
  }

  expect_failures = [check.untracked_environments]
}

run "warns_on_a_variable_not_declared" {
  command = plan

  override_data {
    target = data.github_actions_environment_variables.live["prod"]
    values = { variables = [{ name = "EXTRA", value = "x", created_at = null, updated_at = null }] }
  }

  expect_failures = [check.untracked_environment_variables]
}

run "warns_on_a_deployment_rule_not_declared" {
  command = plan

  override_data {
    target = data.github_repository_environment_deployment_policies.live["prod"]
    values = { policies = [{ type = "branch", pattern = "release/*" }] }
  }

  expect_failures = [check.untracked_deployment_rules]
}

run "rejects_a_reviewer_without_a_user_id" {
  command = plan

  variables {
    environments = {
      prod = { reviewers = ["bob"], can_admins_bypass = false, branches = ["main"], tags = [], variables = {} }
    }
  }

  expect_failures = [var.environments]
}

run "requires_approval_from_a_team" {
  command = plan

  variables {
    teams = { deployers = 7 }
    environments = {
      prod    = { reviewers = [], reviewer_teams = ["deployers"], can_admins_bypass = false, branches = ["main"], tags = ["app@*"], variables = { SA = "a" } }
      staging = { reviewers = [], can_admins_bypass = true, branches = ["main"], tags = [], variables = {} }
    }
  }

  assert {
    condition     = length(github_repository_environment.this["prod"].reviewers) == 1 && github_repository_environment.this["prod"].reviewers[0].teams == toset([7]) && length(github_repository_environment.this["prod"].reviewers[0].users) == 0
    error_message = "Production must require approval from team 7 alone."
  }

  assert {
    condition     = github_repository_environment.this["prod"].prevent_self_review
    error_message = "A team reviewer must not approve their own deployment."
  }
}

run "rejects_a_reviewer_team_without_a_team_id" {
  command = plan

  variables {
    environments = {
      prod = { reviewers = [], reviewer_teams = ["deployers"], can_admins_bypass = false, branches = ["main"], tags = [], variables = {} }
    }
  }

  expect_failures = [var.environments]
}

run "lets_an_environment_allow_self_review" {
  command = plan

  variables {
    teams = { deployers = 7 }
    environments = {
      prod    = { reviewers = [], reviewer_teams = ["deployers"], can_admins_bypass = false, branches = ["main"], tags = ["app@*"], variables = { SA = "a" } }
      staging = { reviewers = [], reviewer_teams = ["deployers"], prevent_self_review = false, can_admins_bypass = false, branches = ["main"], tags = ["app@*"], variables = {} }
    }
  }

  assert {
    condition     = length(github_repository_environment.this["staging"].reviewers) == 1 && github_repository_environment.this["staging"].reviewers[0].teams == toset([7])
    error_message = "Staging must still require approval from team 7."
  }

  assert {
    condition     = !github_repository_environment.this["staging"].prevent_self_review
    error_message = "An environment that sets prevent_self_review = false must let a reviewer approve their own deployment."
  }

  assert {
    condition     = github_repository_environment.this["prod"].prevent_self_review
    error_message = "An environment that leaves prevent_self_review unset must keep blocking self-review when it has reviewers."
  }
}

run "rejects_blocking_self_review_without_reviewers" {
  command = plan

  variables {
    environments = {
      staging = { reviewers = [], prevent_self_review = true, can_admins_bypass = true, branches = ["main"], tags = [], variables = {} }
    }
  }

  expect_failures = [var.environments]
}
