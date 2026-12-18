# DNS records in one Cloudflare zone. Only the records passed in are managed;
# the zone's other records are not.

resource "cloudflare_dns_record" "this" {
  for_each = var.records

  zone_id = var.zone_id
  name    = each.key
  type    = each.value.type
  content = each.value.content
  proxied = each.value.proxied
  comment = each.value.comment
  # 1 is Cloudflare's automatic TTL.
  ttl = 1

  # Stops a plan or apply that would write records into another zone.
  lifecycle {
    precondition {
      condition     = data.cloudflare_zone.this.name == var.zone_name
      error_message = "Zone ${var.zone_id} is ${data.cloudflare_zone.this.name}, not ${var.zone_name}."
    }
  }
}

# Read the zone so the record precondition can reject the wrong zone before
# writing DNS. An unreadable zone or a failed precondition is a plan error.
data "cloudflare_zone" "this" {
  zone_id = var.zone_id
}

check "zone_matches" {
  assert {
    condition     = data.cloudflare_zone.this.name == var.zone_name
    error_message = "Zone ${var.zone_id} is ${data.cloudflare_zone.this.name}, not ${var.zone_name}."
  }
}
