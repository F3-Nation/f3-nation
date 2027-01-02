# The f3nation-monitoring project, which pages #prod-alerts in Slack about
# every production project (modules/prod-alerts). It reads the log-based
# counters each production project holds: modules/log-metrics in a project's
# stack, or scripts/monitoring/setup-prod-alerts.sh for a project not yet in
# tofu.
#
# A person applies this stack, as for github/ and cloudflare/: it decides
# what pages the on-call channel.

locals {
  project_id = "f3nation-monitoring"

  tofu_plan = "serviceAccount:tofu-plan@f3-github.iam.gserviceaccount.com"
  # People who get a page open its incident here. Members are managed in
  # Google Workspace.
  managers = "group:gcp.managers.monitoring@f3nation.com"

  # The APIs enabled when this stack adopted the project, which imports.tf
  # imports. Importing an API that isn't enabled fails the plan, so an API
  # enabled later goes in services' second set, where the apply enables it.
  adopted_services = toset([
    "analyticshub.googleapis.com",
    "apptopology.googleapis.com",
    "bigquery.googleapis.com",
    "bigqueryconnection.googleapis.com",
    "bigquerydatapolicy.googleapis.com",
    "bigquerydatatransfer.googleapis.com",
    "bigquerymigration.googleapis.com",
    "bigqueryreservation.googleapis.com",
    "bigquerystorage.googleapis.com",
    "cloudapis.googleapis.com",
    "cloudtrace.googleapis.com",
    "dataform.googleapis.com",
    "dataplex.googleapis.com",
    "datastore.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "servicemanagement.googleapis.com",
    "serviceusage.googleapis.com",
    "sql-component.googleapis.com",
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

  # Every production project the alerts watch. Each needs the counters in
  # modules/log-metrics. docs/ALERTING.md lists the same projects with what
  # runs in each: change both together.
  # f3-slackbot logs far more errors than the others, so the repeated-error
  # alert gives it a higher threshold.
  slackbot_project = "f3-slackbot"
  other_production_projects = [
    "f3-api-app",
    "f3-map-app",
    "f3-admin-portal",
    "f3-authentication",
    "f3nation-identity",
    "f3-me-app",
    "f3-region-pages-app",
    "f3data",
  ]
}

module "project" {
  source = "../modules/project"

  project_id = local.project_id
  services   = local.services
  # People apply this stack through roles/admin on the organization, granted
  # to gcp.owners@f3nation.com, so no binding here names a person. The policy
  # is authoritative: a service agent binding Google adds to this project goes
  # here, or the next apply removes it.
  iam_bindings = {
    # Drift runs read the scope, the Slack channel and the policies. Reading
    # the scope also looks up each watched project: tofu-plan holds
    # roles/viewer in a project with its own stack, and roles/browser, from
    # infra/bootstrap, in the others.
    "roles/viewer"               = [local.tofu_plan, local.managers]
    "roles/iam.securityReviewer" = [local.tofu_plan]
  }
}

module "alerts" {
  source = "../modules/prod-alerts"

  project_id                = local.project_id
  slackbot_project          = local.slackbot_project
  other_production_projects = local.other_production_projects
}
