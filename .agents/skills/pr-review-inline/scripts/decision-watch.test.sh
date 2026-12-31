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
n=$(($(cat "$FX/count" 2>/dev/null || echo 0) + 1))
echo "$n" >"$FX/count"
while [ ! -f "$FX/answer.$n" ] && [ "$n" -gt 1 ]; do n=$((n - 1)); done
if [ "$(cat "$FX/answer.$n")" = FAIL ]; then exit 1; fi
out=""
while [ $# -gt 0 ]; do
  [ "$1" != --output-last-message ] || out="$2"
  shift
done
if [ -n "$out" ]; then cat "$FX/answer.$n" >"$out"; else cat "$FX/answer.$n"; fi
CLI
cp "$tmp_dir/bin/claude" "$tmp_dir/bin/codex"
printf '#!/usr/bin/env bash\nexit 0\n' >"$tmp_dir/bin/sleep"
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
  "$(grep -c -- '--tools  --allowedTools mcp__claude_ai_Slack__slack_get_reactions,' "$FX/args")"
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

[ "$failures" -eq 0 ] || exit 1
