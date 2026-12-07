# The f3-github project: GitHub Actions' Workload Identity pool, the bucket
# that holds every stack's state, and the two accounts CI runs tofu as.
# A person applies this stack: it grants the accounts CI uses, so CI must
# not be able to change it.

locals {
  project_id = "f3-github"
  repo       = "F3-Nation/f3-nation"

  # GitHub puts the environment a job runs in into its OIDC subject, so each
  # account trusts exactly one environment's jobs.
  subject_prefix = "principal://iam.googleapis.com/${google_iam_workload_identity_pool.github_actions.name}/subject/repo:${local.repo}:environment"
}

module "project" {
  source = "../modules/project"

  project_id = local.project_id
  services = [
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
  ]
  iam_bindings = {
    "roles/owner" = ["user:tackle@f3nation.com"]
    # Drift runs read every stack, this one included.
    "roles/viewer"               = [google_service_account.tofu_plan.member]
    "roles/iam.securityReviewer" = [google_service_account.tofu_plan.member]
  }
  service_accounts = [
    google_service_account.tofu_plan.email,
    google_service_account.tofu_apply.email,
  ]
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

  # Every write keeps the previous state, so a bad apply can be rolled back.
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
  binding {
    role    = "roles/storage.objectAdmin"
    members = [google_service_account.tofu_apply.member]
  }
}

# Project owners reach the bucket through their project role.
resource "google_storage_bucket_iam_policy" "state" {
  bucket      = google_storage_bucket.state.name
  policy_data = data.google_iam_policy.state.policy_data
}

# Reads every stack: used by the plan before each apply and by the daily
# drift run. Each app stack grants it read access to its own projects.
resource "google_service_account" "tofu_plan" {
  project      = local.project_id
  account_id   = "tofu-plan"
  display_name = "OpenTofu plan (read-only)"
}

# Applies the app stacks after a reviewer approves. Each app stack grants it
# owner on its own projects.
resource "google_service_account" "tofu_apply" {
  project      = local.project_id
  account_id   = "tofu-apply"
  display_name = "OpenTofu apply"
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

data "google_iam_policy" "tofu_apply" {
  binding {
    role    = "roles/iam.workloadIdentityUser"
    members = ["${local.subject_prefix}:tofu-apply"]
  }
}

resource "google_service_account_iam_policy" "tofu_apply" {
  service_account_id = google_service_account.tofu_apply.name
  policy_data        = data.google_iam_policy.tofu_apply.policy_data
}
