output "deploy_service_account" {
  description = "Email of the account the environment's deploy jobs act as (the GitHub environment's WIF_SA)."
  value       = google_service_account.deploy.email
}

output "runtime_service_account" {
  description = "Email of the account the service runs as."
  value       = google_service_account.runtime.email
}
