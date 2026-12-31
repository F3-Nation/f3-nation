variable "project_id" {
  description = "GCP project that holds only this app's environment."
  type        = string
}

variable "region" {
  description = "Region of the Cloud Run service and Artifact Registry repository."
  type        = string
  default     = "us-central1"
}

variable "service_name" {
  description = "Cloud Run service name."
  type        = string
}

variable "container_name" {
  description = "Name of the service's only container."
  type        = string
}

variable "github_repository" {
  description = "owner/name of the repository whose deploy jobs may act as the deploy account."
  type        = string
}

variable "github_environment" {
  description = "GitHub environment whose jobs may act as the deploy account. Only jobs in it get a token with this subject."
  type        = string
}

variable "workload_identity_pool" {
  description = "Full resource name of the GitHub Actions Workload Identity pool (projects/<number>/locations/global/workloadIdentityPools/<id>)."
  type        = string
}

variable "services" {
  description = "Every API that may be enabled in the project."
  type        = set(string)
}

variable "project_iam_bindings" {
  description = "The project's whole IAM policy, role => members, including the roles that Google's service agents of the enabled APIs hold. The module adds no project-level grant of its own."
  type        = map(set(string))
}

variable "extra_service_accounts" {
  description = "Emails of the project's service accounts that this module doesn't create, such as the default compute account or one the calling stack declares."
  type        = set(string)
  default     = []
}

variable "alert_metrics" {
  description = "Declare the log-based counters the production alert policies read (modules/log-metrics). Set in production stacks only: infra/monitoring alerts on production projects."
  type        = bool
  default     = false
}

variable "secrets" {
  description = "Every Secret Manager secret in the project, secret ID => members that may read it besides the runtime account. The runtime account may read the secrets env_secrets and retained_secrets name. Values are added outside tofu so they never reach state."
  type        = map(set(string))
  default     = {}
}

variable "buckets" {
  description = "Names of every Cloud Storage bucket the project may hold. The plan warns while the project has any other. Checked while storage.googleapis.com or storage-api.googleapis.com is enabled."
  type        = set(string)
  default     = []
}

variable "env" {
  description = "Plain environment variables on the service."
  type        = map(string)
}

variable "env_secrets" {
  description = "Environment variables read from Secret Manager, variable => secret ID. Each ID must be a key of secrets."
  type        = map(string)
  default     = {}

  validation {
    condition     = alltrue([for id in values(var.env_secrets) : contains(keys(var.secrets), id)])
    error_message = "Every secret env_secrets uses must be declared in secrets."
  }
}

variable "retained_secrets" {
  description = "Secrets an earlier release mounted and this one doesn't, which the runtime account keeps reading so revisions that mount them can still start. Each must be a key of secrets. One leaves this list when the secret itself is removed."
  type        = set(string)
  default     = []

  validation {
    condition     = alltrue([for id in var.retained_secrets : contains(keys(var.secrets), id)])
    error_message = "Every retained secret must be declared in secrets."
  }
}

variable "deletable_secrets" {
  description = "Secrets about to be removed, whose deletion protection is off so the apply that drops them from secrets can delete them. Each must be a key of secrets that env_secrets doesn't mount."
  type        = set(string)
  default     = []

  validation {
    condition = alltrue([
      for id in var.deletable_secrets :
      contains(keys(var.secrets), id) && !contains(values(var.env_secrets), id)
    ])
    error_message = "Every deletable secret must be declared in secrets and not mounted."
  }
}

variable "min_instances" {
  description = "Fewest instances the service keeps running."
  type        = number
  default     = 0
}

variable "max_instances" {
  description = "Most instances the service scales to."
  type        = number
}

variable "cpu" {
  description = "CPU limit per instance."
  type        = string
  default     = "1000m"
}

variable "memory" {
  description = "Memory limit per instance."
  type        = string
  default     = "512Mi"
}

variable "cpu_idle" {
  description = "Whether CPU is allocated only while a request is being handled."
  type        = bool
  default     = true
}

variable "image_name" {
  description = "The image's name in this environment's cloud-run-builds repository, such as f3-me."
  type        = string
}

variable "image_tag" {
  description = "The image tag the service runs: the release's version, which the deploy workflow tags each image with."
  type        = string

  validation {
    condition     = can(regex("^[0-9]+\\.[0-9]+\\.[0-9]+$", var.image_tag))
    error_message = "image_tag must be a release version, such as 1.2.3."
  }
}

variable "placeholder_image" {
  description = "Set for an environment's first apply, while its cloud-run-builds repository holds no release image yet (for example us-docker.pkg.dev/cloudrun/container/hello), and by release-apply.sh --plan-only, which plans before the release's image reaches the repository; a release apply, without it, deploys the release's image. The placeholder mounts no secrets; add their versions before that release."
  type        = string
  default     = null
}

variable "domain" {
  description = "Custom domain mapped to the service. Its DNS record is managed with the zone, not here."
  type        = string
}

variable "artifact_readers" {
  description = "Members that may pull from this environment's image repository, such as the next environment's deploy account promoting an image."
  type        = set(string)
  default     = []
}

variable "cloudsql_instances" {
  description = "Cloud SQL connection names (project:region:instance) the service connects to through its /cloudsql socket. The runtime account also needs roles/cloudsql.client on the instance's project, which this module doesn't grant: for f3data, add the account to cloudsql_clients in infra/bootstrap/main.tf."
  type        = set(string)
  default     = []
}

variable "liveness_probe" {
  description = "An HTTP liveness check: Cloud Run restarts an instance after failure_threshold failed GETs of path in a row. Null for none."
  type = object({
    path              = string
    period_seconds    = number
    timeout_seconds   = number
    failure_threshold = number
  })
  default = null

  validation {
    condition     = var.liveness_probe == null || try(var.liveness_probe.timeout_seconds <= var.liveness_probe.period_seconds, false)
    error_message = "liveness_probe.timeout_seconds must not exceed period_seconds."
  }
}
