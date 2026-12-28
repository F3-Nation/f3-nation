variable "project_id" {
  description = "GCP project ID this module owns."
  type        = string
}

variable "services" {
  description = "Every API that may be enabled in the project. The plan warns while any other API is enabled."
  type        = set(string)
}

variable "iam_bindings" {
  description = "The project's whole IAM policy, role => members. Authoritative: an apply removes every grant not listed, Google service agents' included, so list the roles that agents of the enabled APIs hold."
  type        = map(set(string))
}

variable "service_accounts" {
  description = "Emails of every service account the project may hold. The plan warns while the project has any other."
  type        = set(string)
  default     = []
}

variable "secrets" {
  description = "IDs of every Secret Manager secret the project may hold. The plan warns while the project has any other. Checked while Secret Manager is enabled."
  type        = set(string)
  default     = []
}

variable "buckets" {
  description = "Names of every Cloud Storage bucket the project may hold. The plan warns while the project has any other. Checked while storage.googleapis.com or storage-api.googleapis.com is enabled."
  type        = set(string)
  default     = []
}

variable "log_metrics" {
  description = "Names of every user-defined log-based metric the project may hold. The plan warns while the project has any other. Checked while logging.googleapis.com is enabled."
  type        = set(string)
  default     = []
}
