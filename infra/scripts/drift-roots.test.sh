#!/usr/bin/env bash
# Tests for drift-roots.sh: it passes when every root with a state backend
# is planned by the drift run and reported in its issue, and names the root
# or key that is missing otherwise. Modules, which have no backend, are
# never required.
# Run directly: bash infra/scripts/drift-roots.test.sh
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo "FAIL: jq is required" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/drift-roots-test.XXXXXX")" || exit 1

mkdir -p "$tmp_dir/infra/bootstrap" "$tmp_dir/infra/modules/m" "$tmp_dir/apps/a/infra/production" \
  "$tmp_dir/apps/a/infra/production/.terraform/modules/x" "$tmp_dir/.github/workflows"
printf 'terraform {\n  backend "gcs" {}\n}\n' >"$tmp_dir/infra/bootstrap/versions.tf"
printf 'terraform {\n  backend "gcs" {}\n}\n' >"$tmp_dir/apps/a/infra/production/versions.tf"
printf 'terraform {\n  backend "gcs" {}\n}\n' >"$tmp_dir/apps/a/infra/production/.terraform/modules/x/main.tf"
printf 'variable "x" {}\n' >"$tmp_dir/infra/modules/m/main.tf"

# Writes the workflow with the given matrix entries, output keys and ROOTS.
workflow() {
  cat >"$tmp_dir/.github/workflows/infra.yml" <<YAML
jobs:
  drift:
    strategy:
      matrix:
        include:
$1
    outputs:
$2
  drift-issue:
    steps:
      - uses: actions/checkout
      - name: Report
        env:
          ROOTS: '$3'
        run: bash infra/scripts/drift-issue.sh
YAML
}

matrix='          - { key: bootstrap, dir: infra/bootstrap, released: false }
          - {
              key: a_production,
              dir: apps/a/infra/production,
              released: true,
            }'
outputs='      bootstrap: ${{ steps.plan.outputs.bootstrap }}
      a_production: ${{ steps.plan.outputs.a_production }}'
roots='["bootstrap", "a_production"]'

# Runs drift-roots.sh from $tmp_dir; sets $status and $out.
run() {
  status=0
  out="$(cd "$tmp_dir" && bash "$script_dir/drift-roots.sh" 2>&1)" || status=$?
}

check() {
  local name="$1" want_status="$2" want_text="$3"
  if [[ "$status" != "$want_status" || "$out" != *"$want_text"* ]]; then
    echo "FAIL: $name"
    echo "  expected status $want_status and: $want_text"
    echo "  actual status $status: $out"
    failures=$((failures + 1))
  else
    echo "PASS: $name"
  fi
}

workflow "$matrix" "$outputs" "$roots"
run
check "passes when every root is planned and reported" 0 ""

workflow "          - { key: bootstrap, dir: infra/bootstrap, released: false }" "$outputs" "$roots"
run
check "names a root the drift run doesn't plan" 1 "apps/a/infra/production"

workflow "$matrix" "      bootstrap: \${{ steps.plan.outputs.bootstrap }}" "$roots"
run
check "names a key missing from the job's outputs" 1 "a_production"

workflow "$matrix" "$outputs" '["bootstrap"]'
run
check "names a key missing from the drift issue's ROOTS" 1 "a_production"

workflow "$matrix
          - { key: \"extra\", dir: infra/bootstrap, released: false }" "$outputs" "$roots"
run
check "reads a quoted key" 1 "extra isn't in the drift job's outputs"

workflow "          - { key: bootstrap, dir: infra/bootstrap, released: false }
          # - { key: a_production, dir: apps/a/infra/production, released: true }" \
  "$outputs" "$roots"
run
check "doesn't count a commented-out entry" 1 "apps/a/infra/production isn't"

workflow "$matrix
          - { key: broken, released: false }" "$outputs" "$roots"
run
check "fails on an entry with no dir" 1 "every entry needs a key and a dir"

workflow "$matrix" "$outputs
  other:
    steps:
      - with:
          key: cache_key" "$roots"
run
check "ignores a key outside the drift matrix" 0 ""

workflow "$matrix" "$outputs
  other:
    strategy:
      matrix:
        include:
          - { key: other_key, dir: infra/bootstrap }" "$roots"
run
check "ignores another job's matrix" 0 ""

workflow "$matrix" "      bootstrap: \${{ steps.plan.outputs.bootstrap }}
      # a_production: \${{ steps.plan.outputs.a_production }}" "$roots"
run
check "doesn't count a commented-out output" 1 "a_production isn't in the drift job's outputs"

workflow "$matrix" "      not_bootstrap: \${{ steps.plan.outputs.bootstrap }}
      a_production: \${{ steps.plan.outputs.a_production }}" "$roots"
run
check "matches the whole output key" 1 "bootstrap isn't in the drift job's outputs"

workflow "$matrix" "      \"bootstrap\": \${{ steps.plan.outputs.bootstrap }} # the bootstrap root
      a_production: \${{ steps.plan.outputs.a_production }}" "$roots"
run
check "reads a quoted output key with a trailing comment" 0 ""

workflow "$matrix" "$outputs" '["bootstrap"]'
printf '  other:\n    steps:\n      - env:\n          ROOTS: %s\n' "'[\"bootstrap\", \"a_production\"]'" \
  >>"$tmp_dir/.github/workflows/infra.yml"
run
check "doesn't count ROOTS from another job" 1 "a_production isn't in the drift issue's ROOTS"

workflow "$matrix" "$outputs" '["bootstrap", "a_production_x"]'
run
check "matches ROOTS entries exactly" 1 "a_production isn't in the drift issue's ROOTS"

workflow "$matrix
          - { key: bootstrap, dir: infra/other, released: false }" "$outputs" "$roots"
run
check "fails when two entries share a key" 1 "bootstrap is used by more than one"

workflow "          - { key: bootstrap }
          - { dir: infra/bootstrap, released: false }
          - { key: a_production, dir: apps/a/infra/production, released: true }" "$outputs" "$roots"
run
check "fails when key and dir are on separate entries" 1 "every entry needs a key and a dir"

workflow "          - { key: bootstrap, stack_dir: infra/bootstrap, released: false }
          - { key: a_production, dir: apps/a/infra/production, released: true }" "$outputs" "$roots"
run
check "doesn't read another field ending in dir" 1 "every entry needs a key and a dir"

cat >"$tmp_dir/.github/workflows/infra.yml" <<YAML
jobs:
  drift:
    strategy:
      matrix:
        include:
$matrix
    outputs:
$outputs
  drift-issue:
    steps:
      - name: Setup
        env:
          ROOTS: '$roots'
      - name: Report
        run: bash infra/scripts/drift-issue.sh
YAML
run
check "reads ROOTS only from the step that runs drift-issue.sh" 1 "bootstrap isn't in the drift issue's ROOTS"

workflow "$matrix
          - { key: gone, dir: infra/gone, released: false }" "$outputs
      gone: \${{ steps.plan.outputs.gone }}" '["bootstrap", "a_production", "gone"]'
run
check "fails on a matrix dir that isn't a root" 1 "infra/gone is in the drift job's matrix but isn't a root"

workflow "$matrix" "$outputs" '["bootstrap", "a_production", "retired"]'
run
check "fails on a ROOTS key that isn't in the matrix" 1 "retired is in the drift issue's ROOTS but not in the drift job's matrix"

mkdir -p "$tmp_dir/apps/a/infra/prod"
printf 'terraform {\n  backend "gcs" {}\n}\n' >"$tmp_dir/apps/a/infra/prod/versions.tf"
workflow "$matrix" "$outputs" "$roots"
run
check "doesn't count a longer dir with the same prefix as the root" 1 "apps/a/infra/prod isn't"
rm -rf "$tmp_dir/apps/a/infra/prod"

workflow "$matrix" "$outputs" "$roots"
mv "$tmp_dir/infra/bootstrap/versions.tf" "$tmp_dir/infra/bootstrap/v.bak"
mv "$tmp_dir/apps/a/infra/production/versions.tf" "$tmp_dir/apps/a/infra/production/v.bak"
run
check "fails when it finds no root" 1 "no root"
mv "$tmp_dir/infra/bootstrap/v.bak" "$tmp_dir/infra/bootstrap/versions.tf"
mv "$tmp_dir/apps/a/infra/production/v.bak" "$tmp_dir/apps/a/infra/production/versions.tf"

workflow "$matrix" "$outputs" "$roots"
# A grep that finds the files but then fails, as it does on a file it can't
# read. chmod can't make a file unreadable to root, so the error is faked.
mkdir -p "$tmp_dir/bin"
real_grep="$(command -v grep)"
cat >"$tmp_dir/bin/grep" <<STUB
#!/usr/bin/env bash
"$real_grep" "\$@"
status=\$?
if [[ "\$1" == -rlE ]]; then exit 2; fi
exit "\$status"
STUB
chmod +x "$tmp_dir/bin/grep"
status=0
out="$(cd "$tmp_dir" && PATH="$tmp_dir/bin:$PATH" bash "$script_dir/drift-roots.sh" 2>&1)" || status=$?
check "fails when grep can't read every file" 1 "couldn't read every file"

rm -f "$tmp_dir/.github/workflows/infra.yml"
run
check "fails when the workflow can't be read" 1 "infra.yml"

if [[ "$failures" -gt 0 ]]; then
  echo "$failures test(s) failed"
  exit 1
fi
