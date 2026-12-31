variable "project_id" {
  description = "The scoping project, which holds the metrics scope, the Slack channel and the policies."
  type        = string
}

variable "slackbot_project" {
  description = "The Slackbot's production project. It logs far more errors than the others, so the repeated-error alert gives it a higher threshold."
  type        = string
}

variable "other_production_projects" {
  description = "Every other production project the alerts watch. Each must hold the counters in modules/log-metrics."
  type        = list(string)
}
