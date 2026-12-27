terraform {
  required_version = ">= 1.10"

  backend "gcs" {
    bucket = "f3-tofu-state"
    prefix = "apps/api/production"
  }

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
    external = {
      source  = "hashicorp/external"
      version = "~> 2.3"
    }
  }
}

provider "google" {
  project = local.project_id
  region  = "us-central1"
}
