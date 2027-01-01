# Checks the access the module grants (who can act as each account, read each
# secret and pull images) and the image the service runs. The
# untracked-resource checks are tested in the project module.

mock_provider "google" {
  mock_data "google_iam_policy" {
    defaults = { policy_data = "{}" }
  }
  mock_data "google_service_accounts" {
    defaults = { accounts = [] }
  }
  mock_data "google_secret_manager_secrets" {
    defaults = { secrets = [] }
  }
}

override_data {
  target = data.google_artifact_registry_docker_image.release[0]
  values = { self_link = "us-central1-docker.pkg.dev/p/cloud-run-builds/f3-app@sha256:0123" }
}

mock_provider "external" {
  mock_data "external" {
    defaults = { result = { services = "iam.googleapis.com,run.googleapis.com,secretmanager.googleapis.com", metrics = "" } }
  }
}

override_resource {
  target = google_service_account.deploy
  values = {
    name   = "projects/p/serviceAccounts/deploy@p.iam.gserviceaccount.com"
    email  = "deploy@p.iam.gserviceaccount.com"
    member = "serviceAccount:deploy@p.iam.gserviceaccount.com"
  }
}

override_resource {
  target = google_service_account.runtime
  values = {
    name   = "projects/p/serviceAccounts/runtime@p.iam.gserviceaccount.com"
    email  = "runtime@p.iam.gserviceaccount.com"
    member = "serviceAccount:runtime@p.iam.gserviceaccount.com"
  }
}

variables {
  project_id             = "p"
  service_name           = "f3-app"
  container_name         = "f3-app-1"
  github_repository      = "F3-Nation/f3-nation"
  github_environment     = "app-staging"
  workload_identity_pool = "projects/1/locations/global/workloadIdentityPools/github-actions"
  services               = ["iam.googleapis.com", "run.googleapis.com", "secretmanager.googleapis.com"]
  project_iam_bindings   = { "roles/owner" = ["user:a@example.com"] }
  domain                 = "staging.app.example.com"
  max_instances          = 5
  image_name             = "f3-app"
  image_tag              = "1.2.3"
  env                    = { F3_CHANNEL = "staging" }
  secrets = {
    "oauth-client-secret" = ["serviceAccount:other@p.iam.gserviceaccount.com"]
    "unused-secret"       = []
    "retained-secret"     = []
  }
  retained_secrets = ["retained-secret"]
  env_secrets      = { OAUTH_CLIENT_SECRET = "oauth-client-secret" }
  artifact_readers = ["serviceAccount:prod-deploy@q.iam.gserviceaccount.com"]
}

run "grants_only_what_the_app_needs" {
  command = plan

  assert {
    condition     = one(data.google_iam_policy.deploy.binding).members == toset(["principal://iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/github-actions/subject/repo:F3-Nation/f3-nation:environment:app-staging"])
    error_message = "Only jobs in the app's GitHub environment may act as the deploy account."
  }

  assert {
    condition     = length(data.google_iam_policy.runtime.binding) == 0
    error_message = "The runtime account's own policy grants nobody direct access; the stack applier acts as it through its project role."
  }

  assert {
    condition     = local.secret_readers["oauth-client-secret"] == toset(["serviceAccount:other@p.iam.gserviceaccount.com", "serviceAccount:runtime@p.iam.gserviceaccount.com"])
    error_message = "A secret the service reads keeps its declared readers and gains the runtime account."
  }

  assert {
    condition     = length(data.google_iam_policy.secret["unused-secret"].binding) == 0
    error_message = "A secret the service doesn't read gets no reader it wasn't given."
  }

  assert {
    condition     = local.secret_readers["retained-secret"] == toset(["serviceAccount:runtime@p.iam.gserviceaccount.com"])
    error_message = "A retained secret stays readable to the runtime account, so earlier revisions that mount it still start."
  }

  assert {
    condition     = toset([for b in data.google_iam_policy.builds.binding : b.role]) == toset(["roles/artifactregistry.writer", "roles/artifactregistry.reader"])
    error_message = "The deploy account writes images and the readers pull them."
  }

  assert {
    condition     = data.google_artifact_registry_docker_image.release[0].image_name == "f3-app:1.2.3" && data.google_artifact_registry_docker_image.release[0].repository_id == "cloud-run-builds"
    error_message = "The image is looked up by the release's tag in the environment's own repository."
  }

  assert {
    condition     = google_cloud_run_v2_service.this.template[0].containers[0].image == "us-central1-docker.pkg.dev/p/cloud-run-builds/f3-app@sha256:0123"
    error_message = "The service runs the tag's digest, so a rebuild under the same tag deploys."
  }

  assert {
    condition     = length(google_cloud_run_v2_service.this.template[0].containers[0].env) == 2
    error_message = "The service should get the plain and the secret env var."
  }
}

run "omits_the_reader_binding_with_no_readers" {
  command = plan

  variables {
    artifact_readers = []
  }

  assert {
    condition     = length(data.google_iam_policy.builds.binding) == 1
    error_message = "With no readers the repository policy holds only the deploy account's writer grant."
  }
}

run "secrets_are_deletion_protected" {
  command = plan

  assert {
    condition     = alltrue([for s in google_secret_manager_secret.this : s.deletion_protection])
    error_message = "An older release's stack must fail to apply rather than delete a secret it lacks."
  }
}

run "lifts_protection_only_from_deletable_secrets" {
  command = plan

  variables {
    deletable_secrets = ["unused-secret", "retained-secret"]
  }

  assert {
    condition     = !google_secret_manager_secret.this["unused-secret"].deletion_protection && !google_secret_manager_secret.this["retained-secret"].deletion_protection
    error_message = "A secret listed in deletable_secrets must be deletable by the apply that removes it."
  }

  assert {
    condition     = google_secret_manager_secret.this["oauth-client-secret"].deletion_protection
    error_message = "Secrets not listed in deletable_secrets must stay deletion-protected."
  }

  assert {
    condition     = local.secret_readers["retained-secret"] == toset(["serviceAccount:runtime@p.iam.gserviceaccount.com"])
    error_message = "A retained secret stays readable by the runtime account until it is removed, even once deletable."
  }
}

run "rejects_a_deletable_secret_that_is_mounted" {
  command = plan

  variables {
    deletable_secrets = ["oauth-client-secret"]
  }

  expect_failures = [var.deletable_secrets]
}

run "rejects_a_deletable_secret_that_isnt_declared" {
  command = plan

  variables {
    deletable_secrets = ["missing-secret"]
  }

  expect_failures = [var.deletable_secrets]
}

run "a_placeholder_image_skips_the_release_lookup" {
  command = plan

  variables {
    placeholder_image = "us-docker.pkg.dev/cloudrun/container/hello"
  }

  assert {
    condition     = length(data.google_artifact_registry_docker_image.release) == 0 && google_cloud_run_v2_service.this.template[0].containers[0].image == "us-docker.pkg.dev/cloudrun/container/hello"
    error_message = "An environment's first apply runs the placeholder without looking up a release image."
  }

  assert {
    condition     = [for e in google_cloud_run_v2_service.this.template[0].containers[0].env : e.name] == ["F3_CHANNEL"]
    error_message = "The placeholder gets the plain env vars and no secret, whose versions don't exist yet."
  }
}

run "rejects_an_image_tag_that_isnt_a_version" {
  command = plan

  variables {
    image_tag = "latest"
  }

  expect_failures = [var.image_tag]
}

run "rejects_an_image_tag_with_a_suffix" {
  command = plan

  variables {
    image_tag = "1.2.3-rc1"
  }

  expect_failures = [var.image_tag]
}

run "rejects_an_env_secret_that_isnt_declared" {
  command = plan

  variables {
    env_secrets = { SESSION_SECRET = "session-secret" }
  }

  expect_failures = [var.env_secrets]
}

run "rejects_a_retained_secret_that_isnt_declared" {
  command = plan

  variables {
    retained_secrets = ["session-secret"]
  }

  expect_failures = [var.retained_secrets]
}

run "mounts_no_cloud_sql_and_no_liveness_probe_by_default" {
  command = plan

  assert {
    condition     = length(google_cloud_run_v2_service.this.template[0].volumes) == 0 && length(google_cloud_run_v2_service.this.template[0].containers[0].volume_mounts) == 0
    error_message = "A service with no Cloud SQL instances mounts no /cloudsql volume."
  }

  assert {
    condition     = length(google_cloud_run_v2_service.this.template[0].containers[0].liveness_probe) == 0
    error_message = "A service with no liveness probe set gets none."
  }
}

run "mounts_the_cloud_sql_instances" {
  command = plan

  variables {
    cloudsql_instances = ["db:us-central1:b", "db:us-central1:a"]
  }

  assert {
    condition     = google_cloud_run_v2_service.this.template[0].volumes[0].cloud_sql_instance[0].instances == toset(["db:us-central1:a", "db:us-central1:b"])
    error_message = "The service connects to every listed instance."
  }

  assert {
    condition     = google_cloud_run_v2_service.this.template[0].containers[0].volume_mounts[0].name == google_cloud_run_v2_service.this.template[0].volumes[0].name && google_cloud_run_v2_service.this.template[0].containers[0].volume_mounts[0].mount_path == "/cloudsql"
    error_message = "The container mounts the instances' sockets at /cloudsql."
  }
}

run "sets_the_liveness_probe" {
  command = plan

  variables {
    liveness_probe = { path = "/live", period_seconds = 15, timeout_seconds = 5, failure_threshold = 6 }
  }

  assert {
    condition = (
      google_cloud_run_v2_service.this.template[0].containers[0].liveness_probe[0].http_get[0].path == "/live" &&
      google_cloud_run_v2_service.this.template[0].containers[0].liveness_probe[0].http_get[0].port == 8080 &&
      google_cloud_run_v2_service.this.template[0].containers[0].liveness_probe[0].period_seconds == 15 &&
      google_cloud_run_v2_service.this.template[0].containers[0].liveness_probe[0].timeout_seconds == 5 &&
      google_cloud_run_v2_service.this.template[0].containers[0].liveness_probe[0].failure_threshold == 6
    )
    error_message = "The service restarts an instance whose liveness path fails as configured."
  }
}

run "rejects_a_liveness_timeout_longer_than_its_period" {
  command = plan

  variables {
    liveness_probe = { path = "/live", period_seconds = 5, timeout_seconds = 10, failure_threshold = 3 }
  }

  expect_failures = [var.liveness_probe]
}

run "declares_no_alert_metrics_by_default" {
  command = plan

  assert {
    condition     = length(module.alert_metrics) == 0
    error_message = "Only a production stack that asks for them declares the alert counters."
  }
}

# The project's untracked-metric check fails this run unless the module
# declares the counters it creates.
run "declares_the_alert_metrics_when_asked" {
  command = plan

  override_data {
    target = module.project.data.external.enabled_services
    values = { result = { services = "iam.googleapis.com,logging.googleapis.com,run.googleapis.com,secretmanager.googleapis.com" } }
  }

  override_data {
    target = module.project.data.external.log_metrics[0]
    values = { result = { metrics = "app_error_count,cloudrun_platform_failure_count,error_pipeline_failure_count" } }
  }

  variables {
    services      = ["iam.googleapis.com", "logging.googleapis.com", "run.googleapis.com", "secretmanager.googleapis.com"]
    alert_metrics = true
  }

  assert {
    condition     = length(module.alert_metrics) == 1 && module.alert_metrics[0].names == ["app_error_count", "cloudrun_failure_reason_count", "cloudrun_platform_failure_count", "error_pipeline_failure_count"]
    error_message = "A production stack that asks for the alert counters declares every one in its project."
  }
}

# A bucket the project holds but buckets doesn't list fails this run through
# the project module's untracked_buckets check, which is tested there.
run "accepts_a_bucket_listed_in_buckets" {
  command = plan

  override_data {
    target = module.project.data.external.enabled_services
    values = { result = { services = "iam.googleapis.com,run.googleapis.com,secretmanager.googleapis.com,storage.googleapis.com" } }
  }

  override_data {
    target = module.project.data.google_storage_buckets.live[0]
    values = { buckets = [{ name = "app-uploads", labels = null, location = null, self_link = null, storage_class = null }] }
  }

  variables {
    services = ["iam.googleapis.com", "run.googleapis.com", "secretmanager.googleapis.com", "storage.googleapis.com"]
    buckets  = ["app-uploads"]
  }
}
