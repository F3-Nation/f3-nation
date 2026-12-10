# Keep these imports so an empty state adopts the live records instead of
# creating duplicates.

locals {
  adopted_records = {
    "me.f3nation.com"         = "b238feb0f904e0a3584de64c54dd5f24"
    "staging.me.f3nation.com" = "f06eff1d775a2b51db5eb2eaab38a343"
  }
}

import {
  for_each = local.adopted_records
  to       = module.records.cloudflare_dns_record.this[each.key]
  id       = "${local.zone_id}/${each.value}"
}
