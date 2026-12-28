#!/usr/bin/env bash
# Classifies one stack's drift plan, appends its section to the run summary,
# and prints the result:
#
#   clean      the plan found no changes, or only ones drift-unreadable.json
#              hides, and every check passed
#   error      the plan failed, or it had no changes and its checks couldn't
#              be read
#   otherwise  the parts that apply, joined with "+":
#     drift      live differs from the config
#     untracked  an untracked_* check failed: a stack found a live resource
#                its config does not declare
#     check      any other check failed, such as the IAM API being disabled
#
# A stack whose read-only token can't read some attributes lists them in
# <stack dir>/drift-unreadable.json, as resource address => attribute names.
# The provider sees a hidden attribute as empty, so an in-place update that
# only fills in empty listed attributes isn't drift. Any other change to that
# resource is.
#
# Exits 0 when the result is clean and 1 otherwise.
#
# The repository is public, and so are run summaries: the section lists only
# each change's action and address and each failed check's label, never plan
# text or the names a failed check reports, which would print IAM members,
# account emails and attribute values.
#
# The optional log is `tofu plan -json`'s output. For a failed plan the
# summary lists each error's summary and resource address from it, never its
# detail, which can carry Google's error text and member names. CI plans with
# credentials a local plan doesn't have, so its errors often can't be
# reproduced locally.
#
# Usage: drift-result.sh <stack dir> <plan exit code> <saved plan file,
#        relative to the stack dir> <summary file> [plan -json log]
set -uo pipefail

if [[ $# -ne 4 && $# -ne 5 ]]; then
  echo "usage: $0 <stack dir> <plan exit code> <plan file> <summary file> [plan log]" >&2
  exit 2
fi
dir="$1"
code="$2"
plan="$3"
summary="$4"
log="${5-}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

result=error
changes=""
labels=()
note=""

report() {
  {
    echo "### ${dir}: ${result}"
    case "${result}" in
      error)
        reported=""
        if [[ -n "${log}" && -s "${log}" ]]; then
          reported="$(jq -r 'select(."@level" == "error" and .diagnostic != null)
            | "- \(.diagnostic.summary)\(if .diagnostic.address then " (\(.diagnostic.address))" else "" end)"' \
            "${log}" 2>/dev/null)" || reported=""
        fi
        if [[ -n "${reported}" ]]; then
          echo "The plan failed:"
          echo "${reported}"
        else
          echo "The plan failed, or its checks couldn't be read from it. Run \`tofu plan\` in \`${dir}\` locally to see the error; one that only CI hits may need the \`tofu-plan\` account's access to reproduce."
        fi
        ;;
      clean) echo "No changes." ;;
    esac
    if [[ -n "${changes}" ]]; then
      echo '```'
      echo "${changes}"
      echo '```'
    fi
    if [[ ${#labels[@]} -gt 0 ]]; then
      joined="$(printf '%s, ' "${labels[@]}")"
      echo "Failed checks: ${joined%, }. Run \`tofu plan\` in \`${dir}\` locally to see the names."
    fi
    if [[ -n "${note}" ]]; then
      echo "${note}"
    fi
  } >>"${summary}"
  echo "${result}"
}
trap report EXIT

# Prints "update <address>", as plan-summary.sh does, for each in-place update
# that only fills in empty attributes drift-unreadable.json lists for that
# resource.
hidden_updates() {
  tofu -chdir="${dir}" show -json "${plan}" |
    jq -r --slurpfile unreadable "${dir}/drift-unreadable.json" '
      .resource_changes[]?
      | select(.change.actions == ["update"] and .change.importing == null)
      | .address as $address
      | .change as $change
      | (($change.before + $change.after + ($change.after_unknown // {})) | keys
          | map(select(. as $k | $change.before[$k] != $change.after[$k]
              or ([$change.after_unknown[$k] | .. | booleans] | any)))) as $changed
      | select(($changed | length) > 0 and ($changed - ($unreadable[0][$address] // [])) == []
          and all($changed[]; $change.before[.] | . == null or . == false or . == "" or . == []))
      | "update \($address)"'
}

# Plan exit codes: 0 no changes, 2 changes, anything else a failed plan.
case "${code}" in
  0 | 2) ;;
  *) exit 1 ;;
esac

parts=()
if [[ "${code}" == 2 ]]; then
  parts+=(drift)
  if changes="$(bash "${here}/plan-summary.sh" "${dir}" "${plan}")"; then
    if [[ -f "${dir}/drift-unreadable.json" ]]; then
      if hidden="$(hidden_updates)"; then
        if [[ -n "${hidden}" ]]; then
          # grep exits 1 when it leaves nothing. On an error, list every change.
          kept="$(grep -vxF -- "${hidden}" <<<"${changes}")" || [[ $? -eq 1 ]] || kept="${changes}"
          changes="${kept}"
          note="Not compared, because the drift run's token can't read them: the attributes in \`${dir}/drift-unreadable.json\`."
          if [[ -z "${changes}" ]]; then parts=(); fi
        fi
      else
        note="\`${dir}/drift-unreadable.json\` couldn't be applied, so changes it covers are listed too."
      fi
    fi
  else
    changes="(the change list failed to build; run tofu plan in ${dir} locally)"
  fi
fi

# Failed checks only warn, so they are read from the saved plan. Every stack
# declares checks, so a plan with none was not checked, and a check that
# didn't pass (failed, errored or unknown) counts as failed.
if failed="$(tofu -chdir="${dir}" show -json "${plan}" |
  jq -r 'if ((.checks // []) | length) == 0 then error("the plan has no checks")
    else [.checks[] | select(.status != "pass") | .address.name] | unique | .[] end')"; then
  untracked=0
  other=0
  while IFS= read -r name; do
    [[ -z "${name}" ]] && continue
    case "${name}" in
      untracked_apis) labels+=("untracked APIs") ;;
      untracked_*)
        kind="${name#untracked_}"
        labels+=("untracked ${kind//_/ }")
        ;;
      iam_api_enabled) labels+=("IAM API disabled, so service accounts weren't checked") ;;
      *) labels+=("${name}") ;;
    esac
    case "${name}" in
      untracked_*) untracked=1 ;;
      *) other=1 ;;
    esac
  done <<<"${failed}"
  if [[ "${untracked}" == 1 ]]; then parts+=(untracked); fi
  if [[ "${other}" == 1 ]]; then parts+=(check); fi
elif [[ ${#parts[@]} -gt 0 ]]; then
  # The plan already found changes; keep reporting them as drift.
  note="${note:+${note} }The checks couldn't be read from the plan. Run \`tofu plan\` in \`${dir}\` locally to see them."
else
  exit 1
fi

if [[ ${#parts[@]} -eq 0 ]]; then
  result=clean
  exit 0
fi
result="$(IFS=+; echo "${parts[*]}")"
exit 1
