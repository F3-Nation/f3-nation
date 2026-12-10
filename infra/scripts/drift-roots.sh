#!/usr/bin/env bash
# Fails when a root the daily drift run should plan is missing from it. A
# root is a directory under infra or apps/*/infra whose config has a state
# backend; modules have none. Each must be in the drift job's matrix, and
# each matrix key in the job's outputs and in the drift issue's ROOTS.
#
# Usage: drift-roots.sh
# Run from the repository root.
set -uo pipefail

workflow=".github/workflows/infra.yml"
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

missing=0
while IFS= read -r root; do
  if ! grep -Fxq -- "${root}" <<<"${matrix_dirs}"; then
    echo "::error::${root} isn't in the drift job's matrix in ${workflow}"
    missing=1
  fi
done <<<"${roots}"

roots_line="$(grep -E '^[[:space:]]*ROOTS:' "${workflow}")"
while IFS= read -r key; do
  if ! grep -Fq "${key}: \${{ steps.plan.outputs.${key} }}" "${workflow}"; then
    echo "::error::${key} isn't in the drift job's outputs in ${workflow}"
    missing=1
  fi
  if [[ "${roots_line}" != *"\"${key}\""* ]]; then
    echo "::error::${key} isn't in the drift issue's ROOTS in ${workflow}"
    missing=1
  fi
done <<<"${keys}"

exit "${missing}"
