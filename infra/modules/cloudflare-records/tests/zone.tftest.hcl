mock_provider "cloudflare" {
  mock_data "cloudflare_zone" {
    defaults = { name = "example.org" }
  }
}

variables {
  zone_id   = "zone"
  zone_name = "example.org"
  records = {
    "app.example.org" = { type = "CNAME", content = "ghs.googlehosted.com", proxied = false }
  }
}

run "plans_records_in_the_named_zone" {
  command = plan

  assert {
    condition     = keys(cloudflare_dns_record.this) == ["app.example.org"]
    error_message = "Every declared record should be planned."
  }
}

run "sets_a_records_comment_and_leaves_none_when_omitted" {
  command = plan

  variables {
    records = {
      "app.example.org" = { type = "CNAME", content = "ghs.googlehosted.com", proxied = false, comment = "Points to app" }
      "api.example.org" = { type = "CNAME", content = "ghs.googlehosted.com", proxied = false }
    }
  }

  assert {
    condition     = cloudflare_dns_record.this["app.example.org"].comment == "Points to app"
    error_message = "A record's comment should be written to Cloudflare."
  }

  assert {
    condition     = cloudflare_dns_record.this["api.example.org"].comment == null
    error_message = "A record with no comment should have none."
  }
}

# The precondition must stop the plan; the check alone would only warn.
run "stops_a_plan_against_another_zone" {
  command = plan

  override_data {
    target = data.cloudflare_zone.this
    values = { name = "other.org" }
  }

  expect_failures = [cloudflare_dns_record.this, check.zone_matches]
}
