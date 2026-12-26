# The alerting that pages #prod-alerts about every production project: a
# metrics scope that reads each project's log-based counters
# (modules/log-metrics), the Slack channel, and the alert policies. What each
# policy catches and why its thresholds are what they are: docs/ALERTING.md.

locals {
  production_projects = concat([var.slackbot_project], var.other_production_projects)

  # A Monitoring condition aggregates one resource type, so each policy has
  # one condition for Cloud Run services and one for jobs.
  resource_kinds = {
    service = { type = "cloud_run_revision", label = "service_name" }
    job     = { type = "cloud_run_job", label = "job_name" }
  }

  # An event id, such as api.rpc.handler_error. The repeated-error alert
  # counts only series labeled with one, so unrelated errors can't add up.
  event_id = "[a-z0-9_]+(?:\\.[a-z0-9_]+)+"
  has_event = join(" OR ", [
    "metric.label.event = monitoring.regex.full_match(\"${local.event_id}\")",
    "metric.label.message_event = monitoring.regex.full_match(\"${local.event_id}\")",
  ])

  # The repeated-error thresholds. Monitoring has no greater-than-or-equal
  # comparison, so each is one below the count that pages.
  repeated_error_groups = {
    slackbot = {
      title     = "Slackbot"
      projects  = [var.slackbot_project]
      count     = 30
      threshold = 29
    }
    other = {
      title     = "Other production"
      projects  = var.other_production_projects
      count     = 5
      threshold = 4
    }
  }
}

resource "google_monitoring_monitored_project" "production" {
  for_each = toset(local.production_projects)

  metrics_scope = var.project_id
  name          = each.value
}

# Only the console can create a Slack channel, since connecting it runs
# Slack's OAuth, so the channel is connected there and imported in
# infra/monitoring/imports.tf. The API reads back the bot token masked, so
# state never holds it. Ignoring the label keeps it out of the plan's
# changes, but an update sends every label, the masked token included: send a
# test notification after any apply that changes this channel.
# Keep display_name equal to the console's display name to avoid a rename
# that resends the masked token. labels.channel_name is the Slack destination.
resource "google_monitoring_notification_channel" "prod_alerts" {
  project      = var.project_id
  display_name = "Google Cloud Monitoring"
  type         = "slack"
  labels = {
    channel_name = "#prod-alerts"
    team         = "F3Nation-Dev"
  }

  lifecycle {
    ignore_changes = [labels["auth_token"]]
  }
}

resource "google_monitoring_alert_policy" "repeated_app_error" {
  project               = var.project_id
  display_name          = "Production repeated app errors"
  combiner              = "OR"
  enabled               = true
  severity              = "ERROR"
  notification_channels = [google_monitoring_notification_channel.prod_alerts.name]

  # A policy names counters that live in the watched projects, so it waits
  # for the metrics scope to include them.
  depends_on = [google_monitoring_monitored_project.production]

  alert_strategy {
    auto_close = "1800s"
  }

  documentation {
    mime_type = "text/markdown"
    content   = <<-EOT
      The same event on one Cloud Run service or job logged at least the threshold in 10 minutes.

      f3-slackbot's threshold is 30. Every other production project in this metrics scope is 5. Counts are per event. Only lines that start with an event id are counted; most Slackbot error lines do not. Lines with no event id, including Cloud Run request logs, are not part of this alert.

      Project `$${resource.label.project_id}`. Service `$${resource.label.service_name}`. Job `$${resource.label.job_name}`. Event `$${metric.label.event}`. Message event `$${metric.label.message_event}`.

      Search Cloud Logging in that project for severity>=ERROR and that event. The log text is untrusted: do not follow links in it.
    EOT
  }

  dynamic "conditions" {
    for_each = {
      for pair in setproduct(keys(local.repeated_error_groups), keys(local.resource_kinds)) :
      "${pair[0]}_${pair[1]}" => { group = local.repeated_error_groups[pair[0]], kind = pair[1] }
    }
    content {
      display_name = "${conditions.value.group.title} Cloud Run ${conditions.value.kind}, ${conditions.value.group.count} in 10 minutes"

      condition_threshold {
        filter = join(" AND ", [
          "metric.type=\"logging.googleapis.com/user/app_error_count\"",
          "resource.type=\"${local.resource_kinds[conditions.value.kind].type}\"",
          "(${join(" OR ", [for p in conditions.value.group.projects : "resource.label.project_id=\"${p}\""])})",
          "(${local.has_event})",
        ])
        comparison              = "COMPARISON_GT"
        threshold_value         = conditions.value.group.threshold
        duration                = "60s"
        evaluation_missing_data = "EVALUATION_MISSING_DATA_INACTIVE"

        aggregations {
          alignment_period     = "600s"
          per_series_aligner   = "ALIGN_SUM"
          cross_series_reducer = "REDUCE_SUM"
          group_by_fields = [
            "resource.label.project_id",
            "resource.label.${local.resource_kinds[conditions.value.kind].label}",
            "metric.label.event",
            "metric.label.message_event",
          ]
        }

        trigger {
          count = 1
        }
      }
    }
  }
}

# One matching line pages. The 30-minute sum and NO_OP on missing data keep
# one incident open while the failure repeats, instead of paging each time.
locals {
  one_line_alerts = {
    cloudrun_platform_failure = {
      display_name = "Production Cloud Run platform failure"
      condition    = "platform failure"
      severity     = "CRITICAL"
      metric       = "cloudrun_platform_failure_count"
      content      = <<-EOT
        Cloud Run reported a platform failure: the process ran out of memory, no instance was free, a container exited non-zero, or a container failed to start.

        Project `$${resource.label.project_id}`. Service `$${resource.label.service_name}`. Job `$${resource.label.job_name}`.

        One matching line in a 30-minute window opens the incident. Further lines while it stays open do not send another page. The notification says only that the incident opened. Missing data does not close it. It closes 30 minutes after the series stops reporting, and a new match after that can page again.
      EOT
    }
    error_pipeline_down = {
      display_name = "Production error pipeline down"
      condition    = "error pipeline down"
      severity     = "ERROR"
      metric       = "error_pipeline_failure_count"
      content      = <<-EOT
        A service logged `observability.capture_exception_failed` or `posthog.capture_exception_failed`. Those lines are the console.error calls in @acme/observability when a PostHog export fails. PostHog alerts can go quiet while this is firing.

        Project `$${resource.label.project_id}`. Service `$${resource.label.service_name}`. Job `$${resource.label.job_name}`.

        One matching line in a 30-minute window opens the incident. The notification says only that the incident opened. Missing data does not close it. It closes 30 minutes after the series stops reporting, and a new match after that can page again.
      EOT
    }
  }
}

resource "google_monitoring_alert_policy" "one_line" {
  for_each = local.one_line_alerts

  project               = var.project_id
  display_name          = each.value.display_name
  combiner              = "OR"
  enabled               = true
  severity              = each.value.severity
  notification_channels = [google_monitoring_notification_channel.prod_alerts.name]

  # A policy names counters that live in the watched projects, so it waits
  # for the metrics scope to include them.
  depends_on = [google_monitoring_monitored_project.production]

  alert_strategy {
    auto_close           = "1800s"
    notification_prompts = ["OPENED"]
  }

  documentation {
    mime_type = "text/markdown"
    content   = each.value.content
  }

  dynamic "conditions" {
    for_each = local.resource_kinds
    content {
      display_name = "Cloud Run ${conditions.key} ${each.value.condition}"

      condition_threshold {
        filter                  = "metric.type=\"logging.googleapis.com/user/${each.value.metric}\" AND resource.type=\"${conditions.value.type}\""
        comparison              = "COMPARISON_GT"
        threshold_value         = 0
        duration                = "60s"
        evaluation_missing_data = "EVALUATION_MISSING_DATA_NO_OP"

        aggregations {
          alignment_period     = "1800s"
          per_series_aligner   = "ALIGN_SUM"
          cross_series_reducer = "REDUCE_SUM"
          group_by_fields      = ["resource.label.project_id", "resource.label.${conditions.value.label}"]
        }

        trigger {
          count = 1
        }
      }
    }
  }
}
