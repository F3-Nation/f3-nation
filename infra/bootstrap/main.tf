# The f3-github project: GitHub Actions' Workload Identity pool, the bucket
# that holds every stack's state, the account CI plans as, and the accounts
# release deploy jobs apply app stacks as. A person applies this stack: it
# grants the accounts CI uses, so CI must not be able to change it, and no CI
# account may write to its state.

locals {
  project_id = "f3-github"
  repo       = "F3-Nation/f3-nation"

  # The APIs enabled when this stack adopted the project, which imports.tf
  # imports. Importing an API that isn't enabled fails the plan, so an API
  # enabled later goes in services' second set, where the apply enables it.
  # To remove an API, delete it from whichever set lists it.
  adopted_services = toset([
    "cloudresourcemanager.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "serviceusage.googleapis.com",
    "storage-api.googleapis.com",
    "storage-component.googleapis.com",
    "storage.googleapis.com",
    "sts.googleapis.com",
  ])
  services = setunion(local.adopted_services, toset([]))

  # GitHub puts the environment a job runs in into its OIDC subject, so each
  # account trusts exactly one environment's jobs.
  subject_prefix = "principal://iam.googleapis.com/${google_iam_workload_identity_pool.github_actions.name}/subject/repo:${local.repo}:environment"

  # The accounts release deploy jobs apply an app's stack as, one per
  # environment: account ID => the GitHub environment whose jobs may act as
  # it, and the state prefix it may write. The app's stack makes the account
  # an owner of that environment's project.
  apply_accounts = {
    "tofu-me-staging"     = { environment = "me-staging", state_prefix = "apps/me/staging" }
    "tofu-me-production"  = { environment = "me-production", state_prefix = "apps/me/production" }
    "tofu-api-staging"    = { environment = "api-staging", state_prefix = "apps/api/staging" }
    "tofu-api-production" = { environment = "api-production", state_prefix = "apps/api/production" }
  }

  # The project that holds the shared Cloud SQL instances. No stack manages
  # it, so this stack adds only its own members to its policy.
  database_project = "f3data"

  # The runtime accounts of services that connect to a Cloud SQL instance in
  # database_project, each => the one instance it may connect to, so a staging
  # service can't reach the production database. An app stack can't grant this
  # itself: its apply account would need rights over f3data's whole policy.
  # Each account must exist before this stack is applied.
  cloudsql_clients = {
    "serviceAccount:cloudrun-f3-api@f3-api-app-staging.iam.gserviceaccount.com"          = "f3data-nonprod"
    "serviceAccount:cloudrun-f3-api@f3-api-app.iam.gserviceaccount.com"                  = "f3data"
    "serviceAccount:cloudrun-identity@f3nation-identity-staging.iam.gserviceaccount.com" = "f3data-nonprod"
    "serviceAccount:cloudrun-identity@f3nation-identity.iam.gserviceaccount.com"         = "f3data"
  }
}

module "project" {
  source = "../modules/project"

  project_id = local.project_id
  services   = local.services
  # People apply this stack through roles/admin on the organization, granted
  # to gcp.owners@f3nation.com. It covers this project and the state bucket,
  # the bucket's objects and IAM policy included, so neither policy here
  # names a person. No stack declares that grant, so no drift run reports its
  # loss: give the group access here before removing or narrowing it.
  iam_bindings = {
    # Drift runs read every stack, this one included.
    "roles/viewer"               = [google_service_account.tofu_plan.member]
    "roles/iam.securityReviewer" = [google_service_account.tofu_plan.member]
  }
  service_accounts = concat(
    [google_service_account.tofu_plan.email],
    [for a in google_service_account.tofu_apply : a.email],
  )
  buckets = [google_storage_bucket.state.name]
}

resource "google_iam_workload_identity_pool" "github_actions" {
  project                   = local.project_id
  workload_identity_pool_id = "github-actions"
  display_name              = "GitHub Actions"
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = local.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github_actions.workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  display_name                       = "GitHub"

  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
  }
  # Tokens from any other repository are refused before a binding is checked.
  attribute_condition = "attribute.repository==\"${local.repo}\""

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_storage_bucket" "state" {
  project  = local.project_id
  name     = "f3-tofu-state"
  location = "US"

  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  # Every write keeps the previous state object, so a corrupted or lost
  # state file can be restored.
  versioning {
    enabled = true
  }

  lifecycle_rule {
    condition {
      num_newer_versions = 50
      with_state         = "ARCHIVED"
    }
    action {
      type = "Delete"
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

data "google_iam_policy" "state" {
  binding {
    role    = "roles/storage.objectViewer"
    members = [google_service_account.tofu_plan.member]
  }
  # Refreshing the bucket itself needs storage.buckets.get; its IAM policy is
  # readable through the project-level iam.securityReviewer role.
  binding {
    role    = "roles/storage.bucketViewer"
    members = [google_service_account.tofu_plan.member]
  }

  # Each apply account reads and writes only its own stack's state. Listing
  # objects is checked against the bucket itself, so the condition allows
  # the bucket's name too; object reads and writes are checked against the
  # object's name, which must be under the prefix.
  dynamic "binding" {
    for_each = local.apply_accounts
    content {
      role    = "roles/storage.objectAdmin"
      members = [google_service_account.tofu_apply[binding.key].member]
      condition {
        title      = "${binding.key}-state"
        expression = "resource.name == \"projects/_/buckets/${google_storage_bucket.state.name}\" || resource.name.startsWith(\"projects/_/buckets/${google_storage_bucket.state.name}/objects/${binding.value.state_prefix}/\")"
      }
    }
  }
}

resource "google_storage_bucket_iam_policy" "state" {
  bucket      = google_storage_bucket.state.name
  policy_data = data.google_iam_policy.state.policy_data
}

# Read-only account the daily drift run and each release's plan-prod job plan
# as. Only jobs in the tofu-plan GitHub environment can act as it.
resource "google_service_account" "tofu_plan" {
  project      = local.project_id
  account_id   = "tofu-plan"
  display_name = "OpenTofu plan (read-only)"
}

data "google_iam_policy" "tofu_plan" {
  binding {
    role    = "roles/iam.workloadIdentityUser"
    members = ["${local.subject_prefix}:tofu-plan"]
  }
}

resource "google_service_account_iam_policy" "tofu_plan" {
  service_account_id = google_service_account.tofu_plan.name
  policy_data        = data.google_iam_policy.tofu_plan.policy_data
}


# The accounts release deploy jobs apply app stacks as. Each trusts only its
# environment's jobs, and that environment's deployment policy decides which
# refs may deploy to it.
resource "google_service_account" "tofu_apply" {
  for_each = local.apply_accounts

  project      = local.project_id
  account_id   = each.key
  display_name = "OpenTofu apply: ${each.value.environment}"
}

data "google_iam_policy" "tofu_apply" {
  for_each = local.apply_accounts

  binding {
    role    = "roles/iam.workloadIdentityUser"
    members = ["${local.subject_prefix}:${each.value.environment}"]
  }
}

resource "google_service_account_iam_policy" "tofu_apply" {
  for_each = local.apply_accounts

  service_account_id = google_service_account.tofu_apply[each.key].name
  policy_data        = data.google_iam_policy.tofu_apply[each.key].policy_data
}

resource "google_project_iam_member" "cloudsql_client" {
  for_each = local.cloudsql_clients

  project = local.database_project
  role    = "roles/cloudsql.client"
  member  = each.key

  condition {
    title      = "only-${each.value}"
    expression = "resource.name == \"projects/${local.database_project}/instances/${each.value}\""
  }
}

# Drift runs read f3data's IAM policy to plan the cloudsql_client grants.
resource "google_project_iam_member" "tofu_plan_database_project" {
  project = local.database_project
  role    = "roles/iam.securityReviewer"
  member  = google_service_account.tofu_plan.member
}

# Drift runs refresh infra/monitoring's metrics scope, and the provider looks
# up each watched project to do it. A project with its own stack grants
# tofu-plan roles/viewer there.
resource "google_project_iam_member" "tofu_plan_watched_project" {
  for_each = toset([
    "f3-slackbot",
    "f3-map-app",
    "f3-admin-portal",
    "f3-authentication",
    "f3nation-identity",
    "f3-region-pages-app",
    "f3data",
  ])

  project = each.value
  role    = "roles/browser"
  member  = google_service_account.tofu_plan.member
}
