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
    defaults = { result = { services = "iam.googleapis.com,run.googleapis.com,secretmanager.googleapis.com" } }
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
    condition     = one(data.google_iam_policy.runtime.binding).members == toset(["serviceAccount:deploy@p.iam.gserviceaccount.com"])
    error_message = "Only the deploy account may act as the runtime account."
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
