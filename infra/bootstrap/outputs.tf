output "workload_identity_provider" {
  description = "Full name of the GitHub Actions OIDC provider, the value of the WIF_PROVIDER variable."
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "tofu_plan_service_account" {
  description = "Email of the read-only account CI plans as."
  value       = google_service_account.tofu_plan.email
}

output "tofu_apply_service_accounts" {
  description = "Email of each account a release deploy job applies an app stack as, by GitHub environment: the environment's TOFU_APPLY_SA variable."
  value       = { for k, a in google_service_account.tofu_apply : local.apply_accounts[k].environment => a.email }
}
