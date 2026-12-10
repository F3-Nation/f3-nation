#!/usr/bin/env bash
# Applies an app's stack for a release: checks it and its modules with
# secret-check.sh, plans with the release tag, lists the plan's changes, then
# applies exactly that plan, unless it deletes or replaces a resource. A
# release deploy job runs it to deploy the release: the stack runs the image
# tagged with its version.
#
# The repository is public, and so are run logs and summaries: the output
# lists only each change's action and address and each error's summary and
# address, never plan text or an error's detail, which print IAM members and
# attribute values. Run `tofu plan` in the stack locally to see the rest.
#
# Usage: release-apply.sh <stack dir> <release tag> <summary file>
set -uo pipefail

if [[ $# -ne 3 ]]; then
  echo "usage: $0 <stack dir> <release tag> <summary file>" >&2
  exit 2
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

tofu -chdir="${dir}" plan -input=false -lock-timeout=5m -json -var "release=${release}" -out=tfplan >"${log}" 2>&1 || fail plan

changes="$(bash "${here}/plan-summary.sh" "${dir}" tfplan)" || {
  echo '{"@level":"error","diagnostic":{"summary":"the change list failed to build"}}' >"${log}"
  fail plan
}
{
  echo "### ${dir}: applying ${release}"
  if [[ -n "${changes}" ]]; then
    echo '```'
    echo "${changes}"
    echo '```'
  else
    echo "No changes."
  fi
} | tee -a "${summary}"

# A release applies without anyone reading its plan, so a change that
# deletes or replaces a resource is applied by hand after review instead.
# A removed output destroys nothing, so it doesn't count. Each grep reads a
# here-string: in a pipe, grep -q's early exit can fail the writer under
# pipefail and turn a match into a miss.
resource_changes="$(grep -Ev '^[^ ]+ output\.' <<<"${changes}")"
if grep -Eq '^([a-z]+,)*delete(,[a-z]+)* ' <<<"${resource_changes}"; then
  echo '{"@level":"error","diagnostic":{"summary":"the plan deletes or replaces a resource; apply it by hand after review"}}' >"${log}"
  fail "the delete check"
fi

tofu -chdir="${dir}" apply -input=false -lock-timeout=5m -json tfplan >"${log}" 2>&1 || fail apply
echo "Applied." | tee -a "${summary}"
