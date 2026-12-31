#!/usr/bin/env bash
# pr-local-test sandbox helper: one disposable worktree, port block, Docker
# project and database per run, built with the repo's own `pnpm local:setup`.
# Bash 3.2 compatible (macOS default).
# shellcheck disable=SC2016 # jq programs are single-quoted on purpose
#
#   bash prt.sh init <pr> [--keep] [--approved <sha>]  create the sandbox (from inside the repo)
#   bash prt.sh setup <run-dir> [--at-base] install, local:setup (Docker, .env, migrate, seed)
#   bash prt.sh serve <run-dir> <app> [dev|start] [--restart]
#   bash prt.sh stop <run-dir> <app>
#   bash prt.sh exec <run-dir> -- <cmd...>  run a command in the worktree with the run's env
#     (inherited settings the env files define are dropped; PRT_PASS="NAME ..." keeps chosen overrides)
#   bash prt.sh psql <run-dir> [psql args]  psql into this run's database (stdin ok)
#   bash prt.sh info <run-dir>              ports, URLs, server status
#   bash prt.sh update <run-dir> [--approved <sha>]  pull the PR's newest commits (keep-running)
#   bash prt.sh down-db <run-dir>           delete this run's containers + data (then setup)
#   bash prt.sh down <run-dir> [--keep-drafts]
#   bash prt.sh list                        every run on this machine, with liveness
#
# A PR's code runs here with the user's own files and logins in reach, so a sandbox is only ever
# made for a PR the signed-in GitHub account opened, and commits made anywhere but this computer
# wait for the user's approval.
#
# When changing this script: never add a way around the ownership check, never follow a
# symlink from the PR's checkout when copying or writing files, and never let an inherited
# DATABASE_* setting reach a run, which would point the sandbox at a remote database.
set -euo pipefail

ROOT="${PRT_ROOT:-/tmp/pr-local-test}" # PRT_ROOT is a test hook
SLOTS="$ROOT/slots"
APPS="map api admin me identity homepage"
# repo variable (scripts/lib/local-ports.sh) : state key : offset in the run's port block
# auth2 is the frozen auth2 release that docker-compose.yml runs; "identity" is apps/identity, the new provider.
PORTMAP="F3_MAP_PORT:map:0 F3_API_PORT:api:1 F3_ADMIN_PORT:admin:2 F3_ME_PORT:me:3 F3_AUTH_PORT:auth2:4 F3_HOMEPAGE_PORT:homepage:5 F3_PROVIDER_PORT:identity:6 F3_POSTGRES_PORT:postgres:10 F3_MAILPIT_SMTP_PORT:smtp:11 F3_MAILPIT_UI_PORT:mailpit:12 F3_GCS_PORT:gcs:13 F3_ADMINER_PORT:adminer:14"
RUN_DIR_RE="^$ROOT/pr[0-9]+-[0-9a-f]{4}\$"

die() { echo "ERROR: $*" >&2; exit 1; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

refuse_pr() {
  echo "NOT_YOUR_PR=1"
  echo "REASON=$1"
  echo "Only your own pull requests run on this computer. Nothing was fetched or run."
  exit 7
}

# Stops unless the PR in $1 (gh's JSON) was opened by the signed-in account, from this repository
# or that account's own fork. Anything it can't read counts as someone else's.
require_own_pr() {
  local info="$1" me author head_owner
  me=$(gh api user --jq .login 2>/dev/null) || me=""
  [ -n "$me" ] || refuse_pr "couldn't read which GitHub account is signed in"
  author=$(jq -r '.author.login // empty' <<<"$info")
  [ "$author" = "$me" ] || refuse_pr "opened by ${author:-an unknown account}, and you're signed in as $me"
  [ "$(jq -r .isCrossRepository <<<"$info")" != false ] || return 0
  head_owner=$(jq -r '.headRepositoryOwner.login // empty' <<<"$info")
  [ "$head_owner" = "$me" ] || refuse_pr "its branch is in a fork owned by ${head_owner:-an unknown account}"
}

# Commits this computer made, from Git's local logs of HEAD and the branches. A pushed commit's
# author is only text its maker chose, while a fetch never logs a "commit". Rebased and
# cherry-picked commits are left out: they can carry someone else's change, and the log doesn't
# say whose. An amended commit counts only when the one it replaced does.
local_commits() {
  local dir
  dir=$(git -C "$MAIN" rev-parse --path-format=absolute --git-common-dir) || return 1
  { find "$dir/logs/HEAD" "$dir/logs/refs/heads" "$dir"/worktrees/*/logs/HEAD -type f -exec cat {} + 2>/dev/null || true; } \
    | awk -F'\t' '
        { split($1, f, " ") }
        $2 ~ /^commit( \((initial|merge)\))?: / { made[f[2]] = 1 }
        $2 ~ /^commit \(amend\): / && (f[1] in made) { made[f[2]] = 1 }
        END { for (c in made) print c }'
}

# Prints each commit in head $1 that isn't in main ($2) or already tested ($3, optional), wasn't
# made on this computer, and isn't a merge Git reproduces exactly from its two parents. Those
# parents are listed on their own when they need it.
unrecognized_commits() {
  local head="$1" main="$2" tested="${3:-}" list made c p1 p2 more tree
  list=$(git -C "$MAIN" rev-list --parents "$head" "^$main" ${tested:+"^$tested"}) || return 1
  made=$(local_commits) || return 1
  while read -r c p1 p2 more; do
    [ -n "$c" ] || continue
    ! grep -qxF "$c" <<<"$made" || continue
    if [ -n "$p2" ] && [ -z "$more" ] && tree=$(git -C "$MAIN" merge-tree --write-tree "$p1" "$p2" 2>/dev/null); then
      [ "${tree%%$'\n'*}" != "$(git -C "$MAIN" rev-parse "$c^{tree}")" ] || continue
    fi
    echo "$c"
  done <<<"$list"
}

# Stops with NEEDS_APPROVAL unless every commit is recognized, or $4 is exactly the head $1. The
# head's sha fixes its whole history, so approving it approves only the commits listed here.
require_known_commits() {
  local head="$1" main="$2" tested="$3" approved="$4" unknown
  unknown=$(unrecognized_commits "$head" "$main" "$tested") \
    || die "can't check who made this PR's commits; nothing from the PR was run"
  [ -n "$unknown" ] && [ "$approved" != "$head" ] || return 0
  echo "NEEDS_APPROVAL=$head"
  echo "This repository has no record of these commits being made on this computer. Nothing from the PR was run."
  # Names and subjects are the committer's text, so terminal control characters are dropped.
  # shellcheck disable=SC2086 # one argument per sha
  git -C "$MAIN" log --no-walk=unsorted --format='  %H %an: %s' $unknown | LC_ALL=C tr -d '\000-\011\013-\037\177'
  exit 6
}

# A run made without the ownership check may hold someone else's code: it can be inspected and
# removed, never run.
require_own_run() {
  [ "$(st '.own // false')" = true ] \
    || die "this run doesn't record that the PR is yours, so nothing in it runs; remove it with: down $RUN_DIR"
}

# A run's state.json decides what load sources and down deletes, so the root must be ours alone.
check_root() {
  [ -e "$ROOT" ] || mkdir -m 700 "$ROOT"
  { [ ! -L "$ROOT" ] && [ -d "$ROOT" ] && [ -O "$ROOT" ]; } || die "$ROOT isn't a directory you own; remove it and retry"
  chmod 700 "$ROOT"
}

# Does anything answer at address $1, port $2?
answers() { (exec 3<>"/dev/tcp/$1/$2") 2>/dev/null; }
# Every listener, from `ss`, which leaves out the pid of another user's program. Fails without `ss`,
# or when it fails, and then `lsof` is asked, which leaves out such a program altogether.
all_listeners() { command -v ss >/dev/null 2>&1 && ss -ltnp 2>/dev/null; }
listening() {
  local all
  if all=$(all_listeners); then
    grep -qE "[:.]$1[[:space:]]" <<<"$all"
  else
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1 || answers 127.0.0.1 "$1" || answers ::1 "$1"
  fi
}

st() { jq -r "$1" "$RUN_DIR/state.json"; }

# Each step is checked, because `set -e` is off inside a function called before `||`.
st_set() {
  local tmp
  tmp=$(mktemp "$RUN_DIR/.state.XXXXXX") || return 1
  if jq "$@" "$RUN_DIR/state.json" | jq --arg t "$(now)" '.updated_at = $t' >"$tmp" && mv "$tmp" "$RUN_DIR/state.json"; then
    return 0
  fi
  rm -f "$tmp"
  return 1
}

# Variable names an env file declares, commented-out examples included: a template that only
# shows `# KEY=` still makes the apps read an exported KEY.
env_names() { sed -n -E 's/^#?[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=.*/\2/p'; }

# dotenv doesn't override the environment, so any exported value that an env file also defines
# (DB host/port, SMTP, API keys, ...) would beat the run's own files. Unset every name the
# worktree's templates and env files use, except the ones the caller deliberately lists in
# PRT_PASS (e.g. PRT_PASS="F3_CHANNEL") and the ones the run's root .env sets itself (load
# sources that file, and a later call must not undo it). Run again after the worktree moves to
# a commit whose templates may name new variables.
isolate_env() {
  local k pass="" own=""
  for k in ${PRT_PASS:-}; do
    [[ "$k" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "PRT_PASS: '$k' isn't a variable name"
    case "$k" in DATABASE_* | TEST_DATABASE_* | EMAIL_*) die "PRT_PASS: $k is a connection setting; the run's own is always used" ;; esac
    pass="$pass $k"
  done
  own=" $(env_names <"$WT/.env" | tr '\n' ' ') "
  while IFS= read -r k; do
    case "$k" in PATH | HOME | USER | SHELL | TMPDIR | PWD | TERM | LANG) continue ;; esac
    case " $pass " in *" $k "*) continue ;; esac
    case "$own" in *" $k "*) continue ;; esac
    unset "$k" 2>/dev/null || true
  done < <(cat "$WT/.env" "$WT"/.env.example "$WT"/apps/*/.env* "$WT"/packages/*/.env* 2>/dev/null | env_names | sort -u)
  for k in DATABASE_URL TEST_DATABASE_URL; do
    case "$own" in *" $k "*) ;; *) unset "$k" ;; esac
  done
}

# Reads a run's paths from its state, without evaluating anything in its worktree. Enough to
# inspect or stop a run that may hold someone else's code.
load_run() {
  RUN_DIR="${1:-}"
  RUN_DIR="${RUN_DIR%/}"
  [[ "$RUN_DIR" =~ $RUN_DIR_RE ]] || die "not a run dir: '$RUN_DIR'"
  check_root
  [ -f "$RUN_DIR/state.json" ] || die "no state.json in $RUN_DIR"
  WT=$(st .wt)
  MAIN=$(st .main)
  PROJECT=$(st .compose_project)
  st_set '.'
}

# Loads a run in order to run its code: its paths, its Node, and its ports (the worktree's root
# .env, which Compose, local:setup and the apps' dev scripts all read). Sourcing that file runs
# whatever is in it, so the ownership check comes first.
load() {
  load_run "$1"
  require_own_run
  PATH="$(st .path_prefix):$PATH"
  isolate_env
  local k pass="${PRT_PASS:-}" kept=""
  # An override must also beat the run's own .env, which is sourced next.
  for k in $pass; do
    [ -z "${!k+x}" ] || kept="$kept $k=$(printf '%q' "${!k}")"
  done
  set -a
  # shellcheck disable=SC1091
  . "$WT/.env"
  # shellcheck disable=SC2163 # kept holds quoted NAME=value words
  [ -z "$kept" ] || eval "export $kept"
  set +a
}

port() { st ".ports.$1"; }

pg_container() { docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=postgres" | head -1; }

# Did process group $1 start program $2? The program can be in a process group of its own, so this
# follows its parents.
started_by() {
  local pid="$2" pgid ppid
  while [ "${pid:-0}" -gt 1 ]; do
    read -r pgid ppid < <(ps -o pgid=,ppid= -p "$pid" 2>/dev/null) || return 1
    [ "$pgid" != "$1" ] || return 0
    pid=$ppid
  done
  return 1
}
# Did process group $1 start everything that listens on port $2? Two programs can share a port, one
# on IPv4 and one on IPv6, and `localhost` can reach either.
group_listens() {
  local pid pids all found
  if all=$(all_listeners); then
    found=$(grep -E "[:.]$2[[:space:]]" <<<"$all")
    ! grep -qv 'pid=' <<<"$found" || return 1
    pids=$(grep -oE 'pid=[0-9]+' <<<"$found" | cut -d= -f2)
  else
    # One line per socket, such as `tIPv4 n127.0.0.1:3000`, after a line with its program's pid.
    found=$(lsof -nP -iTCP:"$2" -sTCP:LISTEN -Fptn 2>/dev/null | awk '/^p/; /^t/ { t = $0 } /^n/ { print t, $0 }')
    # A listener missing from the snapshot may be hidden or newly started; ownership is unconfirmed.
    ! answers 127.0.0.1 "$2" || grep -qE ' n(127\.0\.0\.1|\*):' <<<"$found" || return 1
    ! answers ::1 "$2" || grep -qE '^tIPv6 n(\[::1\]|\*):' <<<"$found" || return 1
    pids=$(sed -n 's/^p//p' <<<"$found")
  fi
  [ -n "$pids" ] || return 1
  for pid in $pids; do started_by "$1" "$pid" || return 1; done
}
group_alive() { kill -0 -- "-$1" 2>/dev/null; }

# --------------------------------------------------------------------------- init
delete_refs() {
  local r
  for r in "$1" "$1-base" "$1-main"; do
    git -C "$MAIN" update-ref -d "$r" || echo "WARN=couldn't delete $r" >&2
  done
}

# Node for a commit: the exact version from its Dockerfiles, else its .nvmrc. Sets NODE_V,
# NODE_NOTE, NODE_BIN and PNPM_DIR; prints the reason and returns 3 when it can't.
resolve_node() {
  local sha="$1" versions d
  NODE_NOTE="" NODE_BIN="" PNPM_DIR=""
  versions=$(git -C "$MAIN" grep -h '^FROM node:' "$sha" -- 'apps/*/Dockerfile' 'apps/Dockerfile.*' 2>/dev/null \
    | sed -E 's/^FROM node:([^ ]+).*/\1/' | sed -E 's/^([0-9]+\.[0-9]+\.[0-9]+).*/\1/' | sort -u || true)
  if [ "$(printf '%s\n' "$versions" | grep -c .)" = 1 ] && [[ "$versions" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    NODE_V=$versions
  else
    NODE_V=$(git -C "$MAIN" show "$sha:.nvmrc" 2>/dev/null | tr -d 'v[:space:]') || true
    NODE_NOTE="Dockerfiles give '$(printf '%s' "$versions" | tr '\n' ' ')'; used .nvmrc ($NODE_V)"
  fi
  [[ "$NODE_V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "NODE_UNKNOWN=$versions"; return 3; }

  if command -v node >/dev/null 2>&1 && [ "$(node --version)" = "v$NODE_V" ]; then
    NODE_BIN=$(dirname "$(command -v node)")
  else
    for d in "${NVM_DIR:-$HOME/.nvm}/versions/node/v$NODE_V/bin" \
      "$HOME/.local/share/fnm/node-versions/v$NODE_V/installation/bin" \
      "$HOME/Library/Application Support/fnm/node-versions/v$NODE_V/installation/bin" \
      "$HOME/.volta/tools/image/node/$NODE_V/bin" \
      "$HOME/.local/share/mise/installs/node/$NODE_V/bin" \
      "$HOME/.asdf/installs/nodejs/$NODE_V/bin"; do
      if [ -x "$d/node" ]; then NODE_BIN=$d; break; fi
    done
  fi
  [ -n "$NODE_BIN" ] || { echo "NODE_MISSING=$NODE_V"; echo "NODE_ON_PATH=$(command -v node || echo none)"; return 3; }

  if [ -x "$NODE_BIN/pnpm" ]; then PNPM_DIR=$NODE_BIN
  elif command -v pnpm >/dev/null 2>&1; then PNPM_DIR=$(dirname "$(command -v pnpm)")
  else
    for d in "${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin; do
      if [ -x "$d/pnpm" ]; then PNPM_DIR=$d; break; fi
    done
  fi
  [ -n "$PNPM_DIR" ] || { echo "PNPM_MISSING=1"; return 3; }
}

cmd_init() {
  local pr="${1:-}" keep=false approved="" a
  [[ "$pr" =~ ^[0-9]+$ ]] || die "usage: init <pr-number> [--keep] [--approved <sha>]"
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --keep) keep=true; shift ;;
      --approved) approved="${2:-}"; [ -n "$approved" ] || die "--approved needs the approved head's full sha"; shift 2 ;;
      *) die "unknown flag $1" ;;
    esac
  done

  MAIN=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || die "run init from inside the repo"
  MAIN=$(dirname "$MAIN")
  local info base_ref head_oid repo_url
  info=$(cd "$MAIN" && gh pr view "$pr" --json state,headRefOid,baseRefName,isCrossRepository,url,author,headRepositoryOwner) \
    || die "gh can't read PR #$pr"
  require_own_pr "$info"
  # gh and origin can name different repositories, as in a clone of a fork. The same number is
  # another PR there, so fetch from the repository of the PR that was just checked.
  repo_url=$(jq -r '.url // ""' <<<"$info")
  [[ "$repo_url" == */pull/"$pr" ]] || die "gh returned an unexpected link for PR #$pr: '$repo_url'"
  repo_url=${repo_url%/pull/*}
  base_ref=$(jq -r .baseRefName <<<"$info")
  head_oid=$(jq -r .headRefOid <<<"$info")

  local run_id ref k=0 slot="" base e ok
  # The run dir is the claim on run_id and its refs: plain mkdir fails on an existing run, so a
  # suffix collision retries instead of reusing (and later cleaning up) another run's directory.
  check_root
  mkdir -p "$SLOTS"
  RUN_DIR=""
  while [ $k -lt 20 ]; do
    run_id="pr$pr-$(openssl rand -hex 2)"
    if mkdir "$ROOT/$run_id" 2>/dev/null; then RUN_DIR="$ROOT/$run_id"; break; fi
    k=$((k + 1))
  done
  [ -n "$RUN_DIR" ] || die "couldn't claim a run directory for PR #$pr; try again"
  ref="refs/pr-local-test/$run_id"
  cleanup_refs() { delete_refs "$ref"; }
  # An interrupt or set -e exit before state.json exists would otherwise leak the slot, run dir,
  # worktree and refs. Disarmed once the state is written.
  init_cleanup() {
    [ -z "$slot" ] || rm -rf "${SLOTS:?}/$slot"
    git -C "$MAIN" worktree remove --force "$RUN_DIR/wt" 2>/dev/null || true
    git -C "$MAIN" worktree prune 2>/dev/null || true
    rm -rf "$RUN_DIR"
    cleanup_refs
  }
  trap init_cleanup EXIT
  k=0

  local refspecs=("+refs/pull/$pr/head:$ref" "+refs/heads/$base_ref:$ref-base" "+refs/heads/main:$ref-main")
  git -C "$MAIN" fetch -q --no-tags "$repo_url" "${refspecs[@]}" \
    || git -C "$MAIN" fetch -q --no-tags "$repo_url" "${refspecs[@]}" \
    || die "fetch of PR #$pr failed"
  local pr_sha base_sha merge_base
  pr_sha=$(git -C "$MAIN" rev-parse "$ref")
  [ "$pr_sha" = "$head_oid" ] \
    || die "PR #$pr changed while it was being read: GitHub reported $head_oid, then sent $pr_sha; run init again"
  base_sha=$(git -C "$MAIN" rev-parse "$ref-base")
  merge_base=$(git -C "$MAIN" merge-base "$pr_sha" "$base_sha")
  require_known_commits "$pr_sha" "$(git -C "$MAIN" rev-parse "$ref-main")" "" "$approved"

  # The sandbox relies on per-checkout ports (local:setup --slot support).
  if ! git -C "$MAIN" cat-file -e "$pr_sha:scripts/lib/local-ports.sh" 2>/dev/null; then
    cleanup_refs
    echo "NEEDS_UPDATE_BRANCH=1"
    exit 5
  fi

  local node_v node_note node_bin pnpm_dir
  resolve_node "$pr_sha" || { cleanup_refs; exit 3; }
  node_v=$NODE_V node_note=$NODE_NOTE node_bin=$NODE_BIN pnpm_dir=$PNPM_DIR

  # Port block: slot k owns 41000+20k .. +19. mkdir is the atomic claim. The run dir exists
  # first, so `list` never mistakes a fresh claim for a stale one.
  mkdir -p "$RUN_DIR/logs" "$RUN_DIR/evidence" "$RUN_DIR/keys" "$RUN_DIR/jar"
  chmod 700 "$RUN_DIR/keys"
  while [ $k -lt 20 ]; do
    if mkdir "$SLOTS/$k" 2>/dev/null; then
      base=$((41000 + k * 20)); ok=1
      for e in $PORTMAP; do
        if listening $((base + ${e##*:})); then ok=0; break; fi
      done
      if [ $ok = 1 ]; then echo "$run_id" >"$SLOTS/$k/run"; slot=$k; break; fi
      rmdir "$SLOTS/$k"
    fi
    k=$((k + 1))
  done
  [ -n "$slot" ] || { rm -rf "$RUN_DIR"; cleanup_refs; die "no free port block (20 runs active, or ports 41000-41399 busy)"; }
  base=$((41000 + slot * 20))

  git -C "$MAIN" worktree add -q --detach "$RUN_DIR/wt" "$pr_sha" >/dev/null 2>&1 \
    || { rm -rf "${SLOTS:?}/$slot" "$RUN_DIR"; cleanup_refs; die "git worktree add failed"; }

  # The run's ports, in the file `pnpm local:setup --slot N` would write. A fork can track `.env`
  # as a symlink, so drop whatever the checkout put there instead of writing through it.
  local project="prt-$run_id" ports="{}"
  rm -rf "$RUN_DIR/wt/.env"
  {
    echo "COMPOSE_PROJECT_NAME=$project"
    echo "F3_CONTAINER_PREFIX=$project"
    for e in $PORTMAP; do echo "${e%%:*}=$((base + ${e##*:}))"; done
  } >"$RUN_DIR/wt/.env"
  for e in $PORTMAP; do
    a=${e#*:}
    ports=$(jq --arg k "${a%%:*}" --argjson v $((base + ${e##*:})) '. + {($k): $v}' <<<"$ports")
  done

  # Without CLAUDE_PID the caller is a throwaway shell, so the owner is unknown, not gone.
  local owner_pid="${CLAUDE_PID:-}" owner_cmd="" active
  [ -z "$owner_pid" ] || owner_cmd=$(ps -o command= -p "$owner_pid" 2>/dev/null | cut -c1-200 || true)
  active=$(find "$SLOTS" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')

  jq -n \
    --arg run_id "$run_id" --argjson pr "$pr" --arg main "$MAIN" --arg wt "$RUN_DIR/wt" \
    --arg url "$(jq -r .url <<<"$info")" --arg pr_state "$(jq -r .state <<<"$info")" \
    --argjson cross "$(jq .isCrossRepository <<<"$info")" \
    --arg pr_sha "$pr_sha" --arg base_ref "$base_ref" --arg base_sha "$base_sha" --arg merge_base "$merge_base" \
    --argjson slot "$slot" --argjson ports "$ports" \
    --arg project "$project" --argjson keep "$keep" --arg node_v "$node_v" --arg node_note "$node_note" \
    --arg path_prefix "$node_bin:$pnpm_dir" --arg owner_pid "$owner_pid" --arg owner_cmd "$owner_cmd" \
    --arg ref "$ref" --arg repo_url "$repo_url" --arg t "$(now)" \
    '{run_id:$run_id, pr:$pr, url:$url, repo_url:$repo_url, pr_state:$pr_state, cross_repo:$cross, own:true, main:$main, wt:$wt,
      pr_sha:$pr_sha, tested_sha:$pr_sha, base_ref:$base_ref, base_sha:$base_sha, merge_base:$merge_base,
      git_ref:$ref, slot:$slot, ports:$ports,
      compose_project:$project, keep:$keep, node_version:$node_v, node_note:$node_note,
      path_prefix:$path_prefix, owner_pid:$owner_pid, owner_cmd:$owner_cmd,
      phase:"init", servers:[], db_mode:null, created_at:$t, updated_at:$t}' \
    >"$RUN_DIR/state.json"
  trap - EXIT

  echo "RUN_DIR=$RUN_DIR"
  echo "WT=$RUN_DIR/wt"
  echo "PR_SHA=$pr_sha"
  echo "BASE=$base_ref ($base_sha), MERGE_BASE=$merge_base"
  echo "PR_STATE=$(jq -r .state <<<"$info")"
  echo "NODE=$node_v ($node_bin)${node_note:+ — $node_note}"
  echo "PORT_BLOCK=$base"
  echo "ACTIVE_RUNS=$active"
  echo "KEEP=$keep"
}

# --------------------------------------------------------------------------- setup
# Lefthook's install script writes the hooks that every checkout of this repository shares, so they
# would run this run's copy of Lefthook on the user's own commits. It skips that when CI is set,
# unless LEFTHOOK is 1 or true.
pnpm_install() {
  local sha; sha=$(git -C "$WT" rev-parse --short HEAD)
  (cd "$WT" && env -u LEFTHOOK CI=true pnpm install --frozen-lockfile) >"$RUN_DIR/logs/install-$sha.log" 2>&1 \
    || { tail -30 "$RUN_DIR/logs/install-$sha.log"; die "pnpm install failed at $sha"; }
}

# The worktree is disposable: edits the run itself made (uv.lock, coverage thresholds) are dropped.
# The run's root .env (its ports and project) survives the checkout even if the PR tracks a `.env`.
checkout_wt() {
  local dirty env_keep
  dirty=$(git -C "$WT" status --porcelain --untracked-files=no | grep -v ' \.env$' || true)
  [ -z "$dirty" ] || echo "DISCARDED_LOCAL_CHANGES: $(printf '%s' "$dirty" | tr '\n' ' ')"
  env_keep=$(mktemp "$RUN_DIR/.env.XXXXXX")
  cp "$WT/.env" "$env_keep"
  git -C "$WT" checkout -q -f --detach "$1"
  rm -rf "$WT/.env"
  mv "$env_keep" "$WT/.env"
}

# The exit code misses some migrator failures, so also compare applied rows with the journal.
check_migrations() {
  local label="$1" log="$2" want table have
  want=$(jq '.entries | length' "$WT/packages/db/drizzle/meta/_journal.json")
  table=$(docker exec "$(pg_container)" psql -U f3local -d f3nation -At -c \
    "select table_name from information_schema.tables where table_schema='drizzle' and table_name like '__drizzle_migrations%' order by 1 limit 1")
  have=0
  [ -z "$table" ] || have=$(docker exec "$(pg_container)" psql -U f3local -d f3nation -At -c "select count(*) from drizzle.\"$table\"")
  if [ "$have" != "$want" ]; then
    tail -25 "$log"
    die "migrations ($label): $have applied, journal has $want — see $log"
  fi
  echo "MIGRATED($label)=$have/$want"
}

local_setup() {
  local label="$1" log="$RUN_DIR/logs/local-setup-$1.log"
  (cd "$WT" && pnpm local:setup) >"$log" 2>&1 \
    || { tail -30 "$log"; die "pnpm local:setup failed ($label) — see $log"; }
  check_migrations "$label" "$log"
}

migrate() {
  local label="$1" log="$RUN_DIR/logs/migrate-$1.log"
  (cd "$WT" && pnpm db:migrate:local) >"$log" 2>&1 \
    || { tail -25 "$log"; die "pnpm db:migrate:local failed ($label) — see $log"; }
  check_migrations "$label" "$log"
}

cmd_setup() {
  load "$1"; shift
  local at_base=false a
  for a in "$@"; do case "$a" in --at-base) at_base=true ;; *) die "unknown flag $a" ;; esac; done
  local pr_sha merge_base pending base_sha=""
  pending=$(st '.update_pending // empty')
  if [ -n "$pending" ]; then
    # An update that failed partway left the run at that revision, so rebuild there.
    pr_sha=$pending
    base_sha=$(git -C "$MAIN" rev-parse "$(st .git_ref)-base")
    merge_base=$(git -C "$MAIN" merge-base "$pr_sha" "$base_sha")
  else
    pr_sha=$(st .tested_sha); merge_base=$(st .merge_base)
  fi
  if $at_base && ! git -C "$WT" cat-file -e "$merge_base:scripts/lib/local-ports.sh" 2>/dev/null; then
    die "the PR's merge base predates per-checkout ports; use plain setup, or ask the author to update the branch"
  fi
  if $at_base; then
    # Seed at the PR's starting point, then apply its migrations on top.
    checkout_wt "$merge_base"
    pnpm_install; local_setup base
    checkout_wt "$pr_sha"
    pnpm_install
    migrate pr
    # Start what the PR's docker-compose.yml adds (auth2, when the base predates it) without
    # recreating the base's containers or their data.
    (cd "$WT" && docker compose -f docker-compose.yml up -d --no-recreate) >"$RUN_DIR/logs/compose-pr.log" 2>&1 \
      || { tail -20 "$RUN_DIR/logs/compose-pr.log"; die "docker compose up failed for the PR's services — see $RUN_DIR/logs/compose-pr.log"; }
    # The app .env files came from the base's templates; re-running local:setup would re-seed.
    local tpl; tpl=$(git -C "$WT" diff --name-only "$merge_base" "$pr_sha" -- '*.env.example' | tr '\n' ' ')
    [ -z "$tpl" ] || echo "ENV_TEMPLATES_CHANGED=${tpl% }"
  else
    pnpm_install; local_setup pr
  fi
  [ "$(git -C "$WT" rev-parse HEAD)" = "$pr_sha" ] || die "worktree not back on $pr_sha"

  # The examples' Maps key is a placeholder; carry the user's over (only that).
  local dir line copied=""
  for dir in apps/map apps/admin; do
    [ -f "$MAIN/$dir/.env" ] && [ -f "$WT/$dir/.env" ] || continue
    while IFS= read -r line; do
      sed -i.prtbak "/^${line%%=*}=/d" "$WT/$dir/.env" && rm -f "$WT/$dir/.env.prtbak"
      # Some examples don't end with a newline.
      [ -z "$(tail -c1 "$WT/$dir/.env")" ] || echo >>"$WT/$dir/.env"
      printf '%s\n' "$line" >>"$WT/$dir/.env"
      copied="$copied $dir:${line%%=*}"
    done < <(grep -E '^(F3_|NEXT_PUBLIC_)GOOGLE_API_KEY=' "$MAIN/$dir/.env" | grep -v 'your-google-maps-api-key-here' || true)
  done
  if [ -n "$copied" ]; then echo "MAPS_KEY=${copied# }"; else echo "MAPS_KEY=none (the Map needs one; see reference.md)"; fi

  local i=0
  until curl -sf "http://localhost:$(port mailpit)/api/v1/messages" >/dev/null 2>&1; do
    [ $i -lt 60 ] || die "Mailpit not answering on $(port mailpit)"
    sleep 2; i=$((i + 2))
  done
  if [ -n "$pending" ]; then
    st_set --arg n "$pending" --arg b "$base_sha" --arg mb "$merge_base" \
      '.tested_sha = $n | .pr_sha = $n | .base_sha = $b | .merge_base = $mb | del(.update_pending)'
  fi
  st_set --arg m "$($at_base && echo at-base || echo fresh)" '.db_mode = $m | .phase = "ready"'
  echo "READY: Postgres localhost:$(port postgres), Mailpit http://localhost:$(port mailpit), project $PROJECT"
}

# --------------------------------------------------------------------------- servers
# Prints start script $1 changed to listen on port $2, so a run never collides with another
# checkout. `serve` listens on every network interface unless it is given an address, so it always
# gets the loopback one.
start_command() {
  local cmd
  if [[ "$1" =~ (^|[^[:alnum:]_.-])serve([^[:alnum:]_.-]|$) ]]; then
    serve_command "$1" "$2"
    return
  fi
  cmd=$(printf '%s' "$1" | sed -E "s/(^|[[:space:]])(-p|--port)([[:space:]]+|=)[^[:space:]]+/\\1\\2 $2/") || return 1
  if [ "$cmd" = "$1" ] && [[ "$1" == *"next "* ]]; then cmd="$1 -p $2"; fi
  printf '%s\n' "$cmd"
}

# Accepts only settings, a known launcher, `serve` and plain arguments. In any other script the
# address could go to the wrong program, or a second server could be left without one. `pnpm serve`
# and `pnpm with-env serve` are refused because each can run a package script, which may bring an
# address of its own or drop this one. So is a version, as in `serve@14`: when its port is taken,
# `serve` moves to another one, and some versions then listen everywhere.
serve_command() {
  local safe='[A-Za-z0-9_./:=@-]' port="$2" form cmd word args=() kept=""
  form="^(([A-Za-z_][A-Za-z0-9_]*=$safe* +)*((npx|pnpm exec) +)?([A-Za-z0-9_./-]*/)?serve)(( +$safe+)*)\$"
  [[ "$1" =~ $form ]] || return 1
  cmd="${BASH_REMATCH[1]}"
  read -ra args <<<"${BASH_REMATCH[6]}" || return 1
  # It opens every address it is given, so all of them are left out before the run's one is added.
  set -- ${args[@]+"${args[@]}"}
  while [ $# -gt 0 ]; do
    word="$1"; shift
    case "$word" in
      -l | --listen | -p | --port) [ $# -gt 0 ] && [[ "$1" != -* ]] || return 1; shift ;;
      --listen=* | --port=* | -l=* | -p=*) ;;
      --?* | -[A-Za-z] | [!-]*) kept="$kept $word" ;;
      *) return 1 ;; # such as -sl, which is -s and -l in one
    esac
  done
  printf '%s\n' "$cmd -l tcp://127.0.0.1:$port$kept"
}

cmd_serve() {
  load "$1"
  local app="${2:-}" mode="${3:-dev}" restart=false
  [ -n "$app" ] || die "usage: serve <run-dir> <app> [dev|start] [--restart]"
  case "$mode" in dev | start) ;; --restart) mode=dev; restart=true ;; *) die "mode must be dev or start" ;; esac
  [ "${4:-}" = "--restart" ] && restart=true
  case " $APPS " in *" $app "*) ;; *) die "unknown app '$app' (one of: $APPS)" ;; esac
  local dir="$WT/apps/$app" p pkg script cmd log pgid started
  p=$(port "$app")
  # A checkout from before apps/identity existed has the sign-in app in apps/auth; a leftover .env
  # can keep an empty apps/identity folder, so look for the package. When its
  # docker-compose.yml doesn't run auth2 either, that app is auth2 itself and listens on F3_AUTH_PORT.
  if [ "$app" = identity ] && [ ! -f "$dir/package.json" ]; then
    dir="$WT/apps/auth"
    if ! docker_auth2; then p=$(port auth2); fi
  fi
  if [ "$(jq -r --arg a "$app" '[.servers[] | select(.app == $a)] | length' "$RUN_DIR/state.json")" != 0 ]; then
    $restart || die "$app already started; pass --restart"
    stop_or_die "$app"
  fi
  pkg=$(jq -r .name "$dir/package.json")
  script=$(jq -r --arg m "$mode" '.scripts[$m] // empty' "$dir/package.json")
  [ -n "$script" ] || die "$pkg has no '$mode' script"
  log="$RUN_DIR/logs/$app.log"
  ! listening "$p" || die "port $p is already in use (lsof -nP -iTCP:$p -sTCP:LISTEN); not starting $app"
  if [ "$mode" = dev ]; then
    # dev scripts read F3_<APP>_PORT (and the API reads PORT) from the run's env.
    cmd="pnpm run dev"
  else
    (cd "$WT" && pnpm --filter "$pkg" build) >"$RUN_DIR/logs/$app-build.log" 2>&1 \
      || { tail -30 "$RUN_DIR/logs/$app-build.log"; die "$app build failed"; }
    cmd=$(start_command "$script" "$p") || die "couldn't set the port in $app's start script: $script"
    # A build takes long enough for another program to take the port.
    ! listening "$p" || die "port $p is already in use (lsof -nP -iTCP:$p -sTCP:LISTEN); not starting $app"
  fi
  export PRT_CMD="$cmd"
  pgid=$(cd "$dir" && PORT=$p bash -c 'set -m; nohup pnpm exec sh -c "$PRT_CMD" >"$0" 2>&1 </dev/null & echo $!' "$log")
  started=$(proc_start "$pgid")
  st_set --arg a "$app" --argjson port "$p" --arg m "$mode" --argjson g "$pgid" --arg s "$started" --arg l "$log" --arg c "$cmd" \
    '.servers += [{app:$a, port:$port, mode:$m, pgid:$g, started:$s, log:$l, command:$c}] | .phase = "testing"'
  local i limit="${PRT_START_SECONDS:-240}" # PRT_START_SECONDS is a test hook
  local end=$((SECONDS + limit)) # the port checks take time too
  until listening "$p"; do
    group_alive "$pgid" || { tail -30 "$log"; die "$app exited before listening — see $log"; }
    # It may be up on another port.
    [ "$SECONDS" -lt "$end" ] || { stop_or_die "$app"; tail -30 "$log" || true; die "$app not listening on $p after ${limit}s, so it was stopped"; }
    sleep 2
  done
  # Retry, because a listener can end between being listed and having its parents checked.
  i=0
  until group_listens "$pgid" "$p"; do
    i=$((i + 1))
    [ $i -lt 3 ] || { stop_or_die "$app"; die "couldn't confirm that $app is the only program on port $p, so it was stopped"; }
    sleep 0.5
  done
  echo "SERVING $app ($mode) at http://localhost:$p  pgid=$pgid  log=$log"
}

# Does the checkout run auth2 in Docker? (Not before docker-compose.yml gained the service.)
docker_auth2() { grep -q '^  auth2:' "$WT/docker-compose.yml" 2>/dev/null; }

proc_start() { ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//; s/ *$//'; }

# Is `-<group>` or `<pid>` $1 still the one that started at $2? 0 yes, 1 no, 2 can't tell. A saved
# number can be reused by an unrelated program, so its start time must match. A group outliving its
# leader can only be the original one: the kernel doesn't reuse a pid that is still a process group id.
same_target() {
  local pid="${1#-}" want="$2" have
  have=$(proc_start "$pid") || have=""
  if [ -n "$have" ]; then
    [ "$have" = "$want" ] || return 1
  elif kill -0 -- "$pid" 2>/dev/null; then
    return 2
  else
    case "$1" in -*) ;; *) return 1 ;; esac
  fi
}

# What group $1's programs started outside that group, as `pnpm exec` does: a `<pid>` and its start
# time per line. Only parents that are all still running show that, so any other program in the same
# groups is listed as `?<pid>`.
started_outside() {
  local table
  table=$(ps -Ao pid=,ppid=,pgid=,lstart=) && [ -n "$table" ] || return 1
  awk -v g="$1" '
    function ours(p,  i) {
      for (i = 0; i < NR && p > 1 && (p in group); i++) {
        if (group[p] == g) return 1
        p = parent[p]
      }
      return 0
    }
    {
      pid = $1; parent[pid] = $2; group[pid] = $3
      sub(/^ *[0-9]+ +[0-9]+ +[0-9]+ +/, ""); sub(/ +$/, ""); started[pid] = $0
    }
    END {
      for (p in group) if (group[p] != g && ours(p)) { mine[p] = 1; joined[group[p]] = 1; print p "\t" started[p] }
      for (p in group) if ((group[p] in joined) && !(p in mine)) print "?" p "\t" started[p]
    }' <<<"$table"
}
# Stops `-<group>` or `<pid>` $1 if it still is the one that started at $2.
stop_target() {
  local signal i same
  for signal in TERM KILL; do
    kill -0 -- "$1" 2>/dev/null || return 0
    # Checked before each signal: the number can be reused while the first one is waited on.
    same=0
    same_target "$1" "$2" || same=$?
    [ "$same" != 1 ] || echo "SKIPPED $(target_name "$1"): it no longer matches the process this run started" >&2
    [ "$same" = 0 ] || return 0
    kill "-$signal" -- "$1" 2>/dev/null || true
    i=0
    while kill -0 -- "$1" 2>/dev/null && [ $i -lt 10 ]; do sleep 1; i=$((i + 1)); done
  done
}
target_name() { case "$1" in -*) echo "process group ${1#-}" ;; *) echo "process $1" ;; esac; }
left_running() {
  local look="ps -o pid,ppid,pgid,command -p $1"
  case "$1" in -*) look="pgrep -lg ${1#-}" ;; esac
  echo "LEFT RUNNING $(target_name "$1"): couldn't stop it, or confirm that this run started it. To look at it: $look" >&2
}

# Stops app $1 and the programs that it verifiably started. LEFT is then whatever else may be this
# run's and still runs. It is named, and stays in the app's record so a later stop names it again.
# UNSAVED is $1 if the record couldn't be updated.
LEFT="" UNSAVED=""
stop_app() {
  local app="$1" g started target found="" same=0
  LEFT="" UNSAVED=""
  IFS=$'\t' read -r g started < <(jq -r --arg a "$app" '.servers[] | select(.app == $a) | [.pgid, .started // ""] | @tsv' "$RUN_DIR/state.json") || return 0
  # Listed first: once a parent ends, nothing shows what it started.
  if group_alive "$g"; then
    same_target "-$g" "$started" || same=$?
    if [ "$same" = 2 ] || { [ "$same" = 0 ] && ! found=$(started_outside "$g"); }; then
      LEFT="-$g"
      left_running "$LEFT"
      return 0
    fi
  fi
  found=$(printf '%s\n' "-$g"$'\t'"$started" "$found" "$(jq -r --arg a "$app" '.servers[] | select(.app == $a) | .left // empty' "$RUN_DIR/state.json")" \
    | awk 'NF { key = $0; sub(/^\?/, "", key); if (!seen[key]++) print }')
  while IFS=$'\t' read -r target started; do
    case "$target" in "" | \?*) ;; *) stop_target "$target" "$started" ;; esac
  done <<<"$found"
  while IFS=$'\t' read -r target started; do
    target="${target#\?}"
    { [ -n "$target" ] && kill -0 -- "$target" 2>/dev/null; } || continue
    same=0
    same_target "$target" "$started" || same=$?
    [ "$same" != 1 ] || continue
    LEFT="$LEFT?$target"$'\t'"$started"$'\n'
    left_running "$target"
  done <<<"$found"
  if [ -n "$LEFT" ]; then
    st_set --arg a "$app" --arg l "$LEFT" '(.servers[] | select(.app == $a)).left = $l' || UNSAVED="$app"
  else
    st_set --arg a "$app" '.servers |= map(select(.app != $a))' || UNSAVED="$app"
  fi
  [ -z "$UNSAVED" ] || echo "NOT SAVED $app: couldn't record the result of stopping it" >&2
}
stop_or_die() {
  stop_app "$1"
  [ -z "$LEFT" ] || die "$1 may not have stopped completely; see what was left running above"
  [ -z "$UNSAVED" ] || die "the run's state couldn't be updated"
}

cmd_stop() { load_run "$1"; stop_or_die "${2:?app}"; echo "STOPPED ${2}"; }

# --------------------------------------------------------------------------- helpers
cmd_exec() {
  load "$1"; shift
  [ "${1:-}" = "--" ] && shift
  cd "$WT" && exec "$@"
}

cmd_psql() {
  load_run "$1"; shift
  # The container comes from the run's own Compose file, so its psql may be someone else's program.
  require_own_run
  local cid; cid=$(pg_container); [ -n "$cid" ] || die "Postgres isn't up; run setup"
  exec docker exec -i "$cid" psql -U f3local -d f3nation -v ON_ERROR_STOP=1 "$@"
}

cmd_info() {
  load_run "$1"
  jq -r '"run \(.run_id)  PR #\(.pr)  phase=\(.phase)  keep=\(.keep)  tested=\(.tested_sha[0:9])  db=\(.db_mode)",
         "worktree \(.wt)",
         (.ports | to_entries[] | "  \(.key): \(.value)")' "$RUN_DIR/state.json"
  jq -r '.servers[] | "\(.app) \(.port) \(.pgid)"' "$RUN_DIR/state.json" | while read -r a p g; do
    if group_alive "$g" && listening "$p"; then echo "  server $a http://localhost:$p up"; else echo "  server $a http://localhost:$p DOWN"; fi
  done
}

# New keys in a changed .env.example are added to the generated .env (never reseeding it); a
# changed template is reported so the caller can look at values the run keeps.
refresh_env() {
  local old="$1" new="$2" f env fresh line key added="" changed=""
  for f in $(git -C "$WT" diff --name-only --diff-filter=AM "$old" "$new" -- '*.env.example'); do
    [ "$f" != .env.example ] || continue # the root .env is the run's own
    changed="$changed $f"
    env="$WT/${f%.example}"
    { [ -f "$env" ] && [ ! -L "$env" ]; } || continue
    fresh=$(mktemp "$RUN_DIR/.newenv.XXXXXX")
    while IFS= read -r line; do
      key=${line%%=*}
      grep -q "^${key}=" "$env" && continue
      printf '%s\n' "$line" >>"$fresh"
      added="$added ${f%.example}:$key"
    done < <(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$WT/$f" || true)
    if [ -s "$fresh" ]; then
      # Same port rewrite local:setup applies, with this run's ports (exported by load).
      (cd "$WT" && . scripts/lib/local-ports.sh && rewrite_env_ports "$fresh")
      [ -z "$(tail -c1 "$env")" ] || echo >>"$env"
      cat "$fresh" >>"$env"
    fi
    rm -f "$fresh"
  done
  [ -z "$added" ] || echo "ENV_KEYS_ADDED=${added# }"
  [ -z "$changed" ] || echo "ENV_TEMPLATES_CHANGED=${changed# }"
}

cmd_update() {
  load "$1"; shift
  local approved="" a
  while [ $# -gt 0 ]; do
    case "$1" in
      --approved) approved="${2:-}"; [ -n "$approved" ] || die "--approved needs the approved head's full sha"; shift 2 ;;
      *) die "unknown flag $1" ;;
    esac
  done
  local ref old new apps base_ref base_sha merge_base pending repo_url
  repo_url=$(st '.repo_url // empty')
  [ -n "$repo_url" ] || die "this run doesn't record the PR's repository; remove it with: down $RUN_DIR"
  ref=$(st .git_ref); old=$(st .tested_sha); base_ref=$(st .base_ref)
  git -C "$MAIN" fetch -q --no-tags "$repo_url" "+refs/pull/$(st .pr)/head:$ref" "+refs/heads/$base_ref:$ref-base" "+refs/heads/main:$ref-main" || die "fetch failed"
  new=$(git -C "$MAIN" rev-parse "$ref")
  # An unfinished update leaves the checkout and database somewhere past $old, so the head
  # matching $old no longer means there is nothing to do.
  pending=$(st '.update_pending // empty')
  if [ "$new" = "$old" ] && [ -z "$pending" ]; then echo "NO_NEW_COMMITS ($old)"; return 0; fi
  require_known_commits "$new" "$(git -C "$MAIN" rev-parse "$ref-main")" "$old" "$approved"
  base_sha=$(git -C "$MAIN" rev-parse "$ref-base")
  merge_base=$(git -C "$MAIN" merge-base "$new" "$base_sha")
  # The new commit may need another Node; stop before touching the run if it isn't installed.
  resolve_node "$new" || exit 3
  apps=$(jq -r '[.servers[].app] | join(" ")' "$RUN_DIR/state.json")
  for a in $apps; do stop_or_die "$a"; done
  checkout_wt "$new"
  # The new commit's templates may name variables the run was loaded without.
  isolate_env
  PATH="$NODE_BIN:$PNPM_DIR:$PATH"
  st_set --arg p "$NODE_BIN:$PNPM_DIR" --arg v "$NODE_V" --arg nn "$NODE_NOTE" '.path_prefix = $p | .node_version = $v | .node_note = $nn'
  # The tested revision advances only once install and migrations succeed, so a retry at the
  # same head repeats the preparation instead of reporting NO_NEW_COMMITS.
  st_set --arg n "$new" '.update_pending = $n | .phase = "update_incomplete"'
  pnpm_install
  refresh_env "$old" "$new"
  # Appending a migration also rewrites the journal; only a change to earlier entries needs a rebuild.
  local journal=packages/db/drizzle/meta/_journal.json
  # A pending commit other than this one may have applied migrations to the database before it failed.
  if [ -n "$pending" ] && [ "$pending" != "$new" ] \
    && [ -n "$(git -C "$WT" diff --name-only "$old" "$pending" -- "$journal")" ]; then
    echo "EXISTING_MIGRATIONS_CHANGED: the abandoned update to $pending may have migrated the database; rebuild it with down-db, then setup"
  elif [ -n "$(git -C "$WT" diff --name-only --diff-filter=MDR "$old" "$new" -- 'packages/db/drizzle/*.sql' 'packages/db/drizzle/meta/*_snapshot.json')" ] \
    || ! jq -e --slurpfile o <(git -C "$WT" show "$old:$journal") \
      '.entries[:($o[0].entries | length)] == $o[0].entries' "$WT/$journal" >/dev/null 2>&1; then
    echo "EXISTING_MIGRATIONS_CHANGED: rebuild the database with down-db, then setup"
  elif [ -n "$(git -C "$WT" diff --name-only "$old" "$new" -- "$journal")" ]; then
    migrate update
  fi
  st_set --arg n "$new" --arg b "$base_sha" --arg m "$merge_base" \
    '.tested_sha = $n | .pr_sha = $n | .base_sha = $b | .merge_base = $m | del(.update_pending) | .phase = "ready"'
  echo "UPDATED $old -> $new"
  echo "MERGE_BASE=$merge_base"
  git -C "$WT" diff --stat "$old" "$new" | tail -1
  echo "STOPPED_SERVERS=$apps (restart the ones you need with serve)"
}

docker_cleanup() {
  local ids
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")
  # shellcheck disable=SC2086 # one argument per id
  [ -z "$ids" ] || docker rm -f -v $ids >/dev/null
  ids=$(docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT")
  # shellcheck disable=SC2086 # one argument per id
  [ -z "$ids" ] || docker volume rm $ids >/dev/null
  ids=$(docker network ls -q --filter "label=com.docker.compose.project=$PROJECT")
  # shellcheck disable=SC2086 # one argument per id
  [ -z "$ids" ] || docker network rm $ids >/dev/null
}

cmd_down_db() {
  load_run "$1"
  docker info >/dev/null 2>&1 || die "Docker isn't running; start it, then run down-db again"
  docker_cleanup
  st_set '.db_mode = null'
  echo "DB_REMOVED (rebuild with setup)"
}

# --------------------------------------------------------------------------- down
cmd_down() {
  local keep_drafts=false
  [ "${2:-}" = "--keep-drafts" ] && keep_drafts=true
  RUN_DIR="${1%/}"
  [[ "$RUN_DIR" =~ $RUN_DIR_RE ]] || die "not a run dir: '$RUN_DIR'"
  check_root
  [ -f "$RUN_DIR/state.json" ] || { rm -rf "$RUN_DIR"; echo "REMOVED (no state)"; return 0; }
  WT=$(st .wt); MAIN=$(st .main); PROJECT=$(st .compose_project)

  local app pid p ports left="" unstopped="" unsaved="" named="" pat
  pat="pr-local-test/$(st .run_id)/wt/"
  ports=$(jq -r '.servers[].port' "$RUN_DIR/state.json")
  for app in $(jq -r '.servers[].app' "$RUN_DIR/state.json"); do
    stop_app "$app"
    [ -z "$LEFT" ] || { unstopped="$unstopped $app"; named="$named$LEFT"; }
    unsaved="$unsaved$UNSAVED"
  done
  # A program that names this run's checkout may be left over from the run, or may be the user's own
  # editor, so it is named and never stopped.
  sleep 1
  for pid in $(pgrep -f "$pat" 2>/dev/null || true); do
    case "$(ps -o command= -p "$pid" 2>/dev/null)" in *"$pat"*) ;; *) continue ;; esac
    ! grep -q "^?$pid"$'\t' <<<"$named" || continue
    left_running "$pid"
    case "$unstopped" in *" unidentified") ;; *) unstopped="$unstopped unidentified" ;; esac
  done
  for p in $ports; do listening "$p" && left="$left $p"; done
  if [ -n "$unstopped" ]; then
    echo "SERVERS_LEFT$unstopped (cleanup is incomplete: name what was left running above to the user; still listening:${left:- none})"
  elif [ -n "$left" ]; then
    echo "SERVERS_STOPPED (still listening:$left, not in this run's process groups; name them to the user)"
  else
    echo "SERVERS_STOPPED"
  fi

  local docker_ok=true
  if docker info >/dev/null 2>&1; then
    docker_cleanup
    echo "DOCKER_REMOVED project=$PROJECT remaining=$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" | wc -l | tr -d ' ')"
  else
    docker_ok=false
    echo "DOCKER_SKIPPED project=$PROJECT (Docker isn't running; start it and run down again)"
  fi

  if [ -e "$MAIN/.git" ]; then
    git -C "$MAIN" worktree remove --force "$WT" 2>/dev/null || true
    git -C "$MAIN" worktree prune
    local ref; ref=$(st .git_ref)
    delete_refs "$ref"
  fi
  rm -rf "$WT"
  echo "WORKTREE_REMOVED"

  local slot; slot=$(st .slot)
  if [ "$(cat "$SLOTS/$slot/run" 2>/dev/null)" = "$(st .run_id)" ]; then
    rm -rf "${SLOTS:?}/$slot"
    echo "PORTS_RELEASED block=$((41000 + slot * 20))"
  fi

  # Keep the run listed so a second down can remove its containers and volumes.
  if ! $docker_ok; then
    st_set '.phase = "docker_pending"'
    exit 1
  fi

  if $keep_drafts; then
    rm -rf "$RUN_DIR/logs" "$RUN_DIR/keys" "$RUN_DIR/jar"
    st_set '.phase = "torn_down"'
    echo "KEPT_DRAFTS=$RUN_DIR"
  else
    rm -rf "$RUN_DIR"
    rmdir "$SLOTS" "$ROOT" 2>/dev/null || true
    echo "RUN_DIR_REMOVED"
  fi
  [ -z "$unstopped$unsaved" ]
}

# --------------------------------------------------------------------------- list
cmd_list() {
  local d s owner alive servers containers
  check_root
  mkdir -p "$SLOTS"
  for s in "$SLOTS"/*; do
    [ -d "$s" ] || continue
    if [ -f "$s/run" ]; then
      [ -d "$ROOT/$(cat "$s/run")" ] || rm -rf "$s"
    elif [ -n "$(find "$s" -maxdepth 0 -mmin +5)" ]; then rm -rf "$s"; fi
  done
  printf '%-14s %-6s %-14s %-5s %-8s %-8s %-10s %s\n' RUN PR PHASE KEEP OWNER SERVERS CONTAINERS REPO
  for d in "$ROOT"/pr*-*; do
    [ -f "$d/state.json" ] || continue
    owner=$(jq -r .owner_pid "$d/state.json")
    if [ -z "$owner" ]; then alive=unknown
    elif kill -0 "$owner" 2>/dev/null && [ "$(ps -o command= -p "$owner" | cut -c1-200)" = "$(jq -r .owner_cmd "$d/state.json")" ]; then alive=live
    else alive=gone; fi
    servers=0
    for s in $(jq -r '.servers[].pgid' "$d/state.json"); do group_alive "$s" && servers=$((servers + 1)); done
    containers=$(docker ps -q --filter "label=com.docker.compose.project=$(jq -r .compose_project "$d/state.json")" 2>/dev/null | wc -l | tr -d ' ') \
      || containers='?'
    printf '%-14s %-6s %-14s %-5s %-8s %-8s %-10s %s\n' "$(jq -r .run_id "$d/state.json")" "#$(jq -r .pr "$d/state.json")" \
      "$(jq -r .phase "$d/state.json")" "$(jq -r .keep "$d/state.json")" "$alive" "$servers" "$containers" "$(jq -r .main "$d/state.json")"
  done
}

# Sourcing the file (the tests do) defines the functions without running a command.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  cmd="${1:-}"; shift || true
  case "$cmd" in
    init) cmd_init "$@" ;; setup) cmd_setup "$@" ;;
    serve) cmd_serve "$@" ;; stop) cmd_stop "$@" ;; exec) cmd_exec "$@" ;; psql) cmd_psql "$@" ;;
    info) cmd_info "$@" ;; update) cmd_update "$@" ;; down-db) cmd_down_db "$@" ;;
    down) cmd_down "$@" ;; list) cmd_list ;;
    *) sed -n '2,17p' "$0"; exit 2 ;;
  esac
fi
