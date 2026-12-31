#!/usr/bin/env bash
# Regression tests for prt.sh, the pr-local-test sandbox helper. Runs it against a throwaway
# origin/clone with stubbed gh, node, pnpm and docker, and PRT_ROOT pointed at a temp directory,
# so no real PR, Docker daemon or /tmp/pr-local-test state is touched. Covers:
#   - init never writes through a PR-tracked `.env` symlink
#   - load() makes the run's env authoritative over inherited settings, commented template keys
#     included, and update re-applies that for the new commit's templates
#   - init and update fetch the PR from the repository its url names, whatever origin points at
#   - init refuses a PR the signed-in account didn't open, one from someone else's fork, and any
#     failed lookup, before creating anything
#   - init and update list commits this repository has no record of making here, and run them only when
#     --approved names the exact head
#   - init stops when the PR's head changes between the ownership check and the fetch
#   - setup, serve, exec, psql and update refuse a run with no recorded ownership; info and down still
#     work, and no command sources that run's .env
#   - a failed update is retried
#   - setup after a failed update rebuilds the pending revision, and the head returning to the
#     tested commit still repairs it
#   - init claims its run directory atomically, retrying a run-id collision
#   - check_migrations (applied vs journal), which programs stop signals, and serve's port-in-use refusal
#   - start_command's port rewrite, and that serve runs its result
# Missing prerequisites (jq, git, python3, lsof or ss) fail the test.
# Run directly: bash .agents/skills/pr-local-test/scripts/prt.test.sh
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
prt="$script_dir/prt.sh"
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

assert_contains() {
  local description="$1" needle="$2" haystack="$3"
  if [[ "$haystack" != *"$needle"* ]]; then
    echo "FAIL: ${description}"
    echo "  expected to contain: ${needle}"
    echo "  actual:              ${haystack}"
    failures=$((failures + 1))
  else
    echo "PASS: ${description}"
  fi
}

# A missing tool fails the test rather than skipping it, so the lint gate can't pass unchecked.
for tool in jq git python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "FAIL: $tool is required by this test" >&2; exit 1; }
done
command -v lsof >/dev/null 2>&1 || command -v ss >/dev/null 2>&1 || { echo "FAIL: lsof or ss is required by this test" >&2; exit 1; }

tmp_dir=""
listener_pid=""
cleanup() {
  [ -z "$listener_pid" ] || kill "$listener_pid" 2>/dev/null
  [ -z "$tmp_dir" ] || rm -rf "$tmp_dir"
}
trap cleanup EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/prt-test.XXXXXX")" || {
  echo "FAIL: could not create the test directory" >&2
  exit 1
}

export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export PRT_ROOT="$tmp_dir/root"

# --- a PR whose tree tracks `.env` as a symlink to a file outside the sandbox
victim="$tmp_dir/victim"
echo untouched >"$victim"
origin="$tmp_dir/origin"
git init -q "$origin"
git -C "$origin" symbolic-ref HEAD refs/heads/main
mkdir -p "$origin/scripts/lib" "$origin/packages/db/drizzle/meta" "$origin/apps/auth" "$origin/apps/map"
cp "$script_dir/../../../../scripts/lib/local-ports.sh" "$origin/scripts/lib/local-ports.sh"
echo 24.0.0 >"$origin/.nvmrc"
echo '{"entries":[{},{}]}' >"$origin/packages/db/drizzle/meta/_journal.json"
printf 'DATABASE_HOST=\nEMAIL_SERVER=\n' >"$origin/apps/auth/.env.example"
echo '{"name":"f3-map","scripts":{"dev":"true"}}' >"$origin/apps/map/package.json"
echo 'F3_CHANNEL=local' >"$origin/apps/map/.env.example"
ln -s "$victim" "$origin/.env"
git -C "$origin" add -A
git -C "$origin" commit -q -m c1
c1="$(git -C "$origin" rev-parse HEAD)"
git -C "$origin" update-ref refs/pull/1/head "$c1"
git clone -q "$origin" "$tmp_dir/main"
# Later PR commits stay off main, so none of them counts as already merged.
git -C "$origin" checkout -q -b pr

# --- stubs
bin="$tmp_dir/bin"
mkdir "$bin"
cat >"$bin/node" <<'EOF'
#!/usr/bin/env bash
echo v24.0.0
EOF
cat >"$bin/pnpm" <<EOF
#!/usr/bin/env bash
[ ! -e "$tmp_dir/pnpm_probe" ] || echo "\${PROBE_KEY-unset}" >>"$tmp_dir/pnpm_probe"
[ "\$1" != install ] || echo "CI=\${CI-unset} LEFTHOOK=\${LEFTHOOK-unset}" >>"$tmp_dir/pnpm_install_env"
[ "\$1" != exec ] || printf '%s\n' "\${@: -1}" >>"$tmp_dir/pnpm_exec"
[ ! -e "$tmp_dir/pnpm_fail" ] || { echo "pnpm failed" >&2; exit 1; }
[ "\$1" != --filter ] || [ ! -e "$tmp_dir/on_build" ] || . "$tmp_dir/on_build"
[ "\$1" != exec ] || [ ! -e "$tmp_dir/on_exec" ] || . "$tmp_dir/on_exec"
EOF
# Listens on port $1. With a second argument it does so as another program, and returns.
cat >"$tmp_dir/listen.py" <<'EOF'
import os, socket, sys, time
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1])))
s.listen()
if len(sys.argv) > 2:
    if os.fork():
        os._exit(0)
    os.setsid()
    with open(sys.argv[2], "w") as f:
        f.write(str(os.getpid()))
time.sleep(60)
EOF
cat >"$bin/gh" <<EOF
#!/usr/bin/env bash
if [ "\$1" = api ]; then
  [ -z "\${PRT_TEST_LOGIN_FAIL-}" ] || exit 1
  echo "\${PRT_TEST_LOGIN-me}"
  exit 0
fi
[ -z "\${PRT_TEST_VIEW_FAIL-}" ] || exit 1
# A default with braces in it needs a variable: bash 3.2 keeps the backslash of an escaped one.
me='{"login":"me"}'
echo '{"state":"OPEN","headRefOid":"'"\${PRT_TEST_HEAD-\$(git -C "$origin" rev-parse refs/pull/1/head)}"'","baseRefName":"main","isCrossRepository":'"\${PRT_TEST_CROSS-true}"',"url":"'"\${PRT_TEST_URL-$origin/pull/1}"'","author":'"\${PRT_TEST_AUTHOR-\$me}"',"headRepositoryOwner":'"\${PRT_TEST_HEAD_OWNER-\$me}"'}'
EOF
cat >"$bin/curl" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat >"$bin/docker" <<EOF
#!/usr/bin/env bash
case "\$1" in
  ps) echo cid ;;
  exec) case "\$*" in *"select count"*) cat "$tmp_dir/applied" ;; *) echo __drizzle_migrations ;; esac ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$bin"/*
export PATH="$bin:$PATH"

# --- init: the checked-out `.env` symlink must not be written through
init_out="$(cd "$tmp_dir/main" && bash "$prt" init 1 2>&1)"
assert_eq "init succeeds" "0" "$?"
run="$(printf '%s\n' "$init_out" | sed -n 's/^RUN_DIR=//p')"
[ -n "$run" ] || {
  echo "FAIL: init did not print RUN_DIR" >&2
  exit 1
}
assert_eq "init leaves the symlink target untouched" "untouched" "$(cat "$victim")"
assert_eq "init replaces a tracked .env symlink with a regular file" "no" "$([ -L "$run/wt/.env" ] && echo yes || echo no)"
assert_contains "init writes the run's own .env" "COMPOSE_PROJECT_NAME=prt-" "$(cat "$run/wt/.env")"

# --- load: inherited connection settings must not leak into the run
env_out="$(DATABASE_HOST=remote EMAIL_SERVER=smtp://remote DATABASE_URL=postgres://remote KEEP_ME=1 \
  bash -c '. "$1"; load "$2"; echo "${DATABASE_HOST-unset}|${EMAIL_SERVER-unset}|${DATABASE_URL-unset}|${KEEP_ME-unset}|${F3_MAP_PORT-unset}"' _ "$prt" "$run")"
map_port="$(jq -r .ports.map "$run/state.json")"
assert_eq "load unsets inherited split DB/SMTP/URL settings and keeps unrelated vars" \
  "unset|unset|unset|1|$map_port" "$env_out"

# --- load: deliberate overrides listed in PRT_PASS survive; connection settings can't be passed
pass_out="$(F3_CHANNEL=staging F3_MAP_PORT=1234 PRT_PASS="F3_CHANNEL F3_MAP_PORT" \
  bash -c '. "$1"; load "$2"; echo "${F3_CHANNEL-unset}|$F3_MAP_PORT"' _ "$prt" "$run")"
assert_eq "PRT_PASS keeps an override, even over the run's own .env" "staging|1234" "$pass_out"
pass_out="$(F3_CHANNEL=staging bash -c '. "$1"; load "$2"; echo "${F3_CHANNEL-unset}"' _ "$prt" "$run")"
assert_eq "without PRT_PASS the inherited override is dropped" "unset" "$pass_out"
pass_out="$(PRT_PASS=DATABASE_HOST bash -c '. "$1"; load "$2"' _ "$prt" "$run" 2>&1)"
assert_eq "PRT_PASS refuses a connection setting" "1" "$?"
assert_contains "the refusal names the variable" "DATABASE_HOST is a connection setting" "$pass_out"

# --- a clone whose origin isn't the repository gh reads PRs from, such as a fork: that
# repository's own PR 1 is someone else's code, so it must never be what gets fetched
fork="$tmp_dir/fork"
git clone -q "$origin" "$fork"
git -C "$fork" branch -q main origin/main
git -C "$fork" commit -q --allow-empty -m foreign
foreign="$(git -C "$fork" rev-parse HEAD)"
git -C "$fork" update-ref refs/pull/1/head "$foreign"
git clone -q "$fork" "$tmp_dir/fork-main"
out="$(cd "$tmp_dir/fork-main" && bash "$prt" init 1 --approved "$foreign" 2>&1)"
assert_eq "init from a clone of a fork succeeds" "0" "$?"
fork_run="$(printf '%s\n' "$out" | sed -n 's/^RUN_DIR=//p')"
assert_contains "init fetches the PR from the repository its url names" "PR_SHA=$c1" "$out"
out="$(bash "$prt" update "$fork_run" --approved "$foreign" 2>&1)"
assert_contains "update fetches from that repository too" "NO_NEW_COMMITS ($c1)" "$out"
assert_eq "the fork's own PR is never fetched" "$c1" "$(git -C "$fork_run/wt" rev-parse HEAD)"
jq 'del(.repo_url)' "$fork_run/state.json" >"$tmp_dir/state.json" && mv "$tmp_dir/state.json" "$fork_run/state.json"
out="$(bash "$prt" update "$fork_run" 2>&1)"
assert_contains "update refuses a run that doesn't record the PR's repository" "doesn't record the PR's repository" "$out"
bash "$prt" down "$fork_run" >/dev/null 2>&1

# --- update: a commit made elsewhere runs only once the user has approved exactly that head
echo change >"$origin/README"
git -C "$origin" add -A
git -C "$origin" commit -q -m c2
c2="$(git -C "$origin" rev-parse HEAD)"
git -C "$origin" update-ref refs/pull/1/head "$c2"

out="$(bash "$prt" update "$run" 2>&1)"
assert_eq "an update with a commit made elsewhere exits 6" "6" "$?"
assert_contains "NEEDS_APPROVAL names the head" "NEEDS_APPROVAL=$c2" "$out"
assert_contains "it lists the commit" "$c2 t: c2" "$out"
assert_eq "nothing was checked out" "$c1" "$(git -C "$run/wt" rev-parse HEAD)"

out="$(bash "$prt" update "$run" --approved "$c1" 2>&1)"
assert_eq "an approval of a stale sha exits 6" "6" "$?"
assert_contains "a stale approval asks for the new head" "NEEDS_APPROVAL=$c2" "$out"

# --- update: a failed install keeps the run incomplete so the retry repeats it
touch "$tmp_dir/pnpm_fail"
out="$(bash "$prt" update "$run" --approved "$c2" 2>&1)"
assert_eq "update fails when install fails" "1" "$?"
assert_eq "failed update does not advance tested_sha" "$c1" "$(jq -r .tested_sha "$run/state.json")"
assert_eq "failed update records the pending revision" "$c2" "$(jq -r .update_pending "$run/state.json")"
assert_eq "failed update marks the phase incomplete" "update_incomplete" "$(jq -r .phase "$run/state.json")"

rm "$tmp_dir/pnpm_fail"
out="$(bash "$prt" update "$run" --approved "$c2" 2>&1)"
assert_eq "same-head retry repeats the preparation and succeeds" "0" "$?"
assert_contains "retry reports the update" "UPDATED $c1 -> $c2" "$out"
assert_eq "successful retry advances tested_sha" "$c2" "$(jq -r .tested_sha "$run/state.json")"
assert_eq "successful retry clears the pending revision" "none" "$(jq -r '.update_pending // "none"' "$run/state.json")"
out="$(bash "$prt" update "$run" 2>&1)"
assert_contains "a further update at the same head is a no-op" "NO_NEW_COMMITS" "$out"

# --- update: a commit that needs a Node that isn't installed stops before touching the run
echo 99.0.0 >"$origin/.nvmrc"
git -C "$origin" add -A
git -C "$origin" commit -q -m c3
c3="$(git -C "$origin" rev-parse HEAD)"
git -C "$origin" update-ref refs/pull/1/head "$c3"
out="$(bash "$prt" update "$run" --approved "$c3" 2>&1)"
assert_eq "update stops when the new Node isn't installed" "3" "$?"
assert_contains "it names the missing Node" "NODE_MISSING=99.0.0" "$out"
assert_eq "the worktree stays on the tested commit" "$c2" "$(git -C "$run/wt" rev-parse HEAD)"
assert_eq "tested_sha is unchanged" "$c2" "$(jq -r .tested_sha "$run/state.json")"

# --- update: new template keys reach the generated .env, and the Node version is refreshed
printf 'DATABASE_HOST=localhost\nEMAIL_SERVER=smtp://local' >"$run/wt/apps/auth/.env"
echo 24.0.0 >"$origin/.nvmrc"
printf 'DATABASE_HOST=\nEMAIL_SERVER=\nNEW_KEY=abc\nNEW_URL=http://localhost:3001/x\n' >"$origin/apps/auth/.env.example"
git -C "$origin" add -A
git -C "$origin" commit -q -m c4
c4="$(git -C "$origin" rev-parse HEAD)"
git -C "$origin" update-ref refs/pull/1/head "$c4"
out="$(bash "$prt" update "$run" --approved "$c4" 2>&1)"
assert_eq "update with a new template key succeeds" "0" "$?"
assert_contains "it reports the added key" "ENV_KEYS_ADDED=apps/auth/.env:NEW_KEY" "$out"
assert_contains "it appends the key without touching existing ones" "EMAIL_SERVER=smtp://local
NEW_KEY=abc" "$(cat "$run/wt/apps/auth/.env")"
assert_eq "a new key's default port is rewritten to this run's" "NEW_URL=http://localhost:$(jq -r .ports.api "$run/state.json")/x" "$(grep '^NEW_URL=' "$run/wt/apps/auth/.env")"
assert_eq "path_prefix is refreshed for the new commit" "$bin:$bin" "$(jq -r .path_prefix "$run/state.json")"

# --- load: a template that only shows a commented-out key still isolates it
echo '# POSTHOG_KEY=' >>"$run/wt/apps/map/.env.example"
env_out="$(POSTHOG_KEY=leak bash -c '. "$1"; load "$2"; echo "${POSTHOG_KEY-unset}"' _ "$prt" "$run")"
assert_eq "load unsets an inherited variable that a template only declares in a comment" "unset" "$env_out"
git -C "$run/wt" checkout -q -- apps/map/.env.example

# --- update: variables first named by the new commit's templates are cleared before install
echo 'PROBE_KEY=x' >>"$origin/apps/map/.env.example"
git -C "$origin" add -A
git -C "$origin" commit -q -m c5
c5="$(git -C "$origin" rev-parse HEAD)"
git -C "$origin" update-ref refs/pull/1/head "$c5"
: >"$tmp_dir/pnpm_probe"
rm -f "$tmp_dir/pnpm_install_env"
out="$(PROBE_KEY=leak CI=false LEFTHOOK=1 bash "$prt" update "$run" --approved "$c5" 2>&1)"
assert_eq "update with an inherited new-template variable succeeds" "0" "$?"
assert_eq "install sees the new template's variable unset" "unset" "$(sort -u "$tmp_dir/pnpm_probe")"
rm "$tmp_dir/pnpm_probe"
assert_eq "install is told to leave the shared git hooks alone" "CI=true LEFTHOOK=unset" "$(sort -u "$tmp_dir/pnpm_install_env")"

# --- update: the head returning to the tested commit repairs a failed update
echo '{"entries":[{},{},{}]}' >"$origin/packages/db/drizzle/meta/_journal.json"
git -C "$origin" add -A
git -C "$origin" commit -q -m c6
c6="$(git -C "$origin" rev-parse HEAD)"
git -C "$origin" update-ref refs/pull/1/head "$c6"
touch "$tmp_dir/pnpm_fail"
out="$(bash "$prt" update "$run" --approved "$c6" 2>&1)"
assert_eq "an update that fails during install exits 1" "1" "$?"
rm "$tmp_dir/pnpm_fail"
git -C "$origin" update-ref refs/pull/1/head "$c5"
out="$(bash "$prt" update "$run" --approved "$c5" 2>&1)"
assert_eq "update after the head returns to the tested commit succeeds" "0" "$?"
assert_eq "it is not reported as nothing to do" "no" "$([[ "$out" == *NO_NEW_COMMITS* ]] && echo yes || echo no)"
assert_eq "the checkout moves back to the tested commit" "$c5" "$(git -C "$run/wt" rev-parse HEAD)"
assert_eq "the pending revision is cleared" "none" "$(jq -r '.update_pending // "none"' "$run/state.json")"
assert_eq "the run is ready again" "ready" "$(jq -r .phase "$run/state.json")"
assert_contains "the abandoned commit's migrations are flagged for a rebuild" "the abandoned update to $c6 may have migrated the database" "$out"

# --- check_migrations: applied rows must match the journal
log="$tmp_dir/migrate.log"
echo "migrator output" >"$log"
echo 1 >"$tmp_dir/applied"
out="$(bash -c '. "$1"; load "$2"; check_migrations pr "$3"' _ "$prt" "$run" "$log" 2>&1)"
assert_eq "fewer applied migrations than the journal fails" "1" "$?"
assert_contains "mismatch reports applied vs journal" "1 applied, journal has 2" "$out"
echo 2 >"$tmp_dir/applied"
out="$(bash -c '. "$1"; load "$2"; check_migrations pr "$3"' _ "$prt" "$run" "$log" 2>&1)"
assert_eq "matching migration count passes" "0" "$?"
assert_contains "match reports the count" "MIGRATED(pr)=2/2" "$out"

# --- stop_target: ends a process group, and tolerates one that is already gone
stop_group() { bash -c '. "$1"; stop_target "-$2" "$3"' _ "$prt" "$@" 2>&1; }
pgid="$(bash -c 'set -m; sleep 300 >/dev/null 2>&1 & echo $!')"
started="$(bash -c '. "$1"; proc_start "$2"' _ "$prt" "$pgid")"
out="$(stop_group "$pgid" "Mon Jan  1 00:00:00 2001")"
assert_eq "a group whose leader doesn't match the saved start time is spared" "1" "$(kill -0 -- "-$pgid" 2>/dev/null && echo 1 || echo 0)"
assert_contains "the skipped group is reported" "SKIPPED process group $pgid" "$out"
stop_group "$pgid" "" >/dev/null
assert_eq "a group with no saved start time is spared" "1" "$(kill -0 -- "-$pgid" 2>/dev/null && echo 1 || echo 0)"
stop_group "$pgid" "$started" >/dev/null
assert_eq "the process group is ended" "0" "$(kill -0 -- "-$pgid" 2>/dev/null && echo 1 || echo 0)"
out="$(stop_group "$pgid" "$started")"
assert_eq "a dead group is no failure" "0" "$?"
assert_eq "a dead group isn't reported" "" "$out"

# --- stop: which programs it signals, on a made-up process list with stand-ins for ps and kill
fake="$tmp_dir/fake-run"
mkdir -p "$fake/gone" "$fake/stubborn"
stop_fake() {
  : >"$fake/signals"
  bash -c '. "$1"; RUN_DIR="$2"
    ps() {
      case "$1" in
        -Ao) [ ! -e "$RUN_DIR/ps_fails" ] && cat "$RUN_DIR/table" ;;
        *) [ "$4" != "$(cat "$RUN_DIR/no_lookup" 2>/dev/null)" ] || return 1
          # Reused by another program once the first signal was sent.
          ! { [ "$4" = "$(cat "$RUN_DIR/reused" 2>/dev/null)" ] && grep -qE "^-TERM -?$4\$" "$RUN_DIR/signals"; } || { echo T-other; return; }
          [ -e "$RUN_DIR/gone/-$4" ] || [ -e "$RUN_DIR/gone/$4" ] || awk -v p="$4" "\$1 == p { print \$4 }" "$RUN_DIR/table" ;;
      esac
    }
    kill() {
      if [ "$1" = -0 ]; then [ ! -e "$RUN_DIR/gone/$3" ] && [ ! -e "$RUN_DIR/gone/-$3" ]; return; fi
      echo "$1 $3" >>"$RUN_DIR/signals"
      [ -e "$RUN_DIR/stubborn/$3" ] || touch "$RUN_DIR/gone/$3"
    }
    sleep() { :; }
    mv() { [ ! -e "$RUN_DIR/mv_fails" ] || return 1; command mv "$@"; }
    stop_or_die homepage' _ "$prt" "$fake" 2>&1
}
signals() { LC_ALL=C sort "$fake/signals" | tr '\n' ',' | sed 's/ -/ group /g'; }
servers() { jq '.servers | length' "$fake/state.json"; }
echo '{"servers":[{"app":"homepage","port":3005,"pgid":100,"started":"T100"}]}' >"$fake/state.json"
# 100 is the app. It started 110 and 120, each with a group of its own.
cat >"$fake/table" <<'EOF'
100 1 100 T100
101 100 100 T101
110 101 110 T110
111 110 110 T111
120 111 120 T120
50 1 50 T50
EOF
cp "$fake/state.json" "$fake/state.before"
again() { rm -f "$fake"/gone/* "$fake"/stubborn/*; cp "$fake/state.before" "$fake/state.json"; }
touch "$fake/ps_fails"
out="$(stop_fake)"
assert_eq "stop fails when the programs can't be listed" "1" "$?"
assert_eq "it stops nothing then" "" "$(signals)"
assert_eq "it keeps the app in the list" "1" "$(servers)"
rm "$fake/ps_fails"
echo 100 >"$fake/no_lookup"
out="$(stop_fake)"
assert_eq "stop fails when the app's own start time can't be read" "1" "$?"
assert_eq "it stops nothing without that start time" "" "$(signals)"
rm "$fake/no_lookup"
out="$(stop_fake)"
assert_eq "stop succeeds when every program is the app's" "0" "$?"
assert_eq "it stops the app's group and each program started outside it" \
  "-TERM group 100,-TERM 110,-TERM 111,-TERM 120," "$(signals)"
assert_eq "it takes the app off the list" "0" "$(servers)"
again
touch "$fake/mv_fails"
out="$(stop_fake)"
assert_eq "stop fails when its result can't be saved" "1" "$?"
rm "$fake/mv_fails"
assert_contains "it names the app whose result wasn't saved" "NOT SAVED homepage:" "$out"
assert_eq "the record stays as it was" "$(cat "$fake/state.before")" "$(cat "$fake/state.json")"
assert_eq "that failed save leaves no temporary file" "" "$(find "$fake" -name '.state.*')"
# A program that ignores the first signal gets the second. One that survives both is named.
again
touch "$fake/stubborn/110"
out="$(stop_fake)"
assert_eq "stop fails when a program doesn't end" "1" "$?"
assert_eq "it sends that program both signals" "-KILL 110,-TERM group 100,-TERM 110,-TERM 111,-TERM 120," "$(signals)"
assert_contains "it names what is still running" "LEFT RUNNING process 110" "$out"
assert_eq "it keeps the app in the list then" "1" "$(servers)"
# A program that can't be identified gets no signal.
again
echo 111 >"$fake/no_lookup"
out="$(stop_fake)"
assert_eq "stop fails when a program can't be identified" "1" "$?"
assert_eq "it stops only the others" "-TERM group 100,-TERM 110,-TERM 120," "$(signals)"
assert_contains "it names that program" "LEFT RUNNING process 111" "$out"
rm "$fake/no_lookup"
# 110 ends at the first signal, and another program is given its number.
again
echo 110 >"$fake/reused"
touch "$fake/stubborn/110"
out="$(stop_fake)"
assert_eq "stop succeeds when a number was reused" "0" "$?"
assert_eq "the program that reused it gets no second signal" "-TERM group 100,-TERM 110,-TERM 111,-TERM 120," "$(signals)"
rm "$fake/reused"
# 111 is another program's, in a group that this run's 110 leads. 112's parent has ended, so either
# could have started it.
again
cat >"$fake/table" <<'EOF'
100 1 100 T100
110 100 110 T110
111 50 110 T111
112 1 110 T112
50 1 50 T50
EOF
out="$(stop_fake)"
assert_eq "stop fails when a shared group holds programs it can't confirm" "1" "$?"
assert_eq "it stops only the program it can confirm" "-TERM group 100,-TERM 110," "$(signals)"
assert_eq "it names each program it can't confirm" "111 112 " \
  "$(sed -n 's/^LEFT RUNNING process \([0-9]*\):.*/\1/p' <<<"$out" | LC_ALL=C sort | tr '\n' ' ')"
assert_contains "it says how to look at one" "ps -o pid,ppid,pgid,command -p 112" "$out"
out="$(stop_fake)"
assert_eq "the next stop still fails while they run" "1" "$?"
assert_contains "it names them again" "LEFT RUNNING process 112" "$out"
assert_eq "it still doesn't signal them" "" "$(signals)"
touch "$fake/gone/111" "$fake/gone/112"
out="$(stop_fake)"
assert_eq "stop succeeds once they have ended" "0" "$?"
assert_eq "it takes the app off the list then" "0" "$(servers)"

# With no other program to be seen in 110's group, 112 still can't be confirmed: its parent, which
# has ended, may have been another program's.
again
cat >"$fake/table" <<'EOF'
100 1 100 T100
110 100 110 T110
112 1 110 T112
EOF
out="$(stop_fake)"
assert_eq "stop fails when a program's parent has ended" "1" "$?"
assert_contains "it names that program" "LEFT RUNNING process 112" "$out"
assert_eq "leading the group doesn't make its leader the parent" "-TERM group 100,-TERM 110," "$(signals)"

# --- start_command: the run's port replaces the script's, and `serve` stays on loopback
assert_start() {
  assert_eq "start command for: $1" "$2" "$(bash -c '. "$1"; start_command "$2" 41005' _ "$prt" "$1")"
}
assert_start "next start" "next start -p 41005"
assert_start "next start -H 127.0.0.1" "next start -H 127.0.0.1 -p 41005"
assert_start "next start -H 127.0.0.1 --port 3003" "next start -H 127.0.0.1 --port 41005"
assert_start "serve out -l 3005" "serve -l tcp://127.0.0.1:41005 out"
assert_start "serve out -l tcp://127.0.0.1:3005" "serve -l tcp://127.0.0.1:41005 out"
assert_start "serve out --listen=3005" "serve -l tcp://127.0.0.1:41005 out"
assert_start "serve out --port=3005 -l=3006 -p=3007" "serve -l tcp://127.0.0.1:41005 out"
assert_start "./node_modules/.bin/serve out --port 3005" "./node_modules/.bin/serve -l tcp://127.0.0.1:41005 out"
assert_start "serve out -p 3005" "serve -l tcp://127.0.0.1:41005 out"
assert_start "npx serve out" "npx serve -l tcp://127.0.0.1:41005 out"
assert_start "next start -p 3005 --dir serve-out" "next start -p 41005 --dir serve-out"
assert_start "serve -l 3005 --listen tcp://0.0.0.0:3006 out -l 3007" "serve -l tcp://127.0.0.1:41005 out"
assert_start "TZ=UTC pnpm exec serve -s --cors out" "TZ=UTC pnpm exec serve -l tcp://127.0.0.1:41005 -s --cors out"
# Only a plain command with one server is changed. In anything else the address could go to the
# wrong program, or a second server could have none.
while IFS= read -r script; do
  out="$(bash -c '. "$1"; start_command "$2" 41005' _ "$prt" "$script" 2>/dev/null)"
  assert_eq "refuses to start: $script" "1 " "$? $out"
done <<'SCRIPTS'
serve out -l 3005 || serve fallback -l tcp://127.0.0.1:3006
serve out -l 3005 && ls -l out
serve out & serve other
serve out; serve other
(serve out)
echo `serve out`
sh -c "serve out -l 3005"
sh -c 'serve out -l 3005'
sh -c serve\ out
runner --use=serve out
serve "out dir"
serve 'out dir'
serve out\ dir
npm exec --package serve@14 -- serve out -l 3005
npx --package serve@14 serve out
pnpm run serve out
npx serve@14.2.4 out -l 3005
serve@14 out
pnpm serve out
pnpm with-env serve out
serve -sl 3005 out
serve out -l3005
serve out -- -l 3005
serve out -l
serve out --listen --cors
serve out $EXTRA
serve out # -l 3005
SCRIPTS
out="$(bash -c '. "$1"; start_command "$2" 41005' _ "$prt" $'serve out\nserve other' 2>/dev/null)"
assert_eq "refuses to start a script of two lines" "1 " "$? $out"
assert_start "serve" "serve -l tcp://127.0.0.1:41005"
bash -c '. "$1"; sed() { return 1; }; cmd=$(start_command "next start -p 3005" 41005)' _ "$prt" >/dev/null 2>&1
assert_eq "a failed port rewrite is reported" "1" "$?"
out="$(bash -c '. "$1"; read() { return 1; }; start_command "serve out" 41005 || exit 1' _ "$prt" 2>/dev/null)"
assert_eq "refuses to start when the arguments can't be read" "1 " "$? $out"

# --- serve: start mode runs the rewritten command. The stubbed app exits at once, so serve fails.
cp "$run/state.json" "$tmp_dir/state.before-serve"
mkdir -p "$run/wt/apps/homepage"
echo '{"name":"f3-homepage","scripts":{"start":"serve out -l tcp://127.0.0.1:3005"}}' >"$run/wt/apps/homepage/package.json"
rm -f "$tmp_dir/pnpm_exec"
bash "$prt" serve "$run" homepage start >/dev/null 2>&1
assert_eq "serve starts the app on the run's port, on loopback" \
  "serve -l tcp://127.0.0.1:$(jq -r .ports.homepage "$run/state.json") out" "$(cat "$tmp_dir/pnpm_exec" 2>/dev/null)"
cp "$tmp_dir/state.before-serve" "$run/state.json"
rm -f "$tmp_dir/pnpm_exec"
echo '{"name":"f3-homepage","scripts":{"start":"serve out & serve other"}}' >"$run/wt/apps/homepage/package.json"
out="$(bash "$prt" serve "$run" homepage start 2>&1)"
assert_eq "serve fails for a start script it can't change" "1" "$?"
assert_contains "it names the app whose script it couldn't change" "couldn't set the port in homepage's start script" "$out"
assert_eq "it starts nothing" "no" "$([ -e "$tmp_dir/pnpm_exec" ] && echo yes || echo no)"

# --- serve: the app that answers on the run's port is the one it started
echo '{"name":"f3-homepage","scripts":{"start":"serve out"}}' >"$run/wt/apps/homepage/package.json"
free_port="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
jq --argjson p "$free_port" '.ports.homepage = $p' "$tmp_dir/state.before-serve" >"$run/state.json"
# The app gets a process group of its own, so only its parents show that this run started it.
# Nothing passes the stop signal on to it.
echo "set -m; python3 '$tmp_dir/listen.py' $free_port & wait" >"$tmp_dir/on_exec"
out="$(bash "$prt" serve "$run" homepage start 2>&1)"
assert_eq "serve reports an app that is up" "0" "$?"
assert_contains "it says where the app is" "SERVING homepage (start) at http://localhost:$free_port" "$out"
bash "$prt" stop "$run" homepage >/dev/null 2>&1
assert_eq "stop ends the app" "0" "$(bash -c '. "$1"; listening "$2" && echo 1 || echo 0' _ "$prt" "$free_port")"
# The same for an app two groups down that ignores the signal, when the program between them ends first.
printf '%s\n' "set -m; bash -c 'set -m; (trap \"\" TERM; exec python3 \"\$1\" \"\$2\") & wait' _ $(printf '%q' "$tmp_dir/listen.py") $free_port & trap 'kill \$!' TERM; wait" >"$tmp_dir/on_exec"
sleep 60 &
other_pid=$!
out="$(bash "$prt" serve "$run" homepage start 2>&1)"
assert_eq "serve reports an app two groups down" "0" "$?"
bash "$prt" stop "$run" homepage >/dev/null 2>&1
assert_eq "stop ends an app that ignores the signal" "0" "$(bash -c '. "$1"; listening "$2" && echo 1 || echo 0' _ "$prt" "$free_port")"
assert_eq "stop leaves other programs alone" "yes" "$(kill -0 "$other_pid" 2>/dev/null && echo yes || echo no)"
kill "$other_pid"
# `serve` moves to another port when its own is taken, and some versions then listen everywhere.
echo "python3 '$tmp_dir/listen.py' $free_port '$tmp_dir/other.pid' >/dev/null 2>&1; exec sleep 60" >"$tmp_dir/on_exec"
out="$(bash "$prt" serve "$run" homepage start 2>&1)"
assert_eq "serve fails when another program takes the port" "1" "$?"
assert_contains "it says the app was stopped" "couldn't confirm that homepage is the only program on port $free_port, so it was stopped" "$out"
assert_eq "it no longer lists the app" "0" "$(jq '[.servers[] | select(.app == "homepage")] | length' "$run/state.json")"
kill "$(cat "$tmp_dir/other.pid")"
# Two programs can share a port, one on IPv4 and one on IPv6, and `localhost` can reach either.
cat >"$bin/lsof" <<EOF
#!/usr/bin/env bash
case " \$* " in
  *" -Fptn "*)
    echo lookup >>"$tmp_dir/lookups"
    who=\$(cat "$tmp_dir/listeners")
    # Names nobody the first two times.
    [ "\$who" != recovers ] || { who=own; [ "\$(grep -c . "$tmp_dir/lookups")" -ge 3 ] || who=; }
    for who in \$who; do printf 'p%s\nf18\ntIPv4\nn127.0.0.1:%s\n' "\$(cat "$tmp_dir/\$who.pid")" $free_port; done ;;
  *) [ -e "$tmp_dir/pnpm_exec" ] ;;
esac
EOF
chmod +x "$bin/lsof"
# These cases are for a computer without ss.
command() { [ "$*" != "-v ss" ] && builtin command "$@"; }
export -f command
echo "echo \$\$ >'$tmp_dir/own.pid'; exec sleep 60" >"$tmp_dir/on_exec"
sleep 60 &
other_pid=$!
echo "$other_pid" >"$tmp_dir/other.pid"
for listeners in own recovers "own other" "other own" ""; do
  rm -f "$tmp_dir/pnpm_exec" "$tmp_dir/lookups"
  echo "$listeners" >"$tmp_dir/listeners"
  out="$(bash "$prt" serve "$run" homepage start 2>&1)"
  status=$?
  if [ "$listeners" = own ] || [ "$listeners" = recovers ]; then
    assert_eq "serve accepts an app that has the port to itself ($listeners)" "0" "$status"
    assert_contains "it reports that app as serving ($listeners)" "SERVING homepage" "$out"
    assert_eq "it leaves that app running ($listeners)" "yes" "$(kill -0 "$(cat "$tmp_dir/own.pid")" 2>/dev/null && echo yes || echo no)"
    bash "$prt" stop "$run" homepage >/dev/null 2>&1
  else
    assert_eq "serve fails when the port's listeners are '$listeners'" "1" "$status"
    assert_contains "it doesn't blame a program for '$listeners'" "couldn't confirm that homepage is the only program" "$out"
    assert_eq "it doesn't report '$listeners' as serving" "0" "$(grep -c SERVING <<<"$out")"
  fi
  assert_eq "the app is stopped after '$listeners'" "no" "$(kill -0 "$(cat "$tmp_dir/own.pid")" 2>/dev/null && echo yes || echo no)"
done
assert_eq "the other program is left alone" "yes" "$(kill -0 "$other_pid" 2>/dev/null && echo yes || echo no)"
kill "$other_pid"
rm "$bin/lsof"
unset -f command
# If the other program ends first, nothing is left on the port, but the app is still up elsewhere.
# It is stopped even if its log can't be shown.
printf '#!/usr/bin/env bash\nexit 1\n' >"$bin/tail"
chmod +x "$bin/tail"
out="$(PRT_START_SECONDS=2 bash "$prt" serve "$run" homepage start 2>&1)"
assert_eq "serve fails for an app that never reaches its port" "1" "$?"
rm "$bin/tail"
assert_contains "it says so" "homepage not listening on $free_port after 2s, so it was stopped" "$out"
assert_eq "it stops that app" "no" "$(kill -0 "$(cat "$tmp_dir/own.pid")" 2>/dev/null && echo yes || echo no)"
assert_eq "it no longer lists that app" "0" "$(jq '[.servers[] | select(.app == "homepage")] | length' "$run/state.json")"
# lsof leaves out other users' programs, so what answers on the port is compared with what it names.
# Arguments: the addresses that answer, then lsof's type and name for each of the app's sockets.
lsof_check() {
  ss_fails="${ss_fails:-}" bash -c '. "$1"; answering=" $2 "; shift 2; sockets=("$@")
    command() { case "$*" in "-v ss") [ -n "$ss_fails" ] ;; *) builtin command "$@" ;; esac; }
    ss() { return 1; }
    answers() { case "$answering" in *" $1 "*) ;; *) return 1 ;; esac; }
    lsof() { [ "${#sockets[@]}" -gt 0 ] && printf "p4321\nf18\nt%s\nn%s\n" "${sockets[@]}"; }
    ps() { echo "77 1"; }
    printf "%s %s\n" "$(listening 41005 && echo used || echo free)" "$(group_listens 77 41005 && echo own || echo unsure)"' _ "$prt" "$@"
}
assert_eq "lsof: the app on IPv4" "used own" "$(lsof_check "127.0.0.1" IPv4 127.0.0.1:41005)"
assert_eq "lsof: the app on IPv6" "used own" "$(lsof_check "::1" IPv6 '[::1]:41005')"
assert_eq "lsof: the app on every IPv4 address" "used own" "$(lsof_check "127.0.0.1" IPv4 '*:41005')"
assert_eq "lsof: the app on every address" "used own" "$(lsof_check "127.0.0.1 ::1" IPv6 '*:41005')"
assert_eq "lsof: the app on two sockets" "used own" \
  "$(lsof_check "127.0.0.1 ::1" IPv4 127.0.0.1:41005 IPv6 '[::1]:41005')"
assert_eq "lsof: a hidden program on IPv6" "used unsure" "$(lsof_check "127.0.0.1 ::1" IPv4 127.0.0.1:41005)"
assert_eq "lsof: a hidden program on IPv6, the app on every IPv4 address" "used unsure" \
  "$(lsof_check "127.0.0.1 ::1" IPv4 '*:41005')"
assert_eq "lsof: a hidden program on IPv4" "used unsure" "$(lsof_check "127.0.0.1 ::1" IPv6 '[::1]:41005')"
assert_eq "lsof: only a hidden program, on IPv4" "used unsure" "$(lsof_check "127.0.0.1")"
assert_eq "lsof: only a hidden program, on IPv6" "used unsure" "$(lsof_check "::1")"
assert_eq "lsof: nothing on the port" "free unsure" "$(lsof_check "")"
assert_eq "ss fails: the app on IPv4" "used own" "$(ss_fails=1 lsof_check "127.0.0.1" IPv4 127.0.0.1:41005)"
assert_eq "ss fails: a hidden program on IPv6" "used unsure" \
  "$(ss_fails=1 lsof_check "127.0.0.1 ::1" IPv4 127.0.0.1:41005)"
# The same with a real listener that lsof leaves out.
hidden_check() {
  bash -c '. "$1"
    command() { [ "$*" != "-v ss" ] && builtin command "$@"; }
    lsof() { return 1; }
    listening "$2" && echo used || echo free' _ "$prt" "$free_port"
}
rm -f "$tmp_dir/other.pid"
python3 "$tmp_dir/listen.py" "$free_port" "$tmp_dir/other.pid" >/dev/null 2>&1
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$tmp_dir/other.pid" ] && break; sleep 0.2; done
assert_eq "a real listener that lsof leaves out" "used" "$(hidden_check)"
kill "$(cat "$tmp_dir/other.pid")"
for _ in 1 2 3 4 5 6 7 8 9 10; do [ "$(hidden_check)" = used ] || break; sleep 0.2; done
assert_eq "the port once that listener has ended" "free" "$(hidden_check)"
# Where there is ss, it names the listeners. It leaves out a program it isn't allowed to see.
ss_check() {
  bash -c '. "$1"
    ss() { printf "LISTEN 0 128 %s 0.0.0.0:* %s\n" $LINES_; }
    ps() { case "$*" in *4321*) echo "77 1" ;; *) echo "88 1" ;; esac; }
    LINES_="$2"; group_listens 77 41005 && echo yes || echo no' _ "$prt" "$1"
}
assert_eq "ss: the app's own listener" "yes" "$(ss_check '127.0.0.1:41005 users:(("node",pid=4321,fd=18))')"
assert_eq "ss: another program's listener" "no" "$(ss_check '127.0.0.1:41005 users:(("node",pid=99,fd=18))')"
assert_eq "ss: a listener on another port" "no" "$(ss_check '127.0.0.1:41006 users:(("node",pid=4321,fd=18))')"
assert_eq "ss: the app and another program" "no" \
  "$(ss_check '127.0.0.1:41005 users:(("node",pid=4321,fd=18)) [::1]:41005 users:(("node",pid=99,fd=18))')"
assert_eq "ss: the app and a program it can't name" "no" \
  "$(ss_check '127.0.0.1:41005 users:(("node",pid=4321,fd=18)) [::1]:41005 -')"
assert_eq "ss: a list without the port" "free" \
  "$(bash -c '. "$1"; ss() { echo "LISTEN 0 128 127.0.0.1:41006 0.0.0.0:*"; }; listening 41005 && echo used || echo free' _ "$prt")"
# If ss fails, that isn't a sign that the port is free.
rm -f "$tmp_dir/pnpm_exec"
printf '#!/usr/bin/env bash\nexit 1\n' >"$bin/ss"
printf '#!/usr/bin/env bash\nexit 0\n' >"$bin/lsof"
chmod +x "$bin/ss" "$bin/lsof"
out="$(PRT_START_SECONDS=2 bash "$prt" serve "$run" homepage start 2>&1)"
assert_contains "a port in use is noticed when ss fails" "port $free_port is already in use" "$out"
assert_eq "nothing is started when ss fails" "no" "$([ -e "$tmp_dir/pnpm_exec" ] && echo yes || echo no)"
# Once the app is started, each check takes as long as the app is given to start.
cat >"$bin/lsof" <<EOF
#!/usr/bin/env bash
grep -q '"pgid"' "$run/state.json" || exit 1
echo lookup >>"$tmp_dir/slow_lookups"
sleep 2
exit 1
EOF
out="$(PRT_START_SECONDS=2 bash "$prt" serve "$run" homepage start 2>&1)"
assert_contains "slow port checks don't stop serve giving up" "homepage not listening on $free_port after 2s" "$out"
assert_eq "slow port checks count towards the time limit" "1" "$(grep -c . "$tmp_dir/slow_lookups")"
rm "$bin/ss" "$bin/lsof"
rm -f "$tmp_dir/pnpm_exec"
echo "python3 '$tmp_dir/listen.py' $free_port '$tmp_dir/other.pid' >/dev/null 2>&1" >"$tmp_dir/on_build"
sleep 1
out="$(bash "$prt" serve "$run" homepage start 2>&1)"
assert_contains "a port taken during the build is noticed" "port $free_port is already in use" "$out"
assert_eq "nothing is started on it" "no" "$([ -e "$tmp_dir/pnpm_exec" ] && echo yes || echo no)"
kill "$(cat "$tmp_dir/other.pid")"
rm "$tmp_dir/on_build" "$tmp_dir/on_exec"
rm -r "$run/wt/apps/homepage"
mv "$tmp_dir/state.before-serve" "$run/state.json"

# --- serve: refuses a port that is already taken
busy_port="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
python3 -c 'import socket, sys, time
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1])))
s.listen()
time.sleep(60)' "$busy_port" &
listener_pid=$!
sleep 1
state_tmp="$(mktemp "$run/.state.XXXXXX")" || {
  echo "FAIL: could not create the state temporary file" >&2
  exit 1
}
jq --argjson p "$busy_port" '.ports.map = $p' "$run/state.json" >"$state_tmp"
mv "$state_tmp" "$run/state.json"
out="$(bash "$prt" serve "$run" map 2>&1)"
assert_eq "serve on a busy port fails" "1" "$?"
assert_contains "serve names the busy port" "port $busy_port is already in use" "$out"

# --- serve: apps/auth listens on F3_AUTH_PORT in a checkout without the Docker auth2 service
mkdir -p "$run/wt/apps/auth" "$run/wt/apps/identity"
touch "$run/wt/apps/identity/.env" # what switching back to an old revision leaves behind
echo '{"name":"f3-auth","scripts":{"dev":"true"}}' >"$run/wt/apps/auth/package.json"
state_tmp="$(mktemp "$run/.state.XXXXXX")"
jq --argjson p "$busy_port" '.ports.auth2 = $p | .ports.identity = ($p + 1)' "$run/state.json" >"$state_tmp"
mv "$state_tmp" "$run/state.json"
out="$(bash "$prt" serve "$run" identity 2>&1)"
assert_contains "a checkout without Docker auth2 serves apps/auth on auth2's port" "port $busy_port is already in use" "$out"
printf 'services:\n  auth2:\n    image: x\n' >"$run/wt/docker-compose.yml"
jq --argjson p "$busy_port" '.ports.identity = $p | .ports.auth2 = ($p + 1)' "$run/state.json" >"$state_tmp"
mv "$state_tmp" "$run/state.json"
out="$(bash "$prt" serve "$run" identity 2>&1)"
assert_contains "a checkout with Docker auth2 serves apps/auth on the provider's port" "port $busy_port is already in use" "$out"
rm -r "$run/wt/apps/identity"
mv "$run/wt/apps/auth" "$run/wt/apps/identity"
out="$(bash "$prt" serve "$run" identity 2>&1)"
assert_contains "a checkout with apps/identity serves it on the provider's port" "port $busy_port is already in use" "$out"
rm -r "$run/wt/apps/identity" "$run/wt/docker-compose.yml"

# --- setup: after a failed update, down-db then setup rebuilds the pending revision
git -C "$origin" commit -q --allow-empty -m c7
c7="$(git -C "$origin" rev-parse HEAD)"
git -C "$origin" update-ref refs/pull/1/head "$c7"
touch "$tmp_dir/pnpm_fail"
bash "$prt" update "$run" --approved "$c7" >/dev/null 2>&1
rm "$tmp_dir/pnpm_fail"
assert_eq "a second failed update records its pending revision" "$c7" "$(jq -r .update_pending "$run/state.json")"
echo 3 >"$tmp_dir/applied"
out="$(bash "$prt" setup "$run" 2>&1)"
assert_eq "setup rebuilds the pending revision" "0" "$?"
assert_eq "the rebuilt revision becomes the tested commit" "$c7" "$(jq -r .tested_sha "$run/state.json")"
assert_eq "setup clears the pending revision" "none" "$(jq -r '.update_pending // "none"' "$run/state.json")"
assert_eq "setup leaves the run ready" "ready" "$(jq -r .phase "$run/state.json")"
out="$(bash "$prt" update "$run" --approved "$c7" 2>&1)"
assert_contains "a completed rebuild leaves nothing to update" "NO_NEW_COMMITS" "$out"

# --- init: only the signed-in account's own PR gets a sandbox, and a refusal leaves nothing behind
git -C "$origin" update-ref refs/pull/1/head "$c1"
leftovers() {
  find "$PRT_ROOT" -mindepth 1 -maxdepth 2 | sort
  git -C "$tmp_dir/main" for-each-ref refs/pr-local-test
  git -C "$tmp_dir/main" worktree list
}
before="$(leftovers)"
assert_refused() {
  local description="$1" out code
  shift
  out="$(cd "$tmp_dir/main" && env "$@" bash "$prt" init 1 2>&1)"
  code=$?
  assert_eq "$description is refused" "7" "$code"
  assert_contains "$description: the refusal is named" "NOT_YOUR_PR=1" "$out"
  assert_eq "$description: nothing is left behind" "$before" "$(leftovers)"
}
assert_refused "another author's PR" PRT_TEST_CROSS=false 'PRT_TEST_AUTHOR={"login":"other"}'
assert_refused "a Renovate PR" PRT_TEST_CROSS=false 'PRT_TEST_AUTHOR={"login":"app/renovate"}'
assert_refused "a PR whose author's account is gone" PRT_TEST_AUTHOR=null
assert_refused "your PR from someone else's fork" 'PRT_TEST_HEAD_OWNER={"login":"other"}'
assert_refused "your PR from a deleted fork" PRT_TEST_HEAD_OWNER=null
assert_refused "a run with no signed-in account" PRT_TEST_LOGIN_FAIL=1
out="$(cd "$tmp_dir/main" && PRT_TEST_URL="$origin/pull/9" bash "$prt" init 1 2>&1)"
assert_contains "a link to another PR number stops init" "unexpected link for PR #1" "$out"
assert_eq "a link to another PR number leaves nothing behind" "$before" "$(leftovers)"
out="$(cd "$tmp_dir/main" && PRT_TEST_HEAD="$c2" bash "$prt" init 1 2>&1)"
assert_eq "init stops when the PR moves between the check and the fetch" "1" "$?"
assert_contains "it names both heads" "GitHub reported $c2, then sent $c1" "$out"
assert_eq "a PR that moved leaves nothing behind" "$before" "$(leftovers)"
assert_refused "a run with an empty login and author" PRT_TEST_CROSS=false PRT_TEST_LOGIN= PRT_TEST_AUTHOR=null
out="$(cd "$tmp_dir/main" && PRT_TEST_VIEW_FAIL=1 bash "$prt" init 1 2>&1)"
assert_eq "init fails when the PR can't be read" "1" "$?"
assert_eq "an unreadable PR leaves nothing behind" "$before" "$(leftovers)"
out="$(cd "$tmp_dir/main" && PRT_TEST_CROSS=false PRT_TEST_AUTHOR='{"login":"other"}' bash "$prt" init 1 --approved "$c1" 2>&1)"
assert_eq "--approved doesn't open someone else's PR" "7" "$?"

# --- init: commits this computer didn't make are listed, and run only when their head is approved
main="$tmp_dir/main"
try_init() { (cd "$main" && PRT_TEST_CROSS=false bash "$prt" init 1 "$@" 2>&1); }
new_branch() { git -C "$main" checkout -q -B "$1" "$2"; }
commit_here() {
  echo "$1" >"$main/$2"
  git -C "$main" add -A
  git -C "$main" commit -q -m "$1"
}
publish() { git -C "$main" push -q -f origin HEAD:refs/pull/1/head; }
assert_asks() {
  local description="$1" want="$2" head out code
  publish
  head="$(git -C "$main" rev-parse HEAD)"
  before="$(leftovers)"
  out="$(try_init)"
  code=$?
  assert_eq "$description needs approval" "6" "$code"
  assert_contains "$description: the head to approve is named" "NEEDS_APPROVAL=$head" "$out"
  assert_contains "$description: the commit is listed" "$want" "$out"
  assert_eq "$description: nothing is left behind" "$before" "$(leftovers)"
}
assert_runs() {
  local description="$1" out code
  shift
  publish
  out="$(try_init "$@")"
  code=$?
  assert_eq "$description needs no further approval" "0" "$code"
}
git -C "$origin" checkout -q -B mate "$c1"
echo theirs >"$origin/theirs"
git -C "$origin" add -A
git -C "$origin" commit -q -m "mate work"
mate="$(git -C "$origin" rev-parse HEAD)"
git -C "$main" fetch -q origin mate

new_branch own "$c1"
commit_here "own work" mine
assert_runs "a commit made here"
git -C "$main" commit -q --amend -m "own work, reworded"
assert_runs "an amended commit of your own"

git -C "$origin" checkout -q main
echo merged >"$origin/merged"
git -C "$origin" add -A
git -C "$origin" commit -q -m "already in main"
git -C "$main" fetch -q origin main
# Commits made with plumbing never reach the local log, as with a merge made on GitHub.
clean_merge="$(git -C "$main" commit-tree -p HEAD -p origin/main -m "Merge main" "$(git -C "$main" merge-tree --write-tree HEAD origin/main)")"
git -C "$main" reset -q --hard "$clean_merge"
assert_runs "a clean merge of main made on GitHub"
own_head="$(git -C "$main" rev-parse HEAD~1)"
evil_merge="$(git -C "$main" commit-tree -p "$own_head" -p origin/main -m "Merge with extras" "$(git -C "$main" rev-parse "$mate^{tree}")")"
git -C "$main" reset -q --hard "$evil_merge"
assert_asks "a merge that carries its own edits" "$evil_merge"

new_branch mixed "$mate"
commit_here "own work on top" mine2
assert_asks "a teammate's commit under your own" "$mate"
mixed="$(git -C "$main" rev-parse HEAD)"
out="$(try_init --approved "$mate")"
assert_eq "approving a commit other than the head isn't enough" "6" "$?"
out="$(try_init --approved)"
assert_eq "--approved without a commit is an error" "1" "$?"
assert_runs "an approved head" --approved "$mixed"

new_branch amended "$mate"
git -C "$main" commit -q --amend -m "mate work, amended"
assert_asks "a teammate's commit you amended" "mate work, amended"
new_branch picked "$own_head"
git -C "$main" cherry-pick "$mate" >/dev/null
assert_asks "a teammate's commit you cherry-picked" "mate work"
new_branch rebased "$mate"
git -C "$main" rebase -q origin/main >/dev/null 2>&1
assert_asks "a teammate's commit you rebased" "mate work"
new_branch forwarded "$c1"
git -C "$main" merge -q --ff-only "$mate"
assert_asks "a teammate's commit you pulled" "$mate"

esc="$(git -C "$main" commit-tree -p "$c1" -m $'sneaky \033[2Jtext' "$c1^{tree}")"
git -C "$main" reset -q --hard "$esc"
assert_asks "a commit with control characters in its subject" "sneaky [2Jtext"

mkdir -p "$tmp_dir/gitfail"
real_git="$(command -v git)"
cat >"$tmp_dir/gitfail/git" <<EOF
#!/usr/bin/env bash
case "\$*" in *rev-list*) exit 1 ;; esac
exec "$real_git" "\$@"
EOF
chmod +x "$tmp_dir/gitfail/git"
out="$(PATH="$tmp_dir/gitfail:$PATH" try_init)"
assert_eq "init fails when the commits can't be listed" "1" "$?"
assert_contains "it says why" "can't check who made" "$out"

# --- update: your own new commits need no approval, a teammate's push does
new_branch updating "$c1"
commit_here "first" up1
publish
run_own="$(try_init | sed -n 's/^RUN_DIR=//p')"
commit_here "second" up2
publish
out="$(bash "$prt" update "$run_own" 2>&1)"
assert_contains "an update with your own commit needs no approval" "UPDATED" "$out"
second="$(git -C "$main" rev-parse HEAD)"
pushed="$(git -C "$main" commit-tree -p HEAD -m "pushed by a teammate" "HEAD^{tree}")"
git -C "$main" push -q -f origin "$pushed:refs/pull/1/head"
out="$(bash "$prt" update "$run_own" 2>&1)"
assert_eq "an update with a teammate's push needs approval" "6" "$?"
assert_contains "only the new commit is listed" "NEEDS_APPROVAL=$pushed" "$out"
assert_eq "the checkout stays on the tested commit" "$second" "$(git -C "$run_own/wt" rev-parse HEAD)"
assert_eq "tested_sha is unchanged" "$second" "$(jq -r .tested_sha "$run_own/state.json")"

# --- a run whose state doesn't record it as the user's own can only be inspected and removed
jq 'del(.own)' "$run_own/state.json" >"$tmp_dir/state.json" && mv "$tmp_dir/state.json" "$run_own/state.json"
# Its .env may hold someone else's code too, so no command may source it, refused or not.
echo "touch '$tmp_dir/sourced'" >>"$run_own/wt/.env"
for args in "setup $run_own" "serve $run_own map" "exec $run_own -- touch $tmp_dir/ran" "psql $run_own" "update $run_own --approved $pushed"; do
  # shellcheck disable=SC2086 # split into the subcommand and its arguments
  out="$(bash "$prt" $args 2>&1)"
  assert_eq "${args%% *} refuses a run with no recorded ownership" "1" "$?"
  assert_contains "${args%% *} says how to remove it" "down $run_own" "$out"
done
assert_eq "exec ran nothing" "no" "$([ -e "$tmp_dir/ran" ] && echo yes || echo no)"
bash "$prt" info "$run_own" >/dev/null 2>&1
assert_eq "info still works on it" "0" "$?"
for args in "stop $run_own map" "down-db $run_own"; do
  # shellcheck disable=SC2086 # split into the subcommand and its arguments
  bash "$prt" $args >/dev/null 2>&1 </dev/null
done
assert_eq "no command sources its .env" "no" "$([ -e "$tmp_dir/sourced" ] && echo yes || echo no)"
# From here on Docker runs and holds nothing, so only what a test does can make down fail.
printf '#!/usr/bin/env bash\nexit 0\n' >"$bin/docker"
# An app that down can't stop is named, not reported as stopped.
pgid="$(bash -c 'set -m; sleep 300 >/dev/null 2>&1 & echo $!')"
started="$(bash -c '. "$1"; proc_start "$2"' _ "$prt" "$pgid")"
jq --argjson g "$pgid" --arg s "$started" '.servers = [{app: "map", port: 9, pgid: $g, started: $s}]' "$run_own/state.json" >"$tmp_dir/state.server"
cp "$tmp_dir/state.server" "$run_own/state.json"
real_ps="$(command -v ps)"
printf '#!/usr/bin/env bash\n[ "$1" != -Ao ] || exit 1\nexec %q "$@"\n' "$real_ps" >"$bin/ps"
chmod +x "$bin/ps"
out="$(bash "$prt" down "$run_own" --keep-drafts 2>&1)"
assert_eq "down fails when it couldn't stop an app" "1" "$?"
rm "$bin/ps"
assert_contains "down names an app it couldn't stop" "SERVERS_LEFT map" "$out"
assert_eq "it doesn't report that app as stopped" "0" "$(grep -c SERVERS_STOPPED <<<"$out")"
assert_contains "down still removes the worktree" "WORKTREE_REMOVED" "$out"
bash "$prt" down "$run_own" >/dev/null 2>&1
assert_eq "the next down succeeds" "0" "$?"
assert_eq "the next down stops that app" "no" "$(kill -0 -- "-$pgid" 2>/dev/null && echo yes || echo no)"
assert_eq "down removes its fetched refs" "" "$(git -C "$main" for-each-ref "refs/pr-local-test/$(basename "$run_own")*")"

# --- down: an app it couldn't stop stays recorded when Docker is off too
git -C "$origin" update-ref refs/pull/1/head "$c1"
out="$(cd "$tmp_dir/main" && bash "$prt" init 1 2>&1)"
run_off="$(sed -n 's/^RUN_DIR=//p' <<<"$out")"
pgid="$(bash -c 'set -m; sleep 300 >/dev/null 2>&1 & echo $!')"
started="$(bash -c '. "$1"; proc_start "$2"' _ "$prt" "$pgid")"
jq --argjson g "$pgid" --arg s "$started" '.servers = [{app: "map", port: 9, pgid: $g, started: $s}]' \
  "$run_off/state.json" >"$tmp_dir/state.json" && mv "$tmp_dir/state.json" "$run_off/state.json"
printf '#!/usr/bin/env bash\nexit 1\n' >"$bin/docker"
printf '#!/usr/bin/env bash\n[ "$1" != -Ao ] || exit 1\nexec %q "$@"\n' "$real_ps" >"$bin/ps"
chmod +x "$bin/ps"
out="$(bash "$prt" down "$run_off" 2>&1)"
assert_eq "down fails when Docker is off and an app didn't stop" "1" "$?"
assert_contains "it names that app" "SERVERS_LEFT map" "$out"
assert_eq "it keeps the run and that app for the next down" "docker_pending $pgid $started" \
  "$(jq -r '"\(.phase) \(.servers[0].pgid) \(.servers[0].started)"' "$run_off/state.json")"
rm "$bin/ps"
printf '#!/usr/bin/env bash\nexit 0\n' >"$bin/docker"
bash "$prt" down "$run_off" >/dev/null 2>&1
assert_eq "the next down succeeds once both work" "0" "$?"
assert_eq "it stops the app" "no" "$(kill -0 -- "-$pgid" 2>/dev/null && echo yes || echo no)"

# --- down: a program that only names the run's checkout is left running
git -C "$origin" update-ref refs/pull/1/head "$c1"
out="$(cd "$tmp_dir/main" && bash "$prt" init 1 2>&1)"
run_open="$(sed -n 's/^RUN_DIR=//p' <<<"$out")"
pgid="$(bash -c 'set -m; sleep 300 >/dev/null 2>&1 & echo $!')"
started="$(bash -c '. "$1"; proc_start "$2"' _ "$prt" "$pgid")"
jq --argjson g "$pgid" --arg s "$started" '.servers = [{app: "map", port: 9, pgid: $g, started: $s}]' \
  "$run_open/state.json" >"$tmp_dir/state.json" && mv "$tmp_dir/state.json" "$run_open/state.json"
python3 -c 'import time; time.sleep(300)' "/tmp/pr-local-test/$(basename "$run_open")/wt/README.md" >/dev/null 2>&1 &
editor=$!
out="$(bash "$prt" down "$run_open" --keep-drafts 2>&1)"
assert_eq "down fails while a program names the run's checkout" "1" "$?"
assert_contains "it names that program" "LEFT RUNNING process $editor" "$out"
assert_contains "it says cleanup is incomplete" "SERVERS_LEFT unidentified (cleanup is incomplete" "$out"
assert_eq "it doesn't stop that program" "yes" "$(kill -0 "$editor" 2>/dev/null && echo yes || echo no)"
assert_eq "it still stops the app" "no" "$(kill -0 -- "-$pgid" 2>/dev/null && echo yes || echo no)"
kill "$editor"
wait "$editor" 2>/dev/null
bash "$prt" down "$run_open" >/dev/null 2>&1
assert_eq "down succeeds once that program has ended" "0" "$?"

# --- down: it goes on when one app's result can't be saved
git -C "$origin" update-ref refs/pull/1/head "$c1"
out="$(cd "$tmp_dir/main" && bash "$prt" init 1 2>&1)"
run_two="$(sed -n 's/^RUN_DIR=//p' <<<"$out")"
pgid="$(bash -c 'set -m; sleep 300 >/dev/null 2>&1 & echo $!')"
pgid2="$(bash -c 'set -m; sleep 300 >/dev/null 2>&1 & echo $!')"
start_of() { bash -c '. "$1"; proc_start "$2"' _ "$prt" "$1"; }
jq --argjson g "$pgid" --arg s "$(start_of "$pgid")" --argjson g2 "$pgid2" --arg s2 "$(start_of "$pgid2")" \
  '.servers = [{app: "map", port: 9, pgid: $g, started: $s}, {app: "me", port: 9, pgid: $g2, started: $s2}]' \
  "$run_two/state.json" >"$tmp_dir/state.json" && mv "$tmp_dir/state.json" "$run_two/state.json"
printf '#!/usr/bin/env bash\ncase "$*" in "--arg a map .servers |= "*) exit 1 ;; esac\nexec %q "$@"\n' "$(command -v jq)" >"$bin/jq"
chmod +x "$bin/jq"
out="$(bash "$prt" down "$run_two" --keep-drafts 2>&1)"
assert_eq "down fails when a result can't be saved" "1" "$?"
rm "$bin/jq"
assert_contains "it names that app" "NOT SAVED map:" "$out"
assert_eq "it doesn't call the app left running" "0" "$(grep -c SERVERS_LEFT <<<"$out")"
assert_eq "it still stops the next app" "no" "$(kill -0 -- "-$pgid2" 2>/dev/null && echo yes || echo no)"
assert_contains "it goes on to the containers" "DOCKER_REMOVED" "$out"
assert_contains "it goes on to the worktree" "WORKTREE_REMOVED" "$out"
assert_eq "only the unsaved app is still recorded" "map" "$(jq -r '[.servers[].app] | join(" ")' "$run_two/state.json")"
assert_eq "a failed save leaves no temporary file" "" "$(find "$run_two" -name '.state.*')"
bash "$prt" down "$run_two" >/dev/null 2>&1
assert_eq "the next down succeeds" "0" "$?"

# --- down: a port still in use after every app has stopped is named
git -C "$origin" update-ref refs/pull/1/head "$c1"
out="$(cd "$tmp_dir/main" && bash "$prt" init 1 2>&1)"
run_down="$(sed -n 's/^RUN_DIR=//p' <<<"$out")"
pgid="$(bash -c 'set -m; sleep 300 >/dev/null 2>&1 & echo $!')"
started="$(bash -c '. "$1"; proc_start "$2"' _ "$prt" "$pgid")"
rm -f "$tmp_dir/other.pid"
python3 "$tmp_dir/listen.py" "$free_port" "$tmp_dir/other.pid" >/dev/null 2>&1
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$tmp_dir/other.pid" ] && break; sleep 0.2; done
jq --argjson g "$pgid" --arg s "$started" --argjson p "$free_port" '.servers = [{app: "map", port: $p, pgid: $g, started: $s}]' \
  "$run_down/state.json" >"$tmp_dir/state.json" && mv "$tmp_dir/state.json" "$run_down/state.json"
out="$(bash "$prt" down "$run_down" 2>&1)"
assert_eq "down succeeds when every app stopped" "0" "$?"
assert_contains "it names a port another program still uses" "SERVERS_STOPPED (still listening: $free_port," "$out"
assert_eq "it stopped the app" "no" "$(kill -0 -- "-$pgid" 2>/dev/null && echo yes || echo no)"
assert_eq "it leaves the other program alone" "yes" "$(kill -0 "$(cat "$tmp_dir/other.pid")" 2>/dev/null && echo yes || echo no)"
kill "$(cat "$tmp_dir/other.pid")"

# --- init: a run-id collision retries instead of reusing another run's directory
git -C "$origin" update-ref refs/pull/1/head "$c1"
mkdir -p "$PRT_ROOT/pr1-aaaa"
echo keep >"$PRT_ROOT/pr1-aaaa/sentinel"
printf 'aaaa\nbbbb\n' >"$tmp_dir/suffixes"
cat >"$bin/openssl" <<EOF
#!/usr/bin/env bash
head -n1 "$tmp_dir/suffixes"
sed -i.bak 1d "$tmp_dir/suffixes"
EOF
chmod +x "$bin/openssl"
out="$(cd "$tmp_dir/main" && bash "$prt" init 1 2>&1)"
assert_eq "init succeeds despite a colliding run id" "0" "$?"
assert_contains "init takes the next suffix" "RUN_DIR=$PRT_ROOT/pr1-bbbb" "$out"
assert_eq "the colliding run is untouched" "keep" "$(cat "$PRT_ROOT/pr1-aaaa/sentinel")"
rm "$bin/openssl"

if [ "$failures" -ne 0 ]; then
  echo "${failures} assertion(s) failed"
  exit 1
fi
echo "All prt.sh tests passed"
