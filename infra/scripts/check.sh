#!/usr/bin/env bash
# Validates every OpenTofu root and module under the given directories, with
# no credentials, and runs `tofu test` in each that has a tests/ directory.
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

# The secret check below reads HCL only, so JSON configuration, which tofu
# also loads, isn't allowed.
json="$(find "${roots[@]}" \( -name '*.tf.json' -o -name '*.tofu.json' \) -not -path '*/.terraform/*')"
if [[ -n "${json}" ]]; then
  echo "::error::write this configuration as .tf, so the secret check can read it:"
  echo "${json}"
  exit 1
fi

# State is stored in plain text, so nothing may put a secret value in it:
# secret versions, service account keys and generated keys or passwords,
# read or created. Secret Manager secrets and their IAM are declared; values
# are added outside tofu. grep exits 1 when nothing matches and 2 when it
# can't read a file, which fails the check.
secret_kinds='google_secret_manager_secret_version|google_secret_manager_regional_secret_version|google_service_account_key|random_password|tls_private_key|ephemeral_random_password'
grep_status=0
found="$(grep -rnE --include='*.tf' --include='*.tofu' --exclude-dir=.terraform \
  "^[[:space:]]*(resource|data|ephemeral)[[:space:]]+\"(${secret_kinds})\"" "${roots[@]}")" || grep_status=$?
if [[ "${grep_status}" -gt 1 ]]; then
  echo "::error::the secret check couldn't read every file under ${roots[*]}"
  exit 1
fi
if [[ -n "${found}" ]]; then
  echo "::error::these blocks would put a secret value in state; add the value outside tofu (infra/README.md):"
  echo "${found}"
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
