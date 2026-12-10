#!/usr/bin/env bash
# Plans one stack for the drift run and prints its result, as
# drift-result.sh classifies it, which also writes the run summary.
#
# A stack a release applies (see release-apply.sh) is planned with the
# config of the release last applied to it, which its state records as the
# `release` output, so a change merged but not yet released isn't reported
# as drift. Its directory and infra/modules are checked out at that release
# tag first. Any other stack is planned as checked out.
#
# tofu's own output goes to /dev/null: run logs are public, and plan text
# prints IAM members and attribute values.
#
# Usage: drift-plan.sh <stack dir> <released: true|false> <summary file>
# Run from the repository root, in a checkout git may change.
set -uo pipefail

if [[ $# -ne 3 ]]; then
  echo "usage: $0 <stack dir> <released: true|false> <summary file>" >&2
  exit 2
fi
dir="$1"
released="$2"
summary="$3"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log="$(mktemp "${TMPDIR:-/tmp}/drift-plan.XXXXXX")" || exit 1
trap 'rm -f "${log}"' EXIT

# Writes one error diagnostic to the log, for a failure before the plan.
error() {
  jq -nc --arg s "$1" '{"@level":"error","diagnostic":{"summary":$s}}' >"${log}"
}

init() {
  tofu -chdir="${dir}" init -input=false -lockfile=readonly >/dev/null 2>&1
}

code=0
vars=()
note=""
if ! init; then
  # init has no -json output, so its failure gets a fixed line.
  code=1
  error "tofu init failed"
elif [[ "${released}" == true ]]; then
  # `output -json` prints {} for a state with no outputs and fails only when
  # it can't read the state, so the two are reported apart.
  if ! outputs="$(tofu -chdir="${dir}" output -json 2>/dev/null)" ||
    ! release="$(jq -r '.release.value // ""' <<<"${outputs}" 2>/dev/null)"; then
    code=1
    error "the state couldn't be read"
  elif [[ -z "${release}" ]]; then
    code=1
    error "the state records no release; apply a release first"
  elif [[ ! "${release}" =~ ^[a-z0-9-]+@[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    code=1
    error "the state records a release that isn't a release tag"
  elif ! git fetch --quiet --depth=1 origin "refs/tags/${release}:refs/tags/${release}" >/dev/null 2>&1 ||
    ! rm -rf "${dir}" infra/modules ||
    ! git checkout --quiet "${release}" -- "${dir}" infra/modules >/dev/null 2>&1; then
    code=1
    error "the config of ${release} couldn't be checked out"
  elif ! init; then
    code=1
    error "tofu init failed at ${release}"
  else
    vars=(-var "release=${release}")
    note="Planned with the config of ${release}, the release last applied."
  fi
fi

if [[ "${code}" == 0 ]]; then
  # ${vars[@]+...} keeps an empty array from tripping set -u in bash 3.2.
  tofu -chdir="${dir}" plan -lock=false -input=false -no-color -detailed-exitcode -json \
    ${vars[@]+"${vars[@]}"} -out=tfplan >"${log}" 2>/dev/null || code=$?
fi

status=0
bash "${here}/drift-result.sh" "${dir}" "${code}" tfplan "${summary}" "${log}" || status=$?
if [[ -n "${note}" ]]; then
  echo "${note}" >>"${summary}"
fi
exit "${status}"
