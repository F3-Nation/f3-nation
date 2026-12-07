terraform {
  required_version = ">= 1.10"

  # The bucket is created once with gcloud before the first init (see
  # infra/README.md) and is then managed in main.tf like everything else.
  backend "gcs" {
    bucket = "f3-tofu-state"
    prefix = "bootstrap"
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
