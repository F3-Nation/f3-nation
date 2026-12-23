output "release" {
  description = "The api release tag whose config was last applied. The drift run plans this tag's config."
  value       = var.release
}

output "deploy_service_account" {
  description = "WIF_SA for the api-production GitHub environment."
  value       = module.app.deploy_service_account
}

output "runtime_service_account" {
  description = "The account the service runs as, which infra/bootstrap grants roles/cloudsql.client on f3data."
  value       = module.app.runtime_service_account
}
