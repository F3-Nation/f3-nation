#!/usr/bin/env bash
# Prints each change a saved plan makes as "<actions> <address>", one per
# line, and nothing else. This repository is public: plan text prints IAM
# members and attribute values, so this list is what goes into PR bodies and
# CI run summaries.
#
# Usage: plan-summary.sh <stack directory> <saved plan file, relative to it>
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 <stack directory> <plan file>" >&2
  exit 2
fi

json="$(tofu -chdir="$1" show -json "$2")"
jq -r '.resource_changes[]?
  | select(.change.actions != ["no-op"] or .change.importing != null)
  | "\(if .change.importing != null then "import" else "" end)\(if .change.importing != null and .change.actions != ["no-op"] then "," else "" end)\(if .change.actions != ["no-op"] then (.change.actions | join(",")) else "" end) \(.address)"' <<<"${json}"
