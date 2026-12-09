#!/usr/bin/env bash
# Fails when a configuration under the given directories would put a secret
# value in state, which is stored in plain text: a secret version or a
# service account key, read or created, a generated password, key or token,
# a database user, Cloud SQL certificate or OAuth client credential that
# carries one, a database root password or a certificate's private key. An ephemeral block passes:
# tofu keeps its value out of both the plan and state. Secret Manager
# secrets and their IAM are declared; values are added outside tofu
# (infra/README.md). It reads HCL only, so JSON configuration, which tofu
# also loads, fails too.
#
# check.sh runs it before validating, and release-apply.sh before planning a
# release; local plans, drift plans and hand applies don't run it. A block's
# type may be quoted or bare; both load.
#
# Usage: secret-check.sh <directory>...
set -uo pipefail

if [[ $# -eq 0 ]]; then
  echo "usage: $0 <directory>..." >&2
  exit 2
fi

# find -L follows symlinks, as tofu does when it loads a linked file or
# module directory, and fails on a link loop or an unreadable directory.
json="$(find -L "$@" \( -name '*.tf.json' -o -name '*.tofu.json' \) -not -path '*/.terraform/*')" || {
  echo "::error::the secret check couldn't list every file under $*"
  exit 1
}
if [[ -n "${json}" ]]; then
  echo "::error::write this configuration as .tf, so the secret check can read it:"
  echo "${json}"
  exit 1
fi

files=()
list="$(mktemp "${TMPDIR:-/tmp}/secret-check.XXXXXX")" || exit 1
trap 'rm -f "${list}"' EXIT
find -L "$@" \( -name '*.tf' -o -name '*.tofu' \) -type f -not -path '*/.terraform/*' -print0 >"${list}" || {
  echo "::error::the secret check couldn't list every file under $*"
  exit 1
}
while IFS= read -r -d '' file; do files+=("${file}"); done <"${list}"
if [[ ${#files[@]} -eq 0 ]]; then
  exit 0
fi

secret_kinds='google_secret_manager_secret_version|google_secret_manager_regional_secret_version|google_secret_manager_secret_version_access|google_secret_manager_regional_secret_version_access|google_service_account_key|google_service_account_access_token|google_service_account_id_token|google_storage_hmac_key|google_apikeys_key|google_client_config|google_service_account_jwt|google_kms_secret|google_kms_secret_asymmetric|google_kms_secret_ciphertext|google_iam_oauth_client_credential|google_sql_ssl_cert|google_sql_user|random_password|random_string|random_bytes|tls_private_key'
# Attributes that hold a secret value in any block: a database root password
# and a certificate's private key. A certificate Google manages, or one given
# its key through a write-only argument (private_key_wo), stores no key.
secret_attributes='root_password|private_key|pem_private_key|private_key_pem'
# One grep over every file: it exits 1 when nothing matches and 2 when it
# can't read a file.
grep_status=0
found="$(grep -HnE "^[[:space:]]*((resource|data)[[:space:]]+\"?(${secret_kinds})\"?([[:space:]]|\$)|(${secret_attributes})[[:space:]]*=)" -- "${files[@]}")" || grep_status=$?
if [[ "${grep_status}" -gt 1 ]]; then
  echo "::error::the secret check couldn't read every file under $*"
  exit 1
fi
if [[ -n "${found}" ]]; then
  echo "::error::these lines would put a secret value in state; add the value outside tofu (infra/README.md):"
  # Each line prints as its file, line number and matched kind or attribute
  # name; the rest of a line can hold a value, so it is never printed.
  sed -nE \
    -e 's/^([^:]+:[0-9]+:)[[:space:]]*(resource|data)[[:space:]]+"?([A-Za-z0-9_]+).*/\1 \2 \3/p' \
    -e "s/^([^:]+:[0-9]+:)[[:space:]]*(${secret_attributes})[[:space:]]*=.*/\\1 \\2/p" \
    <<<"${found}"
  exit 1
fi
