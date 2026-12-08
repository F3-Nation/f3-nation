#!/usr/bin/env bash
# Regression tests for scripts/select-docker-images.sh: per-image selection
# from Turbo's affected packages and from extra input paths (renames
# included), a change range measured from the merge base, the empty selection
# for changes no image reads, every-image selection for global inputs and for
# stale image-list entries, and the every-image fallback for each detection
# failure.
# Run directly: bash scripts/select-docker-images.test.sh
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
select_script="${script_dir}/select-docker-images.sh"
failures=0

if ! command -v node >/dev/null 2>&1 || ! command -v git >/dev/null 2>&1; then
  echo "FAIL: select-docker-images tests need node and git on PATH"
  exit 1
fi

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
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/select-docker-images-test.XXXXXX")" || exit 1

cat >"$tmp_dir/images.json" <<'JSON'
[
  { "app": "web", "dockerfile": "apps/web/Dockerfile", "packages": ["web"], "paths": [] },
  { "app": "bot", "dockerfile": "apps/bot/Dockerfile", "packages": ["bot", "models"], "paths": ["apps/web/pyproject.toml"] },
  { "app": "job", "dockerfile": "tooling/Dockerfile.job", "packages": ["scripts"], "paths": [] }
]
JSON

# A fixture repository with one base commit; each case adds a head commit.
repo="$tmp_dir/repo"
git init --quiet "$repo"
git_c() {
  git -C "$repo" -c user.email=test@example.com -c user.name="Docker scope test" \
    -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@"
}
mkdir -p "$repo/apps/web" "$repo/docs"
echo base >"$repo/README.md"
echo base >"$repo/apps/web/pyproject.toml"
echo "{}" >"$repo/turbo.json"
git_c add -A
git_c commit --quiet -m base
base_sha="$(git -C "$repo" rev-parse HEAD)"

# commit_change PATH...: commit an edit to each PATH on top of the base.
commit_change() {
  git -C "$repo" checkout --quiet --detach "$base_sha"
  local path
  for path in "$@"; do
    mkdir -p "$repo/$(dirname "$path")"
    echo change >>"$repo/$path"
  done
  git_c add -A
  git_c commit --quiet -m change
  git -C "$repo" rev-parse HEAD
}

# package_json PACKAGE...: the `turbo ls --output=json` shape for PACKAGEs.
package_json() {
  local items="" name
  for name in "$@"; do
    items+="${items:+,}{\"name\":\"${name}\",\"path\":\"x\"}"
  done
  echo "{\"packages\":{\"count\":$#,\"items\":[${items}]}}"
}

# stub_turbo BEHAVIOR [PACKAGE...]: a fake turbo. `ls --affected` records its
# argv and SCM env, then prints PACKAGEs as affected, fails, or prints
# malformed JSON; plain `ls` lists the fixture's workspaces (or fails, or
# omits `models`, as BEHAVIOR says).
stub_turbo() {
  local behavior="$1"
  shift
  local stub="$tmp_dir/turbo-$behavior-$#-${*// /-}"
  local workspaces
  workspaces="$(package_json web bot models scripts)"
  [[ "$behavior" == "renamed" ]] && workspaces="$(package_json web bot scripts)"
  {
    echo '#!/usr/bin/env bash'
    echo 'if [[ " $* " != *" --affected "* ]]; then'
    if [[ "$behavior" == "ls-fail" ]]; then echo '  exit 1'; else echo "  echo '${workspaces}'; exit 0"; fi
    echo 'fi'
    echo "echo \"\$* base=\$TURBO_SCM_BASE head=\$TURBO_SCM_HEAD\" >'$tmp_dir/turbo.args'"
    case "$behavior" in
    ok | renamed | ls-fail) echo "echo '$(package_json "$@")'" ;;
    fail) echo 'exit 1' ;;
    malformed) echo 'echo "not json"' ;;
    shape) echo "echo '{\"packages\":{}}'" ;;
    esac
  } >"$stub"
  chmod +x "$stub"
  echo "$stub"
}

# run_select BASE HEAD TURBO_BIN: run the selector in the fixture repository.
run_select() {
  rm -f "$tmp_dir/turbo.args"
  : >"$tmp_dir/output"
  (
    cd "$repo" || exit 1
    GITHUB_OUTPUT="$tmp_dir/output" \
      DOCKER_SCOPE_BASE="$1" \
      DOCKER_SCOPE_HEAD="$2" \
      DOCKER_IMAGES_FILE="$tmp_dir/images.json" \
      DOCKER_SCOPE_TURBO_BIN="$3" \
      bash "$select_script" >"$tmp_dir/stdout" 2>"$tmp_dir/stderr"
  )
}

selected_apps() {
  node -e 'const fs = require("fs");
    const line = fs.readFileSync(process.argv[1], "utf8").split("\n").find((l) => l.startsWith("matrix="));
    process.stdout.write(JSON.parse(line.slice(7)).include.map((i) => i.app).join(","));' "$tmp_dir/output"
}
output_count() { sed -n 's/^count=//p' "$tmp_dir/output"; }
turbo_called() { [[ -e "$tmp_dir/turbo.args" ]] && echo yes || echo no; }

all_apps="web,bot,job"

head_sha="$(commit_change apps/web/page.ts)"
run_select "$base_sha" "$head_sha" "$(stub_turbo ok web)"
assert_eq "selector exits 0 when it selects images" "0" "$?"
assert_eq "an affected package selects only its image" "web" "$(selected_apps)"
assert_eq "count matches the selection" "1" "$(output_count)"
assert_eq "matrix entries carry the app and its Dockerfile" \
  'matrix={"include":[{"app":"web","dockerfile":"apps/web/Dockerfile"}]}' \
  "$(grep '^matrix=' "$tmp_dir/output")"
assert_eq "Turbo compares exactly the given base and head" \
  "ls --affected --output=json base=${base_sha} head=${head_sha}" "$(cat "$tmp_dir/turbo.args")"

run_select "$base_sha" "$head_sha" "$(stub_turbo ok models)"
assert_eq "any listed package selects the image" "bot" "$(selected_apps)"

head_sha="$(commit_change apps/web/pyproject.toml)"
run_select "$base_sha" "$head_sha" "$(stub_turbo ok web)"
assert_eq "an extra input path selects its image alongside affected packages" "web,bot" "$(selected_apps)"

head_sha="$(commit_change docs/guide.md)"
run_select "$base_sha" "$head_sha" "$(stub_turbo ok)"
assert_eq "selector exits 0 when nothing is affected" "0" "$?"
assert_eq "a change no image reads selects nothing" "" "$(selected_apps)"
assert_eq "empty selection reports count 0" "0" "$(output_count)"

for global in pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc .nvmrc \
  pyproject.toml uv.lock .python-version .dockerignore turbo.json \
  .github/workflows/ci.yml .github/docker-images.json scripts/select-docker-images.sh \
  apps/web/Dockerfile tooling/Dockerfile.job; do
  head_sha="$(commit_change "$global")"
  run_select "$base_sha" "$head_sha" "$(stub_turbo ok)"
  assert_eq "${global} selects every image" "$all_apps" "$(selected_apps)"
  assert_eq "${global} skips Turbo" "no" "$(turbo_called)"
done

head_sha="$(commit_change apps/web/package.json)"
run_select "$base_sha" "$head_sha" "$(stub_turbo ok web)"
assert_eq "a workspace package.json is left to Turbo" "web" "$(selected_apps)"

# Moving a global input away must still count as changing it: a rename lists
# both the old and the new name.
git -C "$repo" checkout --quiet --detach "$base_sha"
mkdir -p "$repo/docs"
git -C "$repo" mv turbo.json docs/turbo.json
git_c commit --quiet -m rename
head_sha="$(git -C "$repo" rev-parse HEAD)"
run_select "$base_sha" "$head_sha" "$(stub_turbo ok)"
assert_eq "renaming a global input away selects every image" "$all_apps" "$(selected_apps)"
assert_eq "renaming a global input away skips Turbo" "no" "$(turbo_called)"

# A base branch that has moved on must not contribute its own changes: the
# range starts at the merge base, as Turbo's --affected does.
pr_head="$(commit_change docs/guide.md)"
moved_base="$(commit_change pnpm-lock.yaml)"
run_select "$moved_base" "$pr_head" "$(stub_turbo ok)"
assert_eq "a global input changed only on the base branch selects nothing" "" "$(selected_apps)"
assert_eq "a docs-only PR behind its base still asks Turbo" "yes" "$(turbo_called)"

head_sha="$(commit_change apps/web/page.ts)"
run_select "$base_sha" "$head_sha" "$(stub_turbo renamed web)"
assert_eq "a package missing from the workspace selects every image" "$all_apps" "$(selected_apps)"
assert_eq "a missing package is reported as a warning" "yes" \
  "$(grep -q '^::warning::.*bot: package models' "$tmp_dir/stdout" && echo yes || echo no)"

git -C "$repo" checkout --quiet --detach "$base_sha"
git -C "$repo" rm --quiet apps/web/pyproject.toml
mkdir -p "$repo/apps/web"
echo change >>"$repo/apps/web/page.ts"
git_c add -A
git_c commit --quiet -m remove
head_sha="$(git -C "$repo" rev-parse HEAD)"
run_select "$base_sha" "$head_sha" "$(stub_turbo ok web)"
assert_eq "an extra input path that no longer exists selects every image" "$all_apps" "$(selected_apps)"
assert_eq "a missing path is reported as a warning" "yes" \
  "$(grep -q '^::warning::.*bot: path apps/web/pyproject.toml' "$tmp_dir/stdout" && echo yes || echo no)"

head_sha="$(commit_change apps/web/page.ts)"
run_select "$base_sha" "$head_sha" "$(stub_turbo ls-fail web)"
assert_eq "a failed workspace listing selects every image" "$all_apps" "$(selected_apps)"

run_select "" "$head_sha" "$(stub_turbo ok web)"
assert_eq "missing base SHA exits 0" "0" "$?"
assert_eq "missing base SHA selects every image" "$all_apps" "$(selected_apps)"
assert_eq "missing base SHA skips Turbo" "no" "$(turbo_called)"

run_select "$base_sha" "" "$(stub_turbo ok web)"
assert_eq "missing head SHA selects every image" "$all_apps" "$(selected_apps)"

run_select "0000000000000000000000000000000000000000" "$head_sha" "$(stub_turbo ok web)"
assert_eq "an unknown base commit selects every image" "$all_apps" "$(selected_apps)"

head_sha="$(commit_change apps/web/page.ts)"
run_select "$base_sha" "$head_sha" "$(stub_turbo fail)"
assert_eq "failing Turbo exits 0" "0" "$?"
assert_eq "failing Turbo selects every image" "$all_apps" "$(selected_apps)"

run_select "$base_sha" "$head_sha" "$(stub_turbo malformed)"
assert_eq "malformed Turbo JSON selects every image" "$all_apps" "$(selected_apps)"

run_select "$base_sha" "$head_sha" "$(stub_turbo shape)"
assert_eq "Turbo JSON without a package list selects every image" "$all_apps" "$(selected_apps)"

echo '[]' >"$tmp_dir/images.json"
run_select "$base_sha" "$head_sha" "$(stub_turbo ok web)"
status=$?
assert_eq "an empty image list fails" "1" "$status"
assert_eq "an empty image list writes no matrix" "" "$(cat "$tmp_dir/output")"

if [[ "$failures" -gt 0 ]]; then
  echo "${failures} select-docker-images test(s) failed"
  exit 1
fi
echo "All select-docker-images tests passed"
