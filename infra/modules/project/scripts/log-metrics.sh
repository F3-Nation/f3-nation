#!/usr/bin/env bash
# External data program for the untracked-log-metric check. Reads
# {"project": "<id>"} on stdin and prints {"metrics": "<comma-separated names>"}
# of every user-defined log-based metric in the project. The provider has no
# data source that lists them.
#
# gcloud authenticates itself and pages through every result, so no access
# token passes through OpenTofu: a token read from a data source would be
# stored in state, where anyone who can read the state could use it.
set -euo pipefail

project="$(jq -r '.project // empty')"
if [[ -z "${project}" ]]; then
  echo "log-metrics.sh: no project in the query" >&2
  exit 1
fi

gcloud logging metrics list --project="${project}" --format=json |
  jq -c '{metrics: (map(.name) | sort | join(","))}'
