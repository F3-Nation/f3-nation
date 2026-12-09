#!/usr/bin/env bash
# Applies an app's stack for a release: checks it and its modules with
# secret-check.sh, plans with the release tag, lists the plan's changes, then
# applies exactly that plan. A release deploy job runs it to deploy the
# release: the stack runs the image tagged with its version.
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
trap 'rm -f "${log}" "${dir}/tfplan"' EXIT

# Prints a heading and each error in the -json log, as summary (address).
fail() {
  {
    echo "### ${dir}: ${1} failed for ${release}"
    jq -r 'select(."@level" == "error" and .diagnostic != null)
      | "- \(.diagnostic.summary)\(if .diagnostic.address then " (\(.diagnostic.address))" else "" end)"' \
      "${log}" 2>/dev/null
  } | tee -a "${summary}"
  exit 1
}

# The release's own stack and modules, whatever the PR check reported.
# It prints only file names, line numbers and block headers.
if ! bash "${here}/secret-check.sh" "${dir}" "$(dirname "${here}")/modules"; then
  echo '{"@level":"error","diagnostic":{"summary":"a block would put a secret value in state"}}' >"${log}"
  fail "the secret check"
fi

if ! tofu -chdir="${dir}" init -input=false -lockfile=readonly >/dev/null 2>&1; then
  echo '{"@level":"error","diagnostic":{"summary":"tofu init failed"}}' >"${log}"
  fail init
fi

tofu -chdir="${dir}" plan -input=false -json -var "release=${release}" -out=tfplan >"${log}" 2>&1 || fail plan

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

tofu -chdir="${dir}" apply -input=false -json tfplan >"${log}" 2>&1 || fail apply
echo "Applied." | tee -a "${summary}"
