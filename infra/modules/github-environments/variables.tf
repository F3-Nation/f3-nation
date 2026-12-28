variable "owner" {
  description = "The account that owns the repository."
  type        = string
}

variable "repository" {
  description = "The repository whose environments this module manages."
  type        = string
}

variable "users" {
  description = "Reviewers by login => GitHub user ID; the API takes the ID."
  type        = map(number)
}

variable "teams" {
  description = "Reviewer teams by slug => GitHub team ID; the API takes the ID."
  type        = map(number)
  default     = {}
}

variable "environments" {
  description = "Environment name => its reviewers (logins in users) and reviewer teams (slugs in teams), whether a reviewer is barred from approving a deployment they started (prevent_self_review, which defaults to true when the environment has reviewers), whether admins may bypass them, the branches and tags that may deploy (or any_ref, to let every branch and tag deploy), its plain variables, and the names of live variables to leave alone (unmanaged_variables)."
  type = map(object({
    reviewers           = list(string)
    reviewer_teams      = optional(list(string), [])
    prevent_self_review = optional(bool)
    can_admins_bypass   = bool
    any_ref             = optional(bool, false)
    branches            = list(string)
    tags                = list(string)
    variables           = map(string)
    unmanaged_variables = optional(list(string), [])
  }))

  validation {
    condition     = alltrue([for e in values(var.environments) : alltrue([for login in e.reviewers : contains(keys(var.users), login)])])
    error_message = "Every reviewer must have an entry in users."
  }

  validation {
    condition     = alltrue([for e in values(var.environments) : alltrue([for slug in e.reviewer_teams : contains(keys(var.teams), slug)])])
    error_message = "Every reviewer team must have an entry in teams."
  }

  validation {
    condition     = alltrue([for e in values(var.environments) : e.prevent_self_review != true || length(e.reviewers) + length(e.reviewer_teams) > 0])
    error_message = "prevent_self_review = true needs a reviewer or reviewer team: without one there is no approval to protect."
  }

  validation {
    condition     = alltrue([for e in values(var.environments) : !e.any_ref || length(e.branches) + length(e.tags) == 0])
    error_message = "An environment with any_ref = true can't also list branches or tags."
  }
}

variable "unmanaged_environments" {
  description = "Live environments this module leaves alone. Any other live environment not in environments fails untracked_environments."
  type        = list(string)
  default     = []
}
