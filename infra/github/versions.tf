terraform {
  required_version = ">= 1.10"

  backend "gcs" {
    bucket = "f3-tofu-state"
    prefix = "github"
  }

  required_providers {
    github = {
      source  = "integrations/github"
      version = "~> 6.13"
    }
  }
}

# Reads the token from GITHUB_TOKEN: an owner's `gh auth token` to apply, and
# the read-only "F3 Nation Tofu Plan" app's installation token in the drift run.
provider "github" {
  owner = "F3-Nation"
}
