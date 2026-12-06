#!/usr/bin/env bash
# Regression tests for pri.sh, the pr-review-inline helper. Runs it against a throwaway
# origin/clone with a stubbed gh and PRI_ROOT pointed at a temp directory, so no real PR or
# /tmp/pr-review-inline state is touched. Covers:
#   - pick_depth: the seat tier each kind of diff gets, both sides of every threshold
#   - diff_ranges and nearest_line: the changed lines a comment can move to
#   - prepare: pinned refs, a detached worktree, gating, the claim, and the --rereview checkpoint;
#     one posting run per PR, and no assignee on a PR that is closed or whose setup failed
#   - briefs: every placeholder filled from the skill's own files, lanes split across seats
#   - post: dry-run and pinned runs refuse, a moved head stops it, a 422 moves prose to the
#     nearest changed line and never a suggestion, a rerun never double-posts, and an empty
#     review posts the clean comment the user was shown
#   - cleanup: worktree, refs and run directory removed, ledger written once
# Missing prerequisites (jq, git) fail the test.
# Run directly: bash .agents/skills/pr-review-inline/scripts/pri.test.sh
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
pri="$script_dir/pri.sh"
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
for tool in jq git; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "FAIL: $tool is required to test pri.sh"
    exit 1
  fi
done

work="$(mktemp -d /tmp/pri-test.XXXXXX)"
trap 'rm -rf "$work"' EXIT
export PRI_ROOT="$work/runs"
unset PR_TRIAGE_LEDGER GH_REPO
# Hooks and config from the checkout running this test must not reach the throwaway repository.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

# --- pure functions ---------------------------------------------------------------------------
# shellcheck source=/dev/null
PRI_SOURCE_ONLY=1 source "$pri"
set +e

depth_of() { printf '%b' "$1" | pick_depth "${2:-}" "${3:-false}" "${4:-}" | sed -n 's/^DEPTH=//p'; }
seats_of() { printf '%b' "$1" | pick_depth "" false | sed -n 's/^SEATS=//p'; }

assert_eq "a one-line code change gets five seats" five "$(depth_of '1\t0\tapps/map/src/page.tsx\n')"
assert_eq "five seats are one per lens" "correctness access failure-paths tests docs-truth" "$(seats_of '700\t0\tapps/map/src/a.ts\n')"
assert_eq "over 1,000 lines splits correctness" "correctness-a correctness-b access failure-paths tests docs-truth" "$(seats_of '1001\t0\tapps/map/src/a.ts\n')"
assert_eq "exactly 1,000 lines does not split correctness" "correctness access failure-paths tests docs-truth" "$(seats_of '1000\t0\tapps/map/src/a.ts\n')"
assert_eq "lockfile lines don't count toward the split" "correctness access failure-paths tests docs-truth" "$(seats_of '10\t0\tapps/map/src/a.ts\n5000\t4000\tpnpm-lock.yaml\n')"
assert_eq "prose only gets the docs seat" docs "$(depth_of '900\t0\tdocs/testing.md\n3\t0\tREADME.md\n')"
assert_eq "the docs seat has the docs lens alone" "docs-truth" "$(seats_of '9\t0\tdocs/testing.md\n')"
assert_eq "prose with a lockfile is not docs-only" five "$(depth_of '9\t0\tdocs/testing.md\n40\t2\tpnpm-lock.yaml\n')"
assert_eq "prose with code is not docs-only" five "$(depth_of '9\t0\tdocs/testing.md\n3\t0\tapps/map/src/a.ts\n')"
assert_eq "prose added where code was removed is not docs-only" five "$(depth_of '0\t9\tscripts/a.sh\n9\t0\tdocs/a.md\n')"
assert_eq "a skill file is never docs-only" five "$(depth_of '3\t1\t.agents/skills/tdd/SKILL.md\n')"
assert_eq "AGENTS.md is never docs-only" five "$(depth_of '3\t1\tAGENTS.md\n')"
assert_eq "a nested AGENTS.md is never docs-only" five "$(depth_of '3\t1\tpackages/api/AGENTS.md\n')"
assert_eq "the AI guardrails doc is never docs-only" five "$(depth_of '3\t1\tdocs/AI_GUARDRAILS.md\n')"
assert_eq "gated prose is not docs-only" five "$(depth_of '3\t1\tdocs/testing.md\n' fork)"
assert_eq "another repository's prose still gets the docs seat" docs "$(depth_of '3\t1\tdocs/testing.md\n' '' true)"
assert_eq "a diff with no files is not docs-only" five "$(depth_of '')"
assert_eq "a binary file is code" five "$(depth_of '-\t-\tapps/map/public/a.png\n')"

ranges="$work/ranges.tsv"
diff_ranges >"$ranges" <<'DIFF'
diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -10,2 +10,3 @@ ctx
@@ -40 +41,0 @@ ctx
diff --git a/db/x.sql b/db/x.sql
--- a/db/x.sql
+++ b/db/x.sql
@@ -3 +3 @@
--- a removed SQL comment
+++ an added line that starts with two plus signs
@@ -9 +9 @@
diff --git a/src/new.ts b/src/new.ts
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,4 @@
DIFF
assert_eq "diff_ranges lists each side's changed lines" \
  $'src/a.ts\tLEFT\t10\t11\nsrc/a.ts\tRIGHT\t10\t12\nsrc/a.ts\tLEFT\t40\t40\nsrc/new.ts\tRIGHT\t1\t4' "$(grep -v '^db/' "$ranges")"
assert_eq "a removed or added line that looks like a file header keeps the file's path" \
  $'db/x.sql\tLEFT\t3\t3\ndb/x.sql\tRIGHT\t3\t3\ndb/x.sql\tLEFT\t9\t9\ndb/x.sql\tRIGHT\t9\t9' "$(grep '^db/' "$ranges")"
assert_eq "nearest_line keeps a changed line" 11 "$(nearest_line "$ranges" src/a.ts RIGHT 11)"
assert_eq "nearest_line moves to the closest range" 12 "$(nearest_line "$ranges" src/a.ts RIGHT 30)"
assert_eq "nearest_line respects the side" 40 "$(nearest_line "$ranges" src/a.ts LEFT 30)"
assert_eq "nearest_line has nothing for an unchanged file" "" "$(nearest_line "$ranges" src/other.ts RIGHT 3)"

# --- end to end against a throwaway repository and a stubbed gh ----------------------------------
git init -q --bare "$work/origin.git"
git clone -q "$work/origin.git" "$work/repo" 2>/dev/null
cd "$work/repo" || exit 1
git config user.email t@example.com
git config user.name t
git config commit.gpgsign false
mkdir -p scripts src
printf '#!/usr/bin/env bash\necho "gh-check $*" >>"%s/gh-check.log"\necho "gh-check" >>"%s/stub/calls.log"\n' "$work" "$work" >scripts/gh-check.sh
printf 'one\ntwo\nthree\n' >src/a.ts
git add . && git commit -qm base && git branch -M main && git push -q origin main
git checkout -q -b feature
printf 'one\nTWO\nthree\nfour\n' >src/a.ts
git commit -qam first && first_sha=$(git rev-parse HEAD)
printf 'one\nTWO\nthree\nFOUR\n' >src/a.ts
git commit -qam second && head_sha=$(git rev-parse HEAD)
git push -q origin "feature:refs/pull/7/head"
git checkout -q main

mkdir "$work/bin"
# With PRI_TEST_OLD_GIT set, git behaves like a version that can't merge trees in memory.
REAL_GIT=$(command -v git)
export REAL_GIT
cat >"$work/bin/git" <<'STUB'
#!/usr/bin/env bash
if [ -n "${PRI_TEST_OLD_GIT:-}" ]; then
  for arg in "$@"; do
    if [ "$arg" = merge-tree ]; then
      echo "usage: git merge-tree <base-tree> <branch1> <branch2>" >&2
      exit 129
    fi
  done
fi
exec "$REAL_GIT" "$@"
STUB
chmod +x "$work/bin/git"
# With PRI_TEST_NO_STATE set, the jq call that writes a new run's state fails.
REAL_JQ=$(command -v jq)
export REAL_JQ
cat >"$work/bin/jq" <<'STUB'
#!/usr/bin/env bash
if [ -n "${PRI_TEST_NO_STATE:-}" ]; then
  for arg in "$@"; do
    case "$arg" in *"posted: []"*) echo "jq: write error" >&2 && exit 2 ;; esac
  done
fi
exec "$REAL_JQ" "$@"
STUB
chmod +x "$work/bin/jq"
cat >"$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
# Answers only the calls pri.sh makes. State comes from files in $GH_STUB.
echo "$*" >>"$GH_STUB/calls.log"
case "$1 $2" in
  "repo view") echo "acme/app" ;;
  "pr view")
    if [[ "$*" == *"--jq .headRefOid"* ]]; then cat "$GH_STUB/head"
    elif [[ "$*" == *"--jq .mergeable"* ]]; then cat "$GH_STUB/mergeable"; else
      printf '{"number":7,"headRefOid":"%s","baseRefName":"main","state":"%s","url":"https://github.com/acme/app/pull/7","author":{"login":"%s"},"assignees":[%s]}\n' \
        "$(cat "$GH_STUB/head")" "$(cat "$GH_STUB/state")" "$(cat "$GH_STUB/author")" "$(cat "$GH_STUB/assignees")"
    fi ;;
  "pr edit") exit 0 ;;
  "api user") echo "reviewer" ;;
  "api repos/acme/app/pulls/7") cat "$GH_STUB/assoc" ;;
  "api repos/acme/app/pulls/7/comments")
    if [[ "$*" == *"body=@"* ]]; then
      line=$(printf '%s\n' "$@" | sed -n 's/^line=//p')
      reject=$(cat "$GH_STUB/reject-line" 2>/dev/null)
      if [ "$line" = "$reject" ] || [ "$reject" = all ]; then echo "gh: Validation Failed (HTTP 422)" >&2; exit 1; fi
      echo "https://github.com/acme/app/pull/7#r$line"
    else cat "$GH_STUB/inline.jsonl"; fi ;;
  "api repos/acme/app/issues/7/comments")
    if [[ "$*" == *"body=@"* ]]; then echo "https://github.com/acme/app/pull/7#clean"
    elif [ -f "$GH_STUB/conversation-error" ]; then cat "$GH_STUB/conversation-error" >&2; exit 1
    else cat "$GH_STUB/conversation.jsonl"; fi ;;
  *) echo "unexpected gh call: $*" >&2; exit 9 ;;
esac
STUB
chmod +x "$work/bin/gh"
export GH_STUB="$work/stub" PATH="$work/bin:$PATH"
mkdir "$GH_STUB"
echo "$head_sha" >"$GH_STUB/head"
echo author1 >"$GH_STUB/author"
echo OPEN >"$GH_STUB/state"
echo MERGEABLE >"$GH_STUB/mergeable"
: >"$GH_STUB/assignees"
printf 'MEMBER\tfalse\n' >"$GH_STUB/assoc"
: >"$GH_STUB/inline.jsonl"
: >"$GH_STUB/conversation.jsonl"
val() { printf '%s\n' "$1" | sed -n "s/^$2=//p"; }
# How many comments the stub was asked to post, inline and conversation together.
posts() { grep -c 'body=@' "$GH_STUB/calls.log"; }

out=$(bash "$pri" prepare 7 2>&1)
run=$(val "$out" RUN_DIR)
assert_eq "prepare reviews the PR head" "$head_sha" "$(val "$out" HEAD_SHA)"
assert_eq "prepare checks the worktree out at the head, detached" "$head_sha HEAD" \
  "$(git -C "$run/wt" rev-parse HEAD) $(git -C "$run/wt" rev-parse --abbrev-ref HEAD)"
assert_eq "a member's small change gets five seats" "five correctness access failure-paths tests docs-truth" "$(val "$out" DEPTH) $(val "$out" SEATS)"
assert_eq "a member's PR is not gated" no "$(val "$out" GATED)"
assert_eq "prepare claims the PR" "assigned to you" "$(val "$out" ASSIGNEE)"
assert_contains "a posting run needs write access" "gh-check --require-write" "$(cat "$work/gh-check.log")"
assert_contains "the saved diff is the PR's" "+FOUR" "$(cat "$run/diff.patch")"
assert_eq "prepare leaves the user's checkout on its branch" main "$(git rev-parse --abbrev-ref HEAD)"

# briefs: every placeholder filled, from the skill's own files
out=$(bash "$pri" briefs "$run" 2>&1)
assert_contains "briefs refuses without a description" "description.md first" "$out"
echo "Uppercases two lines." >"$run/description.md"
out=$(bash "$pri" briefs "$run" 2>&1)
brief=$(cat "$run/brief-access.md")
assert_contains "the brief carries the description" "Uppercases two lines." "$brief"
assert_contains "the brief points at the worktree and head" "$run/wt, detached at $head_sha" "$brief"
assert_eq "a seat gets only its own lens" 1 "$(grep -c '^Lane: ' "$run/brief-access.md")"
assert_contains "a seat is told who covers the other lanes" "Other reviewers cover these lanes: correctness, failure-paths, tests, docs-truth." "$brief"
assert_contains "the docs seat gets the docs lens" "Lane: comment and doc truth" "$(cat "$run/brief-docs-truth.md")"
assert_contains "standards come from the merge base" "git show \"$(jq -r .merge_base "$run/state.json"):<path>\"" "$brief"
assert_eq "no placeholder is left unfilled" "" "$(grep -E '\[(DESCRIPTION|REQUIREMENTS|LENS|OTHER_LANES|EXISTING|FOCUS|GATED|WORKTREE_PATH|HEAD_SHA|BASE_SHA|STANDARDS_SOURCE)\]' "$run"/brief-*.md)"
# A prose-only run has one seat.
cp "$run/state.json" "$work/state.keep"
jq '.depth = "docs" | .seats = "docs-truth"' "$work/state.keep" >"$run/state.json"
bash "$pri" briefs "$run" >/dev/null 2>&1
assert_contains "a lone seat is told it is alone" "You are the only reviewer" "$(cat "$run/brief-docs-truth.md")"
cp "$work/state.keep" "$run/state.json"
out=$(bash "$pri" briefs "$run" --five "touches a permission check" 2>&1)
assert_contains "briefs takes no options" "unknown option: --five" "$out"
out=$(bash "$pri" briefs "$run" 2>&1)
assert_contains "briefs prints the depth" "DEPTH=five" "$out"

# post: validation, the 422 retry, and no double posting
mkbody() { printf '**🟡 Suggestion** · correctness\n\nText.\n\n%s\n\n_written by Test Model_\n' "${2:-<!-- pr-review-inline -->}" >"$run/bodies/$1"; }
mkbody 01.md
cp "$run/bodies/01.md" "$work/01.md"
mkbody 02.md
echo '[{"file":"01.md","path":"src/a.ts","line":2,"side":"RIGHT"},{"file":"02.md","path":"src/a.ts","line":30,"side":"RIGHT"}]' >"$run/findings.json"
echo 30 >"$GH_STUB/reject-line"
out=$(bash "$pri" post "$run" --signature "Test Model" 2>&1)
assert_contains "a finding posts on its line" "POSTED 01.md https://github.com/acme/app/pull/7#r2" "$out"
assert_contains "a 422 moves the comment to the nearest changed line" "POSTED 02.md https://github.com/acme/app/pull/7#r4 (moved from line 30 to 4" "$out"
assert_contains "a comment goes to the reviewed commit, file, line and side, with its own body" \
  "-F body=@$run/bodies/01.md -f commit_id=$head_sha -f path=src/a.ts -F line=2 -f side=RIGHT --jq" "$(cat "$GH_STUB/calls.log")"
out=$(bash "$pri" post "$run" --signature "Test Model" 2>&1)
assert_contains "a second post run doesn't post again" "ALREADY_POSTED 01.md" "$out"
assert_eq "nothing is posted twice" "POSTED_COUNT=0" "$(printf '%s\n' "$out" | grep POSTED_COUNT)"
mkbody 05.md
echo '[{"file":"05.md","path":"src/a.ts","line":2,"start_line":1,"side":"LEFT"}]' >"$run/findings.json"
bash "$pri" post "$run" --signature "Test Model" >/dev/null 2>&1
assert_contains "a multi-line comment on removed code keeps its range and side" \
  "-F body=@$run/bodies/05.md -f commit_id=$head_sha -f path=src/a.ts -F line=2 -f side=LEFT -F start_line=1 -f start_side=LEFT" "$(cat "$GH_STUB/calls.log")"
posts_before=$(posts)
printf 'not a line number\n' >"$work/secret.txt"
for bad in "\"@$work/secret.txt\"" 2 0 1.5; do
  echo "[{\"file\":\"05.md\",\"path\":\"src/a.ts\",\"line\":2,\"start_line\":$bad,\"side\":\"LEFT\"}]" >"$run/findings.json"
  out=$(bash "$pri" post "$run" --signature "Test Model" 2>&1)
  assert_contains "start_line $bad is refused" "start_line, when given, a smaller one" "$out"
done
echo '[{"file":"05.md","path":"src/a.ts","line":"@x","side":"LEFT"}]' >"$run/findings.json"
out=$(bash "$pri" post "$run" --signature "Test Model" 2>&1)
assert_contains "a line that isn't a number is refused" "needs path, line and side" "$out"
assert_eq "a refused finding sends nothing to GitHub" "$posts_before" "$(posts)"
printf 'no marker\n\n_written by Test Model_\n' >"$run/bodies/03.md"
echo '[{"file":"03.md","path":"src/a.ts","line":2,"side":"RIGHT"}]' >"$run/findings.json"
out=$(bash "$pri" post "$run" --signature "Test Model" 2>&1)
assert_contains "a body without the marker is refused" "lacks the marker" "$out"
mkbody 04.md
echo '[{"file":"04.md","path":"src/a.ts","line":2,"side":"BOTH"}]' >"$run/findings.json"
out=$(bash "$pri" post "$run" --signature "Test Model" 2>&1)
assert_contains "a finding without a valid side is refused" "needs path, line and side" "$out"

# cleanup: everything this run made is gone, and the ledger line is written
export PR_TRIAGE_LEDGER="$work/ledger/reviews.tsv"
out=$(bash "$pri" cleanup "$run" 2>&1)
assert_contains "cleanup removes the worktree" "WORKTREE_REMOVED=yes" "$out"
assert_eq "cleanup deletes the run directory" no "$([ -e "$run" ] && echo yes || echo no)"
assert_eq "cleanup deletes the run's refs" "" "$(git for-each-ref refs/pr-review-inline)"
assert_eq "cleanup unregisters the worktree" 1 "$(git worktree list | wc -l | tr -d ' ')"
assert_eq "the ledger records the reviewed commit" "acme/app	7	pr-review-inline	$head_sha" "$(cut -f1-4 "$PR_TRIAGE_LEDGER")"

# clean review, self-review, and an existing assignee
echo reviewer >"$GH_STUB/author"
out=$(bash "$pri" prepare 7 2>&1)
run=$(val "$out" RUN_DIR)
assert_eq "a self-review isn't assigned" "skipped (self-review)" "$(val "$out" ASSIGNEE)"
echo '[]' >"$run/findings.json"
out=$(bash "$pri" post "$run" 2>&1)
assert_contains "the clean comment needs a signature" "--signature" "$out"
out=$(bash "$pri" post "$run" --signature "Test Model" --open-existing 2 2>&1)
assert_contains "an empty review posts the clean comment" "CLEAN_COMMENT https://github.com/acme/app/pull/7#clean" "$out"
assert_contains "open earlier comments change the clean comment's wording" "found no new issues** at commit \`$head_sha\` (2 already raised" "$(cat "$run/bodies/clean.md")"
assert_eq "the clean comment ends with the signature" "_written by Test Model_" "$(tail -1 "$run/bodies/clean.md")"
out=$(bash "$pri" post "$run" --signature "Test Model" --open-existing 2 2>&1)
assert_contains "a second post run doesn't repeat the clean comment" "ALREADY_POSTED clean" "$out"
assert_eq "GitHub gets one clean comment" 1 "$(grep -c '^api repos/acme/app/issues/7/comments .*body=@' "$GH_STUB/calls.log")"
bash "$pri" cleanup "$run" --incomplete >/dev/null 2>&1
assert_eq "an incomplete run adds no ledger line" 1 "$(wc -l <"$PR_TRIAGE_LEDGER" | tr -d ' ')"
echo author1 >"$GH_STUB/author"
out=$(bash "$pri" prepare 7 2>&1)
run=$(val "$out" RUN_DIR)
mkbody 01.md
echo '[{"file":"01.md","path":"src/a.ts","line":2,"side":"RIGHT"}]' >"$run/findings.json"
echo all >"$GH_STUB/reject-line"
out=$(bash "$pri" post "$run" --signature "Test Model" 2>&1)
assert_eq "post fails when a finding didn't reach GitHub" 3 "$?"
assert_contains "a finding GitHub rejects on every line is skipped" "SKIPPED 01.md src/a.ts:2" "$out"
out=$(bash "$pri" cleanup "$run" 2>&1)
assert_contains "cleanup says a finding was never delivered" "UNDELIVERED=1" "$out"
assert_eq "cleanup keeps a draft GitHub never received" yes "$([ -f "$run/bodies/01.md" ] && echo yes || echo no)"
assert_eq "a run with a skipped finding adds no ledger line" 1 "$(wc -l <"$PR_TRIAGE_LEDGER" | tr -d ' ')"
rm -rf "$run"
echo 30 >"$GH_STUB/reject-line"
calls_before=$(wc -l <"$GH_STUB/calls.log" | tr -d ' ')
bash "$pri" prepare https://github.com/acme/app/pull/7 --dry-run >"$work/url-run.txt" 2>&1
assert_eq "the access check runs before any other gh call" gh-check "$(sed -n "$((calls_before + 1))p" "$GH_STUB/calls.log")"
bash "$pri" cleanup "$(val "$(cat "$work/url-run.txt")" RUN_DIR)" >/dev/null 2>&1
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
run=$(val "$out" RUN_DIR)
mkbody 01.md
echo '[{"file":"01.md","path":"src/a.ts","line":2,"side":"RIGHT"}]' >"$run/findings.json"
bash "$pri" cleanup "$run" --keep-drafts >/dev/null 2>&1
assert_eq "a dry run nobody approved adds no ledger line" 1 "$(wc -l <"$PR_TRIAGE_LEDGER" | tr -d ' ')"
out=$(bash "$pri" post "$run" --signature "Test Model" --approved 2>&1)
assert_contains "drafts nobody was shown can't be approved" "post --preview first" "$out"
bash "$pri" post "$run" --signature "Test Model" --preview >/dev/null 2>&1
bash "$pri" post "$run" --signature "Test Model" --approved >/dev/null 2>&1
bash "$pri" cleanup "$run" >/dev/null 2>&1
assert_eq "an approved and posted dry run adds its ledger line" 2 "$(wc -l <"$PR_TRIAGE_LEDGER" | tr -d ' ')"
unset PR_TRIAGE_LEDGER
echo '{"login":"other-reviewer"}' >"$GH_STUB/assignees"
edits_before=$(grep -c '^pr edit' "$GH_STUB/calls.log")
out=$(bash "$pri" prepare 7 2>&1)
run=$(val "$out" RUN_DIR)
assert_eq "another reviewer's claim is reported, not replaced" "already assigned to other-reviewer" "$(val "$out" ASSIGNEE)"
assert_eq "no assignee call is made over another reviewer" "$edits_before" "$(grep -c '^pr edit' "$GH_STUB/calls.log")"
bash "$pri" cleanup "$run" >/dev/null 2>&1
: >"$GH_STUB/assignees"

# one posting run per PR
out=$(bash "$pri" prepare 7 2>&1)
run=$(val "$out" RUN_DIR)
out=$(bash "$pri" prepare 7 2>&1)
assert_eq "a second posting run on the same PR is refused" 1 "$?"
assert_contains "the refusal names the run that has the PR" "already reviewing PR 7 to post on it: $run" "$out"
assert_eq "the first run is left as it was" "yes yes" "$([ -d "$run/wt" ] && echo yes) $([ -f "$run/state.json" ] && echo yes)"
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
dry_run=$(val "$out" RUN_DIR)
assert_eq "a dry run can start beside a posting run" true "$(val "$out" DRY_RUN)"
mkbody 01.md
cp "$run/bodies/01.md" "$dry_run/bodies/01.md"
echo '[{"file":"01.md","path":"src/a.ts","line":2,"side":"RIGHT"}]' >"$dry_run/findings.json"
bash "$pri" post "$dry_run" --signature "Test Model" --preview >/dev/null 2>&1
out=$(bash "$pri" post "$dry_run" --signature "Test Model" --approved 2>&1)
assert_contains "a dry run's drafts wait for the posting run to finish" "already reviewing PR 7 to post on it: $run" "$out"
bash "$pri" cleanup "$dry_run" >/dev/null 2>&1
assert_eq "another PR in the same repository can be claimed" ok "$(claim_take acme/app 8 "$work/other-run" && echo ok)"
claim_release acme/app 8 "$work/other-run"

# the author pushes while the reviewers work
echo '[{"file":"01.md","path":"src/a.ts","line":2,"side":"RIGHT"}]' >"$run/findings.json"
posts_before=$(posts)
echo "$first_sha" >"$GH_STUB/head"
out=$(bash "$pri" post "$run" --signature "Test Model" 2>&1)
assert_eq "posting stops when the author has pushed" 4 "$?"
assert_contains "posting says the head moved" "HEAD_MOVED=$first_sha" "$out"
echo '[]' >"$run/findings.json"
out=$(bash "$pri" post "$run" --signature "Test Model" 2>&1)
assert_eq "a clean review stops too when the author has pushed" 4 "$?"
assert_eq "nothing is posted for a review of an older head" "$posts_before" "$(posts)"
echo "$head_sha" >"$GH_STUB/head"

# a suggestion is never moved to another line
# shellcheck disable=SC2016 # the backticks are markdown, not a command
printf '**🟡 Suggestion** · correctness\n\nText.\n\n```suggestion\nfour\n```\n\n<!-- pr-review-inline -->\n\n_written by Test Model_\n' >"$run/bodies/02.md"
echo '[{"file":"02.md","path":"src/a.ts","line":30,"side":"RIGHT"}]' >"$run/findings.json"
posts_before=$(posts)
out=$(bash "$pri" post "$run" --signature "Test Model" 2>&1)
assert_eq "post fails when a suggestion's lines are rejected" 3 "$?"
assert_contains "a rejected suggestion is skipped" "SKIPPED 02.md src/a.ts:30" "$out"
assert_eq "a rejected suggestion is tried once, on its own lines" "$((posts_before + 1))" "$(posts)"

# a ref git can't delete keeps the run for another cleanup
ref=$(jq -r .ref "$run/state.json")
: >"$work/repo/.git/$ref.lock"
out=$(bash "$pri" cleanup "$run" 2>&1)
assert_eq "cleanup fails when a ref can't be deleted" 1 "$?"
assert_contains "cleanup says which ref is left" "REFS_REMOVED=no" "$out"
assert_eq "the run's state is kept for a retry" yes "$([ -f "$run/state.json" ] && echo yes || echo no)"
rm -f "$work/repo/.git/$ref.lock"
out=$(bash "$pri" cleanup "$run" 2>&1)
assert_contains "the retry keeps the undelivered draft" "UNDELIVERED=1" "$out"
assert_eq "the retry deletes both refs" "" "$(git for-each-ref refs/pr-review-inline)"
rm -rf "$run"
out=$(bash "$pri" prepare 7 2>&1)
assert_eq "cleanup frees the PR for the next posting run" 0 "$?"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1

# a PR that isn't open, or a prepare that fails, is never assigned
edits_before=$(grep -c '^pr edit' "$GH_STUB/calls.log")
echo MERGED >"$GH_STUB/state"
out=$(bash "$pri" prepare 7 2>&1)
assert_eq "a merged PR isn't assigned" "skipped (the PR is MERGED)" "$(val "$out" ASSIGNEE)"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1
echo OPEN >"$GH_STUB/state"
echo 0000000000000000000000000000000000000000 >"$GH_STUB/head"
out=$(bash "$pri" prepare 7 2>&1)
assert_contains "a posting run stops when the fetched head isn't the PR's" "head moved" "$out"
echo "$head_sha" >"$GH_STUB/head"
echo "gh: API rate limit exceeded (HTTP 403)" >"$GH_STUB/conversation-error"
out=$(bash "$pri" prepare 7 2>&1)
assert_eq "prepare fails when the conversation can't be read" 1 "$?"
assert_contains "the failure carries GitHub's own message" "couldn't read the PR's conversation: gh: API rate limit exceeded" "$out"
assert_eq "no assignee call is made for a closed PR or a failed prepare" "$edits_before" "$(grep -c '^pr edit' "$GH_STUB/calls.log")"
assert_eq "a failed posting run leaves nothing behind, its claim included" "0 " \
  "$(find "$PRI_ROOT" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ') $(git for-each-ref refs/pr-review-inline)"
echo "gh: Not Found (HTTP 404)" >"$GH_STUB/conversation-error"
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
assert_eq "a repository with no conversation endpoint is reviewed without it" unavailable "$(val "$out" CONVERSATION_COMMENTS)"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1
rm -f "$GH_STUB/conversation-error"

# a git that can't check for conflicts itself asks GitHub, for the current head only
export PRI_TEST_OLD_GIT=1
echo CONFLICTING >"$GH_STUB/mergeable"
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
assert_eq "GitHub's answer stands in for the local conflict check" conflicting "$(val "$out" CONFLICTS)"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1
echo UNKNOWN >"$GH_STUB/mergeable"
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
assert_eq "no answer from either is unknown, not clean" unknown "$(val "$out" CONFLICTS)"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1
echo MERGEABLE >"$GH_STUB/mergeable"
out=$(bash "$pri" prepare 7 --at "$first_sha" 2>&1)
assert_eq "GitHub's answer isn't used for an earlier commit" unknown "$(val "$out" CONFLICTS)"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1
unset PRI_TEST_OLD_GIT

# a dry run's clean comment is shown before it is approved, and declining every finding posts nothing
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
run=$(val "$out" RUN_DIR)
echo '[]' >"$run/findings.json"
out=$(bash "$pri" post "$run" --signature "Test Model" --preview 2>&1)
assert_contains "a clean dry run shows the comment it would post" "**pr-review-inline found no issues** at commit \`$head_sha\`." "$out"
posts_before=$(posts)
out=$(bash "$pri" post "$run" --approved 2>&1)
assert_contains "the approved clean comment is posted" "CLEAN_COMMENT https://github.com/acme/app/pull/7#clean" "$out"
assert_eq "it is the comment that was shown" "_written by Test Model_" "$(tail -1 "$run/bodies/clean.md")"
bash "$pri" cleanup "$run" >/dev/null 2>&1
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
run=$(val "$out" RUN_DIR)
mkbody 01.md
echo '[{"file":"01.md","path":"src/a.ts","line":2,"side":"RIGHT"}]' >"$run/findings.json"
bash "$pri" post "$run" --signature "Test Model" --preview >/dev/null 2>&1
echo '[]' >"$run/findings.json"
posts_before=$(posts)
out=$(bash "$pri" post "$run" --signature "Test Model" --approved 2>&1)
assert_contains "declining every finding is not a clean review" "NOTHING_APPROVED" "$out"
assert_eq "declining every finding posts nothing" "$posts_before" "$(posts)"
assert_eq "declining every finding is not recorded as a review" false "$(jq -r .complete "$run/state.json")"
bash "$pri" cleanup "$run" >/dev/null 2>&1

# two approved dry runs can't post at once: the first to start posting holds the PR
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
run=$(val "$out" RUN_DIR)
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
other_run=$(val "$out" RUN_DIR)
for r in "$run" "$other_run"; do
  cp "$work/01.md" "$r/bodies/01.md"
  echo '[{"file":"01.md","path":"src/a.ts","line":2,"side":"RIGHT"}]' >"$r/findings.json"
  bash "$pri" post "$r" --signature "Test Model" --preview >/dev/null 2>&1
done
# The first run is partway through posting.
claim_take acme/app 7 "$run"
posts_before=$(posts)
out=$(bash "$pri" post "$other_run" --signature "Test Model" --approved 2>&1)
assert_contains "a second approved dry run waits for the first" "already reviewing PR 7 to post on it: $run" "$out"
assert_eq "the waiting run posts nothing" "$posts_before" "$(posts)"
assert_eq "the waiting run leaves the first run's claim alone" "$run" "$(claim_holder acme/app 7)"
# A second post command on the run that is already posting can't post or free the PR.
mkdir "$run/.posting" && echo $$ >"$run/.posting/pid"
out=$(bash "$pri" post "$run" --signature "Test Model" --approved 2>&1)
assert_contains "a second post command on the same run is refused" "already posting this run's comments" "$out"
assert_eq "the second command posts nothing" "$posts_before" "$(posts)"
assert_eq "the second command leaves the first one's claim alone" "$run" "$(claim_holder acme/app 7)"
assert_eq "the second command leaves the first one's lock alone" "$$" "$(cat "$run/.posting/pid")"
# A lock that names no process yet belongs to a command that is still starting.
rm "$run/.posting/pid"
out=$(bash "$pri" post "$run" --signature "Test Model" --approved 2>&1)
assert_contains "a lock with no process yet is left to the command starting" "(process starting)" "$out"
assert_eq "that command posts nothing and leaves the lock" "$posts_before yes" "$(posts) $([ -d "$run/.posting" ] && echo yes || echo no)"
# The first command was killed: its lock names a process that is gone.
echo 99999999 >"$run/.posting/pid"
# Another command is already replacing that lock.
mkdir "$run/.posting.recover"
out=$(bash "$pri" post "$run" --signature "Test Model" --approved 2>&1)
assert_contains "a dead lock that another command is replacing is left to it" "taking over this run's lock" "$out"
assert_eq "that command posts nothing and leaves the lock and its guard" "$posts_before 99999999 yes" \
  "$(posts) $(cat "$run/.posting/pid") $([ -d "$run/.posting.recover" ] && echo yes || echo no)"
rmdir "$run/.posting.recover"
# Two commands find the same dead lock at once: the comment is still posted once.
bash "$pri" post "$run" --signature "Test Model" --approved >"$work/race1.out" 2>&1 &
race1=$!
bash "$pri" post "$run" --signature "Test Model" --approved >"$work/race2.out" 2>&1 &
wait "$race1" "$!"
out=$(cat "$work/race1.out" "$work/race2.out")
assert_contains "the run holding the PR posts" "POSTED 01.md" "$out"
assert_eq "two commands racing for a dead lock post the comment once" "$((posts_before + 1))" "$(posts)"
assert_eq "the takeover guard is gone once the commands end" no "$([ -e "$run/.posting.recover" ] && echo yes || echo no)"
# A command killed before it wrote its process id leaves a lock that names nobody.
mkdir "$run/.posting" && touch -t 202001010000 "$run/.posting"
out=$(bash "$pri" post "$run" --signature "Test Model" --approved 2>&1)
assert_contains "an old lock that names no process is replaced" "ALREADY_POSTED 01.md" "$out"
assert_eq "and removed once the command ends" no "$([ -e "$run/.posting" ] && echo yes || echo no)"
# A command killed while replacing a dead lock leaves its guard behind.
mkdir "$run/.posting" "$run/.posting.recover" && echo 99999999 >"$run/.posting/pid"
touch -t 202001010000 "$run/.posting.recover"
out=$(bash "$pri" post "$run" --signature "Test Model" --approved 2>&1)
assert_contains "an old takeover guard is replaced" "ALREADY_POSTED 01.md" "$out"
assert_eq "the lock and the guard are gone afterwards" "no no" \
  "$([ -e "$run/.posting" ] && echo yes || echo no) $([ -e "$run/.posting.recover" ] && echo yes || echo no)"
assert_eq "none of those retries posted again" "$((posts_before + 1))" "$(posts)"
assert_eq "the post lock is gone once the command ends" no "$([ -e "$run/.posting" ] && echo yes || echo no)"
assert_eq "the PR is free once the posting command ends" "" "$(claim_holder acme/app 7)"
bash "$pri" cleanup "$run" >/dev/null 2>&1
bash "$pri" cleanup "$other_run" >/dev/null 2>&1

# a run whose state can't be saved is never assigned
edits_before=$(grep -c '^pr edit' "$GH_STUB/calls.log")
out=$(PRI_TEST_NO_STATE=1 bash "$pri" prepare 7 2>&1)
assert_eq "prepare fails when the run's state can't be saved" 1 "$?"
assert_eq "no assignee call is made when the state wasn't saved" "$edits_before" "$(grep -c '^pr edit' "$GH_STUB/calls.log")"
assert_eq "that failed run leaves nothing behind" 0 "$(find "$PRI_ROOT" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')"

# gating
printf 'CONTRIBUTOR\tfalse\n' >"$GH_STUB/assoc"
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
run=$(val "$out" RUN_DIR)
assert_eq "an outside contributor's PR is gated" "author association CONTRIBUTOR" "$(val "$out" GATED)"
assert_eq "a gated small PR gets five seats, and says why" "five gated PR (author association CONTRIBUTOR)" "$(val "$out" DEPTH) $(val "$out" DEPTH_REASON)"
assert_eq "a dry run doesn't claim the PR" "skipped (dry run)" "$(val "$out" ASSIGNEE)"
echo "Uppercases two lines." >"$run/description.md"
bash "$pri" briefs "$run" >/dev/null 2>&1
assert_contains "a gated brief says so" "This PR is gated (author association CONTRIBUTOR)" "$(cat "$run/brief-tests.md")"
mkbody 01.md
echo '[{"file":"01.md","path":"src/a.ts","line":2,"side":"RIGHT"}]' >"$run/findings.json"
out=$(bash "$pri" post "$run" --signature "Test Model" 2>&1)
assert_contains "a dry run posts nothing without approval" "dry run" "$out"
out=$(bash "$pri" post "$run" --signature "Test Model" --preview 2>&1)
assert_eq "a preview counts the drafts and posts nothing" "DRAFTS=1" "$out"
echo "$first_sha" >"$GH_STUB/head"
out=$(bash "$pri" post "$run" --signature "Test Model" --approved 2>&1)
assert_contains "approved drafts stop when the author has pushed" "HEAD_MOVED=$first_sha" "$out"
echo "$head_sha" >"$GH_STUB/head"
out=$(bash "$pri" post "$run" --signature "Test Model" --approved 2>&1)
assert_contains "approved drafts post" "POSTED 01.md" "$out"
out=$(bash "$pri" cleanup "$run" --keep-drafts 2>&1)
assert_eq "--keep-drafts keeps the bodies and drops the worktree" "yes no" "$([ -f "$run/bodies/01.md" ] && echo yes) $([ -e "$run/wt" ] && echo yes || echo no)"
bash "$pri" cleanup "$run" >/dev/null 2>&1
printf 'MEMBER\ttrue\n' >"$GH_STUB/assoc"
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
assert_eq "a fork PR is gated" fork "$(val "$out" GATED)"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1
printf 'MEMBER\tfalse\n' >"$GH_STUB/assoc"

# --at pins a past commit and can never post
out=$(bash "$pri" prepare 7 --at "$first_sha" 2>&1)
run=$(val "$out" RUN_DIR)
assert_eq "--at reviews the named commit" "$first_sha" "$(val "$out" HEAD_SHA)"
assert_eq "--at is always a dry run" true "$(val "$out" DRY_RUN)"
echo '[]' >"$run/findings.json"
out=$(bash "$pri" post "$run" --signature "Test Model" --approved 2>&1)
assert_contains "a pinned run never posts" "never posted" "$out"
bash "$pri" cleanup "$run" >/dev/null 2>&1
{
  jq -cn --arg s "$first_sha" '{path: "src/a.ts", line: 2, sha: $s, at: "2026-01-01T00:00:00Z", user: "bot", reply: false, body: "raised before the pin"}'
  jq -cn --arg s "$first_sha" '{path: "src/a.ts", line: 2, sha: $s, at: "2026-01-02T00:00:00Z", user: "reviewer", reply: false, body: "the earlier review\n<!-- pr-review-inline -->"}'
  jq -cn --arg s "$head_sha" '{path: "src/a.ts", line: 4, sha: $s, at: "2026-01-03T00:00:00Z", user: "bot", reply: false, body: "raised on a later commit"}'
} >"$GH_STUB/inline.jsonl"
{
  jq -cn '{at: "2026-01-01T12:00:00Z", user: "human", body: "said before the review"}'
  jq -cn '{at: "2026-01-05T00:00:00Z", user: "human", body: "said after the review"}'
} >"$GH_STUB/conversation.jsonl"
out=$(bash "$pri" prepare 7 --at "$first_sha" 2>&1)
assert_eq "a pinned run lists only what was raised before that commit's review, and nothing of this skill's" \
  $'src/a.ts:2 — @bot: raised before the pin\n(conversation) — @human: said before the review' "$(cat "$(val "$out" EXISTING)")"
: >"$GH_STUB/conversation.jsonl"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1

git checkout -q -b sibling main
printf 'elsewhere\n' >src/b.ts
git add . && git commit -qm sibling && sibling_sha=$(git rev-parse HEAD)
git checkout -q main
out=$(bash "$pri" prepare 7 --at "$sibling_sha" 2>&1)
assert_contains "--at refuses a commit from another branch" "is not part of PR 7" "$out"
out=$(bash "$pri" prepare 7 --at "$(git rev-parse main)" 2>&1)
assert_contains "--at refuses a commit of the base branch" "on the base branch" "$out"

# --rereview: only this account's marked comment inside the PR is a checkpoint.
# The stub returns what gh's --jq would have produced.
jq -cn --arg s "$first_sha" '{path: "src/a.ts", line: 2, sha: $s, at: "2026-01-02T00:00:00Z", user: "reviewer", reply: false, body: "x\n<!-- pr-review-inline -->"}' >"$GH_STUB/inline.jsonl"
out=$(bash "$pri" prepare 7 --rereview --dry-run 2>&1)
run=$(val "$out" RUN_DIR)
assert_eq "--rereview starts from this account's last reviewed commit" "$first_sha" "$(val "$out" DIFF_BASE)"
assert_eq "the re-review diff holds only the newer commit" 1 "$(grep -c '^+[A-Za-z]' "$run/diff.patch")"
bash "$pri" cleanup "$run" >/dev/null 2>&1
jq -c '.user = "someone-else"' "$GH_STUB/inline.jsonl" >"$work/c2.jsonl" && cp "$work/c2.jsonl" "$GH_STUB/inline.jsonl"
main_sha=$(git rev-parse main)
out=$(bash "$pri" prepare 7 --at "$first_sha" --rereview 2>&1)
assert_contains "--at and --rereview can't be combined" "--at can't be combined with --rereview" "$out"
out=$(bash "$pri" prepare 7 --rereview --dry-run 2>&1)
assert_eq "prepare succeeds with someone else's marker on the PR" 0 "$?"
assert_eq "someone else's marker is not a checkpoint" "$main_sha" "$(val "$out" DIFF_BASE)"
assert_contains "existing comments are listed for the reviewers" "src/a.ts:2 — @someone-else: x" "$(cat "$(val "$out" EXISTING)")"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1
jq -c '.user = "reviewer" | .body = "x\n<!-- pr-review-inline-incomplete -->"' "$GH_STUB/inline.jsonl" >"$work/c3.jsonl" && cp "$work/c3.jsonl" "$GH_STUB/inline.jsonl"
out=$(bash "$pri" prepare 7 --rereview --dry-run 2>&1)
assert_eq "prepare succeeds with an incomplete run's marker on the PR" 0 "$?"
assert_eq "an incomplete run is not a checkpoint" "$main_sha" "$(val "$out" DIFF_BASE)"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1

# a renamed file is sized by its changed lines
: >"$GH_STUB/inline.jsonl"
git checkout -q -b moved main
mkdir tools && git mv scripts/gh-check.sh tools/gh-check.sh
git commit -qm "move a script" && moved_sha=$(git rev-parse HEAD)
git push -q origin "+moved:refs/pull/7/head"
git checkout -q feature -- scripts/gh-check.sh 2>/dev/null
git checkout -q main
echo "$moved_sha" >"$GH_STUB/head"
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
assert_eq "a moved script is a code change" five "$(val "$out" DEPTH)"
assert_eq "a moved file's unchanged lines don't count toward the size" 0 "$(sed -n "s/^LINES=//p" "$(val "$out" RUN_DIR)/depth.env")"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1

# two correctness seats each get real work, or correctness stays one seat
git checkout -q -b big main
seq 1 1100 >src/big.ts && git add src/big.ts && git commit -qm "one big file"
git push -q origin "+big:refs/pull/7/head"
git rev-parse HEAD >"$GH_STUB/head"
git checkout -q main
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
run=$(val "$out" RUN_DIR)
assert_eq "one file holding the whole diff keeps correctness as one seat" \
  "correctness access failure-paths tests docs-truth" "$(val "$out" SEATS)"
bash "$pri" cleanup "$run" >/dev/null 2>&1
git checkout -q big
seq 1 700 >src/x.ts && seq 1 600 >src/y.ts && seq 1 5000 >pnpm-lock.yaml
git rm -q src/big.ts && git mv src/a.ts src/renamed.ts
git add . && git commit -qm "two files, a lockfile and a move"
git push -q origin "+big:refs/pull/7/head"
git rev-parse HEAD >"$GH_STUB/head"
git checkout -q main
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
run=$(val "$out" RUN_DIR)
assert_eq "a large diff across files splits correctness" \
  "correctness-a correctness-b access failure-paths tests docs-truth" "$(val "$out" SEATS)"
echo "Adds numbered files." >"$run/description.md"
bash "$pri" briefs "$run" >/dev/null 2>&1
assert_eq "the first correctness seat gets the lockfile, the moved file and half the real lines" \
  $'- pnpm-lock.yaml\n- src/renamed.ts\n- src/x.ts' "$(grep -E '^- (src/|pnpm-lock)' "$run/brief-correctness-a.md")"
assert_eq "the second correctness seat gets the rest, not an empty list" \
  "- src/y.ts" "$(grep -E '^- (src/|pnpm-lock)' "$run/brief-correctness-b.md")"
bash "$pri" cleanup "$run" >/dev/null 2>&1

# a pinned run with no earlier review cuts off at the next commit that follows the pinned one,
# not at an older commit a merge brought in
git checkout -q -b pinned main
printf 'p\n' >src/p.ts && git add src/p.ts
GIT_AUTHOR_DATE=2026-01-03T00:00:00Z GIT_COMMITTER_DATE=2026-01-03T00:00:00Z git commit -qm pinned
pinned_sha=$(git rev-parse HEAD)
git checkout -q -b side main
printf 's\n' >src/s.ts && git add src/s.ts
GIT_AUTHOR_DATE=2026-01-02T00:00:00Z GIT_COMMITTER_DATE=2026-01-02T00:00:00Z git commit -qm side
git checkout -q pinned
GIT_AUTHOR_DATE=2026-01-05T00:00:00Z GIT_COMMITTER_DATE=2026-01-05T00:00:00Z git merge -q --no-ff -m merge side
git push -q origin "+pinned:refs/pull/7/head"
git rev-parse HEAD >"$GH_STUB/head"
git checkout -q main
jq -cn --arg s "$pinned_sha" '{path: "src/p.ts", line: 1, sha: $s, at: "2026-01-04T00:00:00Z", user: "bot", reply: false, body: "raised before the next commit"}' >"$GH_STUB/inline.jsonl"
out=$(bash "$pri" prepare 7 --at "$pinned_sha" 2>&1)
assert_eq "a merged-in older commit doesn't move a pinned run's cutoff earlier" \
  "src/p.ts:1 — @bot: raised before the next commit" "$(cat "$(val "$out" EXISTING)")"
bash "$pri" cleanup "$(val "$out" RUN_DIR)" >/dev/null 2>&1
: >"$GH_STUB/inline.jsonl"

# a failed prepare leaves nothing behind
echo 0000000000000000000000000000000000000000 >"$GH_STUB/head"
out=$(bash "$pri" prepare 7 --dry-run 2>&1)
assert_contains "prepare stops when the fetched head isn't the PR's" "head moved" "$out"
assert_eq "a failed prepare leaves no run directory, ref or worktree" "0  1" \
  "$(find "$PRI_ROOT" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ') $(git for-each-ref refs/pr-review-inline) $(git worktree list | wc -l | tr -d ' ')"
out=$(bash "$pri" cleanup "$work/repo" 2>&1)
assert_contains "cleanup refuses a directory that isn't a run" "not a pr-review-inline run directory" "$out"

echo
if [[ "$failures" -gt 0 ]]; then
  echo "pri.sh tests: ${failures} failed"
  exit 1
fi
echo "pri.sh tests: all passed"
