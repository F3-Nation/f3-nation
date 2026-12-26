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
      comment = "Points to GCP\\F3 Me\\Cloud Run"
    }
    "staging.me.f3nation.com" = {
      type    = "CNAME"
      content = "ghs.googlehosted.com"
      proxied = false
      comment = "For GCP\\F3 Me Staging\\Cloud Run"
    }
    "api.f3nation.com" = {
      type    = "CNAME"
      content = "ghs.googlehosted.com"
      proxied = false
      comment = "Points to GCP\\API\\Cloud Run"
    }
    "staging.api.f3nation.com" = {
      type    = "CNAME"
      content = "ghs.googlehosted.com"
      proxied = false
      comment = "Points to GCP\\F3 API\\Cloud Run\\f3-nation-api-staging"
    }
  }
}

module "records" {
  source = "../modules/cloudflare-records"

  zone_id   = local.zone_id
  zone_name = "f3nation.com"
  records   = local.records
}
