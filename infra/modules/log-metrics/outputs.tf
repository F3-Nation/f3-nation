output "names" {
  description = "The counters' names, for the project's untracked-metric check."
  value       = keys(google_logging_metric.this)
}
