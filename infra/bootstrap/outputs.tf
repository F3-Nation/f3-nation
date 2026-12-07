output "workload_identity_provider" {
  description = "Full name of the GitHub Actions OIDC provider, the value of the WIF_PROVIDER variable."
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "tofu_plan_service_account" {
  description = "Email of the read-only account CI plans as."
  value       = google_service_account.tofu_plan.email
}

output "tofu_apply_service_account" {
  description = "Email of the account CI applies as."
  value       = google_service_account.tofu_apply.email
}
