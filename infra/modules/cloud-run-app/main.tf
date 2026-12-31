# One Cloud Run app's environment, in a project of its own: the service and
# everything it runs as, deploys with and reads. A release applies the stack
# with its own image tag, so its image and its settings start together in one
# revision; one that can't start never takes traffic. The service runs the
# tag's digest, so an image rebuilt under the same tag deploys too, and the
# drift run reports one that hasn't.

locals {
  builds_repository = "cloud-run-builds"

  # The runtime account reads the secrets the service mounts, plus those an
  # earlier release mounted (retained_secrets), so a rollback or a failed
  # deploy can still start the revisions before it.
  secret_readers = {
    for id, members in var.secrets :
    id => setunion(members, contains(values(var.env_secrets), id) || contains(var.retained_secrets, id) ? [google_service_account.runtime.member] : [])
  }
}

module "project" {
  source = "../project"

  project_id   = var.project_id
  services     = var.services
  iam_bindings = var.project_iam_bindings
  service_accounts = setunion(
    [google_service_account.runtime.email, google_service_account.deploy.email],
    var.extra_service_accounts,
  )
  secrets     = keys(var.secrets)
  buckets     = var.buckets
  log_metrics = flatten(module.alert_metrics[*].names)
}

# The counters the production alert policies in infra/monitoring read.
module "alert_metrics" {
  source = "../log-metrics"
  count  = var.alert_metrics ? 1 : 0

  project_id = module.project.project_id
}

resource "google_service_account" "runtime" {
  project      = module.project.project_id
  account_id   = "cloudrun-${var.service_name}"
  display_name = "Cloud Run runtime: ${var.service_name}"
}

resource "google_service_account" "deploy" {
  project      = module.project.project_id
  account_id   = "github-actions-deploy"
  display_name = "GitHub Actions Deploy"
}

# Only jobs in the one GitHub environment can act as the deploy account.
data "google_iam_policy" "deploy" {
  binding {
    role    = "roles/iam.workloadIdentityUser"
    members = ["principal://iam.googleapis.com/${var.workload_identity_pool}/subject/repo:${var.github_repository}:environment:${var.github_environment}"]
  }
}

resource "google_service_account_iam_policy" "deploy" {
  service_account_id = google_service_account.deploy.name
  policy_data        = data.google_iam_policy.deploy.policy_data
}

# Keep direct grants on the runtime account empty. The stack applier must
# have permission to act as this account when it deploys revisions.
data "google_iam_policy" "runtime" {}

resource "google_service_account_iam_policy" "runtime" {
  service_account_id = google_service_account.runtime.name
  policy_data        = data.google_iam_policy.runtime.policy_data
}

resource "google_artifact_registry_repository" "builds" {
  project       = module.project.project_id
  location      = var.region
  repository_id = local.builds_repository
  format        = "DOCKER"

  # Keeps the 30 newest images, enough to roll back well past any release
  # still in use, and deletes the rest.
  cleanup_policy_dry_run = false

  cleanup_policies {
    id     = "Keep latest 30"
    action = "KEEP"
    most_recent_versions {
      keep_count = 30
    }
  }

  cleanup_policies {
    id     = "Delete Rest"
    action = "DELETE"
    condition {
      tag_state = "ANY"
    }
  }
}

data "google_iam_policy" "builds" {
  binding {
    role    = "roles/artifactregistry.writer"
    members = [google_service_account.deploy.member]
  }

  dynamic "binding" {
    for_each = length(var.artifact_readers) > 0 ? [1] : []
    content {
      role    = "roles/artifactregistry.reader"
      members = sort(tolist(var.artifact_readers))
    }
  }
}

resource "google_artifact_registry_repository_iam_policy" "builds" {
  project     = google_artifact_registry_repository.builds.project
  location    = google_artifact_registry_repository.builds.location
  repository  = google_artifact_registry_repository.builds.name
  policy_data = data.google_iam_policy.builds.policy_data
}

resource "google_secret_manager_secret" "this" {
  for_each = var.secrets

  project   = module.project.project_id
  secret_id = each.key
  # Applying an older release's stack that lacks this secret fails instead
  # of deleting every stored value. deletable_secrets turns it off for a
  # secret about to be removed.
  deletion_protection = !contains(var.deletable_secrets, each.key)

  replication {
    auto {}
  }
}

data "google_iam_policy" "secret" {
  for_each = local.secret_readers

  dynamic "binding" {
    for_each = length(each.value) > 0 ? [1] : []
    content {
      role    = "roles/secretmanager.secretAccessor"
      members = sort(tolist(each.value))
    }
  }
}

resource "google_secret_manager_secret_iam_policy" "this" {
  for_each = google_secret_manager_secret.this

  project     = each.value.project
  secret_id   = each.value.secret_id
  policy_data = data.google_iam_policy.secret[each.key].policy_data
}

# Read from plain values, not the repository's attributes, so a plan that
# changes the repository still knows the image.
data "google_artifact_registry_docker_image" "release" {
  count = var.placeholder_image == null ? 1 : 0

  project       = var.project_id
  location      = var.region
  repository_id = local.builds_repository
  image_name    = "${var.image_name}:${var.image_tag}"
}

resource "google_cloud_run_v2_service" "this" {
  project  = module.project.project_id
  location = var.region
  name     = var.service_name
  ingress  = "INGRESS_TRAFFIC_ALL"

  deletion_protection = true

  template {
    service_account                  = google_service_account.runtime.email
    timeout                          = "300s"
    max_instance_request_concurrency = 80

    scaling {
      min_instance_count = var.min_instances
      max_instance_count = var.max_instances
    }

    containers {
      name  = var.container_name
      image = var.placeholder_image != null ? var.placeholder_image : one(data.google_artifact_registry_docker_image.release).self_link

      ports {
        name           = "http1"
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = var.cpu
          memory = var.memory
        }
        cpu_idle          = var.cpu_idle
        startup_cpu_boost = true
      }

      dynamic "volume_mounts" {
        for_each = length(var.cloudsql_instances) > 0 ? [1] : []
        content {
          name       = "cloudsql"
          mount_path = "/cloudsql"
        }
      }

      startup_probe {
        period_seconds    = 240
        timeout_seconds   = 240
        failure_threshold = 1
        tcp_socket {
          port = 8080
        }
      }

      dynamic "liveness_probe" {
        for_each = var.liveness_probe == null ? [] : [var.liveness_probe]
        content {
          period_seconds    = liveness_probe.value.period_seconds
          timeout_seconds   = liveness_probe.value.timeout_seconds
          failure_threshold = liveness_probe.value.failure_threshold
          http_get {
            path = liveness_probe.value.path
            port = 8080
          }
        }
      }

      dynamic "env" {
        for_each = var.env
        content {
          name  = env.key
          value = env.value
        }
      }

      # A placeholder revision mounts no secrets: a new environment's
      # secrets have no versions until they're added after its first apply.
      dynamic "env" {
        for_each = var.placeholder_image == null ? var.env_secrets : {}
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.this[env.value].secret_id
              version = "latest"
            }
          }
        }
      }
    }

    dynamic "volumes" {
      for_each = length(var.cloudsql_instances) > 0 ? [1] : []
      content {
        name = "cloudsql"
        cloud_sql_instance {
          instances = sort(tolist(var.cloudsql_instances))
        }
      }
    }
  }

  traffic {
    type    = "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST"
    percent = 100
  }

  depends_on = [google_secret_manager_secret_iam_policy.this]

  lifecycle {
    # gcloud and the console record themselves as the client.
    ignore_changes = [
      client,
      client_version,
    ]
  }
}

data "google_iam_policy" "invoker" {
  binding {
    role    = "roles/run.invoker"
    members = ["allUsers"]
  }
}

# The app is public; it handles its own sign-in.
resource "google_cloud_run_v2_service_iam_policy" "this" {
  project     = google_cloud_run_v2_service.this.project
  location    = google_cloud_run_v2_service.this.location
  name        = google_cloud_run_v2_service.this.name
  policy_data = data.google_iam_policy.invoker.policy_data
}

resource "google_cloud_run_domain_mapping" "this" {
  project  = module.project.project_id
  location = var.region
  name     = var.domain

  metadata {
    namespace = module.project.project_id
  }

  spec {
    route_name = google_cloud_run_v2_service.this.name
  }
}
