# Every live object matches the config unless a run overrides it.
mock_provider "github" {}

override_data {
  target = data.github_rest_api.rulesets
  values = { body = "[{\"id\":11,\"name\":\"main\"}]" }
}

override_data {
  target = data.github_rest_api.ruleset["main"]
  values = { body = "{\"enforcement\":\"active\",\"target\":\"branch\",\"conditions\":{\"ref_name\":{\"include\":[\"~DEFAULT_BRANCH\"],\"exclude\":[]}},\"rules\":[{\"type\":\"deletion\"},{\"type\":\"pull_request\",\"parameters\":{\"allowed_merge_methods\":[\"squash\"],\"required_approving_review_count\":1,\"require_code_owner_review\":true,\"require_last_push_approval\":true,\"required_review_thread_resolution\":true,\"dismiss_stale_reviews_on_push\":false,\"require_extra_approval_for_unattributed_changes\":true,\"dismissal_restriction\":{\"enabled\":false,\"allowed_actors\":[]},\"required_reviewers\":[]}},{\"type\":\"required_status_checks\",\"parameters\":{\"strict_required_status_checks_policy\":false,\"do_not_enforce_on_create\":false,\"required_status_checks\":[{\"context\":\"lint\",\"integration_id\":5},{\"context\":\"build\",\"integration_id\":5}]}},{\"type\":\"merge_queue\",\"parameters\":{\"merge_method\":\"SQUASH\",\"grouping_strategy\":\"ALLGREEN\",\"check_response_timeout_minutes\":30,\"max_entries_to_build\":5,\"max_entries_to_merge\":5,\"min_entries_to_merge\":1,\"min_entries_to_merge_wait_minutes\":0}}]}" }
}

override_data {
  target = data.github_rest_api.teams
  values = { body = "[{\"slug\":\"approvers\",\"permission\":\"pull\"}]" }
}

override_data {
  target = data.github_rest_api.deploy_keys
  values = { body = "[]" }
}

override_data {
  target = data.github_rest_api.manual_settings[""]
  values = { body = "{\"has_wiki\":true,\"scanning\":{\"a\":\"on\",\"b\":\"on\"}}" }
}

override_data {
  target = data.github_rest_api.manual_settings["immutable-releases"]
  values = { body = "{\"enabled\":false,\"other\":1}" }
}

override_data {
  target = data.github_actions_variables.live
  values = { variables = [
    { name = "PROJECT", value = "p", created_at = null, updated_at = null },
    { name = "PEOPLE", value = "x", created_at = null, updated_at = null },
  ] }
}

variables {
  owner      = "o"
  repository = "r"
  settings = {
    description                     = "d"
    homepage_url                    = ""
    visibility                      = "public"
    default_branch                  = "main"
    topics                          = []
    is_template                     = false
    archived                        = false
    has_issues                      = true
    has_discussions                 = true
    has_projects                    = true
    has_wiki                        = true
    allow_forking                   = true
    allow_squash_merge              = true
    allow_merge_commit              = true
    allow_rebase_merge              = false
    allow_auto_merge                = true
    allow_update_branch             = true
    delete_branch_on_merge          = true
    squash_merge_commit_title       = "COMMIT_OR_PR_TITLE"
    squash_merge_commit_message     = "COMMIT_MESSAGES"
    merge_commit_title              = "MERGE_MESSAGE"
    merge_commit_message            = "PR_TITLE"
    web_commit_signoff_required     = false
    secret_scanning                 = true
    secret_scanning_push_protection = false
    vulnerability_alerts            = true
    dependabot_security_updates     = false
  }
  actions = {
    enabled                          = true
    allowed_actions                  = "all"
    sha_pinning_required             = false
    default_workflow_permissions     = "read"
    can_approve_pull_request_reviews = false
    oidc_use_default_subject         = true
  }
  pages = { cname = "example.com", https_enforced = true }
  rulesets = {
    main = {
      target        = "branch"
      include       = ["~DEFAULT_BRANCH"]
      bypass_actors = [{ actor_type = "OrganizationAdmin", bypass_mode = "always" }]
      deletion      = true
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
      required_status_checks = { strict = false, do_not_enforce_on_create = false, integration_id = 5, contexts = ["build", "lint"] }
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
  }
  teams               = { approvers = { id = 7, permission = "pull" } }
  variables           = { PROJECT = "p" }
  unmanaged_variables = ["PEOPLE"]
  manual_settings = {
    ""                   = { scanning = { a = "on", b = "on" } }
    "immutable-releases" = { enabled = false }
  }
}

run "passes_when_live_matches_the_config" {
  command = plan

  assert {
    condition     = toset(keys(local.live_ruleset_ids)) == toset(["main"]) && length(local.live_rules["main"]) > 10
    error_message = "The live ruleset must be read and compared."
  }

  assert {
    condition     = github_repository.this.security_and_analysis[0].secret_scanning[0].status == "enabled" && github_repository.this.security_and_analysis[0].secret_scanning_push_protection[0].status == "disabled"
    error_message = "Each security feature must follow its own setting."
  }

  assert {
    condition     = github_repository.this.archive_on_destroy
    error_message = "Destroying the resource must archive the repository instead of deleting it."
  }

  assert {
    condition     = github_repository_ruleset.this["main"].enforcement == "active" && github_repository_ruleset.this["main"].rules[0].deletion && !github_repository_ruleset.this["main"].rules[0].update
    error_message = "A ruleset must be active and hold only the rules it declares."
  }

  assert {
    condition     = toset([for c in github_repository_ruleset.this["main"].rules[0].required_status_checks[0].required_check : "${c.context}/${c.integration_id}"]) == toset(["build/5", "lint/5"])
    error_message = "Each required check must be tied to the app that reports it."
  }

  assert {
    condition     = [for b in github_repository_ruleset.this["main"].bypass_actors : "${b.actor_type}/${b.bypass_mode}"] == ["OrganizationAdmin/always"]
    error_message = "Only the declared actors may bypass a ruleset."
  }

  assert {
    condition     = github_repository_ruleset.this["main"].conditions[0].ref_name[0].include == tolist(["~DEFAULT_BRANCH"]) && github_repository_ruleset.this["main"].rules[0].pull_request[0].required_approving_review_count == 1 && github_repository_ruleset.this["main"].rules[0].pull_request[0].require_code_owner_review && length(github_repository_ruleset.this["main"].rules[0].merge_queue) == 1
    error_message = "A ruleset must cover its refs and carry its review and merge queue rules."
  }

  assert {
    condition     = github_team_repository.this["approvers"].permission == "pull"
    error_message = "A team must get only its declared permission."
  }

  assert {
    condition     = github_repository.this.allow_merge_commit && !github_repository.this.allow_rebase_merge
    error_message = "Each merge option must follow its own setting."
  }

  assert {
    condition     = toset(keys(github_actions_variable.this)) == toset(["PROJECT"])
    error_message = "Only declared variables may be managed."
  }

  assert {
    condition     = data.github_rest_api.manual_settings[""].endpoint == "repos/o/r"
    error_message = "The empty path must read the repository itself, with no trailing slash."
  }
}

run "plans_a_declared_ruleset_that_doesnt_exist_yet" {
  command = plan

  override_data {
    target = data.github_rest_api.rulesets
    values = { body = "[]" }
  }

  assert {
    condition     = length(local.changed_rules) == 0 && contains(keys(github_repository_ruleset.this), "main")
    error_message = "A new ruleset should be planned without reading its rules."
  }
}

run "warns_when_a_manual_setting_changes" {
  command = plan

  override_data {
    target = data.github_rest_api.manual_settings["immutable-releases"]
    values = { body = "{\"enabled\":true}" }
  }

  expect_failures = [check.manual_settings]
}

run "warns_when_part_of_a_nested_manual_setting_changes" {
  command = plan

  override_data {
    target = data.github_rest_api.manual_settings[""]
    values = { body = "{\"scanning\":{\"a\":\"on\",\"b\":\"off\"}}" }
  }

  expect_failures = [check.manual_settings]
}

run "warns_when_a_manual_setting_is_missing_from_the_response" {
  command = plan

  override_data {
    target = data.github_rest_api.manual_settings[""]
    values = { body = "{\"has_wiki\":true}" }
  }

  expect_failures = [check.manual_settings]
}

run "warns_when_a_rule_parameter_changes" {
  command = plan

  override_data {
    target = data.github_rest_api.ruleset["main"]
    values = { body = "{\"enforcement\":\"active\",\"target\":\"branch\",\"conditions\":{\"ref_name\":{\"include\":[\"~DEFAULT_BRANCH\"],\"exclude\":[]}},\"rules\":[{\"type\":\"deletion\"},{\"type\":\"pull_request\",\"parameters\":{\"allowed_merge_methods\":[\"squash\"],\"required_approving_review_count\":0,\"require_code_owner_review\":true,\"require_last_push_approval\":true,\"required_review_thread_resolution\":true,\"dismiss_stale_reviews_on_push\":false,\"require_extra_approval_for_unattributed_changes\":true,\"dismissal_restriction\":{\"enabled\":false,\"allowed_actors\":[]},\"required_reviewers\":[]}},{\"type\":\"required_status_checks\",\"parameters\":{\"strict_required_status_checks_policy\":false,\"do_not_enforce_on_create\":false,\"required_status_checks\":[{\"context\":\"lint\",\"integration_id\":5},{\"context\":\"build\",\"integration_id\":5}]}},{\"type\":\"merge_queue\",\"parameters\":{\"merge_method\":\"SQUASH\",\"grouping_strategy\":\"ALLGREEN\",\"check_response_timeout_minutes\":30,\"max_entries_to_build\":5,\"max_entries_to_merge\":5,\"min_entries_to_merge\":1,\"min_entries_to_merge_wait_minutes\":0}}]}" }
  }

  expect_failures = [check.ruleset_rules]
}

run "warns_when_a_parameter_the_provider_cant_set_changes" {
  command = plan

  override_data {
    target = data.github_rest_api.ruleset["main"]
    values = { body = "{\"enforcement\":\"active\",\"target\":\"branch\",\"conditions\":{\"ref_name\":{\"include\":[\"~DEFAULT_BRANCH\"],\"exclude\":[]}},\"rules\":[{\"type\":\"deletion\"},{\"type\":\"pull_request\",\"parameters\":{\"allowed_merge_methods\":[\"squash\"],\"required_approving_review_count\":1,\"require_code_owner_review\":true,\"require_last_push_approval\":true,\"required_review_thread_resolution\":true,\"dismiss_stale_reviews_on_push\":false,\"require_extra_approval_for_unattributed_changes\":false,\"dismissal_restriction\":{\"enabled\":false,\"allowed_actors\":[]},\"required_reviewers\":[]}},{\"type\":\"required_status_checks\",\"parameters\":{\"strict_required_status_checks_policy\":false,\"do_not_enforce_on_create\":false,\"required_status_checks\":[{\"context\":\"lint\",\"integration_id\":5},{\"context\":\"build\",\"integration_id\":5}]}},{\"type\":\"merge_queue\",\"parameters\":{\"merge_method\":\"SQUASH\",\"grouping_strategy\":\"ALLGREEN\",\"check_response_timeout_minutes\":30,\"max_entries_to_build\":5,\"max_entries_to_merge\":5,\"min_entries_to_merge\":1,\"min_entries_to_merge_wait_minutes\":0}}]}" }
  }

  expect_failures = [check.ruleset_rules]
}

run "warns_on_a_parameter_not_declared" {
  command = plan

  override_data {
    target = data.github_rest_api.ruleset["main"]
    values = { body = "{\"enforcement\":\"active\",\"target\":\"branch\",\"conditions\":{\"ref_name\":{\"include\":[\"~DEFAULT_BRANCH\"],\"exclude\":[]}},\"rules\":[{\"type\":\"deletion\"},{\"type\":\"pull_request\",\"parameters\":{\"allowed_merge_methods\":[\"squash\"],\"required_approving_review_count\":1,\"require_code_owner_review\":true,\"require_last_push_approval\":true,\"required_review_thread_resolution\":true,\"dismiss_stale_reviews_on_push\":false,\"require_extra_approval_for_unattributed_changes\":true,\"dismissal_restriction\":{\"enabled\":false,\"allowed_actors\":[]},\"required_reviewers\":[],\"new_parameter\":true}},{\"type\":\"required_status_checks\",\"parameters\":{\"strict_required_status_checks_policy\":false,\"do_not_enforce_on_create\":false,\"required_status_checks\":[{\"context\":\"lint\",\"integration_id\":5},{\"context\":\"build\",\"integration_id\":5}]}},{\"type\":\"merge_queue\",\"parameters\":{\"merge_method\":\"SQUASH\",\"grouping_strategy\":\"ALLGREEN\",\"check_response_timeout_minutes\":30,\"max_entries_to_build\":5,\"max_entries_to_merge\":5,\"min_entries_to_merge\":1,\"min_entries_to_merge_wait_minutes\":0}}]}" }
  }

  expect_failures = [check.ruleset_rules]
}

run "warns_when_a_required_check_is_dropped" {
  command = plan

  override_data {
    target = data.github_rest_api.ruleset["main"]
    values = { body = "{\"enforcement\":\"active\",\"target\":\"branch\",\"conditions\":{\"ref_name\":{\"include\":[\"~DEFAULT_BRANCH\"],\"exclude\":[]}},\"rules\":[{\"type\":\"deletion\"},{\"type\":\"pull_request\",\"parameters\":{\"allowed_merge_methods\":[\"squash\"],\"required_approving_review_count\":1,\"require_code_owner_review\":true,\"require_last_push_approval\":true,\"required_review_thread_resolution\":true,\"dismiss_stale_reviews_on_push\":false,\"require_extra_approval_for_unattributed_changes\":true,\"dismissal_restriction\":{\"enabled\":false,\"allowed_actors\":[]},\"required_reviewers\":[]}},{\"type\":\"required_status_checks\",\"parameters\":{\"strict_required_status_checks_policy\":false,\"do_not_enforce_on_create\":false,\"required_status_checks\":[{\"context\":\"lint\",\"integration_id\":5}]}},{\"type\":\"merge_queue\",\"parameters\":{\"merge_method\":\"SQUASH\",\"grouping_strategy\":\"ALLGREEN\",\"check_response_timeout_minutes\":30,\"max_entries_to_build\":5,\"max_entries_to_merge\":5,\"min_entries_to_merge\":1,\"min_entries_to_merge_wait_minutes\":0}}]}" }
  }

  expect_failures = [check.ruleset_rules]
}

run "warns_when_a_required_check_may_come_from_another_app" {
  command = plan

  override_data {
    target = data.github_rest_api.ruleset["main"]
    values = { body = "{\"enforcement\":\"active\",\"target\":\"branch\",\"conditions\":{\"ref_name\":{\"include\":[\"~DEFAULT_BRANCH\"],\"exclude\":[]}},\"rules\":[{\"type\":\"deletion\"},{\"type\":\"pull_request\",\"parameters\":{\"allowed_merge_methods\":[\"squash\"],\"required_approving_review_count\":1,\"require_code_owner_review\":true,\"require_last_push_approval\":true,\"required_review_thread_resolution\":true,\"dismiss_stale_reviews_on_push\":false,\"require_extra_approval_for_unattributed_changes\":true,\"dismissal_restriction\":{\"enabled\":false,\"allowed_actors\":[]},\"required_reviewers\":[]}},{\"type\":\"required_status_checks\",\"parameters\":{\"strict_required_status_checks_policy\":false,\"do_not_enforce_on_create\":false,\"required_status_checks\":[{\"context\":\"lint\",\"integration_id\":6},{\"context\":\"build\",\"integration_id\":6}]}},{\"type\":\"merge_queue\",\"parameters\":{\"merge_method\":\"SQUASH\",\"grouping_strategy\":\"ALLGREEN\",\"check_response_timeout_minutes\":30,\"max_entries_to_build\":5,\"max_entries_to_merge\":5,\"min_entries_to_merge\":1,\"min_entries_to_merge_wait_minutes\":0}}]}" }
  }

  expect_failures = [check.ruleset_rules]
}

run "warns_when_a_rule_is_added" {
  command = plan

  override_data {
    target = data.github_rest_api.ruleset["main"]
    values = { body = "{\"enforcement\":\"active\",\"target\":\"branch\",\"conditions\":{\"ref_name\":{\"include\":[\"~DEFAULT_BRANCH\"],\"exclude\":[]}},\"rules\":[{\"type\":\"deletion\"},{\"type\":\"pull_request\",\"parameters\":{\"allowed_merge_methods\":[\"squash\"],\"required_approving_review_count\":1,\"require_code_owner_review\":true,\"require_last_push_approval\":true,\"required_review_thread_resolution\":true,\"dismiss_stale_reviews_on_push\":false,\"require_extra_approval_for_unattributed_changes\":true,\"dismissal_restriction\":{\"enabled\":false,\"allowed_actors\":[]},\"required_reviewers\":[]}},{\"type\":\"required_status_checks\",\"parameters\":{\"strict_required_status_checks_policy\":false,\"do_not_enforce_on_create\":false,\"required_status_checks\":[{\"context\":\"lint\",\"integration_id\":5},{\"context\":\"build\",\"integration_id\":5}]}},{\"type\":\"merge_queue\",\"parameters\":{\"merge_method\":\"SQUASH\",\"grouping_strategy\":\"ALLGREEN\",\"check_response_timeout_minutes\":30,\"max_entries_to_build\":5,\"max_entries_to_merge\":5,\"min_entries_to_merge\":1,\"min_entries_to_merge_wait_minutes\":0}},{\"type\":\"required_signatures\"}]}" }
  }

  expect_failures = [check.ruleset_rules]
}

run "warns_when_a_ruleset_is_disabled" {
  command = plan

  override_data {
    target = data.github_rest_api.ruleset["main"]
    values = { body = "{\"enforcement\":\"disabled\",\"target\":\"branch\",\"conditions\":{\"ref_name\":{\"include\":[\"~DEFAULT_BRANCH\"],\"exclude\":[]}},\"rules\":[{\"type\":\"deletion\"},{\"type\":\"pull_request\",\"parameters\":{\"allowed_merge_methods\":[\"squash\"],\"required_approving_review_count\":1,\"require_code_owner_review\":true,\"require_last_push_approval\":true,\"required_review_thread_resolution\":true,\"dismiss_stale_reviews_on_push\":false,\"require_extra_approval_for_unattributed_changes\":true,\"dismissal_restriction\":{\"enabled\":false,\"allowed_actors\":[]},\"required_reviewers\":[]}},{\"type\":\"required_status_checks\",\"parameters\":{\"strict_required_status_checks_policy\":false,\"do_not_enforce_on_create\":false,\"required_status_checks\":[{\"context\":\"lint\",\"integration_id\":5},{\"context\":\"build\",\"integration_id\":5}]}},{\"type\":\"merge_queue\",\"parameters\":{\"merge_method\":\"SQUASH\",\"grouping_strategy\":\"ALLGREEN\",\"check_response_timeout_minutes\":30,\"max_entries_to_build\":5,\"max_entries_to_merge\":5,\"min_entries_to_merge\":1,\"min_entries_to_merge_wait_minutes\":0}}]}" }
  }

  expect_failures = [check.ruleset_rules]
}

run "warns_on_a_ruleset_not_declared" {
  command = plan

  override_data {
    target = data.github_rest_api.rulesets
    values = { body = "[{\"id\":11,\"name\":\"main\"},{\"id\":12,\"name\":\"rogue\"}]" }
  }

  expect_failures = [check.untracked_rulesets]
}

run "warns_when_a_teams_permission_changes" {
  command = plan

  override_data {
    target = data.github_rest_api.teams
    values = { body = "[{\"slug\":\"approvers\",\"permission\":\"admin\"}]" }
  }

  expect_failures = [check.team_permissions]
}

run "warns_on_a_team_not_declared" {
  command = plan

  override_data {
    target = data.github_rest_api.teams
    values = { body = "[{\"slug\":\"approvers\",\"permission\":\"pull\"},{\"slug\":\"rogue\",\"permission\":\"push\"}]" }
  }

  expect_failures = [check.untracked_teams]
}

run "warns_on_a_deploy_key" {
  command = plan

  override_data {
    target = data.github_rest_api.deploy_keys
    values = { body = "[{\"id\":1,\"title\":\"k\"}]" }
  }

  expect_failures = [check.untracked_deploy_keys]
}

run "warns_on_a_variable_not_declared" {
  command = plan

  override_data {
    target = data.github_actions_variables.live
    values = { variables = [{ name = "EXTRA", value = "x", created_at = null, updated_at = null }] }
  }

  expect_failures = [check.untracked_repository_variables]
}

run "rejects_an_actions_policy_it_cant_complete" {
  command = plan

  variables {
    actions = {
      enabled                          = true
      allowed_actions                  = "selected"
      sha_pinning_required             = false
      default_workflow_permissions     = "read"
      can_approve_pull_request_reviews = false
      oidc_use_default_subject         = true
    }
  }

  expect_failures = [var.actions]
}
