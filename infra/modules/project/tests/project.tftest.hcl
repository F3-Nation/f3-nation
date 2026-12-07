mock_provider "google" {
  mock_data "google_service_accounts" {
    defaults = { accounts = [{ email = "app@p.iam.gserviceaccount.com", account_id = null, disabled = null, display_name = null, member = null, name = null, unique_id = null }] }
  }
  mock_data "google_secret_manager_secrets" {
    defaults = { secrets = [{ secret_id = "oauth-client-secret", annotations = null, create_time = null, deletion_policy = null, deletion_protection = null, effective_annotations = null, effective_labels = null, expire_time = null, labels = null, name = null, project = null, replication = null, rotation = null, secret_type = null, tags = null, terraform_labels = null, topics = null, ttl = null, version_aliases = null, version_destroy_ttl = null }] }
  }
  mock_data "google_storage_buckets" {
    defaults = { buckets = [] }
  }
  mock_data "google_iam_policy" {
    defaults = { policy_data = "{}" }
  }
}

mock_provider "external" {
  mock_data "external" {
    defaults = { result = { services = "iam.googleapis.com,run.googleapis.com,secretmanager.googleapis.com" } }
  }
}

variables {
  project_id       = "p"
  services         = ["iam.googleapis.com", "run.googleapis.com", "secretmanager.googleapis.com"]
  iam_bindings     = { "roles/owner" = ["user:a@example.com"] }
  service_accounts = ["app@p.iam.gserviceaccount.com"]
  secrets          = ["oauth-client-secret"]
}

run "passes_when_everything_live_is_declared" {
  command = plan

  variables {
    iam_bindings = {
      "roles/owner"  = ["user:a@example.com"]
      "roles/viewer" = ["user:b@example.com", "serviceAccount:c@p.iam.gserviceaccount.com"]
    }
  }

  assert {
    condition     = toset(keys(google_project_service.this)) == toset(["iam.googleapis.com", "run.googleapis.com", "secretmanager.googleapis.com"])
    error_message = "Every declared API should be managed."
  }

  assert {
    condition = { for b in data.google_iam_policy.project.binding : b.role => toset(b.members) } == {
      "roles/owner"  = toset(["user:a@example.com"])
      "roles/viewer" = toset(["user:b@example.com", "serviceAccount:c@p.iam.gserviceaccount.com"])
    }
    error_message = "The project policy must hold exactly the declared bindings."
  }

  assert {
    condition     = alltrue([for s in google_project_service.this : s.disable_on_destroy == false])
    error_message = "Removing an API from the config must not disable it (or its dependents) from tofu."
  }
}

run "fails_on_an_enabled_api_not_declared" {
  command = plan

  variables {
    services = ["iam.googleapis.com", "run.googleapis.com"]
  }

  expect_failures = [terraform_data.untracked_check]
}

run "fails_on_a_service_account_not_declared" {
  command = plan

  variables {
    service_accounts = []
  }

  expect_failures = [terraform_data.untracked_check]
}

# Removing a managed resource takes two applies (infra/README.md): the first
# deletes it while its name is still declared, so a declared name with nothing
# live must pass.
run "passes_when_a_declared_resource_is_already_gone" {
  command = plan

  variables {
    service_accounts = ["app@p.iam.gserviceaccount.com", "retired@p.iam.gserviceaccount.com"]
    secrets          = ["oauth-client-secret", "retired-secret"]
    buckets          = ["retired-bucket"]
  }
}

run "fails_on_a_secret_not_declared" {
  command = plan

  variables {
    secrets = []
  }

  expect_failures = [terraform_data.untracked_check]
}

run "skips_the_secret_check_without_secret_manager" {
  command = plan

  override_data {
    target = data.external.enabled_services
    values = { result = { services = "iam.googleapis.com,run.googleapis.com" } }
  }

  variables {
    services = ["iam.googleapis.com", "run.googleapis.com"]
    secrets  = []
  }

  assert {
    condition     = length(data.google_secret_manager_secrets.live) == 0
    error_message = "Secrets can't be listed while Secret Manager is disabled, so the check must not try."
  }
}

run "passes_while_the_plan_enables_iam" {
  command = plan

  override_data {
    target = data.external.enabled_services
    values = { result = { services = "" } }
  }

  variables {
    services = ["iam.googleapis.com"]
  }

  assert {
    condition     = length(data.google_service_accounts.live) == 0
    error_message = "Accounts can't be listed while the IAM API is disabled, so the check must not try."
  }
}

run "fails_while_iam_is_neither_enabled_nor_declared" {
  command = plan

  override_data {
    target = data.external.enabled_services
    values = { result = { services = "" } }
  }

  variables {
    services = []
  }

  expect_failures = [terraform_data.untracked_check]
}

run "fails_on_a_bucket_not_declared" {
  command = plan

  override_data {
    target = data.external.enabled_services
    values = { result = { services = "iam.googleapis.com,run.googleapis.com,secretmanager.googleapis.com,storage.googleapis.com" } }
  }

  variables {
    services = ["iam.googleapis.com", "run.googleapis.com", "secretmanager.googleapis.com", "storage.googleapis.com"]
  }

  override_data {
    target = data.google_storage_buckets.live[0]
    values = { buckets = [{ name = "stray-bucket", labels = null, location = null, self_link = null, storage_class = null }] }
  }

  expect_failures = [terraform_data.untracked_check]
}

run "skips_the_bucket_check_without_the_storage_api" {
  command = plan

  assert {
    condition     = length(data.google_storage_buckets.live) == 0
    error_message = "Buckets can't be listed while the storage API is disabled, so the check must not try."
  }
}
