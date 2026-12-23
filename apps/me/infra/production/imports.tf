# Keep these imports so this stack can adopt live resources when rebuilding
# empty state.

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
  to = module.app.google_service_account.runtime
  id = "projects/${local.project_id}/serviceAccounts/cloudrun-f3-me@${local.project_id}.iam.gserviceaccount.com"
}

import {
  to = module.app.google_service_account_iam_policy.runtime
  id = "projects/${local.project_id}/serviceAccounts/cloudrun-f3-me@${local.project_id}.iam.gserviceaccount.com"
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
  to = google_service_account.gcs_upload
  id = "projects/${local.project_id}/serviceAccounts/gcs-upload@${local.project_id}.iam.gserviceaccount.com"
}

import {
  to = google_service_account_iam_policy.gcs_upload
  id = "projects/${local.project_id}/serviceAccounts/gcs-upload@${local.project_id}.iam.gserviceaccount.com"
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
  for_each = toset(["oauth-client-secret", "gcs-credentials"])
  to       = module.app.google_secret_manager_secret.this[each.value]
  id       = "projects/${local.project_id}/secrets/${each.value}"
}

import {
  for_each = toset(["oauth-client-secret", "gcs-credentials"])
  to       = module.app.google_secret_manager_secret_iam_policy.this[each.value]
  id       = "projects/${local.project_id}/secrets/${each.value}"
}

import {
  to = module.app.google_cloud_run_v2_service.this
  id = "projects/${local.project_id}/locations/us-central1/services/f3-me"
}

import {
  to = module.app.google_cloud_run_v2_service_iam_policy.this
  id = "projects/${local.project_id}/locations/us-central1/services/f3-me"
}

import {
  to = module.app.google_cloud_run_domain_mapping.this
  id = "locations/us-central1/namespaces/${local.project_id}/domainmappings/me.f3nation.com"
}

# The counters scripts/monitoring/setup-prod-alerts.sh created before this
# stack declared them.
import {
  for_each = toset(["app_error_count", "cloudrun_platform_failure_count", "error_pipeline_failure_count"])
  to       = module.app.module.alert_metrics[0].google_logging_metric.this[each.value]
  id       = "${local.project_id} ${each.value}"
}
