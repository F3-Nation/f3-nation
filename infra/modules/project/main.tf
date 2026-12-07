# Owns one GCP project's enabled APIs and its whole IAM policy, and fails the
# plan when the project holds an API, service account, secret or bucket that
# the config doesn't declare. Those untracked-resource checks are what make
# "everything is in tofu" enforceable: something created by hand stops the
# next plan, and the daily drift run, until it is imported or deleted.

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

data "google_client_config" "current" {}

data "http" "enabled_services" {
  url = "https://serviceusage.googleapis.com/v1/projects/${var.project_id}/services?filter=state:ENABLED&pageSize=200&fields=services/config/name,nextPageToken"

  request_headers = {
    Authorization = "Bearer ${data.google_client_config.current.access_token}"
  }

  lifecycle {
    postcondition {
      condition     = self.status_code == 200
      error_message = "Listing enabled APIs in ${var.project_id} returned HTTP ${self.status_code}."
    }
    # A second page would hold APIs this check never sees.
    postcondition {
      condition     = !can(jsondecode(self.response_body).nextPageToken)
      error_message = "${var.project_id} has more than 200 enabled APIs; the untracked-API check reads only the first page."
    }
  }
}

data "google_service_accounts" "live" {
  project = var.project_id

}

# Listing needs the API enabled, and with it disabled the project can hold
# none, so each list is read only while its API is enabled live. Keying on
# live state rather than var.services keeps the check at plan time and lets
# the plan that first enables the API succeed.
data "google_secret_manager_secrets" "live" {
  project = var.project_id
  count   = contains(local.live_services, "secretmanager.googleapis.com") ? 1 : 0

}

data "google_storage_buckets" "live" {
  project = var.project_id
  count   = contains(local.live_services, "storage.googleapis.com") ? 1 : 0

}

# Fails the plan, before anything is applied, while the project holds
# something the config doesn't declare.
resource "terraform_data" "untracked_check" {
  input = var.project_id

  lifecycle {
    precondition {
      condition     = length(local.untracked_services) == 0
      error_message = "APIs enabled in ${var.project_id} but not in var.services: ${join(", ", local.untracked_services)}. Add each to the config or disable it."
    }
    precondition {
      condition     = length(local.untracked_service_accounts) == 0
      error_message = "Service accounts in ${var.project_id} not in var.service_accounts: ${join(", ", local.untracked_service_accounts)}. Import each into tofu or delete it."
    }
    precondition {
      condition     = length(local.untracked_secrets) == 0
      error_message = "Secrets in ${var.project_id} not in var.secrets: ${join(", ", local.untracked_secrets)}. Import each into tofu or delete it."
    }
    precondition {
      condition     = length(local.untracked_buckets) == 0
      error_message = "Buckets in ${var.project_id} not in var.buckets: ${join(", ", local.untracked_buckets)}. Import each into tofu or delete it."
    }
  }
}

locals {
  # A project with no enabled APIs returns a body with no "services" key.
  live_services = [
    for s in lookup(jsondecode(data.http.enabled_services.response_body), "services", []) : s.config.name
  ]
  untracked_services = sort(tolist(setsubtract(local.live_services, var.services)))

  untracked_service_accounts = sort(tolist(setsubtract(
    [for a in data.google_service_accounts.live.accounts : a.email],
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
}
