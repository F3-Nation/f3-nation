#!/usr/bin/env bash
# Tests for check.sh: which directories it validates and tests, and that it
# fails when there are none, when a tofu call fails, or when the secret check
# finds a block, JSON configuration or a file it can't read.
# `tofu` is replaced by a stub that logs "<directory> <command>", with
# everything up to the last /infra/ in the directory removed, and fails for
# the command in $TOFU_FAIL.
# Run directly: bash infra/scripts/check.test.sh
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/check-test.XXXXXX")" || exit 1
mkdir -p "$tmp_dir/bin"

cat >"$tmp_dir/bin/tofu" <<'STUB'
#!/usr/bin/env bash
dir="${1#-chdir=}"
echo "${dir##*/infra/} $2" >>"$(dirname "$0")/calls.log"
[[ "$2" == "${TOFU_FAIL:-none}" ]] && exit 1
exit 0
STUB
chmod +x "$tmp_dir/bin/tofu"

# Runs check.sh from $tmp_dir with the given arguments; sets $status, $out
# (stdout and stderr) and $calls (the logged tofu calls).
run() {
  : >"$tmp_dir/bin/calls.log"
  status=0
  out="$(cd "$tmp_dir" && PATH="$tmp_dir/bin:$PATH" bash "$script_dir/check.sh" "$@" 2>&1)" || status=$?
  calls="$(tr '\n' ';' <"$tmp_dir/bin/calls.log")"
}

assert_eq() {
  if [[ "$2" != "$3" ]]; then
    echo "FAIL: $1"
    echo "  expected: $2"
    echo "  actual:   $3"
    failures=$((failures + 1))
  else
    echo "PASS: $1"
  fi
}

assert_contains() {
  if [[ "$3" != *"$2"* ]]; then
    echo "FAIL: $1 (missing: $2)"
    failures=$((failures + 1))
  else
    echo "PASS: $1"
  fi
}

infra="$tmp_dir/infra"
mkdir -p "$infra/root" "$infra/modules/m/tests" "$infra/root/.terraform/modules/x" "$infra/docs"
touch "$infra/root/main.tf" "$infra/root/versions.tf" "$infra/modules/m/main.tf" \
  "$infra/root/.terraform/modules/x/main.tf" "$infra/docs/README.md"

run "$infra"
assert_eq "validates every directory with a .tf file once, and tests only those with tests/" \
  "0 modules/m init;modules/m validate;modules/m test;root init;root validate;" "$status $calls"

TOFU_FAIL=validate run "$infra"
assert_eq "stops at the first failed tofu call" "1 modules/m init;modules/m validate;" "$status $calls"

mkdir -p "$tmp_dir/apps/a/infra/staging" "$tmp_dir/apps/b/src"
touch "$tmp_dir/apps/a/infra/staging/main.tf"
run
assert_eq "with no directory, checks infra and every app's stacks" \
  "0 staging init;staging validate;infra/modules/m init;infra/modules/m validate;infra/modules/m test;infra/root init;infra/root validate;" "$status $calls"

mkdir -p "$tmp_dir/secret"
printf 'data "google_secret_manager_secret_version" "v" {\n  secret = "s"\n}\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "fails before any tofu call when a block would put a secret in state" "1 " "$status $calls"
printf '  resource "google_service_account_key" "k" {}\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "an indented service account key fails too" "1 " "$status $calls"
printf 'data "google_secret_manager_secret_version_access" "v" {}\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "a data source that reads a secret value fails too" "1 " "$status $calls"
printf 'resource google_service_account_key k {}\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "a block whose type isn't quoted fails too" "1 " "$status $calls"
printf 'resource "random_string" "s" {}\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "a generated string fails too" "1 " "$status $calls"
printf 'resource "google_secret_manager_secret_version" "v" { secret_data = "inline-literal" }\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "a one-line block with a value fails too" "1 " "$status $calls"
assert_contains "a one-line block is reported by its kind" "main.tf:1: resource google_secret_manager_secret_version" "$out"
if [[ "$out" == *"inline-literal"* ]]; then
  echo "FAIL: a one-line block's value is printed"
  failures=$((failures + 1))
else
  echo "PASS: a one-line block's value is never printed"
fi
printf 'data "google_kms_secret_asymmetric" "d" {}\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "an asymmetric KMS decryption fails too" "1 " "$status $calls"
assert_contains "a data source is reported by its kind" "main.tf:1: data google_kms_secret_asymmetric" "$out"
printf 'resource "google_iam_oauth_client_credential" "c" {}\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "an OAuth client credential fails too" "1 " "$status $calls"
for key in private_key pem_private_key private_key_pem; do
  printf 'resource "google_compute_ssl_certificate" "c" {\n  %s = "key-literal"\n}\n' "$key" >"$tmp_dir/secret/main.tf"
  run "$tmp_dir/secret"
  assert_eq "a certificate's $key fails too" "1 " "$status $calls"
  assert_contains "a certificate's $key is reported by its name" "main.tf:2: $key" "$out"
  if [[ "$out" == *"key-literal"* ]]; then
    echo "FAIL: a certificate's $key value is printed"
    failures=$((failures + 1))
  fi
done
printf 'resource "google_compute_ssl_certificate" "c" {\n  private_key_wo = var.key\n}\nresource "google_certificate_manager_certificate" "m" {\n  managed {\n    domains = ["a.example"]\n  }\n}\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "a write-only key and a Google-managed certificate pass" "0 $tmp_dir/secret init;$tmp_dir/secret validate;" "$status $calls"
printf 'resource "google_sql_database_instance" "db" {\n  root_password = "hunter2-literal"\n}\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "a database instance's root password fails too" "1 " "$status $calls"
assert_contains "a root password is reported by its line" "main.tf:2: root_password" "$out"
if [[ "$out" == *"hunter2-literal"* ]]; then
  echo "FAIL: a root password's value is printed"
  failures=$((failures + 1))
else
  echo "PASS: a root password's value is never printed"
fi
printf 'resource "random_string_like" "s" {}\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "a type that only starts with a secret kind passes" "0 $tmp_dir/secret init;$tmp_dir/secret validate;" "$status $calls"
printf 'resource "google_secret_manager_secret" "s" {}\n# google_service_account_key is never declared\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "a secret without its value, and a comment naming a key, pass" "0 $tmp_dir/secret init;$tmp_dir/secret validate;" "$status $calls"
printf 'ephemeral "random_password" "p" {\n  length = 8\n}\n' >"$tmp_dir/secret/main.tf"
run "$tmp_dir/secret"
assert_eq "an ephemeral password, kept out of state, passes" "0 $tmp_dir/secret init;$tmp_dir/secret validate;" "$status $calls"

printf 'resource "random_password" "p" {}\n' >"$tmp_dir/secret/extra.tofu"
run "$tmp_dir/secret"
assert_eq "a block in a .tofu file fails too" "1 " "$status $calls"
rm "$tmp_dir/secret/extra.tofu"

mkdir -p "$tmp_dir/outside"
printf 'resource "google_service_account_key" "k" {}\n' >"$tmp_dir/outside/key.hcl"
ln -s "$tmp_dir/outside/key.hcl" "$tmp_dir/secret/link.tf"
run "$tmp_dir/secret"
assert_eq "a symlinked file is checked too" "1 " "$status $calls"
rm "$tmp_dir/secret/link.tf"

mkdir -p "$tmp_dir/outside/mod"
echo '{}' >"$tmp_dir/outside/mod/main.tf.json"
ln -s "$tmp_dir/outside/mod" "$tmp_dir/secret/mod"
run "$tmp_dir/secret"
assert_eq "JSON in a linked module directory fails too" "1 " "$status $calls"
rm "$tmp_dir/secret/mod"

echo '{}' >"$tmp_dir/secret/extra.tf.json"
run "$tmp_dir/secret"
assert_eq "JSON configuration fails before any tofu call" "1 " "$status $calls"
rm "$tmp_dir/secret/extra.tf.json"

mkdir -p "$tmp_dir/secret/locked"
touch "$tmp_dir/secret/locked/main.tf"
chmod 000 "$tmp_dir/secret/locked/main.tf"
if [[ -r "$tmp_dir/secret/locked/main.tf" ]]; then
  echo "SKIP: an unreadable file fails the check (running as root, which reads any file)"
else
  run "$tmp_dir/secret"
  assert_eq "an unreadable file fails the check before any tofu call" "1 " "$status $calls"
fi
chmod 644 "$tmp_dir/secret/locked/main.tf"
rm -r "$tmp_dir/secret/locked"

mkdir -p "$tmp_dir/empty"
run "$tmp_dir/empty"
assert_eq "fails when there is nothing to check" "1 " "$status $calls"

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} test(s) failed"
  exit 1
fi
