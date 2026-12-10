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
}
