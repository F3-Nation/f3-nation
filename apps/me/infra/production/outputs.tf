output "release" {
  description = "The me release tag whose config was last applied. The drift run plans this tag's config."
  value       = var.release
}

output "deploy_service_account" {
  description = "WIF_SA for the me-production GitHub environment."
  value       = module.app.deploy_service_account
}
