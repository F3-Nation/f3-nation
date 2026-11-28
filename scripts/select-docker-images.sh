#!/usr/bin/env bash
# Choose which Docker images a pull request's docker-build job validates.
# Writes `matrix` (a GitHub Actions matrix: {"include":[{app,dockerfile}]})
# and `count` to GITHUB_OUTPUT.
#
# Changes are what the PR itself changed: from the merge base of base and
# head, the same range Turbo's --affected uses. An image is selected when
# Turbo marks one of its `packages` affected, or when a changed file matches
# one of its `paths` (files its Dockerfile copies from outside those
# packages). Every image is selected when a changed file matches the
# global-input pattern (build inputs shared across images, any Dockerfile, and
# the files this selection reads), when an image's `packages` or `paths`
# entry no longer names a workspace or file, and whenever detection fails: an
# optimization must never skip an image that needed building.
#
# Inputs (environment):
#   DOCKER_SCOPE_BASE, DOCKER_SCOPE_HEAD  commit SHAs to compare
#   GITHUB_OUTPUT                         file the outputs are appended to
#   DOCKER_IMAGES_FILE                    image list (default .github/docker-images.json)
#   DOCKER_SCOPE_TURBO_BIN                turbo binary (default ./node_modules/.bin/turbo)
set -uo pipefail

github_output="${GITHUB_OUTPUT:?GITHUB_OUTPUT must be set}"
images_file="${DOCKER_IMAGES_FILE:-.github/docker-images.json}"
turbo_bin="${DOCKER_SCOPE_TURBO_BIN:-./node_modules/.bin/turbo}"

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/select-docker-images.XXXXXX")" || exit 1

# select_images MODE: MODE "all" selects every image; "affected" reads the
# changed-file list and Turbo's workspace and affected-package lists from
# tmp_dir. Exit 1: invalid image list. Exit 3: unusable Turbo output. Exit 4:
# a stale image-list entry (already reported as a warning).
select_images() {
  node - "$1" "$images_file" "$tmp_dir/changed" "$tmp_dir/workspaces.json" "$tmp_dir/turbo.json" "$github_output" <<'NODE'
const fs = require("fs");
const [mode, imagesFile, changedFile, workspacesFile, turboFile, outputFile] = process.argv.slice(2);

const images = JSON.parse(fs.readFileSync(imagesFile, "utf8"));
const isStrings = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");
if (
  !Array.isArray(images) ||
  images.length === 0 ||
  !images.every(
    (i) =>
      typeof i?.app === "string" &&
      typeof i.dockerfile === "string" &&
      isStrings(i.packages) &&
      isStrings(i.paths),
  )
) {
  console.error(`::error::${imagesFile} must be a non-empty array of {app, dockerfile, packages, paths}.`);
  process.exit(1);
}

// Package names from a `turbo ls --output=json` file, or null when unusable.
const packageNames = (file) => {
  let items;
  try {
    items = JSON.parse(fs.readFileSync(file, "utf8"))?.packages?.items;
  } catch {
    return null;
  }
  if (!Array.isArray(items) || !items.every((p) => typeof p?.name === "string")) return null;
  return new Set(items.map((p) => p.name));
};

let selected = images;
if (mode === "affected") {
  const changed = fs.readFileSync(changedFile, "utf8").split("\n").filter(Boolean);
  const workspaces = packageNames(workspacesFile);
  const affected = packageNames(turboFile);
  if (!workspaces || !affected) process.exit(3);
  // A renamed workspace or moved file would otherwise never match again and
  // silently drop its image from every PR.
  const stale = images.flatMap((i) => [
    ...i.packages.filter((p) => !workspaces.has(p)).map((p) => `${i.app}: package ${p}`),
    ...i.paths
      .filter((p) => !fs.statSync(p, { throwIfNoEntry: false })?.isFile())
      .map((p) => `${i.app}: path ${p}`),
  ]);
  if (stale.length > 0) {
    console.log(`::warning::${imagesFile} names what no longer exists (${stale.join("; ")}).`);
    process.exit(4);
  }
  selected = images.filter(
    (i) => i.packages.some((p) => affected.has(p)) || i.paths.some((p) => changed.includes(p)),
  );
}

const matrix = { include: selected.map(({ app, dockerfile }) => ({ app, dockerfile })) };
fs.appendFileSync(outputFile, `matrix=${JSON.stringify(matrix)}\ncount=${selected.length}\n`);
console.log(
  selected.length === 0
    ? "No Docker image is affected by this change."
    : `Selected ${selected.length} of ${images.length} Docker image(s): ${selected.map((i) => i.app).join(", ")}`,
);
NODE
}

select_all() {
  echo "::notice::${1}; building every Docker image."
  select_images all
  exit $?
}

if [[ -z "${DOCKER_SCOPE_BASE:-}" || -z "${DOCKER_SCOPE_HEAD:-}" ]]; then
  select_all "Pull-request base/head SHAs were unavailable"
fi

if ! git diff --no-renames --name-only "${DOCKER_SCOPE_BASE}...${DOCKER_SCOPE_HEAD}" >"$tmp_dir/changed"; then
  select_all "Unable to list the files this change touches"
fi

global_input="$(grep -m1 -E \
  '^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.nvmrc|\.dockerignore|turbo\.json|pyproject\.toml|uv\.lock|\.python-version|\.github/workflows/ci\.yml|\.github/docker-images\.json|scripts/select-docker-images\.sh)$|(^|/)Dockerfile[^/]*$' \
  "$tmp_dir/changed")"
if [[ -n "$global_input" ]]; then
  select_all "${global_input} is a shared build or selection input"
fi

if ! "$turbo_bin" ls --output=json >"$tmp_dir/workspaces.json"; then
  select_all "Turbo could not list the workspace packages"
fi

if ! TURBO_SCM_BASE="$DOCKER_SCOPE_BASE" TURBO_SCM_HEAD="$DOCKER_SCOPE_HEAD" \
  "$turbo_bin" ls --affected --output=json >"$tmp_dir/turbo.json"; then
  select_all "Turbo could not calculate affected packages"
fi

select_images affected
status=$?
case "$status" in
0 | 1) exit "$status" ;;
4) select_all "The image list is out of date" ;;
*) select_all "Turbo returned invalid package JSON" ;;
esac
