# The apps' DNS records in the f3nation.com zone. Only the records listed
# here are managed; the zone's other records are not.

locals {
  zone_id = "e717476eb151e276ae9f9f5696928f06"

  # Name => record. A Cloud Run domain mapping is a CNAME to Google, not
  # proxied: Google issues the certificate, which needs its own name.
  records = {
    "me.f3nation.com" = {
      type    = "CNAME"
      content = "ghs.googlehosted.com"
      proxied = false
    }
    "staging.me.f3nation.com" = {
      type    = "CNAME"
      content = "ghs.googlehosted.com"
      proxied = false
    }
  }
}

resource "cloudflare_dns_record" "this" {
  for_each = local.records

  zone_id = local.zone_id
  name    = each.key
  type    = each.value.type
  content = each.value.content
  proxied = each.value.proxied
  # 1 is Cloudflare's automatic TTL.
  ttl = 1

  # Stops a plan or apply that would write records into another zone.
  lifecycle {
    precondition {
      condition     = data.cloudflare_zone.this.name == "f3nation.com"
      error_message = "Zone ${local.zone_id} is ${data.cloudflare_zone.this.name}, not f3nation.com."
    }
  }
}

# Every plan reads the zone back. A zone ID the token can't read fails the
# plan; one that names another zone fails the precondition above and this
# check, which the drift run reports by name.
data "cloudflare_zone" "this" {
  zone_id = local.zone_id
}

check "zone_is_f3nation" {
  assert {
    condition     = data.cloudflare_zone.this.name == "f3nation.com"
    error_message = "Zone ${local.zone_id} is ${data.cloudflare_zone.this.name}, not f3nation.com."
  }
}
