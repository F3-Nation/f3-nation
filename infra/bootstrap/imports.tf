# Adopts what already existed before tofu. After the first apply these blocks
# are no-ops; they stay so a fresh state can be rebuilt from live.

import {
  to = google_iam_workload_identity_pool.github_actions
  id = "projects/f3-github/locations/global/workloadIdentityPools/github-actions"
}

import {
  to = google_iam_workload_identity_pool_provider.github
  id = "projects/f3-github/locations/global/workloadIdentityPools/github-actions/providers/github"
}

import {
  to = google_storage_bucket.state
  id = "f3-tofu-state"
}

import {
  to = google_service_account.tofu_plan
  id = "projects/f3-github/serviceAccounts/tofu-plan@f3-github.iam.gserviceaccount.com"
}

import {
  to = google_service_account.tofu_apply
  id = "projects/f3-github/serviceAccounts/tofu-apply@f3-github.iam.gserviceaccount.com"
}

import {
  to = module.project.google_project_iam_policy.this
  id = "f3-github"
}

import {
  for_each = toset([
    "cloudresourcemanager.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "serviceusage.googleapis.com",
    "storage-api.googleapis.com",
    "storage-component.googleapis.com",
    "storage.googleapis.com",
    "sts.googleapis.com",
  ])
  to = module.project.google_project_service.this[each.value]
  id = "f3-github/${each.value}"
}
