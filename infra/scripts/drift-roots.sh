#!/usr/bin/env bash
# Fails when a root the daily drift run should plan is missing from it. A
# root is a directory under infra or apps/*/infra whose config has a state
# backend; modules have none. Each must be in the drift job's matrix, each
# matrix entry must have its own key and dir, each key must be unique and in
# the job's outputs and the drift issue's ROOTS, and nothing may be listed
# that isn't a root or a matrix key.
#
# Usage: drift-roots.sh
# Run from the repository root.
set -uo pipefail

workflow=".github/workflows/infra.yml"
if ! command -v jq >/dev/null 2>&1; then
  echo "::error::jq is required"
  exit 1
fi
if [[ ! -r "${workflow}" ]]; then
  echo "::error::can't read ${workflow}"
  exit 1
fi

dirs=(infra)
for app_infra in apps/*/infra; do
  if [[ -d "${app_infra}" ]]; then dirs+=("${app_infra}"); fi
done

# grep exits 1 when nothing matches and 2 on an error, such as a file it
# can't read; an error would leave that file's root out of the list.
status=0
files="$(grep -rlE --include='*.tf' --include='*.tofu' '^[[:space:]]*backend[[:space:]]+"' "${dirs[@]}")" || status=$?
if [[ "${status}" -gt 1 ]]; then
  echo "::error::couldn't read every file under ${dirs[*]}"
  exit 1
fi
roots="$(grep -v '/\.terraform/' <<<"${files}" | while IFS= read -r file; do
  if [[ -n "${file}" ]]; then dirname "${file}"; fi
done | sort -u)"
if [[ -z "${roots}" ]]; then
  echo "::error::no root with a state backend found under ${dirs[*]}"
  exit 1
fi

# The drift job's matrix entries, one per line as "<key> <dir>", read from
# its `include:` to the job's `outputs:` without comment lines. An entry
# runs from one `- ` to the next, so a field is read only from its own
# entry, and only under its exact name: `stack_dir` isn't `dir`.
entries="$(awk '
  function field(name,    rest) {
    if (!match(entry, "[{, ]" name ": *\"?[^\",} ]+")) return ""
    rest = substr(entry, RSTART + 1, RLENGTH - 1)
    sub("^" name ": *\"?", "", rest)
    return rest
  }
  function flush() {
    if (seen) print field("key") " " field("dir")
    entry = " "; seen = 0
  }
  /^  drift:/ { job = 1; next }
  job && /^  [A-Za-z0-9_-]+:/ { job = 0 }
  job && /^ *include:/ { inc = 1; entry = " "; next }
  inc && /^ *outputs:/ { flush(); inc = 0 }
  inc && /^ *#/ { next }
  inc && /^ *- / { flush(); seen = 1; sub(/^ *- */, " ") }
  inc { entry = entry " " $0 }
' "${workflow}")"
keys="$(cut -d' ' -f1 <<<"${entries}")"
matrix_dirs="$(cut -d' ' -f2 <<<"${entries}")"
if [[ -z "${entries}" ]] || grep -qE '^ | $' <<<"${entries}"; then
  echo "::error::can't read the drift job's matrix in ${workflow}: every entry needs a key and a dir"
  exit 1
fi
duplicates="$(sort <<<"${keys}" | uniq -d)"
if [[ -n "${duplicates}" ]]; then
  echo "::error::$(tr '\n' ' ' <<<"${duplicates}")is used by more than one entry in the drift job's matrix in ${workflow}"
  exit 1
fi

# The drift job's outputs, without comment lines.
outputs="$(awk '
  /^  drift:/ { job = 1; next }
  job && /^  [A-Za-z0-9_-]+:/ { job = 0 }
  job && /^    outputs:/ { out = 1; next }
  out && /^    [A-Za-z0-9_-]+:/ { out = 0 }
  out && job && !/^ *#/ {
    # Drops the indent and a trailing comment, and unquotes a quoted key.
    sub(/^ */, ""); sub(/[ \t]+#.*$/, "")
    if (match($0, /^"[A-Za-z0-9_]+":/)) $0 = substr($0, 2, RLENGTH - 3) substr($0, RLENGTH)
    print
  }
' "${workflow}")"
# ROOTS from the drift-issue job's step that runs drift-issue.sh, one per
# line. A step runs from one `- ` at its indent to the next.
issue_roots="$(awk '
  function flush() {
    if (step ~ /drift-issue\.sh/) print roots
    step = ""; roots = ""
  }
  /^  drift-issue:/ { job = 1; next }
  job && /^  [A-Za-z0-9_-]+:/ { flush(); job = 0 }
  !job { next }
  /^ *#/ { next }
  /^      - / { flush() }
  { step = step "\n" $0 }
  /^ *ROOTS:/ { roots = $0; sub(/^ *ROOTS: */, "", roots); gsub(/^\047|\047$/, "", roots) }
  END { if (job) flush() }
' "${workflow}" | jq -r '.[]' 2>/dev/null)"

missing=0
while IFS= read -r root; do
  if ! grep -Fxq -- "${root}" <<<"${matrix_dirs}"; then
    echo "::error::${root} isn't in the drift job's matrix in ${workflow}"
    missing=1
  fi
done <<<"${roots}"
while IFS= read -r dir; do
  if ! grep -Fxq -- "${dir}" <<<"${roots}"; then
    echo "::error::${dir} is in the drift job's matrix but isn't a root"
    missing=1
  fi
done <<<"${matrix_dirs}"
while IFS= read -r key; do
  if [[ -n "${key}" ]] && ! grep -Fxq -- "${key}" <<<"${keys}"; then
    echo "::error::${key} is in the drift issue's ROOTS but not in the drift job's matrix"
    missing=1
  fi
done <<<"${issue_roots}"

while IFS= read -r key; do
  if ! grep -Fxq "${key}: \${{ steps.plan.outputs.${key} }}" <<<"${outputs}"; then
    echo "::error::${key} isn't in the drift job's outputs in ${workflow}"
    missing=1
  fi
  if ! grep -Fxq -- "${key}" <<<"${issue_roots}"; then
    echo "::error::${key} isn't in the drift issue's ROOTS in ${workflow}"
    missing=1
  fi
done <<<"${keys}"

exit "${missing}"
