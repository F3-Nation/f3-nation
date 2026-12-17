variable "zone_id" {
  description = "The Cloudflare zone the records are written to."
  type        = string
}

variable "zone_name" {
  description = "The zone's domain. A zone_id that names another zone stops the plan."
  type        = string
}

variable "records" {
  description = "Record name => its type, content, whether Cloudflare proxies it, and the comment Cloudflare shows beside it (none when null)."
  type = map(object({
    type    = string
    content = string
    proxied = bool
    comment = optional(string)
  }))
}
