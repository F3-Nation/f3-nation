terraform {
  required_version = ">= 1.10"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
    http = {
      source  = "hashicorp/http"
      version = "~> 3.6"
    }
  }
}
