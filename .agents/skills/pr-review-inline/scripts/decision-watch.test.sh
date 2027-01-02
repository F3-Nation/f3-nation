#!/usr/bin/env bash
# Regression tests for decision-watch.sh, run against fake `claude` and `codex` CLIs
# that answer from fixtures and a no-op `sleep`.
# Run directly: bash .agents/skills/pr-review-inline/scripts/decision-watch.test.sh
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then
    echo "FAIL: decision-watch tests need jq, which CI must provide"
    exit 1
  fi
  echo "SKIP: decision-watch tests need jq, which isn't installed"
  exit 0
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
watch="${script_dir}/decision-watch.sh"
failures=0

tmp_dir=""
trap 'if [ -n "$tmp_dir" ]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/decision-watch-test.XXXXXX")" || exit 1
mkdir "$tmp_dir/bin" || exit 1
export FX="$tmp_dir"

# Call N answers with $FX/answer.N, or the highest-numbered one after that.
cat >"$tmp_dir/bin/claude" <<'CLI'
#!/usr/bin/env bash
printf '%s\n' "$*" | tr '\n' ' ' >>"$FX/args"
pwd >"$FX/pwd"
echo "${MCP_CONNECTION_NONBLOCKING:-unset}" >"$FX/mcp"
n=$(($(cat "$FX/count" 2>/dev/null || echo 0) + 1))
echo "$n" >"$FX/count"
while [ ! -f "$FX/answer.$n" ] && [ "$n" -gt 1 ]; do n=$((n - 1)); done
if [ "$(cat "$FX/answer.$n")" = FAIL ]; then
  echo "login expired" >&2
  exit 1
fi
# HANG approves if nobody stops it; STUBBORN also ignores TERM. Short naps, so
# that a stopped fake leaves no long-lived child.
case "$(cat "$FX/answer.$n")" in
  HANG | STUBBORN | CHATTY)
    [ "$(cat "$FX/answer.$n")" != CHATTY ] || echo "progress: reading" >&2
    [ "$(cat "$FX/answer.$n")" != STUBBORN ] || trap '' TERM
    for _ in $(seq 150); do /bin/sleep 0.1; done
    echo "REACTIONS check=yes x=no"
    exit 0
    ;;
  READ_FAILED) echo "progress: reading" >&2 ;;
esac
out=""
while [ $# -gt 0 ]; do
  [ "$1" != --output-last-message ] || out="$2"
  shift
done
if [ -n "$out" ]; then cat "$FX/answer.$n" >"$out"; else cat "$FX/answer.$n"; fi
CLI
cp "$tmp_dir/bin/claude" "$tmp_dir/bin/codex"
# Waits between checks return at once. The watchdog's default limit (300) and the
# hang case's (1) are real, as is its grace before SIGKILL (5), or every call would be stopped as it started.
printf '#!/usr/bin/env bash\ncase "$1" in 1 | 5 | 300) exec /bin/sleep "$1" ;; esac\n' >"$tmp_dir/bin/sleep"
chmod +x "$tmp_dir/bin/claude" "$tmp_dir/bin/codex" "$tmp_dir/bin/sleep"

url="https://x.slack.com/archives/C123/p1700000000000100"
yes="REACTIONS check=yes x=no"
reset() { rm -f "$FX"/answer.* "$FX/count" "$FX/args" "$FX/pwd"; }
answer() { printf '%s\n' "$2" >"$FX/answer.$1"; }
run() { PATH="$tmp_dir/bin:$PATH" bash "$watch" --agent "${agent:-claude}" --url "$url" "$@" 2>/dev/null; }
check() {
  if [ "$2" != "$3" ]; then
    printf 'FAIL: %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$3"
    failures=$((failures + 1))
  else
    echo "PASS: $1"
  fi
}

reset
answer 1 "$yes"
check "a check mark approves, read through claude" approved "$(run)"
check "claude gets no built-in tool and only the reaction read" 1 \
  "$(grep -c -- '--tools  --allowedTools mcp__claude_ai_Slack__slack_get_reactions,mcp__plugin_slack_slack__slack_get_reactions --permission-mode dontAsk --setting-sources  --no-session-persistence' "$FX/args")"
check "claude waits for its Slack connection to load" false "$(cat "$FX/mcp")"
check "the prompt asks for a failed read to be named" 1 "$(grep -c 'READ_FAILED if you have one' "$FX/args")"
check "the message comes from the permalink" 1 "$(grep -c 'message_ts 1700000000.000100' "$FX/args")"
check "the headless run starts outside the checkout" 1 "$(grep -c decision-watch "$FX/pwd")"

reset
answer 1 "$yes"
check "approval is read through codex" approved "$(agent=codex run)"
check "codex runs read-only" 1 "$(grep -c -- 'exec --sandbox read-only' "$FX/args")"

reset
answer 1 "REACTIONS check=yes x=yes"
check "an x outweighs a check mark" denied "$(run)"

reset
answer 1 "REACTIONS check=no x=yes"
answer 2 "$yes"
check "after a denial is handled, the wait goes on to approval" approved "$(run --denied-seen)"
check "it polled past the denial" 2 "$(cat "$FX/count")"

reset
answer 1 "REACTIONS check=no x=no"
check "no reaction waits until the timeout" timeout "$(run --timeout 1 --interval 1)"

reset
answer 1 FAIL
answer 2 "Looks approved to me"
answer 3 "$yes"
check "a failed or unclear check is retried" approved "$(run)"

reset
answer 1 FAIL
out="$(run)"
check "three unusable answers running give up" "unavailable 2 3" "${out%%$'\n'*} $? $(cat "$FX/count")"
check "the reason says what the CLI said" 1 "$(grep -c 'login expired' <<<"$out")"

reset
answer 1 READ_FAILED
answer 2 "$yes"
check "a failed Slack read is retried" approved "$(run)"

reset
answer 1 FAIL
answer 2 FAIL
answer 3 "REACTIONS check=no x=no"
answer 4 FAIL
answer 5 "$yes"
check "a good answer starts the failure count over" approved "$(run)"

reset
answer 1 HANG
out="$(run --call-limit 1)"
check "a hung assistant is stopped and counts as unusable" "unavailable 2 3" "${out%%$'\n'*} $? $(cat "$FX/count")"
check "the reason says it ran out of time" 1 "$(grep -c 'stopped after running past 1 seconds' <<<"$out")"

reset
answer 1 CHATTY
out="$(run --call-limit 1)"
check "the time limit is named even after progress output" 1 \
  "$(grep -c 'stopped after running past 1 seconds; last output: progress: reading' <<<"$out")"

reset
answer 1 HANG
answer 2 FAIL
out="$(run --call-limit 1)"
check "a later failure isn't blamed on an earlier time limit" "1 0" \
  "$(grep -c 'login expired' <<<"$out") $(grep -c 'stopped after' <<<"$out")"

reset
answer 1 STUBBORN
out="$(run --call-limit 1)"
check "an assistant that ignores TERM is killed" "unavailable 2 3" "${out%%$'\n'*} $? $(cat "$FX/count")"

reset
answer 1 READ_FAILED
out="$(run)"
check "the reason prefers the answer to progress output" 1 "$(grep -c 'claude: READ_FAILED\|: READ_FAILED' <<<"$out")"

reset
answer 1 NO_SLACK
out="$(run)"
check "no Slack tool isn't retried" "unavailable 2 1" "${out%%$'\n'*} $? $(cat "$FX/count")"

url="https://x.slack.com/archives/C123/p1700000005000000?thread_ts=1700000000.000100&cid=C123"
reset
answer 1 "$yes"
run >/dev/null
check "a reply's permalink is refused" 1 "$?"

url="https://example.com/archives/C123/p1700000000000100"
run >/dev/null
check "another host is refused" 1 "$?"

# The author watch: a fake gh answers the PR read from $FX/pull and the comment
# list from $FX/comments, through the script's own --jq.
cat >"$tmp_dir/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$2" in
  */pulls/*/comments*) file="$FX/line-comments" ;;
  */pulls/*) file="$FX/pull" ;;
  *) file="$FX/comments" ;;
esac
[ -f "$file" ] || [ "$file" != "$FX/line-comments" ] || exit 0
[ -f "$file" ] || exit 1
while [ "$1" != --jq ]; do shift; done
jq -r "$2" "$file"
GH
chmod +x "$tmp_dir/bin/gh"

pull() { printf '{"state":"%s","head":{"sha":"%s"},"user":{"login":"amy"}}' "$1" "$2" >"$FX/pull"; }
comment() { printf '[{"user":{"login":"%s"},"created_at":"%s","id":7}]' "$1" "$2" >"$FX/comments"; }
author() {
  PATH="$tmp_dir/bin:$PATH" bash "$watch" --repo o/r --pr 5 --since-sha abc1234 \
    --since 2030-01-02T00:00:00Z --interval 1 --timeout 1 --quiet "${quiet:-0}" 2>/dev/null
}

pull open abc1234ff
echo '[]' >"$FX/comments"
check "nothing new from the author waits" timeout "$(author)"
pull open def5678
check "a push is an update" updated "$(author)"
check "a push isn't reported until the author is quiet" timeout "$(quiet=60 author)"
pull open abc1234ff
comment amy 2030-01-03T00:00:00Z
check "the author's reply is an update" updated "$(author)"
echo '[]' >"$FX/comments"
printf '[{"user":{"login":"amy"},"created_at":"2030-01-03T00:00:00Z","id":9}]' >"$FX/line-comments"
check "the author's reply on a line is an update" updated "$(author)"
rm "$FX/line-comments"
comment bob 2030-01-03T00:00:00Z
check "someone else's comment isn't" timeout "$(author)"
comment amy 2030-01-01T00:00:00Z
check "an older comment edited since isn't" timeout "$(author)"
pull closed def5678
check "a closed PR ends the wait" closed "$(author)"
# Four failed reads, one good, one failed, then closed: the count starts over.
cp "$tmp_dir/bin/gh" "$tmp_dir/gh.plain"
cat >"$tmp_dir/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$2" in
  */comments*) ;;
  */pulls/*)
    n=$(($(cat "$FX/flaky" 2>/dev/null || echo 0) + 1))
    echo "$n" >"$FX/flaky"
    case "$n" in
      5) echo "open abc1234ff amy" ;;
      7) echo "closed abc1234ff amy" ;;
      *) exit 1 ;;
    esac
    ;;
esac
GH
check "a good read starts the GitHub failure count over" closed \
  "$(PATH="$tmp_dir/bin:$PATH" bash "$watch" --repo o/r --pr 5 --since-sha abc1234 --since 2030-01-02T00:00:00Z 2>/dev/null)"
cp "$tmp_dir/gh.plain" "$tmp_dir/bin/gh"

rm "$FX/pull"
out="$(PATH="$tmp_dir/bin:$PATH" bash "$watch" --repo o/r --pr 5 --since-sha abc1234 --since 2030-01-02T00:00:00Z 2>/dev/null)"
check "GitHub failing gives up" "unavailable 2" "${out%%$'\n'*} $?"

url="https://x.slack.com/archives/C123/p1700000000000100"
reset
answer 1 "$yes"
pull closed abc1234ff
check "a closed PR ends the reaction wait" closed "$(run --repo o/r --pr 5)"
check "it asks no model about a closed PR" 0 "$(cat "$FX/count" 2>/dev/null || echo 0)"
pull open abc1234ff
check "an open PR reads the reactions" approved "$(run --repo o/r --pr 5)"

# A head that goes back to the denied commit and out again starts the quiet
# time over: the fourth read sees the denied commit, the others the new head.
cat >"$tmp_dir/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$2" in
  */comments*) ;;
  */pulls/*)
    n=$(($(cat "$FX/reads" 2>/dev/null || echo 0) + 1))
    echo "$n" >"$FX/reads"
    if [ "$n" = 4 ]; then echo "open abc1234ff amy"; else echo "open def5678 amy"; fi
    ;;
esac
GH
# This one counts seconds, so it needs the real sleep.
rm "$tmp_dir/bin/sleep"
out="$(PATH="$tmp_dir/bin:$PATH" bash "$watch" --repo o/r --pr 5 --since-sha abc1234 \
  --since 2030-01-02T00:00:00Z --interval 1 --quiet 10 --timeout 12 2>/dev/null)"
check "a head put back restarts the quiet time" timeout "$out"

# A conversation comment that follows a line comment starts the quiet time over.
cat >"$tmp_dir/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$2" in
  */pulls/*/comments*) echo "amy 2030-01-03T00:00:00Z 9" ;;
  */comments*)
    n=$(($(cat "$FX/talks" 2>/dev/null || echo 0) + 1))
    echo "$n" >"$FX/talks"
    [ "$n" -lt 4 ] || echo "amy 2030-01-03T00:01:00Z 7"
    ;;
  */pulls/*) echo "open abc1234ff amy" ;;
esac
GH
out="$(PATH="$tmp_dir/bin:$PATH" bash "$watch" --repo o/r --pr 5 --since-sha abc1234 \
  --since 2030-01-02T00:00:00Z --interval 1 --quiet 10 --timeout 11 2>/dev/null)"
check "a second comment restarts the quiet time" timeout "$out"

# The long interval is cut short: a recorded nap shows how long it was.
printf '#!/usr/bin/env bash\necho "$1" >>"$FX/naps"\nexec /bin/sleep "$1"\n' >"$tmp_dir/bin/sleep"
chmod +x "$tmp_dir/bin/sleep"
rm -f "$FX/naps"
reset
answer 1 "REACTIONS check=no x=no"
check "a timeout shorter than the interval returns" timeout "$(run --timeout 1 --interval 20 --call-limit 2)"
check "without sleeping the whole interval" 0 "$(grep -cx 20 "$FX/naps")"

[ "$failures" -eq 0 ] || exit 1
