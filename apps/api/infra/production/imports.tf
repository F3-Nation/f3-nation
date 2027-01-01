# The resources that existed before this stack, which it adopted. The stack
# created others, such as the runtime account and every secret it declares that
# isn't in adopted_secrets, so empty state can't be rebuilt from these alone:
# restore an earlier version of the state object from the versioned
# f3-tofu-state bucket instead.

import {
  to = module.app.module.project.google_project_iam_policy.this
  id = local.project_id
}

import {
  for_each = local.adopted_services
  to       = module.app.module.project.google_project_service.this[each.value]
  id       = "${local.project_id}/${each.value}"
}

import {
  to = module.app.google_service_account.deploy
  id = "projects/${local.project_id}/serviceAccounts/github-actions-deploy@${local.project_id}.iam.gserviceaccount.com"
}

import {
  to = module.app.google_service_account_iam_policy.deploy
  id = "projects/${local.project_id}/serviceAccounts/github-actions-deploy@${local.project_id}.iam.gserviceaccount.com"
}

import {
  to = module.app.google_artifact_registry_repository.builds
  id = "projects/${local.project_id}/locations/us-central1/repositories/cloud-run-builds"
}

import {
  to = module.app.google_artifact_registry_repository_iam_policy.builds
  id = "projects/${local.project_id}/locations/us-central1/repositories/cloud-run-builds"
}

import {
  for_each = local.adopted_secrets
  to       = module.app.google_secret_manager_secret.this[each.value]
  id       = "projects/${local.project_id}/secrets/${each.value}"
}

import {
  for_each = local.adopted_secrets
  to       = module.app.google_secret_manager_secret_iam_policy.this[each.value]
  id       = "projects/${local.project_id}/secrets/${each.value}"
}

import {
  to = module.app.google_cloud_run_v2_service.this
  id = "projects/${local.project_id}/locations/us-central1/services/f3-api"
}

import {
  to = module.app.google_cloud_run_v2_service_iam_policy.this
  id = "projects/${local.project_id}/locations/us-central1/services/f3-api"
}

import {
  to = module.app.google_cloud_run_domain_mapping.this
  id = "locations/us-central1/namespaces/${local.project_id}/domainmappings/api.f3nation.com"
}

locals {
  # The declared secrets that existed before this stack. Leave out one the
  # stack creates: importing a secret that doesn't exist yet fails the plan.
  adopted_secrets = toset([
    "API_KEY",
    "AUTH_SECRET",
    "DATABASE_URL",
    "EMAIL_SERVER",
    "STRAVA_CLIENT_SECRET",
    "SUPER_ADMIN_API_KEY",
  ])
}

# The counters scripts/monitoring/setup-prod-alerts.sh created before this
# stack declared them.
import {
  for_each = toset(["app_error_count", "cloudrun_platform_failure_count", "error_pipeline_failure_count"])
  to       = module.app.module.alert_metrics[0].google_logging_metric.this[each.value]
  id       = "${local.project_id} ${each.value}"
}
