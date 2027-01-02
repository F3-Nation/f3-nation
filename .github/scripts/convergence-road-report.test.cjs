"use strict";

// Run with: node --test .github/scripts/convergence-road-report.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  readPr,
  collect,
  suggest,
  buildMessage,
  render,
} = require("./convergence-road-report.cjs");

const url = (n) => `https://github.com/F3-Nation/f3-nation/issues/${n}`;
const list = (nodes) => ({ totalCount: nodes.length, nodes });
const refs = (numbers, state = "OPEN") =>
  list(numbers.map((number) => ({ number, url: url(number), state })));

function issue(number, options = {}) {
  const {
    type = "Task",
    priority = "High",
    effort = "Medium",
    apps = ["API"],
    epic = null,
    parentType = "Epic",
    epicBlockedBy = refs([]),
    createdAt = "2026-01-01T00:00:00Z",
    assignees = [],
    sub = { total: 0, completed: 0 },
    blockedBy = refs([]),
    blocking = refs([]),
    prs = refs([]),
  } = options;
  return {
    number,
    title: `Issue ${number}`,
    url: url(number),
    createdAt,
    issueType: { name: type },
    assignees: { nodes: assignees.map((login) => ({ login })) },
    parent: epic && {
      number: epic,
      title: "Parent",
      issueType: { name: parentType },
      blockedBy: epicBlockedBy,
    },
    subIssuesSummary: sub,
    blockedBy,
    blocking,
    closedByPullRequestsReferences: prs,
    issueFieldValues: {
      nodes: [
        { name: priority, field: { name: "Priority" } },
        { name: effort, field: { name: "Effort" } },
        { options: apps.map((name) => ({ name })), field: { name: "App" } },
      ],
    },
  };
}

const pr = (number, body, title = "feat: something") => ({
  number,
  title,
  body,
  isDraft: true,
});

/** A fake client that serves one node per page, so paging is exercised. */
const fakeGithub = (issues, prs = [], unlabeled = []) => ({
  graphql: async (query, { cursor }) => {
    const [key, nodes] = query.includes("pullRequests(")
      ? ["pullRequests", prs]
      : [
          "issues",
          query.includes("labels:") ? issues : [...issues, ...unlabeled],
        ];
    const at = Number(cursor ?? 0);
    return {
      repository: {
        [key]: {
          pageInfo: {
            hasNextPage: at + 1 < nodes.length,
            endCursor: String(at + 1),
          },
          nodes: nodes.slice(at, at + 1),
        },
      },
    };
  },
});
const numbers = (items) => items.map((i) => i.number);
const reasons = (found) =>
  Object.fromEntries(found.excluded.map((e) => [e.number, e.reason]));

test("leaves out work nobody can pick up, and says why", async () => {
  const found = await collect(
    fakeGithub([
      issue(1),
      issue(2, { type: "Epic" }),
      issue(3, { type: "Discussion" }),
      issue(4, { assignees: ["andy"] }),
      issue(5, { blockedBy: refs([90]) }),
      issue(6, { prs: refs([70]) }),
      issue(7, { sub: { total: 2, completed: 1 } }),
      issue(8, { epic: 80, epicBlockedBy: refs([91]) }),
    ]),
  );
  assert.deepEqual(numbers(found.candidates), [1]);
  assert.deepEqual(reasons(found), {
    2: "type is Epic",
    3: "type is Discussion",
    4: "assigned to andy",
    5: "blocked by #90",
    6: "open PR #70",
    7: "has 1 open sub-issue(s)",
    8: "blocked by #91",
  });
  // Epics and Discussions aren't work, so they aren't in the total.
  assert.equal(found.total, 6);
});

test("closed blockers, closed PRs and finished sub-issues don't hold an issue back", async () => {
  const found = await collect(
    fakeGithub([
      issue(1, {
        blockedBy: refs([90], "CLOSED"),
        prs: refs([70], "MERGED"),
        sub: { total: 2, completed: 2 },
      }),
    ]),
  );
  assert.deepEqual(numbers(found.candidates), [1]);
});

test("a PR's text claims an issue that GitHub didn't link", async () => {
  const found = await collect(
    fakeGithub(
      [issue(1), issue(2), issue(3)],
      [pr(70, "Closes #1 (this PR)"), pr(71, "Related to #2")],
    ),
  );
  assert.deepEqual(reasons(found), { 1: "open PR #70" });
  assert.deepEqual(
    found.candidates.map((c) => [c.number, numbers(c.mentionedByPrs)]),
    [
      [2, [71]],
      [3, []],
    ],
  );
});

test("readPr separates claims from mentions", () => {
  const { claims, mentions } = readPr(
    pr(
      70,
      [
        "Fixes: #1, #2 and #3",
        "Part of F3-Nation/f3-nation#4",
        `Resolves ${url(5)}`,
        "Follows #6. Closes other/repo#7",
        "<!-- Closes #8 -->",
      ].join("\n"),
    ),
  );
  assert.deepEqual([...claims].sort(), [1, 2, 3, 4, 5]);
  assert.deepEqual([...mentions], [6]);
});

test("readPr claims every issue in a list with a comma before the and", () => {
  const { claims } = readPr(pr(70, "Fixes #1, #2, and #3"));
  assert.deepEqual([...claims], [1, 2, 3]);
});

test("readPr counts a claim shown in code or a quote as a mention", () => {
  const { claims, mentions } = readPr(
    pr(
      70,
      [
        "Write `Closes #1` in the body.",
        "```",
        "Closes #2",
        "```",
        "> Closes #3",
        "The `<!--` marker is only text here.",
        "Closes #4",
        "<!-- never closed: Closes #5",
      ].join("\n"),
    ),
  );
  assert.deepEqual([...claims], [4]);
  assert.deepEqual([...mentions], [1, 2, 3]);
});

test("readPr recognizes every form of Markdown code", () => {
  const { claims, mentions } = readPr(
    pr(
      70,
      [
        "Two backticks: ``Closes #1 `x` ``",
        "~~~",
        "Closes #2",
        "~~~",
        "````md",
        "```",
        "Closes #3",
        "```",
        "````",
        "Closes #4",
        "~~~ never closed",
        "Closes #5",
      ].join("\n"),
    ),
  );
  assert.deepEqual([...claims], [4]);
  assert.deepEqual([...mentions], [1, 2, 3, 5]);
});

test("readPr ends code where GitHub does", () => {
  const read = (...lines) => {
    const { claims, mentions } = readPr(pr(70, lines.join("\r\n")));
    return { claims: [...claims], mentions: [...mentions] };
  };
  // Four spaces make indented code, not a fence; three still open one.
  assert.deepEqual(read("    ~~~", "", "Closes #1").claims, [1]);
  assert.deepEqual(read("   ~~~", "", "Closes #1").mentions, [1]);
  // Only a run of the opening character, at least as long, closes a fence.
  assert.deepEqual(
    read("```", "```~~~", "Closes #1", "````", "", "Closes #2"),
    { claims: [2], mentions: [1] },
  );
  // Inline code runs across a line end but not across a blank line.
  assert.deepEqual(read("`a", "Closes #1`"), { claims: [], mentions: [1] });
  assert.deepEqual(read("`a", "", "Closes #1`").claims, [1]);
});

test("readPr stays fast on a long run of spaces", () => {
  const started = Date.now();
  const { claims } = readPr(pr(70, `Closes #1,${" ".repeat(200_000)}x`));
  assert.deepEqual([...claims], [1]);
  // Quadratic matching takes tens of seconds at this length.
  assert.ok(Date.now() - started < 2_000);
});

test("counts issues waiting behind one without the label", async () => {
  const found = await collect(
    fakeGithub(
      [issue(1, { blocking: refs([50]) })],
      [],
      [issue(50, { blocking: refs([51]) }), issue(51)],
    ),
  );
  assert.deepEqual(numbers(found.candidates), [1]);
  assert.equal(found.candidates[0].waiting, 2);
});

test("refuses a nested list GitHub cut short", async () => {
  const cut = { totalCount: 60, nodes: refs([90], "CLOSED").nodes };
  await assert.rejects(
    collect(fakeGithub([issue(1, { blockedBy: cut })])),
    /Blockers of #1: read 1 of 60/,
  );
});

test("ranks by priority, issues waiting, effort, then age", async () => {
  const found = await collect(
    fakeGithub([
      issue(1, { createdAt: "2026-03-01T00:00:00Z" }),
      issue(2, { createdAt: "2026-02-01T00:00:00Z" }),
      issue(3, { effort: "Low", createdAt: "2026-04-01T00:00:00Z" }),
      issue(4, { effort: "High", blocking: refs([5]) }),
      // Blocks 6, and the two block each other: counted once, no endless loop.
      issue(5, { blockedBy: refs([4]), blocking: refs([6]) }),
      issue(6, { blockedBy: refs([5]), blocking: refs([5]) }),
      issue(7, { priority: "Urgent", effort: "High" }),
      issue(8, { priority: null, effort: "Low" }),
      issue(9, { effort: "High", blocking: refs([95], "CLOSED") }),
    ]),
  );
  assert.deepEqual(numbers(found.candidates), [7, 4, 3, 2, 1, 9, 8]);
  assert.equal(found.candidates[1].waiting, 2);
  assert.equal(found.candidates[5].waiting, 0);
});

test("suggests five, at most two from one Epic, with no cap outside Epics", async () => {
  const { candidates } = await collect(
    fakeGithub([
      ...[1, 2, 3].map((n) => issue(n, { epic: 80 })),
      ...[4, 5, 6, 7].map((n) => issue(n)),
    ]),
  );
  assert.deepEqual(suggest(candidates), [1, 2, 4, 5, 6]);
});

test("a parent that isn't an Epic has no cap", async () => {
  const found = await collect(
    fakeGithub(
      [1, 2, 3].map((n) => issue(n, { epic: 80, parentType: "Task" })),
    ),
  );
  assert.deepEqual(suggest(found.candidates), [1, 2, 3]);
  assert.match(
    buildMessage(
      [1, 2, 3].map((number) => ({ number, title: "A title" })),
      found,
    ),
    /^3 issues ready/m,
  );
});

test("builds the message in ranked order with facts from GitHub", async () => {
  const found = await collect(
    fakeGithub([
      issue(1, { effort: "Low", apps: ["API", "Slackbot"] }),
      issue(2, { blocking: refs([3]) }),
      issue(3, { blockedBy: refs([2]) }),
      issue(4, { type: "Epic" }),
      issue(5, { type: "Discussion" }),
    ]),
  );
  const message = buildMessage(
    [
      { number: 1, title: "Tell @channel <b> [now]" },
      { number: 2, title: "Second" },
    ],
    found,
  );
  assert.equal(
    message,
    [
      "### The Road to Convergence 1.0",
      "2 issues ready to pick up. Assign yourself on GitHub to claim one.",
      `1. [Second](${url(2)}) · API · Medium effort · 1 issue waits on it\n` +
        `2. [Tell @\u200bchannel &lt;b&gt; (now)](${url(1)}) · API, Slackbot · Low effort`,
      "2 of 3 open 1.0 issues look available: unassigned, unblocked and with no open PR. More issues are still being written.",
    ].join("\n\n"),
  );
});

test("refuses picks that can't be listed", async () => {
  const found = await collect(
    fakeGithub([
      ...[1, 2, 3].map((n) => issue(n, { epic: 80 })),
      issue(4, { assignees: ["andy"] }),
      ...[5, 6, 7, 8].map((n) => issue(n)),
    ]),
  );
  const pick = (...ns) => ns.map((number) => ({ number, title: "A title" }));
  const refuses = (picks, pattern) =>
    assert.throws(() => buildMessage(picks, found), pattern);
  refuses([], /1 to 5 issues/);
  refuses(pick(1, 2, 5, 6, 7, 8), /1 to 5 issues/);
  refuses(pick(1, 1), /#1 is picked twice/);
  refuses(pick(4), /#4 can't be listed: assigned to andy/);
  refuses(pick(99), /#99 can't be listed: not an open "cvg 1.0" issue/);
  refuses(pick(1, 2, 3), /More than 2 picks belong to Epic #80/);
  refuses([{ number: 1, title: " " }], /#1 needs a title/);
  refuses([{ number: 1, title: "x".repeat(81) }], /#1 needs a title/);
});

test("the message command validates its picks even when they are empty JSON", async () => {
  const found = await collect(fakeGithub([issue(1)]));
  for (const picks of [null, false, 0])
    assert.throws(() => render("message", picks, found), /1 to 5 issues/);
  assert.deepEqual(JSON.parse(render("list", null, found)).suggested, [1]);
});
