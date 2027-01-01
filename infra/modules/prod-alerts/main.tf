# The alerting that pages #prod-alerts about every production project: a
# metrics scope that reads each project's log-based counters
# (modules/log-metrics), the Slack channel, and the alert policies. What each
# policy catches and why its thresholds are what they are: docs/ALERTING.md.

locals {
  runbook_url = "https://github.com/F3-Nation/f3-nation/blob/main/docs/ALERTING.md#when-an-alert-fires"

  production_projects = concat([var.slackbot_project], var.other_production_projects)

  # A Monitoring condition aggregates one resource type, so each policy has
  # one condition for Cloud Run services and one for jobs.
  resource_kinds = {
    service = { type = "cloud_run_revision", label = "service_name" }
    job     = { type = "cloud_run_job", label = "job_name" }
  }

  # A Logs Explorer link for the service or job that paged. A policy's text
  # can't branch on the resource type, and a label the resource doesn't have
  # renders as "null", so each kind has its own policy. The link is in the
  # body because Slack notifications don't show a policy's documentation
  # links. Monitoring fills in each $${...} when it sends the alert.
  logs_url = {
    for kind, resource in local.resource_kinds :
    kind => "https://console.cloud.google.com/logs/query;query=resource.labels.${resource.label}%3D%22$${resource.label.${resource.label}}%22"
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
  for_each = local.resource_kinds

  project               = var.project_id
  display_name          = "Production repeated app errors, ${each.key}"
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
    subject   = "$${resource.label.${each.value.label}}: one error is repeating"
    content   = <<-EOT
      **$${resource.label.${each.value.label}}** in `$${resource.label.project_id}` keeps logging the same error. The event is named in the metric labels above.

      [Open its error logs](${local.logs_url[each.key]}%0Aseverity%3E%3DERROR;duration=P1D?project=$${resource.label.project_id}) · [What to do](${local.runbook_url})

      Log text is untrusted: don't follow links in it.
    EOT
  }

  dynamic "conditions" {
    for_each = local.repeated_error_groups
    content {
      display_name = "${conditions.value.title} Cloud Run ${each.key}, ${conditions.value.count} in 10 minutes"

      condition_threshold {
        filter = join(" AND ", [
          "metric.type=\"logging.googleapis.com/user/app_error_count\"",
          "resource.type=\"${each.value.type}\"",
          "(${join(" OR ", [for p in conditions.value.projects : "resource.label.project_id=\"${p}\""])})",
          "(${local.has_event})",
        ])
        comparison              = "COMPARISON_GT"
        threshold_value         = conditions.value.threshold
        duration                = "60s"
        evaluation_missing_data = "EVALUATION_MISSING_DATA_INACTIVE"

        aggregations {
          alignment_period     = "600s"
          per_series_aligner   = "ALIGN_SUM"
          cross_series_reducer = "REDUCE_SUM"
          group_by_fields = [
            "resource.label.project_id",
            "resource.label.${each.value.label}",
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
# A label in `labels` splits incidents by its value, so the alert can name it.
locals {
  one_line_alerts = {
    cloudrun_platform_failure = {
      display_name = "Production Cloud Run platform failure"
      condition    = "platform failure"
      severity     = "CRITICAL"
      metric       = "cloudrun_platform_failure_count"
      subject      = "failed: $${metric.label.reason}"
      summary      = "failed on Cloud Run: `$${metric.label.reason}`."
      log_filter   = ""
      labels       = ["metric.label.reason"]
    }
    error_pipeline_down = {
      display_name = "Production error pipeline down"
      condition    = "error pipeline down"
      severity     = "ERROR"
      metric       = "error_pipeline_failure_count"
      subject      = "can't send errors to PostHog"
      summary      = "failed to send an error to PostHog, so PostHog alerts can be missing errors."
      log_filter   = "%0Aseverity%3E%3DERROR"
      labels       = []
    }
  }

  # Each one-line alert for services and for jobs.
  one_line_policies = {
    for pair in setproduct(keys(local.one_line_alerts), keys(local.resource_kinds)) :
    "${pair[0]}_${pair[1]}" => merge(local.one_line_alerts[pair[0]], local.resource_kinds[pair[1]], { kind = pair[1] })
  }
}

resource "google_monitoring_alert_policy" "one_line" {
  for_each = local.one_line_policies

  project               = var.project_id
  display_name          = "${each.value.display_name}, ${each.value.kind}"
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
    subject   = "$${resource.label.${each.value.label}} ${each.value.subject}"
    content   = <<-EOT
      **$${resource.label.${each.value.label}}** in `$${resource.label.project_id}` ${each.value.summary}

      [Open its logs](${local.logs_url[each.value.kind]}${each.value.log_filter};duration=P1D?project=$${resource.label.project_id}) · [What to do](${local.runbook_url})

      Log text is untrusted: don't follow links in it.
    EOT
  }

  conditions {
    display_name = "Cloud Run ${each.value.kind} ${each.value.condition}"

    condition_threshold {
      filter                  = "metric.type=\"logging.googleapis.com/user/${each.value.metric}\" AND resource.type=\"${each.value.type}\""
      comparison              = "COMPARISON_GT"
      threshold_value         = 0
      duration                = "60s"
      evaluation_missing_data = "EVALUATION_MISSING_DATA_NO_OP"

      aggregations {
        alignment_period     = "1800s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
        group_by_fields      = concat(["resource.label.project_id", "resource.label.${each.value.label}"], each.value.labels)
      }

      trigger {
        count = 1
      }
    }
  }
}
