output "project_id" {
  description = "The project ID, available once its APIs are enabled."
  value       = var.project_id
  depends_on  = [google_project_service.this]
}
