# Checks that the module declares each definition in metrics/ as written, so
# the alert policies in infra/monitoring find the counters they read.

mock_provider "google" {}

variables {
  project_id = "p"
}

run "declares_every_counter_the_alert_policies_read" {
  command = plan

  assert {
    condition     = toset(keys(google_logging_metric.this)) == toset(["app_error_count", "cloudrun_failure_reason_count", "cloudrun_platform_failure_count", "error_pipeline_failure_count"])
    error_message = "The module must declare exactly these counters."
  }

  assert {
    condition     = toset(output.names) == toset(keys(google_logging_metric.this))
    error_message = "names must list every declared counter, for the project's untracked-metric check."
  }

  assert {
    condition     = alltrue([for m in google_logging_metric.this : m.project == "p"])
    error_message = "Every counter belongs to the given project."
  }
}

run "skips_nonprod_jobs" {
  command = plan

  assert {
    condition     = alltrue([for m in google_logging_metric.this : endswith(m.filter, "AND NOT resource.labels.job_name=~\"-nonprod$\"")])
    error_message = "A nonprod job must not page #prod-alerts, so every counter skips jobs named *-nonprod."
  }
}

run "keeps_the_labels_the_alerts_group_by" {
  command = plan

  assert {
    condition = (
      toset([for l in google_logging_metric.this["app_error_count"].metric_descriptor[0].labels : l.key]) == toset(["event", "message_event"]) &&
      toset(keys(google_logging_metric.this["app_error_count"].label_extractors)) == toset(["event", "message_event"])
    )
    error_message = "The repeated-error alert groups by event and message_event."
  }

  assert {
    condition = (
      toset([for l in google_logging_metric.this["cloudrun_failure_reason_count"].metric_descriptor[0].labels : l.key]) == toset(["service_name", "job_name", "reason"]) &&
      toset(keys(google_logging_metric.this["cloudrun_failure_reason_count"].label_extractors)) == toset(["service_name", "job_name", "reason"])
    )
    error_message = "The platform alert names the reason and groups by it."
  }

  assert {
    condition = alltrue([for name in ["cloudrun_platform_failure_count", "error_pipeline_failure_count"] :
      toset([for l in google_logging_metric.this[name].metric_descriptor[0].labels : l.key]) == toset(["service_name", "job_name"])
    ])
    error_message = "A label added to an existing counter makes tofu replace it, so these keep theirs."
  }
}
