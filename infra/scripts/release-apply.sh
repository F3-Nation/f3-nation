#!/usr/bin/env bash
# Applies an app's stack for a release: checks it and its modules with
# secret-check.sh, plans with the release tag, lists the plan's changes, then
# applies exactly that plan, unless it deletes a resource, or replaces one
# other than a log-based metric. A
# release deploy job runs it to deploy the release: the stack runs the image
# tagged with its version.
#
# --plan-only <file> plans and lists the changes, writes the list to <file>
# and applies nothing. The Production deploy runs it as the read-only plan
# account before its approval, so the approver reads what will change. That
# plan takes no state lock, which the plan account can't write, and sets a
# placeholder image: the release's image reaches the Production registry only
# after approval. The placeholder's tag is one no service runs, not even a
# stack's first-apply placeholder, so the plan always lists the service's
# update, as the release's own image does.
#
# --published <file> applies only when the plan's change list equals the one
# in <file>, as --plan-only wrote it before approval. Any difference stops the
# deploy, since the approver didn't read it; re-running the plan job publishes
# a new list and asks for a new approval. The one exception is a published
# update of the Cloud Run service that the plan lacks: the placeholder always
# lists it, and a retry with an image the service already runs plans none.
#
# The repository is public, and so are run logs and summaries: the output
# lists only each change's action and address and each error's summary and
# address, never plan text or an error's detail, which print IAM members and
# attribute values. Run `tofu plan` in the stack locally to see the rest.
#
# Usage: release-apply.sh [--plan-only <list file> | --published <list file>]
#        <stack dir> <release tag> <summary file>
set -uo pipefail

usage() {
  echo "usage: $0 [--plan-only <list file> | --published <list file>] <stack dir> <release tag> <summary file>" >&2
  exit 2
}

plan_only=""
published=""
while [[ $# -gt 0 && "$1" == --* ]]; do
  case "$1" in
    --plan-only | --published)
      [[ $# -ge 2 && -n "$2" ]] || usage
      if [[ "$1" == --plan-only ]]; then plan_only="$2"; else published="$2"; fi
      shift 2
      ;;
    *) usage ;;
  esac
done
if [[ $# -ne 3 || (-n "${plan_only}" && -n "${published}") ]]; then
  usage
fi
dir="$1"
release="$2"
summary="$3"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log="$(mktemp "${TMPDIR:-/tmp}/release-apply.XXXXXX")" || exit 1
init_err="$(mktemp "${TMPDIR:-/tmp}/release-apply-init.XXXXXX")" || exit 1
trap 'rm -f "${log}" "${init_err}" "${dir}/tfplan"' EXIT

# Prints a heading and each error in the -json log, as summary (address),
# skipping any line that isn't JSON.
fail() {
  {
    echo "### ${dir}: ${1} failed for ${release}"
    jq -rR 'fromjson? | select(."@level" == "error" and .diagnostic != null)
      | "- \(.diagnostic.summary)\(if .diagnostic.address then " (\(.diagnostic.address))" else "" end)"' \
      "${log}" 2>/dev/null
  } | tee -a "${summary}"
  exit 1
}

# Read before anything runs, so a deploy that can't check its plan
# against the approved list plans nothing.
if [[ -n "${published}" ]]; then
  if ! approved="$(cat "${published}" 2>/dev/null)"; then
    echo '{"@level":"error","diagnostic":{"summary":"the published change list can'"'"'t be read"}}' >"${log}"
    fail "the published-list check"
  fi
fi

# The release's own stack and modules, whatever the PR check reported.
# It prints only file names, line numbers and the matched kind or attribute name.
if ! bash "${here}/secret-check.sh" "${dir}" "$(dirname "${here}")/modules"; then
  echo '{"@level":"error","diagnostic":{"summary":"the secret check failed; its ::error:: line in the job log names the cause"}}' >"${log}"
  fail "the secret check"
fi

# On failure the summary gets the first five errors' headings, each cut at
# its first colon, since the rest can name an account or a bucket path.
if ! tofu -chdir="${dir}" init -no-color -input=false -lockfile=readonly >/dev/null 2>"${init_err}"; then
  {
    echo '{"@level":"error","diagnostic":{"summary":"tofu init failed"}}'
    grep -m5 -E '^(│ )?Error: ' "${init_err}" | sed -E 's/^(│ )?Error: ([^:]*).*/\2/' \
      | jq -Rc '{"@level":"error","diagnostic":{"summary":.}}'
  } >"${log}"
  fail init
fi

if [[ -n "${plan_only}" ]]; then
  # The plan is never applied, so the image needn't exist.
  tofu -chdir="${dir}" plan -lock=false -input=false -json -var "release=${release}" \
    -var "placeholder_image=us-docker.pkg.dev/cloudrun/container/hello:release-apply-plan-only" -out=tfplan >"${log}" 2>&1 || fail plan
else
  tofu -chdir="${dir}" plan -input=false -lock-timeout=5m -json -var "release=${release}" -out=tfplan >"${log}" 2>&1 || fail plan
fi

changes="$(bash "${here}/plan-summary.sh" "${dir}" tfplan)" || {
  echo '{"@level":"error","diagnostic":{"summary":"the change list failed to build"}}' >"${log}"
  fail plan
}
{
  if [[ -n "${plan_only}" ]]; then
    echo "### ${dir}: changes ${release} will make, planned before approval"
  else
    echo "### ${dir}: applying ${release}"
  fi
  if [[ -n "${changes}" ]]; then
    echo '```'
    echo "${changes}"
    echo '```'
  else
    echo "No changes."
  fi
} | tee -a "${summary}"

# Prints a change list's lines sorted, for comm, without blank lines.
sorted() { LC_ALL=C sort <<<"$1" | sed '/^$/d'; }

if [[ -n "${published}" ]]; then
  # A comparison that couldn't run must stop the deploy, not read as a match.
  compare_failed() {
    echo '{"@level":"error","diagnostic":{"summary":"the plan could not be compared with the published change list"}}' >"${log}"
    fail "the published-list check"
  }
  planned_sorted="$(sorted "${changes}")" || compare_failed
  approved_sorted="$(sorted "${approved}")" || compare_failed
  unpublished="$(LC_ALL=C comm -23 <(printf '%s\n' "${planned_sorted}") <(printf '%s\n' "${approved_sorted}"))" || compare_failed
  missing="$(LC_ALL=C comm -13 <(printf '%s\n' "${planned_sorted}") <(printf '%s\n' "${approved_sorted}"))" || compare_failed
  grep_status=0
  unplanned="$(grep -Ev '^update [^ ]*google_cloud_run_v2_service\.' <<<"${missing}")" || grep_status=$?
  [[ "${grep_status}" -le 1 ]] || compare_failed
  if [[ -n "${unpublished}${unplanned}" ]]; then
    {
      echo "### ${dir}: the plan differs from the change list published before approval"
      sed '/^$/d; s/^/- not published: /' <<<"${unpublished}"
      sed '/^$/d; s/^/- published, not planned: /' <<<"${unplanned}"
      echo
      echo "Nothing was applied. To deploy this plan, re-run the plan-prod job: it publishes a new list, and the deploy waits for a new approval."
    } | tee -a "${summary}"
    exit 1
  fi
fi

# No one reads a release's plan text before it applies, so a change that
# deletes or replaces a resource is applied by hand after review instead.
# Replacing a log-based metric is the exception: the provider replaces one to
# add a label, and the new counter reads the same logs, losing only history.
# A removed output destroys nothing, so it doesn't count. Each grep reads a
# here-string: in a pipe, grep -q's early exit can fail the writer under
# pipefail and turn a match into a miss.
resource_changes="$(grep -Ev '^[^ ]+ output\.' <<<"${changes}")"
resource_changes="$(grep -Ev '^(delete,create|create,delete) ([^ ]*\.)?google_logging_metric\.[^ ]+$' <<<"${resource_changes}")"
if grep -Eq '^([a-z]+,)*delete(,[a-z]+)* ' <<<"${resource_changes}"; then
  echo '{"@level":"error","diagnostic":{"summary":"the plan deletes or replaces a resource; apply it by hand after review"}}' >"${log}"
  fail "the delete check"
fi

if [[ -n "${plan_only}" ]]; then
  printf '%s' "${changes}" >"${plan_only}" || {
    echo '{"@level":"error","diagnostic":{"summary":"the change list couldn'"'"'t be written"}}' >"${log}"
    fail "writing the change list"
  }
  echo "Not applied: the deploy applies it after approval." | tee -a "${summary}"
  exit 0
fi

tofu -chdir="${dir}" apply -input=false -lock-timeout=5m -json tfplan >"${log}" 2>&1 || fail apply
echo "Applied." | tee -a "${summary}"
