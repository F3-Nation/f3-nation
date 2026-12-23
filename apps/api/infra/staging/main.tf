# staging.api.f3nation.com, in the f3-api-app-staging project. The
# api-staging deploy job applies this stack at each api release, which also
# deploys that release's image (see infra/README.md). Env vars here are the
# service's whole runtime configuration; NEXT_PUBLIC_POSTHOG_KEY is a build
# arg the deploy workflow bakes into the image.

locals {
  project_id     = "f3-api-app-staging"
  project_number = "150221595414"

  tofu_plan  = "serviceAccount:tofu-plan@f3-github.iam.gserviceaccount.com"
  tofu_apply = "serviceAccount:tofu-api-staging@f3-github.iam.gserviceaccount.com"
  # Google creates this account with the project. Its domain can't be
  # declared as a google_service_account, so it is listed, not managed.
  compute_email = "${local.project_number}-compute@developer.gserviceaccount.com"
  # Revisions from before this stack run as the compute account. It keeps
  # reading the secrets they mount, so traffic can shift back to one of them
  # and its new instances still start. Remove it from secrets once no such
  # revision may be needed.
  pre_stack_reader = "serviceAccount:${local.compute_email}"

  # The APIs this stack keeps from those already enabled when it adopted the
  # project, which imports.tf imports. Importing an API that isn't enabled
  # fails the plan, so an API enabled later goes in services' second set, where
  # the apply enables it.
  adopted_services = toset([
    "analyticshub.googleapis.com",
    "appoptimize.googleapis.com",
    "artifactregistry.googleapis.com",
    "bigquery.googleapis.com",
    "bigqueryconnection.googleapis.com",
    "bigquerydatapolicy.googleapis.com",
    "bigquerydatatransfer.googleapis.com",
    "bigquerymigration.googleapis.com",
    "bigqueryreservation.googleapis.com",
    "bigquerystorage.googleapis.com",
    "cloudapis.googleapis.com",
    "cloudtrace.googleapis.com",
    "containerregistry.googleapis.com",
    "dataform.googleapis.com",
    "dataplex.googleapis.com",
    "datastore.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "pubsub.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "servicemanagement.googleapis.com",
    "serviceusage.googleapis.com",
    "sql-component.googleapis.com",
    "sqladmin.googleapis.com",
    "storage-api.googleapis.com",
    "storage-component.googleapis.com",
    "storage.googleapis.com",
    "telemetry.googleapis.com",
  ])
  services = setunion(local.adopted_services, toset([
    # Lets the plan list the project's service accounts.
    "iam.googleapis.com",
    # Enabling iam.googleapis.com enables this one too, as a dependency.
    "iamcredentials.googleapis.com",
  ]))

  # People get access through this group, whose members are managed in
  # Google Workspace.
  managers = "group:gcp.managers.api@f3nation.com"
}

module "app" {
  source = "../../../../infra/modules/cloud-run-app"

  project_id             = local.project_id
  service_name           = "f3-api"
  container_name         = "f3-api-1"
  github_repository      = "F3-Nation/f3-nation"
  github_environment     = "api-staging"
  workload_identity_pool = "projects/1075411251042/locations/global/workloadIdentityPools/github-actions"
  domain                 = "staging.api.f3nation.com"
  max_instances          = 20
  image_name             = "f3-api"
  image_tag              = trimprefix(var.release, "api@")
  placeholder_image      = var.placeholder_image

  # The service reaches the database through the instance's socket. Its
  # runtime account's roles/cloudsql.client on f3data is granted in
  # infra/bootstrap, since no app stack may change f3data's IAM.
  cloudsql_instances = ["f3data:us-central1:f3data-nonprod"]
  liveness_probe = {
    path              = "/live"
    period_seconds    = 15
    timeout_seconds   = 5
    failure_threshold = 6
  }

  services = local.services
  project_iam_bindings = {
    "roles/owner"                = [local.tofu_apply]
    "roles/viewer"               = [local.tofu_plan]
    "roles/iam.securityReviewer" = [local.tofu_plan]
    # Managers run and debug the app, which takes editor, and manage its
    # secrets, whose values editor can't read.
    "roles/editor"              = [local.managers]
    "roles/secretmanager.admin" = [local.managers]
    # Production's deploy job pulls the image staging built.
    "roles/artifactregistry.reader"        = ["serviceAccount:github-actions-deploy@f3-api-app.iam.gserviceaccount.com"]
    "roles/artifactregistry.serviceAgent"  = ["serviceAccount:service-${local.project_number}@gcp-sa-artifactregistry.iam.gserviceaccount.com"]
    "roles/containerregistry.ServiceAgent" = ["serviceAccount:service-${local.project_number}@containerregistry.iam.gserviceaccount.com"]
    "roles/pubsub.serviceAgent"            = ["serviceAccount:service-${local.project_number}@gcp-sa-pubsub.iam.gserviceaccount.com"]
    "roles/run.serviceAgent"               = ["serviceAccount:service-${local.project_number}@serverless-robot-prod.iam.gserviceaccount.com"]
  }
  extra_service_accounts = [local.compute_email]

  # Secret ID => who reads it besides the runtime account, which reads every
  # secret env_secrets mounts.
  secrets = {
    "API_KEY"                             = [local.pre_stack_reader]
    "AUTH_SECRET"                         = [local.pre_stack_reader]
    "DATABASE_URL"                        = [local.pre_stack_reader]
    "EMAIL_ADMIN_DESTINATIONS"            = [local.pre_stack_reader]
    "EMAIL_SERVER"                        = [local.pre_stack_reader]
    "GOOGLE_LOGO_BUCKET_CLIENT_EMAIL"     = [local.pre_stack_reader]
    "GOOGLE_LOGO_BUCKET_PRIVATE_KEY"      = [local.pre_stack_reader]
    "NEXT_PUBLIC_GOOGLE_API_KEY"          = []
    "NOTIFY_WEBHOOK_URLS_COMMA_SEPARATED" = []
    "STRAVA_CLIENT_SECRET"                = [local.pre_stack_reader]
    "SUPER_ADMIN_API_KEY"                 = []
    "TEST_DATABASE_URL"                   = [local.pre_stack_reader]
  }

  env = {
    NODE_ENV                = "production"
    NEXT_PUBLIC_CHANNEL     = "staging"
    NEXT_PUBLIC_API_URL     = "https://staging.api.f3nation.com"
    NEXT_PUBLIC_ADMIN_URL   = "https://staging.admin.f3nation.com"
    NEXT_PUBLIC_MAP_URL     = "https://staging.map.f3nation.com"
    AUTH_TRUSTED_ISSUERS    = "https://staging.auth2.f3nation.com,https://staging.auth3.f3nation.com"
    AUTH_TRUSTED_CLIENT_IDS = "f3-me-staging,f3-admin-staging"
    EMAIL_FROM              = "F3 Support <support@f3nation.com>"
    STRAVA_CLIENT_ID        = "185734"
    LOG_LEVEL               = "debug"
  }
  # EMAIL_ADMIN_DESTINATIONS lists people's addresses, so its value stays out
  # of this public repository.
  env_secrets = {
    API_KEY                  = "API_KEY"
    AUTH_SECRET              = "AUTH_SECRET"
    DATABASE_URL             = "DATABASE_URL"
    EMAIL_ADMIN_DESTINATIONS = "EMAIL_ADMIN_DESTINATIONS"
    EMAIL_SERVER             = "EMAIL_SERVER"
    STRAVA_CLIENT_SECRET     = "STRAVA_CLIENT_SECRET"
  }
}
