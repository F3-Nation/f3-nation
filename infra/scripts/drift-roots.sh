#!/usr/bin/env bash
# Fails when a root the daily drift run should plan is missing from it. A
# root is a directory under infra or apps/*/infra whose config has a state
# backend; modules have none. Each must be in the drift job's matrix, and
# each matrix key must be unique and in the job's outputs and the drift
# issue's ROOTS.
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

# The drift job's matrix entries, without comment lines: from its `include:`
# to the job's `outputs:`.
matrix="$(awk '
  /^  drift:/ { job = 1; next }
  job && /^  [A-Za-z0-9_-]+:/ { job = 0 }
  job && /^ *include:/ { inc = 1; next }
  inc && /^ *outputs:/ { inc = 0 }
  inc && !/^ *#/ { print }
' "${workflow}")"
keys="$(grep -oE 'key: *"?[A-Za-z0-9_]+' <<<"${matrix}" | sed -E 's/key: *"?//')"
matrix_dirs="$(grep -oE 'dir: *"?[^",} ]+' <<<"${matrix}" | sed -E 's/dir: *"?//')"
if [[ -z "${keys}" || "$(wc -l <<<"${keys}")" != "$(wc -l <<<"${matrix_dirs}")" ]]; then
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
# The drift-issue job's ROOTS, one per line.
issue_roots="$(awk '
  /^  drift-issue:/ { job = 1; next }
  job && /^  [A-Za-z0-9_-]+:/ { job = 0 }
  job && /^ *ROOTS:/ { sub(/^ *ROOTS: */, ""); gsub(/^\047|\047$/, ""); print }
' "${workflow}" | jq -r '.[]' 2>/dev/null)"

missing=0
while IFS= read -r root; do
  if ! grep -Fxq -- "${root}" <<<"${matrix_dirs}"; then
    echo "::error::${root} isn't in the drift job's matrix in ${workflow}"
    missing=1
  fi
done <<<"${roots}"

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
