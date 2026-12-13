#!/usr/bin/env bash
# External data program for the untracked-API check. Reads {"project": "<id>"}
# on stdin and prints {"services": "<comma-separated enabled API names>"}.
#
# gcloud authenticates itself and pages through every result, so no access
# token passes through OpenTofu: a token read from a data source would be
# stored in state, where anyone who can read the state could use it.
set -euo pipefail

project="$(jq -r '.project // empty')"
if [[ -z "${project}" ]]; then
  echo "enabled-services.sh: no project in the query" >&2
  exit 1
fi

gcloud services list --enabled --project="${project}" --format=json |
  jq -c '{services: (map(.config.name) | sort | join(","))}'
