#!/usr/bin/env bash
# Validates every OpenTofu root and module under the given directories, with
# no credentials, and runs `tofu test` in each that has a tests/ directory.
# First runs secret-check.sh on them.
# Every directory holding a .tf or .tofu file is a root or a module, and each
# must validate on its own. Fails when it finds none, or on the first failure.
#
# Usage: check.sh [directory...]
# With no directory, checks infra and every app's stacks (apps/*/infra).
set -euo pipefail

roots=("$@")
if [[ ${#roots[@]} -eq 0 ]]; then
  roots=(infra)
  for app_infra in apps/*/infra; do
    if [[ -d "${app_infra}" ]]; then roots+=("${app_infra}"); fi
  done
fi

dirs="$(find "${roots[@]}" \( -name '*.tf' -o -name '*.tofu' \) -not -path '*/.terraform/*' |
  while IFS= read -r file; do dirname "${file}"; done | sort -u)"
if [[ -z "${dirs}" ]]; then
  echo "::error::no OpenTofu directories found under ${roots[*]}"
  exit 1
fi

bash "$(dirname "${BASH_SOURCE[0]}")/secret-check.sh" "${roots[@]}"

# Each tofu call gets /dev/null as stdin, so none reads the directory list.
while IFS= read -r dir; do
  echo "::group::${dir}"
  tofu -chdir="${dir}" init -backend=false -input=false -lockfile=readonly </dev/null
  tofu -chdir="${dir}" validate </dev/null
  if [[ -d "${dir}/tests" ]]; then
    tofu -chdir="${dir}" test </dev/null
  fi
  echo "::endgroup::"
done <<<"${dirs}"
