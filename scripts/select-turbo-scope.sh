#!/usr/bin/env bash
# Select --affected for PRs when Turbo finds a task to run. Any detection
# failure, including malformed output, fails open to the full workspace so an
# optimization can never block or silently empty a required CI check. Files
# Turbo cannot attribute to a package are declared in turbo.json's global
# dependencies; deleted cross-app Dockerfiles and changed deploy workflows use
# the guards below.
set -uo pipefail

turbo_bin="${TURBO_SCOPE_TURBO_BIN:-./node_modules/.bin/turbo}"
github_env="${GITHUB_ENV:?GITHUB_ENV must be set}"

use_full_workspace() {
  echo "TURBO_RUN_ARGS=" >>"$github_env"
  echo "::notice::${1}; running the full workspace instead."
  exit 0
}

if [[ -z "${TURBO_SCM_BASE:-}" || -z "${TURBO_SCM_HEAD:-}" ]]; then
  echo "::warning::Pull-request base/head SHAs were unavailable."
  use_full_workspace "Unable to pin the affected comparison range"
fi

{
  echo "TURBO_SCM_BASE=${TURBO_SCM_BASE}"
  echo "TURBO_SCM_HEAD=${TURBO_SCM_HEAD}"
} >>"$github_env"

if [[ -z "${TURBO_SCOPE_TASK:-}" ]]; then
  echo "::warning::No Turbo task was supplied for affected-scope validation."
  use_full_workspace "No Turbo task was supplied"
fi

# Turbo's package-level selection can omit cross-app tests when a global
# Dockerfile input is deleted. Its cache hash changes, but selection must also
# include the Slackbot contract that checks every matrix Dockerfile exists.
if [[ "$TURBO_SCOPE_TASK" == "test" ]]; then
  if ! deleted_dockerfiles="$(git diff --no-renames --diff-filter=D --name-only \
    "$TURBO_SCM_BASE" "$TURBO_SCM_HEAD" -- ':(glob)apps/*/Dockerfile' ':(glob)apps/Dockerfile.*')"; then
    use_full_workspace "Unable to check deleted Dockerfile test inputs"
  fi
  if [[ -n "$deleted_dockerfiles" ]]; then
    use_full_workspace "An app Dockerfile read by cross-app tests was removed"
  fi
  # The same contract reads the deploy workflows. As global dependencies they
  # would mark every workspace (and every Docker image) affected, so only the
  # test selection widens when one changes.
  if ! changed_deploy_workflows="$(git diff --no-renames --name-only \
    "$TURBO_SCM_BASE" "$TURBO_SCM_HEAD" -- \
    .github/workflows/_deploy-cloudrun.yml ':(glob).github/workflows/deploy-*.yml')"; then
    use_full_workspace "Unable to check deploy workflow test inputs"
  fi
  if [[ -n "$changed_deploy_workflows" ]]; then
    use_full_workspace "A deploy workflow read by cross-app tests changed"
  fi
fi

if ! task_json="$("$turbo_bin" run "$TURBO_SCOPE_TASK" --affected --dry-run=json)"; then
  echo "::warning::Turbo affected-task detection failed."
  use_full_workspace "Unable to calculate affected ${TURBO_SCOPE_TASK} tasks"
fi

if ! runnable_task_count="$(
  printf '%s' "$task_json" |
    node -e 'const t = JSON.parse(
      require("fs").readFileSync(0, "utf8")).tasks;
      if (!Array.isArray(t) ||
          !t.every((task) => typeof task?.command === "string")) process.exit(1);
      process.stdout.write(String(
        t.filter((task) => task.command !== "<NONEXISTENT>").length));'
)"; then
  echo "::warning::Turbo returned invalid affected-task JSON."
  use_full_workspace "Unable to parse affected ${TURBO_SCOPE_TASK} tasks"
fi

if [[ "$runnable_task_count" -eq 0 ]]; then
  use_full_workspace "Turbo selected no runnable affected ${TURBO_SCOPE_TASK} tasks"
fi

echo "TURBO_RUN_ARGS=--affected" >>"$github_env"
echo "Selected ${runnable_task_count} runnable affected ${TURBO_SCOPE_TASK} task(s)."
