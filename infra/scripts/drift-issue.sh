#!/usr/bin/env bash
# Keeps one open issue while the drift run finds anything to fix: opens it,
# comments on it on each later run that finds something, and closes it on a
# run where every stack is clean.
#
# Environment:
#   GH_REPO     owner/name of the repository
#   RESULTS     JSON object of stack => result, as drift-result.sh prints them
#   JOB_RESULT  the drift job's result: success, failure or cancelled
#   RUN_URL     link to the run, whose summary lists the changes
#
# Only an issue opened by github-actions[bot] with the exact title counts,
# so a person's issue with the same title is never commented on or closed.
set -euo pipefail

title="Infrastructure drift: live state differs from infra/"

bad="$(jq -r 'to_entries[] | select(.value != "clean") | "- `\(.key)`: \(.value)"' <<<"${RESULTS}")"
# Every stack writes its result before failing, so a failed job with no bad
# result means a stack died before its plan step ran.
if [[ "${JOB_RESULT}" != "success" && -z "${bad}" ]]; then
  bad="- a drift job ended with \`${JOB_RESULT}\`"
fi

# The full open-issue list, not search: search can lag behind an issue the
# previous run just opened. --paginate prints one array per page.
existing="$(gh api --paginate "repos/${GH_REPO}/issues?state=open&per_page=100" |
  jq -rs --arg t "${title}" '
    [.[][] | select(.pull_request == null and .user.login == "github-actions[bot]" and .title == $t)]
    | first | .number // empty')"

if [[ -z "${bad}" ]]; then
  echo "Every stack matches live state."
  if [[ -n "${existing}" ]]; then
    gh issue close "${existing}" --comment "Every stack matches live state as of ${RUN_URL}."
  fi
  exit 0
fi

body="$(printf '%s\n\n%s\n\n%s\n\n%s\n' \
  "The daily plan found something to fix between \`infra/\` and live:" \
  "${bad}" \
  "\`drift\` means live differs from the config. \`untracked\` means a project holds an API, service account, secret or bucket that no config declares. \`check\` means another check failed, such as a disabled IAM API. \`error\` means the plan failed. The changes and failed checks are in the run summary: ${RUN_URL}" \
  "Change the config to match or apply to put live back, and import or delete anything untracked. See infra/README.md.")"
if [[ -n "${existing}" ]]; then
  gh issue comment "${existing}" --body "${body}"
else
  gh issue create --title "${title}" --body "${body}"
fi
