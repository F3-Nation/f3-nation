# Final report

What pr-review-inline tells the user in the conversation at the end of a run. Nothing in it
goes to GitHub. The steps named here are the steps of [`SKILL.md`](SKILL.md).

Write these sections in this order:

1. **What this PR actually does** — the summary from "Characterize the diff on its own terms", verbatim: what changed, change
   inventory, blast radius, mechanical changes.
2. **Description accuracy** — the block from "Compare the diff against the PR's stated intent": unsupported claims, undocumented changes,
   contradictions.
3. **Impact review** — whether the PR was flagged, for which criteria, its state (asked, waiting on
   its project's question, approved, denied or nothing flagged) and the Slack link. When nothing was
   flagged, give the closest criterion and why it isn't met, or the project question that already
   approved it. When the run stopped for it, say that the code wasn't reviewed, write "not assessed"
   under Description accuracy without fetching the title or body, and leave out the sections about
   findings.
4. **Comments posted** — count by severity, with the link to the review (its `html_url`)
   (or, for `--dry-run`, the drafts in full with their `path:line`). For a clean review, the
   link to the "no issues" comment.
5. **Resolved threads** — how many were checked and how many turned out not to be fixed, with a
   link to each new comment; then each problem left in the code on purpose, with its thread and
   the reason given. "None to check" when there were none.
6. **Skipped** — duplicates (and which existing comment each matched), findings dropped or
   downgraded in verification, and any dropped for line-not-in-diff or for having no changed
   line to attach to.
7. **Merge conflicts** — any files that conflict with the base branch, or that the conflict
   state is unknown. Never call the PR ready to merge while it conflicts: it can't merge until
   the author resolves them.
8. **Safety checklist** (gated PRs only) — one line per safety-checklist item the diff touches,
   or "none touched". If the gated lookup failed, say the PR was treated as gated for that
   reason.
9. **Provenance** — what actually ran and what didn't, so the user can judge how much the
   review covers:
   - the agent tool and model that ran the review; the depth (full or light) and the "Pick the depth"
     condition that decided it; which seats ran (by lens); whether each was a sub-agent or a
     pass in this session; the sub-agents' model, or that the tool didn't show it; any lane
     that was not reviewed and any feedback fetch that failed; and, for `--rereview`, the checkpoint commit, whether the
     base branch had been merged in since, and what the diff started from: the checkpoint, the
     checkpoint with the base merged in, or the merge base (the whole PR), and why
   - whether the PR was assigned to you, skipped as a self-review, left with its existing
     assignee (name them, and that the user said to continue), skipped for `--dry-run`, or the
     assignment failed
   - the reviewers' "Declined to judge" lists in one line each (pre-existing problems there
     may deserve an issue)
   - what was blocked: permission refusals, missing tools, comments dropped for
     line-not-in-diff, and the clean-review comment if it couldn't be posted
   - token usage or cost, only if the harness measured it
10. **Cleanup** — confirmation that this run's refs and `/tmp` folder were removed; if one was
    not, or was kept on purpose, what is left and the exact command that removes it.

Sections 1 and 2 are required and lead the report; they stand whether or not any comments were
posted.

**Next step.** The usual order is this review, the author's fixes, `address-pr-comments` for
anything still open, and then `pr-local-test` as the
[hands-on test](../../../docs/PR_REVIEW_PROCESS.md#hands-on-tests) once review feedback is
resolved.
