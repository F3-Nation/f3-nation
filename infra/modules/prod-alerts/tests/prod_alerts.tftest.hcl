# Checks what the alert policies page on: the filters, thresholds and windows
# docs/ALERTING.md describes, and that every policy posts to #prod-alerts.

mock_provider "google" {}

variables {
  project_id                = "f3nation-monitoring"
  slackbot_project          = "f3-slackbot"
  other_production_projects = ["f3-api-app", "f3-map-app", "f3-admin-portal", "f3-authentication", "f3-me-app", "f3-region-pages-app", "f3data"]
}

override_resource {
  target = google_monitoring_notification_channel.prod_alerts
  values = { name = "projects/f3nation-monitoring/notificationChannels/1" }
}

run "preserves_the_imported_slack_channel" {
  command = plan

  assert {
    condition = (
      google_monitoring_notification_channel.prod_alerts.display_name == "Google Cloud Monitoring" &&
      google_monitoring_notification_channel.prod_alerts.labels["channel_name"] == "#prod-alerts"
    )
    error_message = "Keep the imported display name separate from the Slack destination: renaming the channel resubmits a masked token."
  }
}

run "watches_every_production_project" {
  command = plan

  assert {
    condition = toset(keys(google_monitoring_monitored_project.production)) == toset([
      "f3-slackbot", "f3-api-app", "f3-map-app", "f3-admin-portal", "f3-authentication", "f3-me-app", "f3-region-pages-app", "f3data",
    ])
    error_message = "The metrics scope must read every production project's counters."
  }

  assert {
    condition = alltrue([
      for p in concat(values(google_monitoring_alert_policy.repeated_app_error), values(google_monitoring_alert_policy.one_line)) :
      toset(p.notification_channels) == toset(["projects/f3nation-monitoring/notificationChannels/1"])
    ])
    error_message = "Every policy posts to the #prod-alerts channel, and nowhere else."
  }
}

run "repeated_errors_page_at_30_for_the_slackbot_and_5_elsewhere" {
  command = plan

  assert {
    condition = {
      for c in flatten([for p in google_monitoring_alert_policy.repeated_app_error : p.conditions]) :
      c.display_name => [c.condition_threshold[0].filter, c.condition_threshold[0].threshold_value]
      } == {
      "Slackbot Cloud Run service, 30 in 10 minutes"        = ["metric.type=\"logging.googleapis.com/user/app_error_count\" AND resource.type=\"cloud_run_revision\" AND (resource.label.project_id=\"f3-slackbot\") AND (metric.label.event = monitoring.regex.full_match(\"[a-z0-9_]+(?:\\.[a-z0-9_]+)+\") OR metric.label.message_event = monitoring.regex.full_match(\"[a-z0-9_]+(?:\\.[a-z0-9_]+)+\"))", 29]
      "Slackbot Cloud Run job, 30 in 10 minutes"            = ["metric.type=\"logging.googleapis.com/user/app_error_count\" AND resource.type=\"cloud_run_job\" AND (resource.label.project_id=\"f3-slackbot\") AND (metric.label.event = monitoring.regex.full_match(\"[a-z0-9_]+(?:\\.[a-z0-9_]+)+\") OR metric.label.message_event = monitoring.regex.full_match(\"[a-z0-9_]+(?:\\.[a-z0-9_]+)+\"))", 29]
      "Other production Cloud Run service, 5 in 10 minutes" = ["metric.type=\"logging.googleapis.com/user/app_error_count\" AND resource.type=\"cloud_run_revision\" AND (resource.label.project_id=\"f3-api-app\" OR resource.label.project_id=\"f3-map-app\" OR resource.label.project_id=\"f3-admin-portal\" OR resource.label.project_id=\"f3-authentication\" OR resource.label.project_id=\"f3-me-app\" OR resource.label.project_id=\"f3-region-pages-app\" OR resource.label.project_id=\"f3data\") AND (metric.label.event = monitoring.regex.full_match(\"[a-z0-9_]+(?:\\.[a-z0-9_]+)+\") OR metric.label.message_event = monitoring.regex.full_match(\"[a-z0-9_]+(?:\\.[a-z0-9_]+)+\"))", 4]
      "Other production Cloud Run job, 5 in 10 minutes"     = ["metric.type=\"logging.googleapis.com/user/app_error_count\" AND resource.type=\"cloud_run_job\" AND (resource.label.project_id=\"f3-api-app\" OR resource.label.project_id=\"f3-map-app\" OR resource.label.project_id=\"f3-admin-portal\" OR resource.label.project_id=\"f3-authentication\" OR resource.label.project_id=\"f3-me-app\" OR resource.label.project_id=\"f3-region-pages-app\" OR resource.label.project_id=\"f3data\") AND (metric.label.event = monitoring.regex.full_match(\"[a-z0-9_]+(?:\\.[a-z0-9_]+)+\") OR metric.label.message_event = monitoring.regex.full_match(\"[a-z0-9_]+(?:\\.[a-z0-9_]+)+\"))", 4]
    }
    error_message = "The repeated-error conditions must count only event-labeled series, at 30 lines for f3-slackbot and 5 for every other production project."
  }

  assert {
    condition = alltrue([
      for c in flatten([for p in google_monitoring_alert_policy.repeated_app_error : p.conditions]) :
      c.condition_threshold[0].aggregations[0].alignment_period == "600s" &&
      c.condition_threshold[0].evaluation_missing_data == "EVALUATION_MISSING_DATA_INACTIVE" &&
      contains(c.condition_threshold[0].aggregations[0].group_by_fields, "metric.label.event")
    ])
    error_message = "Repeated errors are counted per event over 10 minutes, and missing data ends the incident."
  }
}

run "one_line_alerts_page_once_per_30_minutes" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for p in google_monitoring_alert_policy.one_line : [
        for c in p.conditions :
        c.condition_threshold[0].threshold_value == 0 &&
        c.condition_threshold[0].aggregations[0].alignment_period == "1800s" &&
        c.condition_threshold[0].evaluation_missing_data == "EVALUATION_MISSING_DATA_NO_OP"
      ]
    ]))
    error_message = "One matching line opens the incident, and missing data doesn't close it."
  }

  assert {
    condition = {
      for k, p in google_monitoring_alert_policy.one_line :
      k => [for c in p.conditions : c.condition_threshold[0].filter]
      } == {
      cloudrun_platform_failure_service = ["metric.type=\"logging.googleapis.com/user/cloudrun_platform_failure_count\" AND resource.type=\"cloud_run_revision\""]
      cloudrun_platform_failure_job = ["metric.type=\"logging.googleapis.com/user/cloudrun_platform_failure_count\" AND resource.type=\"cloud_run_job\""]
      error_pipeline_down_service = ["metric.type=\"logging.googleapis.com/user/error_pipeline_failure_count\" AND resource.type=\"cloud_run_revision\""]
      error_pipeline_down_job = ["metric.type=\"logging.googleapis.com/user/error_pipeline_failure_count\" AND resource.type=\"cloud_run_job\""]
    }
    error_message = "Each one-line alert reads its own counter, for services and for jobs."
  }

  assert {
    condition = alltrue([
      for k, p in google_monitoring_alert_policy.one_line :
      p.severity == (startswith(k, "cloudrun_platform_failure") ? "CRITICAL" : "ERROR")
    ])
    error_message = "A platform failure is critical; a quiet error pipeline is an error."
  }
}

run "alerts_name_what_failed_and_link_its_logs" {
  command = plan

  assert {
    condition     = google_monitoring_alert_policy.one_line["cloudrun_platform_failure_job"].documentation[0].subject == "$${resource.label.job_name} failed: $${metric.label.reason}"
    error_message = "A platform failure's subject names the job and the reason."
  }

  # Monitoring fills in a metric label only when the condition groups by it.
  assert {
    condition = alltrue([
      for k, p in google_monitoring_alert_policy.one_line :
      contains(p.conditions[0].condition_threshold[0].aggregations[0].group_by_fields, "metric.label.reason") == startswith(k, "cloudrun_platform_failure")
    ])
    error_message = "Platform failures are counted per reason."
  }

  assert {
    condition     = google_monitoring_alert_policy.repeated_app_error["service"].documentation[0].subject == "$${resource.label.service_name}: one error is repeating"
    error_message = "A service's subject names the service."
  }

  assert {
    condition     = strcontains(google_monitoring_alert_policy.one_line["cloudrun_platform_failure_job"].documentation[0].content, "(https://console.cloud.google.com/logs/query;query=resource.labels.job_name%3D%22$${resource.label.job_name}%22;duration=P1D?project=$${resource.label.project_id})")
    error_message = "A platform failure links every log line of the job, whatever its severity."
  }

  assert {
    condition = alltrue([
      for k, p in google_monitoring_alert_policy.repeated_app_error :
      strcontains(p.documentation[0].content, "(https://console.cloud.google.com/logs/query;query=resource.labels.${k}_name")
    ])
    error_message = "A repeated error links the logs of its own kind of resource."
  }

  assert {
    condition = alltrue([
      for p in concat(values(google_monitoring_alert_policy.repeated_app_error), values(google_monitoring_alert_policy.one_line)) :
      !strcontains("${p.documentation[0].subject}${p.documentation[0].content}", strcontains(p.conditions[0].condition_threshold[0].filter, "cloud_run_job") ? "resource.label.service_name" : "resource.label.job_name")
    ])
    error_message = "A policy never names a label its resource lacks, which renders as null."
  }
}

run "policies_are_enabled_and_count_per_series" {
  command = plan

  assert {
    condition = alltrue([
      for p in concat(values(google_monitoring_alert_policy.repeated_app_error), values(google_monitoring_alert_policy.one_line)) :
      p.enabled == true && alltrue([
        for c in p.conditions :
        c.condition_threshold[0].comparison == "COMPARISON_GT" &&
        c.condition_threshold[0].duration == "60s" &&
        c.condition_threshold[0].aggregations[0].per_series_aligner == "ALIGN_SUM" &&
        contains(c.condition_threshold[0].aggregations[0].group_by_fields, "resource.label.project_id")
      ])
    ])
    error_message = "Every policy is enabled, and every condition sums each project's series and pages above its threshold."
  }

  assert {
    condition = alltrue(flatten([
      for p in concat(values(google_monitoring_alert_policy.repeated_app_error), values(google_monitoring_alert_policy.one_line)) : [
        for c in p.conditions :
        c.condition_threshold[0].aggregations[0].cross_series_reducer == "REDUCE_SUM" &&
        contains(
          c.condition_threshold[0].aggregations[0].group_by_fields,
          strcontains(c.condition_threshold[0].filter, "resource.type=\"cloud_run_job\"") ? "resource.label.job_name" : "resource.label.service_name",
        )
      ]
    ]))
    error_message = "Every condition counts each service or job on its own, so one failing service can't hide another."
  }

  assert {
    condition = alltrue([
      for c in flatten([for p in google_monitoring_alert_policy.repeated_app_error : p.conditions]) :
      length(c.condition_threshold[0].aggregations[0].group_by_fields) == 4 &&
      contains(c.condition_threshold[0].aggregations[0].group_by_fields, "metric.label.message_event")
    ])
    error_message = "Repeated errors are counted per project, service or job, event and message event."
  }

  assert {
    condition = alltrue([
      for p in google_monitoring_alert_policy.one_line :
      length(p.alert_strategy[0].notification_prompts) == 1 && contains(p.alert_strategy[0].notification_prompts, "OPENED")
    ])
    error_message = "A one-line alert notifies only when its incident opens."
  }
}
