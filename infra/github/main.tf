# This repository's GitHub Actions environments, managed through
# modules/github-environments. Secrets are added by hand (infra/README.md)
# and never reach state.

locals {
  repository = "f3-nation"

  # Reviewers by login => GitHub user ID; the API takes the ID.
  users = {
    BigGillyStyle  = 1938508
    evanpetzoldt   = 48631145
    michaeldpotter = 6589130
    taterhead247   = 26818765
  }

  # Reviewer teams by slug => GitHub team ID. Each team needs read access to
  # the repository to approve a deploy; its members are managed in GitHub.
  teams = {
    "deployment-reviewers-api" = 21308851
  }

  environments = {
    "me-staging" = {
      reviewers         = []
      can_admins_bypass = true
      branches          = ["main"]
      tags              = ["me@*"]
      variables = {
        WIF_SA        = "github-actions-deploy@f3-me-app-staging.iam.gserviceaccount.com"
        TOFU_APPLY_SA = "tofu-me-staging@f3-github.iam.gserviceaccount.com"
      }
    }
    "me-production" = {
      reviewers         = ["BigGillyStyle", "evanpetzoldt", "michaeldpotter", "taterhead247"]
      can_admins_bypass = false
      branches          = ["main"]
      tags              = ["me@*"]
      variables = {
        WIF_SA        = "github-actions-deploy@f3-me-app.iam.gserviceaccount.com"
        TOFU_APPLY_SA = "tofu-me-production@f3-github.iam.gserviceaccount.com"
      }
    }
    "api-staging" = {
      reviewers         = []
      can_admins_bypass = true
      branches          = ["main"]
      tags              = ["api@*"]
      variables = {
        WIF_SA        = "github-actions-deploy@f3-api-app-staging.iam.gserviceaccount.com"
        TOFU_APPLY_SA = "tofu-api-staging@f3-github.iam.gserviceaccount.com"
      }
    }
    "api-production" = {
      reviewers         = []
      reviewer_teams    = ["deployment-reviewers-api"]
      can_admins_bypass = false
      branches          = ["main"]
      tags              = ["api@*"]
      variables = {
        WIF_SA        = "github-actions-deploy@f3-api-app.iam.gserviceaccount.com"
        TOFU_APPLY_SA = "tofu-api-production@f3-github.iam.gserviceaccount.com"
      }
    }
    # Homepage's production environment: its deploy job publishes to GitHub
    # Pages once a reviewer approves.
    "github-pages" = {
      reviewers         = ["BigGillyStyle", "evanpetzoldt", "michaeldpotter", "taterhead247"]
      can_admins_bypass = false
      branches          = ["main"]
      tags              = ["homepage@*"]
      variables         = {}
    }
    # The daily drift run plans as this environment's account, and reads the
    # "F3 Nation Tofu Plan" app's private key and the Cloudflare read token
    # from secrets set by hand (infra/README.md). Each release of an app
    # deployed by its stacks plans its production stack here before the
    # production approval, so the app's release tags may deploy too. The
    # release-tags ruleset (scripts/release-protections.sh) lets only org
    # admins and Release Please create those tags.
    "tofu-plan" = {
      reviewers         = []
      can_admins_bypass = true
      branches          = ["main"]
      tags              = ["me@*", "api@*"]
      variables = {
        TOFU_PLAN_SA = "tofu-plan@f3-github.iam.gserviceaccount.com"
        GH_APP_ID    = "6144110"
      }
    }
  }

  # Environments this root doesn't manage yet: other apps' (each app's own
  # adoption adds them to local.environments) and the release and docs
  # workflows'. Listing them keeps a new environment from going unnoticed.
  unmanaged_environments = [
    "admin-production", "admin-staging", "analytics-nonprod", "analytics-production",
    "auth-production", "auth-staging",
    "auth3-production", "auth3-staging", "copilot",
    "map-production", "map-staging", "posthog-production", "region-pages-production", "region-pages-staging",
    "release-plan", "release-please", "slackbot-production", "slackbot-staging",
    "staging-refresh",
  ]
}

module "environments" {
  source = "../modules/github-environments"

  owner                  = "F3-Nation"
  repository             = local.repository
  users                  = local.users
  teams                  = local.teams
  environments           = local.environments
  unmanaged_environments = local.unmanaged_environments
}
