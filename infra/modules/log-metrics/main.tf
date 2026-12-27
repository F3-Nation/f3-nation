# The production log-based counters, one set per project, that the alert
# policies in infra/monitoring read from every production project. Each file
# in metrics/ is one counter, in the Logging API's LogMetric JSON; the
# projects not yet in tofu get the same files from
# scripts/monitoring/setup-prod-alerts.sh. Which lines each counts and why:
# docs/ALERTING.md.

locals {
  definitions = {
    for file in fileset("${path.module}/metrics", "*.json") :
    jsondecode(file("${path.module}/metrics/${file}")).name => jsondecode(file("${path.module}/metrics/${file}"))
  }
}

resource "google_logging_metric" "this" {
  for_each = local.definitions

  project     = var.project_id
  name        = each.key
  description = each.value.description
  filter      = each.value.filter

  metric_descriptor {
    metric_kind = each.value.metricDescriptor.metricKind
    value_type  = each.value.metricDescriptor.valueType
    unit        = each.value.metricDescriptor.unit

    dynamic "labels" {
      for_each = each.value.metricDescriptor.labels
      content {
        key         = labels.value.key
        value_type  = labels.value.valueType
        description = labels.value.description
      }
    }
  }

  label_extractors = each.value.labelExtractors
}
