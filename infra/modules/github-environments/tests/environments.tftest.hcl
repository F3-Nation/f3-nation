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
