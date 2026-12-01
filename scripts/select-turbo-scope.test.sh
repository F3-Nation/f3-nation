#!/usr/bin/env bash
# Regression tests for scripts/select-turbo-scope.sh: the full-workspace
# fallback for every detection failure (missing SHAs, missing task, a failing
# Turbo dry run, malformed JSON, an empty or non-runnable task plan), and exact
# SHA/task passthrough on success. It also exercises the repository's real
# Turbo graph for Python-only lint/build changes and the Slackbot tests'
# external workflow and Dockerfile inputs.
# Run directly: bash scripts/select-turbo-scope.test.sh
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="${script_dir}/.."
scope_script="${script_dir}/select-turbo-scope.sh"
failures=0

assert_eq() {
  local description="$1" expected="$2" actual="$3"
  if [[ "$expected" != "$actual" ]]; then
    echo "FAIL: ${description}"
    echo "  expected: ${expected}"
    echo "  actual:   ${actual}"
    failures=$((failures + 1))
  else
    echo "PASS: ${description}"
  fi
}

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/select-turbo-scope-test.XXXXXX")" || exit 1

# A fake turbo binary that records its own argv (so tests can assert on
# forwarded task names) and produces BEHAVIOR-controlled dry-run output,
# so tests never invoke the real monorepo build graph.
stub_turbo() {
  local behavior="$1"
  local stub="$tmp_dir/turbo-$behavior"
  {
    echo '#!/usr/bin/env bash'
    echo "echo \"\$@\" >'$tmp_dir/turbo.args'"
    case "$behavior" in
    fail) echo 'exit 1' ;;
    malformed) echo 'echo "not json"' ;;
    empty) echo 'echo "{\"tasks\":[]}"' ;;
    nonexistent) echo 'echo "{\"tasks\":[{\"taskId\":\"f3-data-models#build\",\"command\":\"<NONEXISTENT>\"},{\"taskId\":\"f3-slackbot#build\",\"command\":\"<NONEXISTENT>\"}]}"' ;;
    affected) echo 'echo "{\"tasks\":[{\"taskId\":\"f3-data-models#lint\",\"command\":\"<NONEXISTENT>\"},{\"taskId\":\"f3-slackbot#lint\",\"command\":\"ruff check .\"}]}"' ;;
    esac
  } >"$stub"
  chmod +x "$stub"
  echo "$stub"
}

# run_scope BASE HEAD TASK TURBO_BIN
run_scope() {
  local github_env="$tmp_dir/github_env"
  rm -f "$tmp_dir/turbo.args"
  : >"$github_env"
  GITHUB_ENV="$github_env" \
    TURBO_SCM_BASE="$1" \
    TURBO_SCM_HEAD="$2" \
    TURBO_SCOPE_TASK="$3" \
    TURBO_SCOPE_TURBO_BIN="$4" \
    bash "$scope_script" >"$tmp_dir/stdout" 2>"$tmp_dir/stderr"
}

affected_turbo="$(stub_turbo affected)"

run_scope "" "head-sha" "lint" "$affected_turbo"
status=$?
assert_eq "missing base SHA exits 0" "0" "$status"
assert_eq "missing base SHA falls back to full workspace" "TURBO_RUN_ARGS=" "$(cat "$tmp_dir/github_env")"
assert_eq "missing base SHA never invokes turbo" "0" "$([[ -e "$tmp_dir/turbo.args" ]] && echo 1 || echo 0)"

run_scope "base-sha" "" "lint" "$affected_turbo"
assert_eq "missing head SHA falls back to full workspace" "TURBO_RUN_ARGS=" "$(cat "$tmp_dir/github_env")"
assert_eq "missing head SHA never invokes turbo" "0" "$([[ -e "$tmp_dir/turbo.args" ]] && echo 1 || echo 0)"

run_scope "base-sha" "head-sha" "" "$affected_turbo"
assert_eq "missing task name falls back after pinning SHAs" \
  "$(printf 'TURBO_SCM_BASE=base-sha\nTURBO_SCM_HEAD=head-sha\nTURBO_RUN_ARGS=')" \
  "$(cat "$tmp_dir/github_env")"
assert_eq "missing task name never invokes turbo" "0" "$([[ -e "$tmp_dir/turbo.args" ]] && echo 1 || echo 0)"

run_scope "base-sha" "head-sha" "lint" "$(stub_turbo fail)"
assert_eq "failing Turbo dry run falls back to full workspace" \
  "$(printf 'TURBO_SCM_BASE=base-sha\nTURBO_SCM_HEAD=head-sha\nTURBO_RUN_ARGS=')" \
  "$(cat "$tmp_dir/github_env")"

run_scope "base-sha" "head-sha" "lint" "$(stub_turbo malformed)"
assert_eq "malformed task-plan JSON falls back to full workspace" \
  "$(printf 'TURBO_SCM_BASE=base-sha\nTURBO_SCM_HEAD=head-sha\nTURBO_RUN_ARGS=')" \
  "$(cat "$tmp_dir/github_env")"

run_scope "base-sha" "head-sha" "lint" "$(stub_turbo empty)"
assert_eq "empty task plan falls back to full workspace" \
  "$(printf 'TURBO_SCM_BASE=base-sha\nTURBO_SCM_HEAD=head-sha\nTURBO_RUN_ARGS=')" \
  "$(cat "$tmp_dir/github_env")"

run_scope "base-sha" "head-sha" "build" "$(stub_turbo nonexistent)"
assert_eq "non-runnable task plan falls back to full workspace" \
  "$(printf 'TURBO_SCM_BASE=base-sha\nTURBO_SCM_HEAD=head-sha\nTURBO_RUN_ARGS=')" \
  "$(cat "$tmp_dir/github_env")"

run_scope "base-sha" "head-sha" "lint" "$affected_turbo"
status=$?
assert_eq "nonempty task plan exits 0" "0" "$status"
assert_eq "nonempty task plan preserves exact base/head SHAs and enables --affected" \
  "$(printf 'TURBO_SCM_BASE=base-sha\nTURBO_SCM_HEAD=head-sha\nTURBO_RUN_ARGS=--affected')" \
  "$(cat "$tmp_dir/github_env")"
assert_eq "task name is forwarded to the Turbo dry run" \
  "run lint --affected --dry-run=json" "$(cat "$tmp_dir/turbo.args")"
assert_eq "only runnable tasks are counted" \
  "Selected 1 runnable affected lint task(s)." "$(cat "$tmp_dir/stdout")"

# Exercise the installed Turbo binary against the repository's actual package
# graph. A Python-only change must select the Slackbot's runnable lint task, but
# its build plan contains only Turbo's <NONEXISTENT> placeholders and must fall
# back to the full workspace. The shared clone is ephemeral and keeps this
# repository-sized fixture cheap; the tmp_dir trap removes it before cleanup.
real_turbo="${SELECT_TURBO_SCOPE_REAL_TURBO_BIN:-${repo_root}/node_modules/.bin/turbo}"
if [[ -x "$real_turbo" ]]; then
  integration_repo="${tmp_dir}/integration-repo"
  git clone --quiet --shared "$repo_root" "$integration_repo"
  # A shared clone checks out HEAD, so copy the configuration being tested even
  # when it has not been committed yet. Keep it out of the change comparisons.
  cp "${repo_root}/turbo.json" "${integration_repo}/turbo.json" || exit 1
  git -C "$integration_repo" add turbo.json || exit 1
  git -C "$integration_repo" \
    -c user.email=test@example.com \
    -c user.name="Turbo scope test" \
    -c commit.gpgsign=false \
    -c core.hooksPath=/dev/null \
    commit --quiet --allow-empty -m "test: current Turbo configuration fixture" || exit 1
  printf '\n# affected-selection integration fixture\n' \
    >>"${integration_repo}/packages/db-python/f3_data_models/utils.py"
  git -C "$integration_repo" add packages/db-python/f3_data_models/utils.py
  git -C "$integration_repo" \
    -c user.email=test@example.com \
    -c user.name="Turbo scope test" \
    -c commit.gpgsign=false \
    -c core.hooksPath=/dev/null \
    commit --quiet -m "test: Python-only affected fixture"
  integration_base="$(git -C "$integration_repo" rev-parse HEAD^)"
  integration_head="$(git -C "$integration_repo" rev-parse HEAD)"

  (
    cd "$integration_repo" || exit 1
    GITHUB_ENV="${tmp_dir}/real-github-env" \
      TURBO_SCM_BASE="$integration_base" \
      TURBO_SCM_HEAD="$integration_head" \
      TURBO_SCOPE_TASK=lint \
      TURBO_SCOPE_TURBO_BIN="$real_turbo" \
      bash "$scope_script" >"${tmp_dir}/real-lint-output" 2>&1
  )
  assert_eq "real Turbo selects runnable Slackbot lint for a Python-only change" \
    "TURBO_RUN_ARGS=--affected" \
    "$(grep '^TURBO_RUN_ARGS=' "${tmp_dir}/real-github-env")"

  : >"${tmp_dir}/real-github-env"
  (
    cd "$integration_repo" || exit 1
    GITHUB_ENV="${tmp_dir}/real-github-env" \
      TURBO_SCM_BASE="$integration_base" \
      TURBO_SCM_HEAD="$integration_head" \
      TURBO_SCOPE_TASK=build \
      TURBO_SCOPE_TURBO_BIN="$real_turbo" \
      bash "$scope_script" >"${tmp_dir}/real-build-output" 2>&1
  )
  assert_eq "real Turbo falls back when Python-only build tasks are non-runnable" \
    "TURBO_RUN_ARGS=" \
    "$(grep '^TURBO_RUN_ARGS=' "${tmp_dir}/real-github-env")"

  slackbot_test_hash() {
    node -e 'const plan = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const task = plan.tasks.find((task) => task.taskId === "f3-slackbot#test");
      if (typeof task?.command !== "string" || task.command.trim().length === 0 ||
          task.command === "<NONEXISTENT>" ||
          typeof task.hash !== "string" || task.hash.length === 0) process.exit(1);
      process.stdout.write(task.hash);' "$1"
  }

  (
    cd "$integration_repo" || exit 1
    "$real_turbo" run test --filter=f3-slackbot --dry-run=json \
      >"${tmp_dir}/workflow-baseline-plan.json"
  )
  assert_eq "real Turbo calculates the baseline Slackbot test plan" "0" "$?"
  baseline_test_hash="$(slackbot_test_hash "${tmp_dir}/workflow-baseline-plan.json")"
  assert_eq "baseline plan contains a runnable Slackbot test and hash" "0" "$?"

  # The Slackbot contract tests read this root workflow outside their package.
  # Its contents must affect both task selection and the test's cache key.
  printf '\n# workflow-input integration fixture\n' \
    >>"${integration_repo}/.github/workflows/ci.yml"
  git -C "$integration_repo" add .github/workflows/ci.yml || exit 1
  git -C "$integration_repo" \
    -c user.email=test@example.com \
    -c user.name="Turbo scope test" \
    -c commit.gpgsign=false \
    -c core.hooksPath=/dev/null \
    commit --quiet -m "test: workflow-only affected fixture" || exit 1
  workflow_base="$(git -C "$integration_repo" rev-parse HEAD^)"
  workflow_head="$(git -C "$integration_repo" rev-parse HEAD)"
  (
    cd "$integration_repo" || exit 1
    TURBO_SCM_BASE="$workflow_base" \
      TURBO_SCM_HEAD="$workflow_head" \
      "$real_turbo" run test --affected --dry-run=json \
      >"${tmp_dir}/workflow-affected-plan.json"
  )
  assert_eq "real Turbo calculates the workflow-only affected test plan" "0" "$?"
  slackbot_test_hash "${tmp_dir}/workflow-affected-plan.json" >/dev/null
  assert_eq "workflow-only changes select the runnable Slackbot test" "0" "$?"

  (
    cd "$integration_repo" || exit 1
    "$real_turbo" run test --filter=f3-slackbot --dry-run=json \
      >"${tmp_dir}/workflow-current-plan.json"
  )
  assert_eq "real Turbo calculates the updated Slackbot test plan" "0" "$?"
  workflow_test_hash="$(slackbot_test_hash "${tmp_dir}/workflow-current-plan.json")"
  assert_eq "updated plan contains a runnable Slackbot test and hash" "0" "$?"
  assert_eq "workflow-only changes invalidate the Slackbot test hash" "changed" \
    "$(if [[ -n "$baseline_test_hash" && -n "$workflow_test_hash" && "$baseline_test_hash" != "$workflow_test_hash" ]]; then echo changed; else echo unchanged; fi)"

  # A deleted shared Dockerfile changes the hash, but Turbo's package-level
  # affected plan can still omit Slackbot. Exercise the actual selector too.
  git -C "$integration_repo" rm --quiet apps/Dockerfile.nextjs || exit 1
  git -C "$integration_repo" \
    -c user.email=test@example.com \
    -c user.name="Turbo scope test" \
    -c commit.gpgsign=false \
    -c core.hooksPath=/dev/null \
    commit --quiet -m "test: external Dockerfile deletion fixture" || exit 1
  dockerfile_base="$(git -C "$integration_repo" rev-parse HEAD^)"
  dockerfile_head="$(git -C "$integration_repo" rev-parse HEAD)"
  (
    cd "$integration_repo" || exit 1
    TURBO_SCM_BASE="$dockerfile_base" \
      TURBO_SCM_HEAD="$dockerfile_head" \
      "$real_turbo" run test --affected --dry-run=json \
      >"${tmp_dir}/dockerfile-affected-plan.json"
  )
  assert_eq "real Turbo calculates the Dockerfile-deletion affected test plan" "0" "$?"
  node -e 'const plan = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    if (!plan.tasks.some((task) => task.taskId === "f3-admin#test" &&
        typeof task.command === "string" && task.command.trim().length > 0 &&
        task.command !== "<NONEXISTENT>")) process.exit(1);' \
    "${tmp_dir}/dockerfile-affected-plan.json"
  assert_eq "shared Dockerfile deletion has a runnable Admin task rather than an empty plan" "0" "$?"

  : >"${tmp_dir}/real-github-env"
  (
    cd "$integration_repo" || exit 1
    GITHUB_ENV="${tmp_dir}/real-github-env" \
      TURBO_SCM_BASE="$dockerfile_base" \
      TURBO_SCM_HEAD="$dockerfile_head" \
      TURBO_SCOPE_TASK=test \
      TURBO_SCOPE_TURBO_BIN="$real_turbo" \
      bash "$scope_script" >"${tmp_dir}/real-dockerfile-output" 2>&1
  )
  assert_eq "selector handles external Dockerfile deletion successfully" "0" "$?"
  assert_eq "external Dockerfile deletion selects the full test workspace" \
    "TURBO_RUN_ARGS=" \
    "$(grep '^TURBO_RUN_ARGS=' "${tmp_dir}/real-github-env")"

  (
    cd "$integration_repo" || exit 1
    "$real_turbo" run test --filter=f3-slackbot --dry-run=json \
      >"${tmp_dir}/dockerfile-current-plan.json"
  )
  assert_eq "real Turbo calculates the Dockerfile-deletion Slackbot test plan" "0" "$?"
  dockerfile_test_hash="$(slackbot_test_hash "${tmp_dir}/dockerfile-current-plan.json")"
  assert_eq "Dockerfile-deletion plan contains a runnable Slackbot test and hash" "0" "$?"
  assert_eq "external Dockerfile deletion invalidates the Slackbot test hash" "changed" \
    "$(if [[ -n "$workflow_test_hash" && -n "$dockerfile_test_hash" && "$workflow_test_hash" != "$dockerfile_test_hash" ]]; then echo changed; else echo unchanged; fi)"

  # An app's own Dockerfile is the other deleted-input pattern.
  git -C "$integration_repo" rm --quiet apps/api/Dockerfile || exit 1
  git -C "$integration_repo" \
    -c user.email=test@example.com \
    -c user.name="Turbo scope test" \
    -c commit.gpgsign=false \
    -c core.hooksPath=/dev/null \
    commit --quiet -m "test: app Dockerfile deletion fixture" || exit 1
  app_dockerfile_base="$(git -C "$integration_repo" rev-parse HEAD^)"
  app_dockerfile_head="$(git -C "$integration_repo" rev-parse HEAD)"
  (
    cd "$integration_repo" || exit 1
    TURBO_SCM_BASE="$app_dockerfile_base" \
      TURBO_SCM_HEAD="$app_dockerfile_head" \
      "$real_turbo" run test --affected --dry-run=json \
      >"${tmp_dir}/app-dockerfile-affected-plan.json"
  )
  assert_eq "real Turbo calculates the app Dockerfile-deletion affected test plan" "0" "$?"
  node -e 'const plan = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    if (!plan.tasks.some((task) => task.taskId === "f3-admin#test" &&
        typeof task.command === "string" && task.command.trim().length > 0 &&
        task.command !== "<NONEXISTENT>")) process.exit(1);' \
    "${tmp_dir}/app-dockerfile-affected-plan.json"
  assert_eq "app Dockerfile deletion has a runnable Admin task rather than an empty plan" "0" "$?"

  : >"${tmp_dir}/real-github-env"
  (
    cd "$integration_repo" || exit 1
    GITHUB_ENV="${tmp_dir}/real-github-env" \
      TURBO_SCM_BASE="$app_dockerfile_base" \
      TURBO_SCM_HEAD="$app_dockerfile_head" \
      TURBO_SCOPE_TASK=test \
      TURBO_SCOPE_TURBO_BIN="$real_turbo" \
      bash "$scope_script" >"${tmp_dir}/real-app-dockerfile-output" 2>&1
  )
  assert_eq "selector handles app Dockerfile deletion successfully" "0" "$?"
  assert_eq "app Dockerfile deletion selects the full test workspace" \
    "TURBO_RUN_ARGS=" \
    "$(grep '^TURBO_RUN_ARGS=' "${tmp_dir}/real-github-env")"

  # Slackbot's contract tests also read the deploy workflows, which no
  # workspace owns. Pair the edit with an Admin change so Turbo's affected
  # plan is runnable and the full-workspace result comes from the selector.
  printf '\n# deploy workflow fixture\n' \
    >>"${integration_repo}/.github/workflows/deploy-admin.yml"
  printf '\n<!-- deploy workflow fixture -->\n' \
    >>"${integration_repo}/apps/admin/AGENTS.md"
  git -C "$integration_repo" add .github/workflows/deploy-admin.yml apps/admin/AGENTS.md || exit 1
  git -C "$integration_repo" \
    -c user.email=test@example.com \
    -c user.name="Turbo scope test" \
    -c commit.gpgsign=false \
    -c core.hooksPath=/dev/null \
    commit --quiet -m "test: deploy workflow change fixture" || exit 1
  deploy_base="$(git -C "$integration_repo" rev-parse HEAD^)"
  deploy_head="$(git -C "$integration_repo" rev-parse HEAD)"
  (
    cd "$integration_repo" || exit 1
    TURBO_SCM_BASE="$deploy_base" \
      TURBO_SCM_HEAD="$deploy_head" \
      "$real_turbo" run test --affected --dry-run=json \
      >"${tmp_dir}/deploy-affected-plan.json"
  )
  assert_eq "real Turbo calculates the deploy workflow affected test plan" "0" "$?"
  node -e 'const plan = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    if (!plan.tasks.some((task) => task.taskId === "f3-admin#test" &&
        typeof task.command === "string" && task.command.trim().length > 0 &&
        task.command !== "<NONEXISTENT>")) process.exit(1);
    if (plan.tasks.some((task) => task.taskId === "f3-slackbot#test")) process.exit(2);' \
    "${tmp_dir}/deploy-affected-plan.json"
  assert_eq "deploy workflow change has a runnable Admin task and no Slackbot test" "0" "$?"

  : >"${tmp_dir}/real-github-env"
  (
    cd "$integration_repo" || exit 1
    GITHUB_ENV="${tmp_dir}/real-github-env" \
      TURBO_SCM_BASE="$deploy_base" \
      TURBO_SCM_HEAD="$deploy_head" \
      TURBO_SCOPE_TASK=test \
      TURBO_SCOPE_TURBO_BIN="$real_turbo" \
      bash "$scope_script" >"${tmp_dir}/real-deploy-output" 2>&1
  )
  assert_eq "selector handles a deploy workflow change successfully" "0" "$?"
  assert_eq "deploy workflow change selects the full test workspace" \
    "TURBO_RUN_ARGS=" \
    "$(grep '^TURBO_RUN_ARGS=' "${tmp_dir}/real-github-env")"

  # The reusable deploy workflow sits outside the deploy-*.yml glob, so it
  # gets its own commit: a deploy-*.yml edit in the same diff would trip the
  # guard by itself and leave this path untested.
  printf '\n# reusable deploy workflow fixture\n' \
    >>"${integration_repo}/.github/workflows/_deploy-cloudrun.yml"
  printf '\n<!-- reusable deploy workflow fixture -->\n' \
    >>"${integration_repo}/apps/admin/AGENTS.md"
  git -C "$integration_repo" add .github/workflows/_deploy-cloudrun.yml apps/admin/AGENTS.md || exit 1
  git -C "$integration_repo" \
    -c user.email=test@example.com \
    -c user.name="Turbo scope test" \
    -c commit.gpgsign=false \
    -c core.hooksPath=/dev/null \
    commit --quiet -m "test: reusable deploy workflow change fixture" || exit 1
  reusable_deploy_base="$(git -C "$integration_repo" rev-parse HEAD^)"
  reusable_deploy_head="$(git -C "$integration_repo" rev-parse HEAD)"

  : >"${tmp_dir}/real-github-env"
  (
    cd "$integration_repo" || exit 1
    GITHUB_ENV="${tmp_dir}/real-github-env" \
      TURBO_SCM_BASE="$reusable_deploy_base" \
      TURBO_SCM_HEAD="$reusable_deploy_head" \
      TURBO_SCOPE_TASK=test \
      TURBO_SCOPE_TURBO_BIN="$real_turbo" \
      bash "$scope_script" >"${tmp_dir}/real-reusable-deploy-output" 2>&1
  )
  assert_eq "selector handles a reusable deploy workflow change successfully" "0" "$?"
  assert_eq "reusable deploy workflow change selects the full test workspace" \
    "TURBO_RUN_ARGS=" \
    "$(grep '^TURBO_RUN_ARGS=' "${tmp_dir}/real-github-env")"
elif [[ -n "${CI:-}" ]]; then
  echo "FAIL: real Turbo integration checks require installed dependencies in CI"
  failures=$((failures + 1))
else
  echo "SKIP: real Turbo integration checks (dependencies are not installed)"
fi

if ((failures > 0)); then
  echo "${failures} test(s) failed."
  exit 1
fi

echo "All select-turbo-scope.sh regression tests passed."
