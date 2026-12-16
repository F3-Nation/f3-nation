# staging.me.f3nation.com, in the f3-me-app-staging project. The me-staging
# deploy job applies this stack at each me release, which also deploys that
# release's image (see infra/README.md). Env vars here are the service's whole
# runtime configuration; NEXT_PUBLIC_POSTHOG_* are build args the deploy
# workflow sets.

locals {
  project_id     = "f3-me-app-staging"
  project_number = "375479458901"

  tofu_plan  = "serviceAccount:tofu-plan@f3-github.iam.gserviceaccount.com"
  tofu_apply = "serviceAccount:tofu-me-staging@f3-github.iam.gserviceaccount.com"
  deploy     = "serviceAccount:github-actions-deploy@${local.project_id}.iam.gserviceaccount.com"
  compute    = "serviceAccount:${local.compute_email}"
  # Google creates this account with the project. Its domain can't be
  # declared as a google_service_account, so it is listed, not managed.
  compute_email = "${local.project_number}-compute@developer.gserviceaccount.com"

  # The APIs this stack keeps from those already enabled when it adopted the
  # project, which imports.tf imports. Importing an API that isn't enabled
  # fails the plan, so an API enabled later goes in services' second set, where
  # the apply enables it.
  adopted_services = toset([
    "artifactregistry.googleapis.com",
    "logging.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    # Cloud Run depends on these two.
    "storage-api.googleapis.com",
    "storage-component.googleapis.com",
    # Cloud Logging depends on this one.
    "telemetry.googleapis.com",
  ])
  services = setunion(local.adopted_services, toset([
    # Lets the plan list the project's service accounts.
    "iam.googleapis.com",
    # Enabling iam.googleapis.com enables this one too, as a dependency.
    "iamcredentials.googleapis.com",
  ]))
}

module "app" {
  source = "../../../../infra/modules/cloud-run-app"

  project_id             = local.project_id
  service_name           = "f3-me"
  container_name         = "hello-1"
  github_repository      = "F3-Nation/f3-nation"
  github_environment     = "me-staging"
  workload_identity_pool = "projects/1075411251042/locations/global/workloadIdentityPools/github-actions"
  domain                 = "staging.me.f3nation.com"
  max_instances          = 25
  image_name             = "f3-me"
  image_tag              = trimprefix(var.release, "me@")
  placeholder_image      = var.placeholder_image

  services = local.services
  project_iam_bindings = {
    "roles/owner"                   = ["user:patrick@pstaylor.net", "user:tackle@f3nation.com", local.tofu_apply]
    "roles/viewer"                  = [local.tofu_plan]
    "roles/iam.securityReviewer"    = [local.tofu_plan]
    "roles/editor"                  = [local.compute]
    "roles/run.admin"               = [local.deploy]
    "roles/iam.serviceAccountUser"  = [local.deploy]
    "roles/artifactregistry.writer" = [local.deploy]
    # Production's deploy job pulls the image staging built.
    "roles/artifactregistry.reader"        = ["serviceAccount:github-actions-deploy@f3-me-app.iam.gserviceaccount.com"]
    "roles/artifactregistry.serviceAgent"  = ["serviceAccount:service-${local.project_number}@gcp-sa-artifactregistry.iam.gserviceaccount.com"]
    "roles/containerregistry.ServiceAgent" = ["serviceAccount:service-${local.project_number}@containerregistry.iam.gserviceaccount.com"]
    "roles/pubsub.serviceAgent"            = ["serviceAccount:service-${local.project_number}@gcp-sa-pubsub.iam.gserviceaccount.com"]
    "roles/run.serviceAgent"               = ["serviceAccount:service-${local.project_number}@serverless-robot-prod.iam.gserviceaccount.com"]
  }
  extra_service_accounts = [local.compute_email, google_service_account.gcs_upload.email]

  secrets = {
    "oauth-client-secret" = [local.compute]
    "gcs-credentials"     = [local.compute]
    "f3-api-key"          = [local.compute]
    "session-secret"      = [local.compute]
  }

  env = {
    NODE_ENV               = "production"
    AUTH_PROVIDER_URL      = "https://staging.auth2.f3nation.com"
    OAUTH_CLIENT_ID        = "f3-me-staging"
    OAUTH_REDIRECT_URI     = "https://staging.me.f3nation.com/api/auth/callback"
    F3_API_BASE_URL        = "https://staging.api.f3nation.com/v1"
    NEXT_PUBLIC_SITE_URL   = "https://staging.me.f3nation.com"
    F3_CHANNEL             = "staging"
    APPS_DIRECTORY_ENABLED = "false"
  }
  env_secrets = {
    OAUTH_CLIENT_SECRET = "oauth-client-secret"
    GCS_CREDENTIALS     = "gcs-credentials"
  }
}

# This account has a user-managed key, which isn't declared: a key declared
# here would put the private key in state.
resource "google_service_account" "gcs_upload" {
  project      = local.project_id
  account_id   = "gcs-upload"
  display_name = "GCS Upload"
}

data "google_iam_policy" "nobody" {}

# Nobody may act as the account.
resource "google_service_account_iam_policy" "gcs_upload" {
  service_account_id = google_service_account.gcs_upload.name
  policy_data        = data.google_iam_policy.nobody.policy_data
}
