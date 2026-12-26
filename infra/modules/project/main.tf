# Owns one GCP project's enabled APIs and its whole IAM policy, and checks
# that the project holds no API, service account, secret, bucket or log-based
# metric the config doesn't declare. A failed check warns in the plan without blocking an apply,
# so a hand-made fix during an incident doesn't freeze deploys; the daily
# drift run reports it until it is imported or deleted.

resource "google_project_service" "this" {
  for_each = var.services

  project = var.project_id
  service = each.value

  # Removing an API from var.services leaves it enabled; the untracked-API
  # check then fails until someone disables it on purpose. Disabling from
  # tofu would also disable every API that depends on it.
  disable_on_destroy         = false
  disable_dependent_services = false
}

data "google_iam_policy" "project" {
  dynamic "binding" {
    for_each = var.iam_bindings
    content {
      role    = binding.key
      members = sort(tolist(binding.value))
    }
  }
}

resource "google_project_iam_policy" "this" {
  project     = var.project_id
  policy_data = data.google_iam_policy.project.policy_data
}

# Every enabled API, read through gcloud (see scripts/enabled-services.sh).
# A failed listing fails the plan with gcloud's own error.
data "external" "enabled_services" {
  program = ["bash", "${path.module}/scripts/enabled-services.sh"]
  query   = { project = var.project_id }
}

# Listing accounts needs the IAM API, and accounts exist whether or not it is
# enabled, so a disabled IAM API can't mean "none": the iam_api_enabled check
# warns unless the config enables it, and only the plan whose apply enables it
# skips listing them.
data "google_service_accounts" "live" {
  project = var.project_id
  count   = contains(local.live_services, "iam.googleapis.com") ? 1 : 0
}

# Listing needs the API enabled, and with it disabled the project can hold
# none, so each list is read only while its API is enabled live. Keying on
# live state rather than var.services keeps the check at plan time and lets
# the plan that first enables the API succeed.
data "google_secret_manager_secrets" "live" {
  project = var.project_id
  count   = contains(local.live_services, "secretmanager.googleapis.com") ? 1 : 0

}

# Either storage.googleapis.com or storage-api.googleapis.com is enough to
# create and list buckets. Cloud Run needs storage-api and
# storage-component, so a project may turn storage.googleapis.com off.
# storage-component alone isn't known to allow listing, so it isn't checked.
data "google_storage_buckets" "live" {
  project = var.project_id
  count   = length(setintersection(local.live_services, ["storage.googleapis.com", "storage-api.googleapis.com"])) > 0 ? 1 : 0

}

# Log-based metrics, read through gcloud (see scripts/log-metrics.sh). A
# failed listing fails the plan with gcloud's own error.
data "external" "log_metrics" {
  count   = contains(local.live_services, "logging.googleapis.com") ? 1 : 0
  program = ["bash", "${path.module}/scripts/log-metrics.sh"]
  query   = { project = var.project_id }
}

# One check per kind, so the drift run can report each kind by name. Each
# warns, naming the offenders, while the project holds something the config
# doesn't declare.
check "untracked_apis" {
  assert {
    condition     = length(local.untracked_services) == 0
    error_message = "APIs enabled in ${var.project_id} but not in var.services: ${join(", ", local.untracked_services)}. Add each to the config or disable it."
  }
}

# Not an untracked resource: without the IAM API the account check can't run.
check "iam_api_enabled" {
  assert {
    condition     = contains(local.live_services, "iam.googleapis.com") || contains(var.services, "iam.googleapis.com")
    error_message = "iam.googleapis.com is disabled in ${var.project_id}, so its service accounts can't be checked. Add it to var.services."
  }
}

check "untracked_service_accounts" {
  assert {
    condition     = length(local.untracked_service_accounts) == 0
    error_message = "Service accounts in ${var.project_id} not in var.service_accounts: ${join(", ", local.untracked_service_accounts)}. Import each into tofu or delete it."
  }
}

check "untracked_secrets" {
  assert {
    condition     = length(local.untracked_secrets) == 0
    error_message = "Secrets in ${var.project_id} not in var.secrets: ${join(", ", local.untracked_secrets)}. Import each into tofu or delete it."
  }
}

check "untracked_buckets" {
  assert {
    condition     = length(local.untracked_buckets) == 0
    error_message = "Buckets in ${var.project_id} not in var.buckets: ${join(", ", local.untracked_buckets)}. Import each into tofu or delete it."
  }
}

check "untracked_log_metrics" {
  assert {
    condition     = length(local.untracked_log_metrics) == 0
    error_message = "Log-based metrics in ${var.project_id} not in var.log_metrics: ${join(", ", local.untracked_log_metrics)}. Import each into tofu or delete it."
  }
}

locals {
  live_services      = compact(split(",", data.external.enabled_services.result.services))
  untracked_services = sort(tolist(setsubtract(local.live_services, var.services)))

  untracked_service_accounts = sort(tolist(setsubtract(
    flatten([for d in data.google_service_accounts.live : [for a in d.accounts : a.email]]),
    var.service_accounts,
  )))

  untracked_secrets = sort(tolist(setsubtract(
    flatten([for d in data.google_secret_manager_secrets.live : [for s in d.secrets : s.secret_id]]),
    var.secrets,
  )))

  untracked_buckets = sort(tolist(setsubtract(
    flatten([for d in data.google_storage_buckets.live : [for b in d.buckets : b.name]]),
    var.buckets,
  )))

  untracked_log_metrics = sort(tolist(setsubtract(
    flatten([for d in data.external.log_metrics : compact(split(",", d.result.metrics))]),
    var.log_metrics,
  )))
}
