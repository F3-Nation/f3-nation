variable "project_id" {
  description = "GCP project ID this module owns."
  type        = string
}

variable "services" {
  description = "Every API that may be enabled in the project. The plan fails while any other API is enabled."
  type        = set(string)
}

variable "iam_bindings" {
  description = "The project's whole IAM policy, role => members. Authoritative: an apply removes every grant not listed, Google service agents included, so list them."
  type        = map(set(string))
}

variable "service_accounts" {
  description = "Emails of every service account the project may hold. The plan fails while the project has any other."
  type        = set(string)
  default     = []
}

variable "secrets" {
  description = "IDs of every Secret Manager secret the project may hold. The plan fails while the project has any other. Checked only while Secret Manager is in var.services."
  type        = set(string)
  default     = []
}

variable "buckets" {
  description = "Names of every Cloud Storage bucket the project may hold. The plan fails while the project has any other. Checked only while storage.googleapis.com is in var.services."
  type        = set(string)
  default     = []
}
