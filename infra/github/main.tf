# This repository's GitHub Actions environments, managed through
# modules/github-environments. Secrets are added by hand and never reach
# state (MANUAL_SETTINGS.md). The repository's own settings are in
# repository.tf.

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
  # the repository to approve a deploy, which repository.tf grants; its
  # members are managed in GitHub.
  teams = {
    "deployment-reviewers-admin"        = 21311996
    "deployment-reviewers-analytics"    = 21311997
    "deployment-reviewers-api"          = 21308851
    "deployment-reviewers-auth"         = 21312004
    "deployment-reviewers-map"          = 21312007
    "deployment-reviewers-me"           = 21312010
    "deployment-reviewers-region-pages" = 21312013
    "deployment-reviewers-slackbot"     = 21312017
  }

  # Each app's staging and production environments require the same reviewer
  # team. Staging lets a reviewer approve a deployment they started, so the
  # Release lead can approve a Staging re-deploy alone; production doesn't.
  environments = {
    "me-staging" = {
      reviewers           = []
      reviewer_teams      = ["deployment-reviewers-me"]
      prevent_self_review = false
      can_admins_bypass   = false
      branches            = ["main"]
      tags                = ["me@*"]
      variables = {
        WIF_SA        = "github-actions-deploy@f3-me-app-staging.iam.gserviceaccount.com"
        TOFU_APPLY_SA = "tofu-me-staging@f3-github.iam.gserviceaccount.com"
      }
    }
    "me-production" = {
      reviewers         = []
      reviewer_teams    = ["deployment-reviewers-me"]
      can_admins_bypass = false
      branches          = ["main"]
      tags              = ["me@*"]
      variables = {
        WIF_SA        = "github-actions-deploy@f3-me-app.iam.gserviceaccount.com"
        TOFU_APPLY_SA = "tofu-me-production@f3-github.iam.gserviceaccount.com"
      }
    }
    "api-staging" = {
      reviewers           = []
      reviewer_teams      = ["deployment-reviewers-api"]
      prevent_self_review = false
      can_admins_bypass   = false
      branches            = ["main"]
      tags                = ["api@*"]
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
    "admin-staging" = {
      reviewers           = []
      reviewer_teams      = ["deployment-reviewers-admin"]
      prevent_self_review = false
      can_admins_bypass   = false
      branches            = ["main"]
      tags                = ["admin@*"]
      variables = {
        WIF_SA = "github-actions-deploy@f3-admin-portal-staging.iam.gserviceaccount.com"
      }
    }
    "admin-production" = {
      reviewers         = []
      reviewer_teams    = ["deployment-reviewers-admin"]
      can_admins_bypass = false
      branches          = ["main"]
      tags              = ["admin@*"]
      variables = {
        WIF_SA = "github-actions-deploy@f3-admin-portal.iam.gserviceaccount.com"
      }
    }
    "analytics-nonprod" = {
      reviewers           = []
      reviewer_teams      = ["deployment-reviewers-analytics"]
      prevent_self_review = false
      can_admins_bypass   = false
      branches            = ["main"]
      tags                = ["analytics@*"]
      variables = {
        WIF_SA = "ANALYTICS-NONPROD-DEPLOY@f3data.iam.gserviceaccount.com"
      }
    }
    "analytics-production" = {
      reviewers         = []
      reviewer_teams    = ["deployment-reviewers-analytics"]
      can_admins_bypass = false
      branches          = ["main"]
      tags              = ["analytics@*"]
      variables = {
        WIF_SA = "ANALYTICS-PROD-DEPLOY@f3data.iam.gserviceaccount.com"
      }
    }
    "auth-staging" = {
      reviewers           = []
      reviewer_teams      = ["deployment-reviewers-auth"]
      prevent_self_review = false
      can_admins_bypass   = false
      branches            = ["main"]
      tags                = ["identity@*"]
      variables = {
        WIF_SA = "github-actions-deploy@f3nation-identity-staging.iam.gserviceaccount.com"
      }
    }
    "auth-production" = {
      reviewers         = []
      reviewer_teams    = ["deployment-reviewers-auth"]
      can_admins_bypass = false
      branches          = ["main"]
      tags              = ["identity@*"]
      variables = {
        WIF_SA = "github-actions-deploy@f3nation-identity.iam.gserviceaccount.com"
      }
    }
    "map-staging" = {
      reviewers           = []
      reviewer_teams      = ["deployment-reviewers-map"]
      prevent_self_review = false
      can_admins_bypass   = false
      branches            = ["main"]
      tags                = ["map@*"]
      variables = {
        WIF_SA = "github-actions-deploy@f3-map-app-staging.iam.gserviceaccount.com"
      }
    }
    "map-production" = {
      reviewers         = []
      reviewer_teams    = ["deployment-reviewers-map"]
      can_admins_bypass = false
      branches          = ["main"]
      tags              = ["map@*"]
      variables = {
        WIF_SA = "github-actions-deploy@f3-map-app.iam.gserviceaccount.com"
      }
    }
    "region-pages-staging" = {
      reviewers           = []
      reviewer_teams      = ["deployment-reviewers-region-pages"]
      prevent_self_review = false
      can_admins_bypass   = false
      branches            = ["main"]
      tags                = ["region-pages@*"]
      variables = {
        WIF_SA = "github-actions-deploy@f3-region-pages-app-staging.iam.gserviceaccount.com"
      }
    }
    "region-pages-production" = {
      reviewers         = []
      reviewer_teams    = ["deployment-reviewers-region-pages"]
      can_admins_bypass = false
      branches          = ["main"]
      tags              = ["region-pages@*"]
      variables = {
        WIF_SA = "github-actions-deploy@f3-region-pages-app.iam.gserviceaccount.com"
      }
    }
    "slackbot-staging" = {
      reviewers           = []
      reviewer_teams      = ["deployment-reviewers-slackbot"]
      prevent_self_review = false
      can_admins_bypass   = false
      branches            = ["main"]
      tags                = ["slackbot@*"]
      variables = {
        WIF_SA = "github-actions-deploy@f3-slackbot-staging.iam.gserviceaccount.com"
      }
    }
    "slackbot-production" = {
      reviewers         = []
      reviewer_teams    = ["deployment-reviewers-slackbot"]
      can_admins_bypass = false
      branches          = ["main"]
      tags              = ["slackbot@*"]
      variables = {
        WIF_SA = "github-actions-deploy@f3-slackbot.iam.gserviceaccount.com"
      }
    }
    # Copilot's cloud agent runs its jobs here, on the branches it creates.
    "copilot" = {
      reviewers         = []
      can_admins_bypass = true
      any_ref           = true
      branches          = []
      tags              = []
      variables         = {}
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
    # Holds the key posthog-alerts.yml writes the alert config with.
    "posthog-production" = {
      reviewers         = []
      can_admins_bypass = true
      branches          = ["main"]
      tags              = []
      variables         = {}
    }
    # Holds the Maps test key for pr-sandbox-test.yml, which runs pull requests'
    # code. Only main may use it, so a workflow on another branch can't read it.
    "pr-sandbox-test" = {
      reviewers         = []
      can_admins_bypass = false
      branches          = ["main"]
      tags              = []
      variables         = {}
    }
    # Holds the Release Please app's private key. No reviewers: the release
    # workflow runs on every push to main and must never wait for approval.
    "release-please" = {
      reviewers         = []
      can_admins_bypass = false
      branches          = ["main"]
      tags              = []
      variables         = {}
    }
    # Only main may deploy here, so the Google Cloud workload identity trust
    # can't admit another ref.
    "staging-refresh" = {
      reviewers         = []
      can_admins_bypass = true
      branches          = ["main"]
      tags              = []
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
}

module "environments" {
  source = "../modules/github-environments"

  owner        = "F3-Nation"
  repository   = local.repository
  users        = local.users
  teams        = local.teams
  environments = local.environments
}
