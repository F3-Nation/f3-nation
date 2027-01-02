# Pull request review process

A pull request goes through these review stages on its way to `main`: automated AI review, a deeper AI review run by a codeowner, a hands-on test, and a codeowner's approval. After each stage, the author addresses whatever feedback it raised before the PR moves on. Most of the reviewing is done by AI, so the codeowners — all volunteers — spend their time on a PR that has already been checked, fixed, and tested. Small PRs may skip some stages; see [Small PRs](#small-prs).

Codeowners (listed in [`.github/CODEOWNERS`](../.github/CODEOWNERS)) run the review and test skills, because the results carry weight in the final review and someone accountable for the code should run them. Anyone else is welcome to run `pr-review-inline` on any PR, and `pr-local-test` on their own, as extra input, but only a codeowner's run moves the PR to its next stage in the Codeowners PR Report. Without write access to the repository, use `pr-review-inline --dry-run`, which shows you the review and posts nothing. A codeowner can run both skills on their own PR as a self-check; that run doesn't move it, so the PR still waits for another codeowner. `pnpm pr:triage` also counts runs recorded in your own local ledger, except on your own PRs. If you're an author who isn't a codeowner, your part is opening the PR, marking it ready, and addressing the feedback, including resolving the review threads.

## The flow

```mermaid
flowchart TD
    A["1. Author opens the PR as a Draft"] --> B["2. Author marks it 'Ready for review'"]
    B --> C["3. AI bots review automatically;<br/>author resolves their threads"]
    C --> D["4. A codeowner runs pr-review-inline"]
    D --> E["5. Author addresses all feedback<br/>(reply to each thread, then resolve it)"]
    E --> F{"All threads resolved?"}
    F -- "No: not yet addressed" --> E
    F -- "No: a question is waiting" --> Q["Author leaves the thread open<br/>and asks in it; nudge in Slack if it sits"]
    Q --> E
    F -- Yes --> L{"Codeowner wants<br/>a hands-on test?"}
    L -- Yes --> G["6. A codeowner runs pr-local-test<br/>(on a GitHub machine)"]
    L -- No --> I
    G --> H{"Test result"}
    H -- "❌ Don't approve yet:<br/>fixes needed" --> E
    H -- "❌ Don't approve yet:<br/>large rework" --> D
    H -- "⏸️ Can't recommend yet:<br/>clear what it names" --> L
    H -- "✅ Recommends approval" --> I["7. A codeowner reviews the PR by hand"]
    I --> J{"Codeowner satisfied?"}
    J -- "No: new comments" --> E
    J -- Yes --> K["Codeowner approves and merges"]
```

`pr-review-inline` gives the PR to several reviewers, each focused on one aspect of the code: correctness, access and data exposure, failure handling, tests, and whether the comments and docs are true. The reviewer prompts ship with the skill, so every assistant runs the same prompts. A PR that changes only ordinary docs gets just the docs reviewer. Changes to agent instructions (anything under `.agents/`, `.claude/` or `.github/`, any `AGENTS.md`, `REVIEW.md` or `CLAUDE.md`, and any doc an `AGENTS.md` tells agents they must read) count as code and get all five, and so does every PR from a fork or an outside contributor. The skill picks how deep to go from the diff, never from how it was asked: only a very small, contained change from a team member can get a single reviewer covering every aspect. The "Pick the depth" list in [`pr-review-inline`](../.agents/skills/pr-review-inline/SKILL.md) sets the exact conditions.

On a PR's first pass, the answer to "Codeowner wants a hands-on test?" is normally Yes. No is for a small PR (see [Small PRs](#small-prs)), or for fixes after a test that a reviewer can confirm by reading the diff.

The bots run on free open-source quotas, so they don't review every push. CodeRabbit reviews when the PR is marked ready and pauses after two reviewed commits ([`.coderabbit.yaml`](../.coderabbit.yaml)); Greptile reviews once when the PR is marked ready, or when it's opened or reopened out of Draft, and never on a push ([`.greptile/config.json`](../.greptile/config.json)). When the flow loops back after real changes, push the fixes together, then ask for a fresh pass with a PR comment: `@coderabbitai review` and `@greptileai`. Each request spends a review from the shared quota, so skip it for small follow-ups. The `skip-ai-review` label keeps both bots off a PR. The bots whose open threads keep the `ready for human review` label off are listed in `BOT_LOGINS` in [`ready-for-human-review-label.cjs`](../.github/scripts/ready-for-human-review-label.cjs).

## Impact review

`pr-review-inline` holds a PR that changes the architecture or a core behavior until a person
decides it should. `review-pr` runs that skill, so either one triggers it. It asks only about
decisions that are hard to undo, such as deleting data, adding a service or giving people new
access; when it can't tell whether a PR makes one, it asks. The list is in
[`impact-review.md`](../.agents/skills/pr-review-inline/impact-review.md); when a flag wasn't
needed, or one was missed, change that list.

- It fires once the AI bots have finished and their threads are resolved, so `pr-review-inline`
  waits for that.
- It adds the `impact review` label, asks in the #codeowners Slack channel, and tells the author on
  the PR that it is under review. It opens no review thread: the author has nothing to resolve.
- **The code isn't reviewed until the PR is approved.** Don't approve or merge it before then.
- React on that Slack message: ✅ approves, ❌ denies. Only those reactions decide. The author's ✅
  counts like any other codeowner's. After a ❌, say why in the thread.
- There is no time limit, and no reaction is never approval.
- A message with a `Covers:` line asks for a whole epic or issue. Your ✅ also approves its other PRs
  that stay within that decision, and they get no message of their own.
  Until then they carry the `impact review` label and wait too.
- After a ❌, once the author has pushed or replied, the run posts a **new** #codeowners message
  for a new vote. Vote on the newest message; older ones no longer count.
- The run answers on the PR with the decision, and after a ❌ with why and what clears it. It keeps
  waiting until the PR is approved, with a script that has your assistant (Claude Code or Codex)
  read the reactions through your Slack connection.
- The label stays on, so you can search it to see everything that was flagged.
- The Codeowners PR Report lists the PR under impact review while it waits on a vote. After a ❌ it is
  the author's turn: [How to tell it's your turn](#how-to-tell-its-your-turn) says where it shows then.

Only a PR that gets `pr-review-inline` is checked. Before merging one without it (see
[Small PRs](#small-prs)), make sure it needs no such decision.

## Who does what

| Stage                     | Who            | What they do                                                                                                                                               |
| ------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Open as Draft          | Author         | Opens the PR in **Draft** while the work is in progress                                                                                                    |
| 2. Ready for review       | Author         | Switches the PR to **Ready for review** once the work is ready for others to review and CI passes\*                                                        |
| 3. Bot review             | AI review bots | Post review comments automatically; nothing to start                                                                                                       |
| 4. Inline review          | A codeowner    | Runs the `pr-review-inline` skill once the bots have finished and their threads are resolved                                                               |
| 5. Address feedback       | Author         | Fixes, replies to, and resolves every thread; the `address-pr-comments` skill helps                                                                        |
| 6. Hands-on test          | A codeowner    | Runs `pr-local-test`, which [tests the PR on a GitHub machine](#hands-on-tests), once every thread is resolved, unless they decide the PR doesn't need one |
| 7. Final review and merge | A codeowner    | Reviews by hand, then approves and merges, or leaves comments that send the PR back to the author                                                          |

\* **First-time contributors:** when someone who has never had a PR merged here opens one from a fork, its CI doesn't start until a maintainer approves the run. This keeps code from an unknown account from running in the repository's CI. Mark the PR ready once the work is ready for review; CI starts after the approval. Once one of your PRs has merged, the hold no longer applies.

### How to tell it's your turn

Anyone can run `pnpm pr:triage`, author or codeowner. It sorts every open PR by the stage it's waiting on, so you can pick up whatever needs you, including your own PRs that are waiting on you. A PR shows as needing `pr-review-inline` as soon as it's ready for review, whether or not the AI bots have posted yet, so check for their reviews before you run it. `pnpm my-work` lists only the issues, PRs and security advisories that are waiting on you. [Finding PRs that need you](CONTRIBUTING.md#finding-prs-that-need-you) covers the setup and options of both.

Codeowners also get the **Codeowners PR Report** in the #monorepo Slack channel each weekday morning, except on the holidays listed in [`.github/holidays.json`](../.github/holidays.json), when it posts a holiday greeting instead. It lists the PRs a codeowner can act on that day, and those waiting on an author nobody else will remind, in six groups: it is under [impact review](#impact-review) and waiting on a vote, nobody has claimed it yet, it needs `pr-local-test`, it needs final review, approval and merge, its author replied in every open thread and at least one reply isn't recognized as settled, or it is waiting on its author for something the reminders don't cover. A PR waiting on its author isn't listed otherwise; those get the author reminders in [PRs waiting on their author](#prs-waiting-on-their-author). A PR waiting on an impact vote is listed even while its author is also reminded about something else; after a ❌ it is listed with the author's group until they answer, or in no group when the author reminders already cover it. There are two more exceptions, because nobody else would move the PR. A PR those reminders skip (a deleted author account, a bot author other than Renovate and release-please, or the `keep-open` label) is listed in its usual group, or in the last group while it waits on unresolved threads. A PR waiting on its author only for an answer to a codeowner's conversation comment, or for the fixes or description edit a local test asked for, is listed in the last group, aged from that request. Each PR has a light for how long it has been the codeowners' turn, or in the last group how long the author's request has gone unanswered, on the same timings as those reminders: 🟡 from the day an author would be reminded, 🔴 from the day an author's PR would close. Click through to a PR and take it, or reply in the report's thread to hand one off or ask for help.

Fix PRs for security advisories aren't in that report: they live in each advisory's temporary private fork, which GitHub keeps hidden from workflows. An org owner, security manager or repository admin who is in the private #security-managers Slack channel can post the same report for those PRs with the [`security-advisory-report`](../.agents/skills/security-advisory-report/SKILL.md) agent skill. It also lists every open advisory whose fix PR is waiting on its author or that has no open fix PR yet, so the report shows which advisories still need work. It runs on their own machine with their own GitHub and Slack logins.

### Hands-on tests

**Run a PR's code on your computer only when the PR is your own.** Installing or starting an app runs whatever its branch contains, as you, with your files and saved logins in reach. A separate folder and Docker containers don't change that, and reading the diff first can miss it. This covers forks, teammates' branches and Renovate alike.

`pr-local-test` picks the place for you:

- **Someone else's PR** runs on a throwaway GitHub machine that holds none of your files or logins and is deleted afterwards. Your assistant reads the diff, sends that machine a script of checks, and gets back a report, logs and screenshots at phone, tablet and desktop sizes. It needs no Docker, costs nothing for this public repository, and takes load off your computer. Only a codeowner can start one: the runs and the Google Map's daily limit are shared, and only a codeowner's test moves the PR.
- **Your own PR** runs in a sandbox on your computer. It asks before running a commit your copy of the repository has no record of you making, such as a teammate's push or a suggestion committed on GitHub. A codeowner can ask for the GitHub machine instead.

What to know about a test on GitHub:

- **The PR could influence its own results**, because its code runs on the machine that reports them. Read the code behind a risky claim yourself.
- **Everything about the run is public**, including the check script. Never use it to test a suspected security hole, or a fix PR in an advisory's private fork: follow [`SECURITY.md`](../SECURITY.md).
- **Nobody can open the running apps.** For something only a person can judge, such as how it feels on a real phone, ask the author to show it.
- **Each commit gets three runs**, and the Google Map has a daily limit shared by everyone. A check that hits either limit is reported as not tested.

[`sandbox.md`](../.agents/skills/pr-local-test/sandbox.md) covers how it works and what keeps it safe.

If you're an author who isn't a codeowner, running `pr-local-test` on your own PR first catches problems early. It doesn't replace the codeowner's test.

### Claiming a PR

**A codeowner claims a PR by assigning themselves** on GitHub, and the next report shows it under their name. `pr-review-inline` and `pr-local-test` do this for you, except on your own PR. A PR counts as claimed once a codeowner other than its author is assigned; until then, it shows in the report as needing a codeowner. When you take over a PR someone else claimed, add yourself rather than removing them, and say so in the PR.

### Merging

PRs reach `main` through GitHub's merge queue. Once a PR is approved and its checks are green, click **Merge when ready**. The branch doesn't need updating with `main` first. The queue tests the PR together with `main` and every PR queued ahead of it, runs every required check across the whole repository, and merges the PR only if they all pass. That takes a few minutes; the PR shows as merged once it's done.

If a required check fails in the queue, GitHub takes the PR out of the queue and the failed run shows in its checks. A failure that also shows in the PR's own checks is the PR's to fix. One that shows only in the queue means the PR breaks when combined with a change merged or queued ahead of it, or in a part of the repository its own checks didn't cover: once the changes ahead of it have merged, update the branch, fix it and queue it again. A failure that passes on a re-run is flaky; queue the PR again and file an issue for the flaky test or step.

## Running the review and test skills

Running either skill takes one command and a PR number. Both live in [`.agents/skills/`](../.agents/skills/).

### Set up your machine (once)

- **Install the tools each skill needs.** Each skill checks them at the start and lists anything missing in one message. The lists live in the skills themselves: the Requirements table in [`pr-review-inline`](../.agents/skills/pr-review-inline/SKILL.md#requirements), and the `compatibility` line at the top of [`pr-local-test`](../.agents/skills/pr-local-test/SKILL.md), which needs Docker running only to test your own PR. On Windows, work inside WSL 2, as [AGENTS.md](../AGENTS.md#environment-setup) describes for the whole repo.
- **Add the recommended add-on.** `pr-local-test` uses it to test your own PRs. It works without it and falls back on its own, but runs better with it:

| Add-on                                                               | Helps           | What you get                                                                                                                                                                             | Claude Code install                                  |
| -------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| [Playwright MCP server](https://github.com/microsoft/playwright-mcp) | `pr-local-test` | The agent clicks through the running apps itself and takes screenshots, instead of scripting each browser check ([details](../.agents/skills/pr-local-test/reference.md#browser-checks)) | `/plugin install playwright@claude-plugins-official` |

For Codex, add the Playwright MCP server with `codex mcp add playwright -- npx @playwright/mcp@latest`.

### Run it

1. **Start a new session** with your AI assistant, opened in your copy of this repository: a new `claude` in a terminal or a new session in the Claude desktop app, a new Codex thread, or a new Cursor agent chat. A fresh session keeps the review from inheriting whatever you were working on. **Use a frontier model** (the most capable model your assistant offers): these runs are the main line of review for the PR, and smaller models miss the subtle bugs this stage exists to catch.
2. **Type the skill with the PR number.** For PR 1234:

   ```text
   /pr-review-inline 1234
   ```

   ```text
   /pr-local-test 1234
   ```

   In Codex, start the command with `$` instead of `/`. In any assistant, you can also ask in plain words: "Run the pr-review-inline skill on PR 1234."

3. **Let it work.** `pr-review-inline` posts its findings as line-level comments on the PR. `pr-local-test` posts its results as a review on the PR without asking first, files an issue for each untracked bug it finds that the PR didn't cause, and then shows you the results. It waits for any checks only you can do, asks first if the PR changed after the test, points you to private vulnerability reporting for a possible security bug the PR didn't cause, and posts nothing when you tell it not to.

Run `pr-local-test` once every review thread is resolved, since it won't recommend approval while any is still open. Each skill file explains its options and verdicts: [`pr-review-inline`](../.agents/skills/pr-review-inline/SKILL.md), [`pr-local-test`](../.agents/skills/pr-local-test/SKILL.md).

### Run the whole review in one go

`/review-pr 1234` takes someone else's PR from bot review through the hands-on test. It waits for the AI bots to finish and their threads to close, runs `pr-review-inline`, then waits, at no cost, while the author answers and resolves every thread. Once they have, it re-reviews any new commits, checks that each resolved thread was really dealt with, and runs `pr-local-test` on a GitHub machine, which posts its results. After a ❌ result it waits for the author's fixes and tests again. After a pass, it checks for new feedback and finishes only if the same commit is still ready for your hand review. On a Renovate PR that changes nothing under `.github/` it skips the bots and the inline review and runs only the test, since a dependency bump is checked by running it.

Starting it approves everything the two skills post, including an impact review question in #codeowners. It stops and asks you only for what an agent can't do in your place: answers to threads where the author is waiting on you, and anything that blocks a skill, such as a GitHub machine that didn't start. It never resolves threads, approves the PR or queues it for merging, and it refuses to run on your own PR. To resume a run that stopped, type the same command again, in the same session or a new one: it reads where the PR stands from GitHub. Details: [`review-pr`](../.agents/skills/review-pr/SKILL.md).

### See what your reviews cost

`pnpm review:usage` estimates how many tokens the Claude Code sessions that ran `pr-review-inline` or `pr-local-test` used, for the sessions you started over the last 30 days: a median per skill and model, then one line per session. `--days N` changes the window. Sessions run in other assistants aren't counted.

It counts the whole session, sub-agents and any unrelated work included, so run a review in a session of its own when you want the cost of that one review.

It reads the session transcripts Claude Code keeps on your machine, prints only the date, skill, PR number, model and token counts, and sends nothing anywhere. It scans every project in your Claude Code directory, not only this repository, so the table can hold rows for reviews you ran elsewhere: check the rows before you paste it into a PR or Slack.

The totals are input-token equivalents, each kind of token weighted by its API price relative to plain input. They rank one run against another; they aren't a count of your plan's limit.

### Your own work is never touched

It doesn't matter what branch you're on or what uncommitted changes you have. Your folder, branch, and changes stay exactly as they were.

`pr-review-inline` never checks the PR out. It downloads the PR's git history and reads the code from there, so the PR's files never land in a folder where a tool could run them or follow a link in them to a private file of yours. The assistant is also told not to run anything from the PR, but that is an instruction, not a lock.

`pr-local-test` reads someone else's PR the same way, and [runs it on GitHub](#hands-on-tests). It runs your own PR on your computer, so it checks that out in a **worktree**: a second, separate folder holding its own copy of the repository's files, linked to the same git history. When the run ends, the skill deletes the worktree, unless you asked it to keep its environment running. The run also gets its own Docker containers, database, and ports, so your own local apps and database keep running alongside it.

### Run several at once

Runs share the repository's history but give their own refs, worktrees and folders unique names, so you can review and test several PRs at the same time, each in its own session, while you keep using your assistant for other work in other sessions. Start one new session per PR. A test of your own PR runs its apps on your machine, so how many of those it handles at once depends on its memory and CPU; tests on GitHub don't count.

### Who runs which

When the PR's author is a codeowner, their own skill runs are a self-check and don't move the PR. It leaves the inline-review stage when a different codeowner runs either skill, and the local-test stage when a different codeowner runs `pr-local-test` or adds the `local test: not needed` label. A different codeowner running both catches more, because an author running both with their own assistant can carry the same blind spots through both. The final codeowner review can still catch what they miss, but by then it costs another round of fixes and often a re-test.

## After the local test

When `pr-local-test` recommends approval, the PR goes to a codeowner's final review. When a codeowner decides a PR doesn't need a hands-on test, they add the **`local test: not needed`** label, which moves it to final review the same way. The label only counts when a codeowner other than the PR's author adds it.

⏸️ **Can't recommend yet** means something kept the test from finishing — a review thread still open, a check it couldn't run, a merge status it couldn't confirm — not a problem in the code. Clear what it names. Whether `pr-local-test` runs again afterward is the reviewer's call: a check it couldn't run needs another run before it counts, while threads that were only open may just need resolving.

❌ **Don't approve yet** means the PR caused a problem: its results say what has to change, and the author makes those fixes. Whether `pr-local-test` runs again afterward is the reviewer's call: a re-run is worth it when the fixes change how the app behaves, and not when a reviewer can confirm them by reading the diff. A large rework goes back through `pr-review-inline` first, since the earlier review no longer covers the code that's there now. After ❌, `pnpm pr:triage` and the Codeowners PR Report treat the PR as waiting on its author until they push. A ❌ whose verdict line reads `only the description, listed below`, which `pr-local-test` writes when a description mismatch is the only problem, nothing else would hold the PR (open review conversations, an unconfirmed merge status) and every row of its results table is ✅ or ➖, waits instead for a person to edit the description, and that edit makes the PR ready for approval with no re-run. A report without that line, or with any other result in its table (⚠️ and ⏭️ included) or a 🔴 or 🟠 problem, waits on a push. After that push, or after ⏸️, they keep the PR waiting on `pr-local-test` until a codeowner's later run recommends approval, or a codeowner adds the `local test: not needed` label after the report, for fixes a reviewer can confirm from the diff. The label only counts when it's added after the report it clears, so it can't hide a problem found later. Neither tool sends a PR back to `pr-review-inline`, so the codeowner who asked for a large rework watches for the author's push.

## Addressing feedback

**The PR's author is responsible for resolving its review threads.** For every thread — from a bot, the inline review, the local test, or a codeowner:

1. **Reply first.** Say what you changed, or why you're not changing it. When you changed code, link the commit that has the fix. The reply is the only record a reviewer has of how the comment was handled.
2. **Then resolve it.** Click **Resolve conversation** on GitHub once you believe the item is handled. A thread that's already resolved needs nothing more. Two kinds of thread get resolved without you: a review bot resolves a thread it opened, from its own bot account, once a reply or a later commit settles it, and the `address-pr-comments` skill resolves, from your account, a thread whose request it carried out in full. Any other resolution from your account means you've read the reply and agree it's done. `pr-review-inline` checks resolved threads against the code and starts a new thread when a claimed fix is missing or a significant concern was closed without adequate justification.
3. **Out-of-scope suggestions** become a new Issue. Put the Issue number in your reply, then resolve the thread.
4. **Still have a question?** Leave the thread open and make the question clear in a reply. That is the only reason to leave an answered thread open: a reviewer answers the question, and resolving the thread is still yours once it's settled. @-mention the person who raised the comment, including when their AI assistant posted it for them, so GitHub notifies them; a review bot doesn't need it. Reviewers are volunteers with a lot of PRs, so an answer can take a while; it's perfectly fine to point someone at the waiting question in the F3 developers Slack.

The [`address-pr-comments`](../.agents/skills/address-pr-comments/SKILL.md) skill walks your AI assistant through the open threads and plans the fixes and replies; once you approve the plan, it pushes the fixes, posts the replies and resolves the threads it fully addressed. It leaves open every thread it pushed back on, only partly fixed or wasn't sure about, and lists them for you. If you're the reviewer and disagree with a thread it resolved, reopen the thread and reply there with what's still missing: a reply inside a resolved thread is easy to miss, the skill only reads open threads, and a reopened thread whose last comment is the skill's own reply looks answered.

## PRs waiting on their author

A daily workflow ([`pr-author-nudge.yml`](../.github/workflows/pr-author-nudge.yml)) reminds authors when a PR is waiting on them, and closes the PR if it keeps waiting. A draft is always waiting on its author: reviewers and review bots skip drafts, so it waits until someone pushes to it or marks it ready for review. A PR that is ready for review is waiting on its author when any of these is true:

- A required check is failing.
- It has a merge conflict with its base branch.
- A review thread is unresolved, and a repo member, anyone with write access, or a bot has commented in it since the author's last reply. A comment from anyone else doesn't count.
- A review thread is unresolved, and its last comment is the author's reply saying the item is handled, so only resolving it is left. A reply that asks nothing, @-mentions no one, and starts with `Accepted`, `Suggested change not used`, `Not changed`, `Not changing` or `Fixed in`, or ends with `Fixed in <commit>`, counts. A reply that asks something, or @-mentions someone (how address-pr-comments hands back a fix it isn't sure of), leaves the thread waiting on the reviewer's answer. If all open threads end with an author reply and at least one reply isn't recognized as settled, unresolved threads alone don't put the PR on the author's clock; other reasons, such as a failing check, still do.
- A repo member, anyone with write access, or a bot requested changes and nothing has been pushed since.

A draft's clock starts when the PR is opened as a draft or moved back to Draft, so a reminder sent before the move no longer counts toward a close.

The clock runs only while the PR is waiting on its author, so time a PR spends waiting on the bots or a codeowner doesn't count against the author. A push, a comment from the author, marking the PR ready for review, or reopening it resets it; comments from bots and reviewers don't. A push counts from when it reached GitHub (the first check run, check suite or status on the new head commit, or the force-push that brought it), not from the date inside the commit, which the author can set to anything. If GitHub has recorded nothing for the latest commit yet (a `[skip ci]` push, for example), reminders still go out, but the Slack heads-up and the close wait. One exception: GitHub doesn't record when a merge conflict appears, so a conflict is counted from the PR's latest review, ready-for-review or reopen. That can bring an early reminder, but never an early close.

| Author                                                  | Reminder | Closed  |
| ------------------------------------------------------- | -------- | ------- |
| A repo member, a codeowner, or anyone with write access | 5 days   | 10 days |
| Anyone else (outside contributors)                      | 3 days   | 7 days  |

The reminder lists exactly what's still open. A PR is closed only after a reminder, and at least 4 days (outside contributors) or 5 days (members and collaborators) after it. About a day before the close, the workflow posts the PR in the Codeowners Slack channel, so a codeowner can take it over the finish line (push to its branch) or hold it with `keep-open`; the close waits until that heads-up has been out at least 20 hours, and doesn't happen at all until the heads-up has gone out. If a reminded PR stops waiting on its author, or gets `keep-open`, that reminder no longer counts: when it's the author's turn again, the next close needs a new reminder and a new heads-up. Closed PRs get the `stale` label and can be reopened at any time; a maintainer may also finish the work in a new PR and credit the author with a `Co-authored-by` trailer. PRs opened by bots and apps (Renovate, release-please and others), PRs from deleted accounts, and PRs labeled `keep-open` are never reminded or closed. One run reminds at most 5 PRs, posts at most 3 to the Codeowners channel and closes at most 3, starting with the PRs that have waited longest; the rest wait for a later day, so a backlog is worked through gradually instead of all at once.

## The `ready for human review` label

The label marks the end of the bot feedback, not readiness for a codeowner's final review; `pnpm pr:triage` shows which stage a PR is really in. [CONTRIBUTING.md](CONTRIBUTING.md#submitting-changes) covers when it's added and removed.

## Small PRs

A small, self-evident PR — a one-line fix, a doc correction — may not need every stage. The codeowners decide which stages it skips: one might get only `pr-review-inline` and no local test, and another might be approved and merged directly. To skip the local test, a codeowner other than the PR's author adds the `local test: not needed` label, so `pnpm pr:triage` and the Codeowners PR Report move the PR on to final review.
