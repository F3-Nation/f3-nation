terraform {
  required_version = ">= 1.10"

  backend "gcs" {
    bucket = "f3-tofu-state"
    prefix = "cloudflare"
  }

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.30"
    }
  }
}

# Reads the token from CLOUDFLARE_API_TOKEN: an owner's token with DNS edit on
# the zone to apply, and a DNS read token in the drift run.
provider "cloudflare" {}
