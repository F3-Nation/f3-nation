# The resources that existed before this stack: the project's APIs and IAM
# policy, and the Slack channel connected in the console.

import {
  to = module.project.google_project_iam_policy.this
  id = local.project_id
}

import {
  for_each = local.adopted_services
  to       = module.project.google_project_service.this[each.value]
  id       = "${local.project_id}/${each.value}"
}

import {
  to = module.alerts.google_monitoring_notification_channel.prod_alerts
  id = "projects/${local.project_id}/notificationChannels/10770988193514765669"
}
