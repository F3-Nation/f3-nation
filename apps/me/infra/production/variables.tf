variable "release" {
  description = "The me release tag (me@x.y.z) whose config and image are applied. The deploy job passes the tag it deploys; the drift run passes the tag the last apply recorded."
  type        = string

  validation {
    condition     = can(regex("^me@[0-9]+\\.[0-9]+\\.[0-9]+$", var.release))
    error_message = "release must be a me release tag, such as me@1.2.3."
  }
}

variable "placeholder_image" {
  description = "Set for this environment's first apply, before its repository holds a release image, and by every release's pre-approval plan (release-apply.sh --plan-only), so keep it declared; see the module's variable."
  type        = string
  default     = null
}
