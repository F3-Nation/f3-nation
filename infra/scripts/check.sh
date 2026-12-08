#!/usr/bin/env bash
# Validates every OpenTofu root and module under a directory, with no
# credentials, and runs `tofu test` in each that has a tests/ directory.
# Every directory holding a .tf file is a root or a module, and each must
# validate on its own. Fails when it finds none, or on the first failure.
#
# Usage: check.sh [directory, default infra]
set -euo pipefail

root="${1:-infra}"

dirs="$(find "${root}" -name '*.tf' -not -path '*/.terraform/*' |
  while IFS= read -r file; do dirname "${file}"; done | sort -u)"
if [[ -z "${dirs}" ]]; then
  echo "::error::no OpenTofu directories found under ${root}/"
  exit 1
fi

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
