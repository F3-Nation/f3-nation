---
name: pr-review-inline
description: 'Use when the user wants a GitHub pull request reviewed with the findings posted as inline, line-level comments on the PR ("review PR #N and comment inline", "inline PR review", "leave inline review comments"). Not for reading or addressing comments already on a PR — use address-pr-comments.'
compatibility: Any agent with a shell (Claude Code, Codex, Cursor and others). Needs bash, git, gh (authenticated) and jq. Every prompt it uses ships with it, so no plugin or other skill is needed; a sub-agent tool gives each reviewer its own context.
---

# Inline PR Review

## Overview

Review a PR and post every finding as its own inline comment, on the file and line it is about.
Separate reviewers produce the findings. A helper script, `scripts/pri.sh`, does the mechanical
work around them (pre-flight, the isolated checkout, the reviewer briefs, posting, cleanup), so
this session's turns go to reading the code and judging the findings.

Conventions:

- **Inline, one comment per finding.** Each finding is its own line-level comment, so the author
  sees how many things need fixing and exactly where. No review-summary comment; the one
  top-level comment is the short "no issues" note a clean review posts (the post step).
- **Every comment serves two readers.** A plain-language explanation for a human who may not
  read the code, then a `## For the coding agent` section with a self-contained spec an AI agent
  can execute without any other context ([`comment-format.md`](comment-format.md)).
- **Follow the repo's [GitHub write rules](../../../AGENTS.md#writing-to-github)** for the
  signature and thread handling. The helper runs the pre-flight.
- **Review the PR head SHA** the helper pinned, never the user's working tree.
- **The diff is the source of truth for what the PR does.** The report leads with a summary
  derived from the code (the characterize step). The PR's title and body are read only after the review
  (the stated-intent step), so neither the reviewers nor this session judge the code by the author's account
  of it.
- **Reviewers suggest, authors fix.** Never push to the PR's branch, update it from the base
  branch, or edit its title or description, unless the user explicitly asks for that change on
  this PR. The fix goes in the comment for the author to make.
- **The same review in every agent.** The prompts come from this skill's own files, and the
  helper picks the number of reviewers from the diff. Nothing installed on the reviewer's
  machine changes them, and the request can only add the options and focus aspects below.

Options the user may pass:

- `--dry-run`: draft the comments and show them in the conversation; post only the ones the
  user then approves.
- `--rereview`: review only the commits since this account's last review of the PR.
- `--at <commit>`: review the PR as it stood at an earlier commit. Always a dry run, and its
  drafts can never be posted. It can't be combined with `--rereview`.
- Review aspects to focus on.

How deep the review goes is not an option. If the request asks for a deep, full, quick or
shallow review, say that the skill picks the depth from the diff, and carry on.

## Requirements

| Need                                 | If missing                                                                                                                                                                                                        |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git`, `gh` (`gh auth status`), `jq` | The helper stops and names the tool. Install hints: `brew install <tool>` (macOS), `sudo apt install <tool>` (WSL/Linux).                                                                                         |
| A sub-agent tool                     | Continue, and tell the user now that each reviewer will run as a pass in this session rather than in its own context. "Run the reviewers" says how to keep those passes independent; the report says it happened. |

The helper checks for merge conflicts with Git 2.38 or newer. With an older Git it asks GitHub
instead, which answers only for the PR's current head and doesn't name the conflicting files.

A sub-agent tool is any tool that starts a new agent with its own empty context and only the
prompt you give it. Claude Code calls it the Agent tool; other agents name it differently, and
some don't have one.

## The helper

`<P>` below means `bash <repo root>/.agents/skills/pr-review-inline/scripts/pri.sh`, with
`<repo root>` the absolute path of the user's own checkout, written out in full each time.
Never run the copy inside the PR's worktree: that one comes from the PR, so a PR could change
it. `$RUN` is the `RUN_DIR` that `prepare` prints, and the PR's code is at `$RUN/wt`.

Stay in the user's checkout for the whole run. Read the PR's files by absolute path under
`$RUN/wt` and run git there with `git -C "$RUN/wt"`; never `cd` into it.

**Keep the round trips few.** Every tool call this session makes re-reads the whole
conversation so far, so the number of calls is most of what this session costs. Put reads
that don't depend on each other in one command, write several files in one command, and never
run a command only to wait or to look at a file a later step reads anyway.

## Step 1 — Prepare

```bash
<P> prepare <pr-number-or-url> [--dry-run] [--rereview] [--at <commit>]
```

Omit the PR to use the current branch's. One command runs the GitHub pre-flight (read access
for a dry run, write access otherwise), fetches the PR head and its base into refs of this
run's own, checks the head out in a detached worktree, saves the diff and the comments already
on the PR, picks the reviewers, saves the run, and last of all claims the PR with the assignee
field. A PR URL
in another repository (a private security-advisory fork, for example) works the same way.

Read its output before going on:

- **It failed.** Show the user its message and stop. Nothing is left behind, and the PR isn't
  assigned. If it says another run is already reviewing the PR to post on it, that run is
  another session's: leave it alone, and offer a `--dry-run` or to wait.
- **`PR_STATE` isn't `OPEN`:** say so and ask whether to continue. The helper doesn't assign a
  PR that isn't open.
- **`CONVERSATION_COMMENTS=unavailable`:** the repository has no conversation comments to read
  (Issues are turned off on some advisory forks), so only the inline comments were checked for
  existing feedback. Say so in the report.
- **`ASSIGNEE=already assigned to <login>`:** another reviewer has the PR. Tell the user who,
  and ask whether to continue. Never remove an assignee.
- **`GATED`** is anything but `no`: the PR is from a fork or an outside contributor, or the
  lookup failed. It gets the characterize step's safety checklist and never fewer than two reviewers. That is a reason to look
  closer, not a judgment of the author.
- **`REREVIEW`** says which commit the diff starts from, or that no earlier review could be
  used and the whole PR is under review.
- **`BEHIND`, `CONFLICTS`, `CONFLICT_FILES`** go in the report. Neither stops the review, and
  the branch is the author's to update. `CONFLICTS=unknown` means nobody checked: report it as
  unknown, never as a clean merge.

`prepare` doesn't fetch the PR's title or body. Don't fetch or open them before the stated-intent step.

## Step 2 — Characterize the diff on its own terms

Read the `DIFF` and `EXISTING` files `prepare` printed, once and in the same command, and
write a summary of what the code actually does. Every claim in it traces to a specific hunk.
If the diff does not show it, it is not in the summary.

**Output contract — these four parts, in this order:**

1. **What changed** — one sentence naming the behavioral delta: what the system does after this
   merges that it did not do before.
2. **Change inventory** — a bullet per coherent unit of work, grouped by behavior rather than
   by file: `<area or path> — what it now does differently`. A single behavior spanning six
   files is one bullet; six unrelated edits in one file are six bullets.
3. **Blast radius** — call sites and consumers touched, DB schema/migrations, env vars, public
   API or wire-contract changes, dependency changes, config and CI.
4. **Mechanical changes** — pure renames, file moves, formatting, generated files, lockfiles.
   Named here and set aside, so they do not inflate parts 1–3.

Save parts 1 and 2 as `$RUN/description.md`: the reviewers get exactly that text. If a
`docs/specs/` file clearly covers the changed behavior (search by feature and app names),
write its path and the relevant requirements to `$RUN/requirements.md`; never the PR body. If
the user named focus aspects, write them to `$RUN/focus.md`. Write these files in one command,
and run `briefs` (the next step) in that same command when the depth needs no `--five`.

**Safety checklist** (gated PRs only). Check each item against the diff and record what you
find for the report. These are the places a change can run code on a reviewer's machine or in
CI, or change what our own agents do:

- `package.json` scripts (`preinstall`, `postinstall`, `prepare`, and anything `dev`, `build`,
  or `test` now runs), and new or changed dependencies
- lockfile changes (`pnpm-lock.yaml`, `uv.lock`) that `package.json` or `pyproject.toml`
  doesn't explain (a new package, source, or resolved URL with no matching edit)
- `pnpm-workspace.yaml` (`allowBuilds`, `overrides`, catalogs) and `pyproject.toml`, which can
  change what installs and which install scripts run
- `.github/workflows/` and `.github/actions/`, especially new triggers, secrets, or
  `pull_request_target`
- `AGENTS.md`, `REVIEW.md`, `CLAUDE.md`, `.agents/skills/`, `.github/copilot-instructions.md`, and other
  agent instructions, since they change what reviewers' and authors' agents do
- new or changed outbound URLs, `.npmrc`, `scripts/`, Docker and Next.js config

A legitimate change in one of these is still recorded, so a human knows where to look. Only a
real defect becomes an inline finding; the checklist itself is report content and is never
posted.

**Existing feedback.** The `EXISTING` file has one line per comment already on the PR, from
anyone. Build `OPEN_EXISTING`, independent of what the review finds: every concern there that
still applies at `HEAD_SHA`. Read each cited line in `$RUN/wt`; a concern is closed only when
you confirm the code now does what the comment asked, or a later reply explains why it is
intended and no one disputes it (`$RUN/inline.jsonl` has the replies). Anything you can't
confirm stays open. The post step uses this list, because the review can say nothing new about a
problem it was told to skip.

## Step 3 — Run the reviewers

`prepare` picked the depth from the changed files, using the first row that matches:

| Diff                                                                                                   | Reviewers                                                                  |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Prose only, not gated                                                                                  | One, with the `docs-truth` lens                                            |
| In another repository, or touching sign-in and permission files, a database schema, a migration or SQL | Five, one per lens in [`lenses/`](lenses/)                                 |
| More than 600 changed lines                                                                            | Five; over 1,000 lines across several files, `correctness` is split in two |
| Anything else                                                                                          | Two: `correctness`, `access` and `failure-paths`; `tests` and `docs-truth` |

Prose is Markdown or plain text that no agent follows. Agent instructions are not prose,
whatever their extension: anything under `.agents/`, `.claude/` or `.github/`, any `AGENTS.md`,
`REVIEW.md` or `CLAUDE.md`, and `docs/AI_GUARDRAILS.md` and `docs/AI_DEVELOPMENT_GUIDE.md`.
They decide what commands an agent runs and what a review lets through.

The helper judges by file path, so it can miss sensitive code in a file whose name doesn't say
so. If the characterize step found that the diff changes sign-in, session, permission, token or API-key
handling, or a database schema or migration, and `DEPTH` isn't `five`, pass
`--five "<what the diff touches>"` below. That is the only change this session makes to the
depth, and it only ever adds reviewers.

```bash
<P> briefs "$RUN" [--five "<reason>"]
```

It writes one complete brief per reviewer seat, from [`reviewer-brief.md`](reviewer-brief.md)
and the lens files in this skill's own directory, and prints a `SEAT=<name> BRIEF=<path>` line
for each. Don't read the briefs or the lens files yourself; they are the reviewers' prompts.

**Run the seats.** Give each seat its own fresh sub-agent (see Requirements), never this
session's history. Start them all in one message so they run in parallel, and where the tool
offers the choice, wait for them in that same call rather than running them in the background:
a background seat wakes this session once when it finishes, and each wake-up is a round trip
that does nothing. If the tool can only run them in the background, run no command while
waiting and say nothing until the last seat has reported. The whole prompt for a seat is this,
with its own `BRIEF` path:

```text
Read the file <BRIEF> in full. It is your complete instructions for this task. Follow it and
reply with the output it asks for.
```

- **Model:** seats run on this session's model or a stronger one, never a cheaper one. If the
  tool picks the sub-agent's model itself and won't show which, say so in the report rather
  than assuming it.
- **No sub-agent tool:** run each seat yourself as its own pass, in the order `briefs` listed
  them. Read that seat's brief at the start of its pass, work from it as if it were your whole
  prompt, and write down its findings in the brief's output format before starting the next.
  If this session already has the PR's title or body in context (it wrote the PR, or the
  request quoted them), say so in the report.
- A seat that fails or returns nothing is run again once. If it fails twice, the report says
  which lanes were not reviewed; never fill them in from another seat's output. A run with an
  unreviewed lane is not a checkpoint for `--rereview` (Steps 7 and 8).

## Step 4 — Parse findings

For each finding, extract:

- `path`, `line` (and `start_line` for a multi-line span)
- `side`: `RIGHT` for added/changed code, `LEFT` for removed code
- `severity` — normalize to three buckets so the author sees priority at a glance:
  - 🔴 **Critical** — bugs, security issues, data loss, broken behavior (Critical (Must Fix))
  - 🟠 **Important** — likely wrong or risky; should fix (Important (Should Fix))
  - 🟡 **Suggestion** — style, clarity, minor improvement (Minor (Nice to Have))
- `source` — the lane the reviewer named for the finding (`failure-paths`, for example). When
  two seats raise the same problem, keep one finding and name both lanes.
- `explanation` — the prose reason
- `suggested_fix` — and whether it is a **concrete replacement for the commented line(s)**
  (eligible for a ```suggestion block) versus general advice
- `plain_summary` — what the problem is and what it means in outcomes (what breaks, for whom,
  how likely). Rewritten from the reviewer's technical `explanation`, not pasted from it.
- `agent_spec` — exact repo-relative paths, exact replacement content, and verification
  steps. Built from `suggested_fix`, filled in where the reviewer left it vague.

Keep a finding marked "outside lane" even when the seat that owns that lane didn't raise it:
that seat may have missed it. The verify step checks it like any other finding. When a finding has no
usable `path:line`, find the line yourself in `$RUN/wt`; if it can't be placed on a changed
line, drop it and record it for the report.

## Step 5 — Compare the diff against the PR's stated intent

Only now, with every seat finished, fetch what the PR claims about itself. The lines the
verify step needs to read can go in the same command:

```bash
gh pr view <n> --repo <REPO> --json title,body
```

**Output contract — a `Description accuracy` block with these three slots:**

- **Unsupported claims** — asserted in the title or body; no hunk implements it.
- **Undocumented changes** — present in the diff; absent from the title and body.
- **Contradictions** — the diff does something other than what the description states.

An empty slot is written as "none". All three empty → `Description accuracy: matches the diff.`

Steps 2 and 5 produce **report content only**. Nothing from them is posted to GitHub, and a
description mismatch is not by itself an inline finding — only an actual code defect is.

## Step 6 — Dedup, then verify

Drop a finding when a prior comment already covers it: same-or-near `path` + overlapping `line`
**and** the same underlying concern (judge semantically — exact text will not match). Also drop
a finding already addressed by a top-level comment, or one the PR description already
acknowledges as a known gap. Track every skip and the reason, for the final report.

**Then verify what's left.** Dedup first, so no effort goes into checking a duplicate. For each
remaining 🔴 and 🟠 finding, read the cited lines in `$RUN/wt` yourself and confirm the problem
is real and caused by this PR. For a 🟡 finding that makes a factual claim (expected values in a
suggested test, a behavior the code supposedly has), check that claim too. Drop or downgrade
what doesn't hold up, and record it for the report. Reviewers over-report; a wrong comment costs
the author more than a missing nit. The PR description is never evidence that a finding is
wrong; only the code is.

## Step 7 — Post each surviving finding as an individual inline comment

Write each surviving finding's comment body to its own file, `$RUN/bodies/01.md`,
`$RUN/bodies/02.md` and so on, in the format in [`comment-format.md`](comment-format.md). Use
a file-writing tool, or a quoted heredoc (`<<'BODY'`) so the shell expands nothing: the bodies
are markdown full of backticks and `$`. Then write `$RUN/findings.json`, one entry per body,
or `[]` when nothing survived:

```json
[
  {
    "file": "01.md",
    "path": "apps/api/src/router.ts",
    "line": 42,
    "side": "RIGHT"
  },
  {
    "file": "02.md",
    "path": "apps/api/src/router.ts",
    "line": 60,
    "start_line": 55,
    "side": "RIGHT"
  }
]
```

`side` is the value from the parse step, per finding. Then post them all with one command:

```bash
<P> post "$RUN" --signature "<model name>" [--open-existing <N>] [--incomplete]
```

Always post with this command, never with another tool: it records which comments reached
GitHub, and cleanup and a second `post` rely on that record.

It first checks that the PR's head is still `HEAD_SHA`. If it prints `HEAD_MOVED` and exits 4,
the author pushed while the review ran and nothing was posted: tell the user a line may have
moved or been fixed, offer a `--rereview`, and add `--stale-ok` only if they still want these
comments posted.

Then it posts one comment per finding, each on its own file and line at `HEAD_SHA`, and prints
a `POSTED` or `SKIPPED` line for each. A line GitHub rejects as outside the diff is moved to
the nearest changed line in that file, unless the comment holds a `suggestion` block: a
suggestion replaces exactly the lines it sits on, so it is skipped instead. A skipped finding
goes in the report. When any comment didn't reach GitHub it exits 3: tell the user which ones
and why, and don't treat the review as posted. Running it again posts only what hasn't been
posted. Never post a review-summary comment.

- **Clean review:** with an empty `findings.json`, it posts the one conversation comment that
  lets the author and `scripts/pr-triage.sh` see the review happened. Pass
  `--open-existing <N>` with the size of `OPEN_EXISTING` (the characterize step), not the number of findings
  the verify step dropped: when it isn't zero the comment says "no new issues" and counts them, because
  those problems may still be open whatever the reviewers reported. If the comment can't be
  posted (Issues are disabled on some advisory forks), the output says so; carry on.
- **Unreviewed lane:** if a seat failed twice, write every body with the incomplete-run marker
  that [`comment-format.md`](comment-format.md#marker-and-signature) describes and pass
  `--incomplete`. No clean-review comment is posted, and neither `--rereview` nor
  `scripts/pr-triage.sh` counts the run. Say in the report which lanes still need reviewing.
- **`--dry-run`:** run `post` with `--preview` added. It checks the drafts and posts nothing;
  for a clean review it prints the exact comment it would post. Show each drafted comment in
  full with its `path:line` in the report, or the clean-review comment, and run cleanup with
  `--keep-drafts` ("Cleanup and report"). When the user approves some or all of them, trim
  `findings.json` to the approved ones and run `<P> post "$RUN" --approved` with the same
  flags, then `<P> cleanup "$RUN"`. If the user approves none of a review's findings, nothing
  is posted, the clean-review comment included: the review did find problems. A run made with
  `--at` refuses to post.

## Step 8 — Cleanup and report

```bash
<P> cleanup "$RUN" [--keep-drafts] [--incomplete]
```

It removes the worktree, this run's refs and the run directory (`--keep-drafts` keeps the
drafted bodies for a dry run awaiting approval, and it keeps them on its own, printing
`UNDELIVERED=<n>`, when `post` left a comment unposted). When `PR_TRIAGE_LEDGER` is set, it appends the
run only if `post` delivered every comment: a dry run nobody approved, or a run with a
`SKIPPED` finding, is not recorded as a review. Pass `--incomplete` when a lane went unreviewed, so the run isn't recorded
as a review. If it prints `WORKTREE_REMOVED=no` or `REFS_REMOVED=no`, don't work around it:
give the user what it printed. The run directory is kept, so the same cleanup command can be
run again.

Then give the user the final report in the conversation, in the order and with the sections
[`report.md`](report.md) lists; read that file in the same command as the cleanup. Do not post
the report to GitHub.

## Changing this skill

A change to any file in this skill that shapes what reviewers look for or what gets posted
changes what every later review finds, and nothing fails when it gets worse. The pull request that makes such
a change says which findings it should add or stop producing, and why the change shouldn't
cost the review a defect it catches today. That includes the tier thresholds and the path
rules at the top of `scripts/pri.sh`.

Review knowledge that is about this codebase (a failure pattern, a critical check, something
not to flag) belongs in [`REVIEW.md`](../../../REVIEW.md), where every seat and every hosted
review bot reads it. A lens holds only its lane and its method.

[`pr-review-inline-multi-agent`](../pr-review-inline-multi-agent/SKILL.md) is the same review
with one reviewer per lens on every PR that isn't tiny, and no helper script. It posts the
same marker, so triage and `--rereview` count a review from either.

## Harness notes

Agent sandboxes differ; these are the known traps.

- **Run directory:** the helper works under `/tmp/pr-review-inline`, because on macOS a bare
  `mktemp -d` resolves under `$TMPDIR` (`/var/folders/...`), which some sandboxes (Claude Code
  among them) don't allow.
- **Leftover runs:** `<P> list` shows run directories still on this machine. Other sessions may
  be reviewing other PRs in parallel, so never clean up a run this session didn't create.
- **Zsh:** write the helper command out in full each time; zsh doesn't split a variable holding
  `bash <path>` into a command and its argument.
