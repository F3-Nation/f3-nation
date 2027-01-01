"use strict";

// Run with: node --test .github/scripts/pr-author-nudge.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseMarker,
  closesThread,
  summarize,
  collectFacts,
  readCodeowners,
  decide,
  nudgeBody,
  warnMessage,
  withState,
  run: runAll,
  MARKER,
} = require("./pr-author-nudge.cjs");

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-10-01T12:00:00Z");
const at = (days) => new Date(T0 + days * DAY).toISOString();

const basePr = (overrides = {}) => ({
  number: 1,
  title: "fix(api): thing",
  isDraft: false,
  authorAssociation: "COLLABORATOR",
  createdAt: at(0),
  mergeable: "MERGEABLE",
  author: { login: "pax", __typename: "User" },
  labels: { nodes: [] },
  timelineItems: { nodes: [] },
  reviewThreads: { nodes: [] },
  // GitHub saw the head commit arrive when the PR was opened.
  commits: {
    nodes: [
      {
        commit: {
          checkSuites: { nodes: [{ createdAt: at(0) }] },
          statusCheckRollup: { contexts: { nodes: [] } },
        },
      },
    ],
  },
  ...overrides,
});

// The head commit as GitHub saw it arrive: its first check suite's time.
const pushedAt = (days) => ({
  nodes: [
    {
      commit: {
        checkSuites: { nodes: [{ createdAt: at(days) }] },
        statusCheckRollup: { contexts: { nodes: [] } },
      },
    },
  ],
});

const BOTS = new Set(["coderabbitai", "greptile-apps", "copilot"]);
// A review-thread comment as GraphQL returns it. Humans default to members.
const comment = (who, days, authorAssociation, body) => ({
  author: { login: who, __typename: BOTS.has(who) ? "Bot" : "User" },
  authorAssociation: authorAssociation ?? (BOTS.has(who) ? "NONE" : "MEMBER"),
  createdAt: at(days),
  body,
});
const thread = (who, days, isResolved = false, association) => ({
  isResolved,
  comments: { nodes: [comment(who, days, association)] },
});

const run = (pr, nowDays, nudge = null, required = ["ci"]) =>
  decide(summarize(pr, required, nudge), T0 + nowDays * DAY);

test("a ready PR with nothing open for the author is not their turn", () => {
  assert.equal(run(basePr(), 30).why, "not author's turn");
});

test("a bot thread with no author reply starts the clock; team nudge at 5 days", () => {
  const pr = basePr({ reviewThreads: { nodes: [thread("coderabbitai", 1)] } });
  assert.equal(run(pr, 5.9).action, "none");
  assert.equal(run(pr, 6.1).action, "nudge");
});

test("a thread the author replied to last is waiting on the reviewer", () => {
  const pr = basePr({ reviewThreads: { nodes: [thread("pax", 1)] } });
  assert.equal(run(pr, 30).why, "not author's turn");
});

// A bot's thread the author answered on `days` with `body`.
const answered = (body, days) => ({
  isResolved: false,
  comments: {
    nodes: [comment("coderabbitai", 0), comment("pax", days, undefined, body)],
  },
});

test("replies shaped like address-pr-comments' close their thread", () => {
  for (const body of [
    "Fixed in abc1234.",
    "accepted as is. Fixed in abc1234.\n\n_written by Model_",
    "**Not changed:** out of scope.",
    "  Suggested change not used; I moved the check.",
    "Moved it. Fixed in `abc1234`.",
    "Fixed in abc1234: @acme/api and foo@example.com now agree.",
  ])
    assert.equal(closesThread(body), true, body);
  for (const body of [
    "Fixed in abc1234. Should AOs get it too?",
    "I fixed in a different way.",
    "Fixed index handling in the loop.",
    "Could you look again?",
    "Accepted in part: @andy, this may miss AOs. Fixed in abc1234.",
    undefined,
  ])
    assert.equal(closesThread(body), false, String(body));
});

test("a thread the author closed with a reply is theirs to resolve", () => {
  const pr = basePr({
    reviewThreads: { nodes: [answered("Fixed in abc1234.", 1)] },
  });
  const facts = summarize(pr, ["ci"], null);
  assert.deepEqual(
    facts.reasons.map((r) => [r.kind, r.count]),
    [["resolve", 1]],
  );
  assert.equal(run(pr, 5.9).action, "none");
  assert.equal(run(pr, 6.1).action, "nudge");
});

test("a thread the author asked in is still waiting on the reviewer", () => {
  const pr = basePr({
    reviewThreads: {
      nodes: [answered("Fixed in abc1234. Should AOs get it too?", 1)],
    },
  });
  assert.equal(run(pr, 30).why, "not author's turn");
});

test("a question in one thread keeps a closed one from starting the author's clock", () => {
  const pr = basePr({
    reviewThreads: {
      nodes: [
        answered("Fixed in abc1234.", 1),
        answered("Should AOs get it too?", 1),
      ],
    },
  });
  assert.deepEqual(summarize(pr, ["ci"], null).reasons, []);
  assert.equal(run(pr, 30).why, "not author's turn");
});

test("a closed thread is the author's when another still waits on them", () => {
  const pr = basePr({
    reviewThreads: {
      nodes: [
        answered("Fixed in abc1234.", 1),
        answered("Should AOs get it too?", 1),
        thread("coderabbitai", 1),
      ],
    },
  });
  assert.deepEqual(
    summarize(pr, ["ci"], null)
      .reasons.map((r) => r.kind)
      .sort(),
    ["resolve", "threads"],
  );
});

test("a reviewer's late answer starts the author's turn to resolve from then", () => {
  const asked = {
    isResolved: true,
    comments: {
      nodes: [
        comment("coderabbitai", 0),
        comment("pax", 1, undefined, "Should AOs get it too?"),
        comment("andy", 20, undefined, "No, regions only."),
      ],
    },
  };
  const pr = basePr({
    reviewThreads: { nodes: [answered("Fixed in abc1234.", 1), asked] },
  });
  assert.deepEqual(
    summarize(pr, ["ci"], null).reasons.map((r) => [r.kind, r.since]),
    [["resolve", Date.parse(at(20))]],
  );
  assert.equal(run(pr, 24.9).action, "none");
  assert.equal(run(pr, 25.1).action, "nudge");
});

test("a thread with comments cut off counts its first reviewer comment as an answer", () => {
  const truncated = (hasPreviousPage) => ({
    isResolved: true,
    comments: {
      pageInfo: { hasPreviousPage },
      nodes: [comment("andy", 20, undefined, "No, regions only.")],
    },
  });
  const sinceFor = (hasPreviousPage) =>
    summarize(
      basePr({
        reviewThreads: {
          nodes: [answered("Fixed in abc1234.", 1), truncated(hasPreviousPage)],
        },
      }),
      ["ci"],
      null,
    ).reasons.map((r) => [r.kind, r.since]);
  assert.deepEqual(sinceFor(true), [["resolve", Date.parse(at(20))]]);
  assert.deepEqual(sinceFor(false), [["resolve", Date.parse(at(1))]]);
});

test("a thread list past the first page never puts resolving on the author", () => {
  const nodes = [answered("Fixed in abc1234.", 1)];
  const partial = basePr({
    reviewThreads: { pageInfo: { hasNextPage: true }, nodes },
  });
  const complete = basePr({
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes },
  });
  assert.deepEqual(summarize(partial, ["ci"], null).reasons, []);
  assert.equal(run(partial, 30).why, "not author's turn");
  assert.equal(run(complete, 30).action, "nudge");
});

test("a thread only outsiders commented in never puts resolving on the author", () => {
  const outsideOnly = {
    isResolved: false,
    comments: {
      nodes: [
        comment("drive-by", 0, "NONE", "Nit: rename this."),
        comment("pax", 1, undefined, "Fixed in abc1234."),
      ],
    },
  };
  const pr = basePr({ reviewThreads: { nodes: [outsideOnly] } });
  assert.deepEqual(summarize(pr, ["ci"], null).reasons, []);
});

test("a drive-by comment doesn't change whose turn a thread is", () => {
  const withDriveBy = (body) => ({
    isResolved: false,
    comments: {
      nodes: [
        comment("coderabbitai", 0),
        comment("pax", 1, undefined, body),
        comment("drive-by", 2, "NONE", "+1"),
      ],
    },
  });
  const closed = basePr({
    reviewThreads: { nodes: [withDriveBy("Fixed in abc1234.")] },
  });
  assert.deepEqual(
    summarize(closed, ["ci"], null).reasons.map((r) => [r.kind, r.since]),
    [["resolve", Date.parse(at(1))]],
  );
  const asked = basePr({
    reviewThreads: {
      nodes: [
        withDriveBy("Fixed in abc1234."),
        withDriveBy("Should AOs get it too?"),
      ],
    },
  });
  assert.deepEqual(summarize(asked, ["ci"], null).reasons, []);
});

test("a drive-by comment after the author's question doesn't count as an answer", () => {
  const asked = {
    isResolved: true,
    comments: {
      nodes: [
        comment("pax", 1, undefined, "Should AOs get it too?"),
        comment("drive-by", 20, "NONE", "+1"),
      ],
    },
  };
  const pr = basePr({
    reviewThreads: { nodes: [answered("Fixed in abc1234.", 1), asked] },
  });
  assert.deepEqual(
    summarize(pr, ["ci"], null).reasons.map((r) => [r.kind, r.since]),
    [["resolve", Date.parse(at(1))]],
  );
});

test("the nudge tells the author to resolve the threads they answered", () => {
  const pr = basePr({
    reviewThreads: {
      nodes: [
        answered("Fixed in abc1234.", 0),
        answered("Not changed: out of scope.", 0),
      ],
    },
  });
  const facts = summarize(pr, ["ci"], null);
  const now = T0 + 8 * DAY;
  assert.match(
    nudgeBody(facts, decide(facts, now), now),
    /2 review threads you answered are still unresolved: resolving them is your job/,
  );
});

test("time waiting on codeowners doesn't count: clock starts at the review", () => {
  // PR sat 20 days with nothing open for the author, then got a thread on day 20.
  const pr = basePr({
    reviewThreads: { nodes: [thread("BigGillyStyle", 20)] },
  });
  assert.equal(run(pr, 24.9).action, "none");
  assert.equal(run(pr, 25.1).action, "nudge");
});

test("an author push or comment resets the clock", () => {
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 1)] },
    timelineItems: {
      nodes: [
        {
          __typename: "IssueComment",
          author: { login: "pax" },
          createdAt: at(6),
        },
      ],
    },
  });
  assert.equal(run(pr, 10.9).action, "none");
  assert.equal(run(pr, 11.1).action, "nudge");
});

test("reviewer and bot comments don't reset the clock", () => {
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 1)] },
    timelineItems: {
      nodes: [
        {
          __typename: "IssueComment",
          author: { login: "greptile-apps" },
          createdAt: at(6),
        },
        {
          __typename: "IssueComment",
          author: { login: "taterhead247" },
          createdAt: at(7),
        },
      ],
    },
  });
  assert.equal(run(pr, 8.1).action, "nudge");
});

test("close needs a nudge, then a Slack heads-up a day before (team)", () => {
  const pr = basePr({ reviewThreads: { nodes: [thread("coderabbitai", 0)] } });
  // No nudge yet at day 20: nudge first, never close cold.
  assert.equal(run(pr, 20).action, "nudge");
  const nudge = { id: 9, nudgedAt: at(5) };
  assert.equal(run(pr, 8.9, nudge).action, "none");
  assert.equal(run(pr, 9.1, nudge).action, "warn");
  // Never warned: still a warning, not a close, however late.
  assert.equal(run(pr, 30, nudge).action, "warn");
  const warned = { ...nudge, warnedAt: at(9.1) };
  assert.equal(run(pr, 9.9, warned).action, "none");
  assert.equal(run(pr, 10.1, warned).action, "close");
});

test("a late warning pushes the close out by at least 20 hours", () => {
  const pr = basePr({ reviewThreads: { nodes: [thread("coderabbitai", 0)] } });
  const warned = { id: 9, nudgedAt: at(5), warnedAt: at(12) };
  assert.equal(run(pr, 12.8, warned).action, "none");
  assert.equal(run(pr, 12.85, warned).action, "close");
  // A warning given before the latest nudge doesn't count.
  const stale = { id: 9, nudgedAt: at(5), warnedAt: at(4) };
  assert.equal(run(pr, 10.1, stale).action, "warn");
});

test("a nudge from an earlier stretch doesn't count toward closing", () => {
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 0)] },
    commits: pushedAt(10),
  });
  const oldNudge = { id: 9, nudgedAt: at(8) };
  assert.equal(run(pr, 14.9, oldNudge).action, "none");
  assert.equal(run(pr, 15.1, oldNudge).action, "nudge");
});

test("a draft is the author's turn: nudged, warned and closed on the usual days", () => {
  const pr = basePr({ isDraft: true });
  assert.deepEqual(
    summarize(pr, ["ci"], null).reasons.map((r) => r.kind),
    ["draft"],
  );
  assert.equal(run(pr, 4.9).action, "none");
  assert.equal(run(pr, 5.1).action, "nudge");
  assert.equal(run(pr, 9.2, { nudgedAt: at(5.1) }).action, "warn");
  assert.equal(
    run(pr, 10.2, { nudgedAt: at(5.1), warnedAt: at(9.2) }).action,
    "close",
  );
});

test("an outside contributor's draft is nudged at 3 days", () => {
  const pr = basePr({ isDraft: true, authorAssociation: "CONTRIBUTOR" });
  assert.equal(run(pr, 2.9).action, "none");
  assert.equal(run(pr, 3.1).action, "nudge");
});

test("a push to a draft restarts its clock", () => {
  const pr = basePr({ isDraft: true, commits: pushedAt(4) });
  assert.equal(run(pr, 8.9).action, "none");
  assert.equal(run(pr, 9.1).action, "nudge");
});

test("a draft's reminder tells the author it is still a draft", () => {
  const facts = summarize(basePr({ isDraft: true }), ["ci"], null);
  const now = T0 + 5.1 * DAY;
  const body = nudgeBody(facts, decide(facts, now), now);
  assert.match(body, /^- It's still a Draft\./m);
});

test("a drive-by commenter's thread doesn't start the clock", () => {
  for (const association of ["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR"]) {
    const pr = basePr({
      reviewThreads: { nodes: [thread("passerby", 1, false, association)] },
    });
    assert.equal(run(pr, 30).why, "not author's turn", association);
  }
});

test("a drive-by reply doesn't move a team thread's clock, or restart it after the author", () => {
  const teamThenDriveBy = basePr({
    reviewThreads: {
      nodes: [
        {
          isResolved: false,
          comments: {
            nodes: [
              comment("BigGillyStyle", 1),
              comment("passerby", 3, "NONE"),
            ],
          },
        },
      ],
    },
  });
  assert.equal(run(teamThenDriveBy, 6.1).action, "nudge");

  const answeredThenDriveBy = basePr({
    reviewThreads: {
      nodes: [
        {
          isResolved: false,
          comments: {
            nodes: [
              comment("BigGillyStyle", 1),
              comment("pax", 2),
              comment("passerby", 3, "NONE"),
            ],
          },
        },
      ],
    },
  });
  assert.equal(run(answeredThenDriveBy, 30).why, "not author's turn");
});

test("a commenter with push access counts even when GitHub calls them a contributor", () => {
  const pr = basePr({
    reviewThreads: {
      nodes: [thread("BigGillyStyle", 1, false, "CONTRIBUTOR")],
    },
  });
  assert.equal(run(pr, 30).why, "not author's turn");
  const facts = summarize(pr, ["ci"], null, new Set(["BigGillyStyle"]));
  assert.equal(decide(facts, T0 + 6.1 * DAY).action, "nudge");
});

test("outside contributors: nudge at 3 days, close at 7", () => {
  for (const authorAssociation of [
    "CONTRIBUTOR",
    "FIRST_TIME_CONTRIBUTOR",
    "NONE",
  ]) {
    const pr = basePr({
      authorAssociation,
      reviewThreads: { nodes: [thread("coderabbitai", 0)] },
    });
    assert.equal(run(pr, 2.9).action, "none");
    assert.equal(run(pr, 3.1).action, "nudge");
    const nudge = { nudgedAt: at(3.1) };
    assert.equal(run(pr, 6.0, nudge).action, "none");
    assert.equal(run(pr, 6.2, nudge).action, "warn");
    const warned = { ...nudge, warnedAt: at(6.2) };
    assert.equal(run(pr, 7.0, warned).action, "none");
    assert.equal(run(pr, 7.2, warned).action, "close");
  }
});

test("a failing required check is the author's turn; optional checks aren't", () => {
  const checks = (name, conclusion) =>
    basePr({
      commits: {
        nodes: [
          {
            commit: {
              statusCheckRollup: {
                contexts: {
                  nodes: [
                    {
                      __typename: "CheckRun",
                      name,
                      conclusion,
                      completedAt: at(2),
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    });
  assert.equal(run(checks("ci", "FAILURE"), 9.1).action, "nudge");
  assert.equal(run(checks("codecov", "FAILURE"), 30).why, "not author's turn");
});

test("changes requested counts until the author pushes", () => {
  const review = {
    __typename: "PullRequestReview",
    state: "CHANGES_REQUESTED",
    author: { login: "evanpetzoldt", __typename: "User" },
    authorAssociation: "MEMBER",
    submittedAt: at(1),
  };
  const pr = basePr({ timelineItems: { nodes: [review] } });
  assert.equal(run(pr, 8.1).action, "nudge");
  const pushed = basePr({
    timelineItems: { nodes: [review] },
    commits: pushedAt(2),
  });
  assert.equal(run(pushed, 30).why, "not author's turn");
});

test("Renovate, release-please, bots, deleted accounts and keep-open are exempt", () => {
  const stale = { reviewThreads: { nodes: [thread("coderabbitai", 0)] } };
  assert.equal(
    run(
      basePr({ ...stale, author: { login: "renovate", __typename: "Bot" } }),
      30,
    ).why,
    "exempt",
  );
  assert.equal(
    run(
      basePr({
        ...stale,
        author: { login: "f3-nation-release-please", __typename: "Bot" },
      }),
      30,
    ).why,
    "exempt",
  );
  assert.equal(
    run(basePr({ ...stale, labels: { nodes: [{ name: "keep-open" }] } }), 30)
      .why,
    "exempt",
  );
  assert.equal(run(basePr({ ...stale, author: null }), 30).why, "exempt");
});

test("the nudge comment carries its state and lists what's open", () => {
  const pr = basePr({
    reviewThreads: {
      nodes: [thread("coderabbitai", 0), thread("greptile-apps", 0)],
    },
  });
  const facts = summarize(pr, ["ci"], null);
  const now = T0 + 8 * DAY;
  const body = nudgeBody(facts, decide(facts, now), now);
  assert.ok(body.startsWith(MARKER));
  assert.match(body, /@pax/);
  assert.match(body, /2 review threads are waiting on you/);
  assert.deepEqual(parseMarker(body), {
    nudgedAt: new Date(now).toISOString(),
  });
});

test("an author's reply inside a review thread resets the clock", () => {
  // Author replied in the thread on day 6; the bot answered after and the
  // thread is still unresolved, so it's the author's turn, counted from day 6.
  const pr = basePr({
    reviewThreads: {
      nodes: [
        {
          isResolved: false,
          comments: {
            nodes: [
              comment("coderabbitai", 1),
              comment("pax", 6),
              comment("coderabbitai", 6.01),
            ],
          },
        },
      ],
    },
  });
  assert.equal(run(pr, 10.9).action, "none");
  assert.equal(run(pr, 11.1).action, "nudge");
});

test("withState rewrites only the marker", () => {
  const body = `${MARKER} {"nudgedAt":"2026-10-06T12:00:00.000Z"} -->\n👋 hi`;
  const next = withState(body, {
    nudgedAt: "2026-10-06T12:00:00.000Z",
    warnedAt: "2026-10-10T12:00:00.000Z",
  });
  assert.ok(next.endsWith("\n👋 hi"));
  assert.deepEqual(parseMarker(next), {
    nudgedAt: "2026-10-06T12:00:00.000Z",
    warnedAt: "2026-10-10T12:00:00.000Z",
  });
});

test("the Slack heads-up links each PR and escapes titles", () => {
  assert.equal(warnMessage([], { owner: "o", repo: "r" }), null);
  const text = warnMessage(
    [
      {
        pr: 12,
        title: "fix <map> & stuff",
        author: "pax",
        age: "9.1d",
        turn: "threads",
        closeAt: "2026-10-11",
      },
    ],
    { owner: "F3-Nation", repo: "f3-nation" },
  );
  assert.match(text, /This PR will auto-close in about a day/);
  assert.match(
    text,
    /<https:\/\/github\.com\/F3-Nation\/f3-nation\/pull\/12\|#12 fix &lt;map&gt; &amp; stuff>/,
  );
  assert.match(text, /keep-open/);
});

// A fake github-script client. By default: one PR with a bot thread from day 0
// and the bot's reminder comment (day 5) carrying `nudgeState`. Pass a null
// `nudgeState` for a PR the bot never commented on.
function fakeGithub(nudgeState, prOverrides = {}, collaborators = []) {
  const writes = [];
  const botComment = {
    __typename: "IssueComment",
    databaseId: 77,
    createdAt: at(5),
    author: { login: "github-actions" },
  };
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 0)] },
    timelineItems: { nodes: nudgeState ? [botComment] : [] },
    ...prOverrides,
  });
  if (nudgeState && prOverrides.timelineItems) {
    pr.timelineItems = {
      nodes: [botComment, ...prOverrides.timelineItems.nodes],
    };
  }
  return {
    writes,
    paginate: async (route) => {
      if (route.includes("/collaborators")) {
        if (collaborators instanceof Error) throw collaborators;
        return collaborators.map((login) => ({ login }));
      }
      return [
        {
          type: "required_status_checks",
          parameters: { required_status_checks: [{ context: "ci" }] },
        },
      ];
    },
    graphql: async () => ({
      repository: {
        pullRequests: {
          pageInfo: { hasNextPage: false },
          nodes: [pr],
        },
      },
    }),
    request: async (route, params) => {
      if (route.startsWith("GET")) {
        return {
          data: { body: `${MARKER} ${JSON.stringify(nudgeState)} -->\nhi` },
        };
      }
      writes.push({ route, params });
      return { data: {} };
    },
  };
}

const liveRun = (github, nowDays, extra = {}) =>
  runAll({
    github,
    owner: "F3-Nation",
    repo: "f3-nation",
    dryRun: false,
    now: T0 + nowDays * DAY,
    log: () => {},
    notify: async () => {},
    ...extra,
  });

test("a live run sends one heads-up, then records it in the marker", async () => {
  const github = fakeGithub({ nudgedAt: at(5) });
  const sent = [];
  const { rows, slackNote } = await runAll({
    github,
    owner: "F3-Nation",
    repo: "f3-nation",
    dryRun: false,
    now: T0 + 9.1 * DAY,
    log: () => {},
    notify: async (text) => sent.push(text),
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0], slackNote);
  assert.equal(rows[0].outcome, "warned in Slack");
  assert.equal(github.writes.length, 1);
  assert.match(github.writes[0].route, /^PATCH .*comments/);
  assert.equal(
    parseMarker(github.writes[0].params.body).warnedAt,
    new Date(T0 + 9.1 * DAY).toISOString(),
  );
});

test("a failed heads-up isn't recorded, so the close waits", async () => {
  const github = fakeGithub({ nudgedAt: at(5) });
  const { rows } = await runAll({
    github,
    owner: "F3-Nation",
    repo: "f3-nation",
    dryRun: false,
    now: T0 + 9.1 * DAY,
    log: () => {},
    notify: async () => {
      throw new Error("invalid_token");
    },
  });
  assert.ok(rows[0].failed);
  assert.equal(github.writes.length, 0);
});

test("a dry run builds the heads-up but writes nothing", async () => {
  const github = fakeGithub({ nudgedAt: at(5) });
  const { rows, slackNote } = await runAll({
    github,
    owner: "F3-Nation",
    repo: "f3-nation",
    dryRun: true,
    now: T0 + 9.1 * DAY,
    log: () => {},
  });
  assert.equal(rows[0].outcome, "would warn");
  assert.match(slackNote, /#1 fix\(api\): thing/);
  assert.equal(github.writes.length, 0);
});

test("without a Slack webhook a live run records nothing, so the close waits", async () => {
  const github = fakeGithub({ nudgedAt: at(5) });
  const { rows } = await liveRun(github, 9.1, { notify: null });
  assert.ok(rows[0].failed);
  assert.match(rows[0].outcome, /no Slack webhook/);
  assert.equal(github.writes.length, 0);
});

test("a live close comments, labels stale, then closes", async () => {
  const github = fakeGithub({ nudgedAt: at(5), warnedAt: at(9.1) });
  const { rows } = await liveRun(github, 10.1);
  assert.equal(rows[0].outcome, "closed");
  assert.deepEqual(
    github.writes.map((w) => w.route),
    [
      "POST /repos/{owner}/{repo}/issues/{issue_number}/comments",
      "POST /repos/{owner}/{repo}/issues/{issue_number}/labels",
      "PATCH /repos/{owner}/{repo}/pulls/{pull_number}",
    ],
  );
  assert.match(github.writes[0].params.body, /^Closing this PR/);
  assert.match(github.writes[0].params.body, /with nothing changed since/);
  assert.deepEqual(github.writes[1].params.labels, ["stale"]);
  assert.equal(github.writes[2].params.state, "closed");
});

test("a first live nudge posts one comment carrying its state", async () => {
  const github = fakeGithub(null);
  const { rows } = await liveRun(github, 6);
  assert.equal(rows[0].outcome, "nudged");
  assert.equal(github.writes.length, 1);
  assert.equal(
    github.writes[0].route,
    "POST /repos/{owner}/{repo}/issues/{issue_number}/comments",
  );
  assert.equal(
    parseMarker(github.writes[0].params.body).nudgedAt,
    new Date(T0 + 6 * DAY).toISOString(),
  );
});

test("a repeat nudge posts a new comment, so the author is notified again", async () => {
  // Reminded on day 5, the author pushed on day 6, and the thread is still open.
  const github = fakeGithub(
    { nudgedAt: at(5) },
    {
      timelineItems: {
        nodes: [{ __typename: "HeadRefForcePushedEvent", createdAt: at(6) }],
      },
    },
  );
  const { rows } = await liveRun(github, 11.1);
  assert.equal(rows[0].outcome, "nudged");
  assert.equal(github.writes.length, 1);
  assert.match(
    github.writes[0].route,
    /^POST .*\/issues\/\{issue_number\}\/comments$/,
  );
  assert.match(github.writes[0].params.body, /@pax/);
});

test("a dry run reports nudges and closes but writes nothing", async () => {
  for (const [state, nowDays, outcome] of [
    [null, 6, "would nudge"],
    [{ nudgedAt: at(5), warnedAt: at(9.1) }, 10.1, "would close"],
    [{ nudgedAt: at(5) }, 12, "not author's turn, would pause"],
  ]) {
    const overrides =
      outcome === "not author's turn, would pause"
        ? { reviewThreads: { nodes: [] } }
        : {};
    const github = fakeGithub(state, overrides);
    const { rows } = await liveRun(github, nowDays, { dryRun: true });
    assert.equal(rows[0].outcome, outcome);
    assert.equal(github.writes.length, 0);
  }
});

test("a reminded PR that stops being the author's turn records a pause, once", async () => {
  const github = fakeGithub(
    { nudgedAt: at(5), warnedAt: at(9) },
    { reviewThreads: { nodes: [thread("coderabbitai", 0, true)] } },
  );
  const { rows } = await liveRun(github, 9.5);
  assert.equal(rows[0].outcome, "not author's turn, paused");
  assert.equal(github.writes.length, 1);
  assert.match(github.writes[0].route, /^PATCH .*comments/);
  assert.deepEqual(parseMarker(github.writes[0].params.body), {
    nudgedAt: at(5),
    warnedAt: at(9),
    pausedAt: new Date(T0 + 9.5 * DAY).toISOString(),
  });

  const again = fakeGithub(
    { nudgedAt: at(5), warnedAt: at(9), pausedAt: at(9.5) },
    { reviewThreads: { nodes: [thread("coderabbitai", 0, true)] } },
  );
  await liveRun(again, 12);
  assert.equal(again.writes.length, 0);
});

test("keep-open on a reminded PR records a pause too", async () => {
  const github = fakeGithub(
    { nudgedAt: at(5), warnedAt: at(9) },
    { labels: { nodes: [{ name: "keep-open" }] } },
  );
  const { rows } = await liveRun(github, 9.5);
  assert.equal(rows[0].outcome, "exempt, paused");
  assert.ok(parseMarker(github.writes[0].params.body).pausedAt);
});

test("after a pause, an old reminder and heads-up don't count toward a close", () => {
  // Reminded day 5, warned day 9, paused day 10 (keep-open added, or the
  // reviewer resolved the thread). On day 25 it's the author's turn again.
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 0.1)] },
  });
  const paused = { id: 9, nudgedAt: at(5), warnedAt: at(9), pausedAt: at(10) };
  assert.equal(run(pr, 25, paused).action, "nudge");
  const conflicted = basePr({ mergeable: "CONFLICTING" });
  assert.equal(run(conflicted, 25, paused).action, "nudge");
  // Without the pause it would have closed straight away.
  assert.equal(run(pr, 25, { ...paused, pausedAt: undefined }).action, "close");
});

test("a reopen by anyone starts a fresh clock", () => {
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 0)] },
    timelineItems: {
      nodes: [
        {
          __typename: "ReopenedEvent",
          createdAt: at(12),
          actor: { login: "BigGillyStyle" },
        },
      ],
    },
  });
  const old = { id: 9, nudgedAt: at(5), warnedAt: at(9) };
  assert.equal(run(pr, 12.5, old).action, "none");
  assert.equal(run(pr, 17.1, old).action, "nudge");
});

test("a force-push resets the clock", () => {
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 1)] },
    timelineItems: {
      nodes: [{ __typename: "HeadRefForcePushedEvent", createdAt: at(6) }],
    },
  });
  assert.equal(run(pr, 10.9).action, "none");
  assert.equal(run(pr, 11.1).action, "nudge");
});

test("the author's own review resets the clock", () => {
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 1)] },
    timelineItems: {
      nodes: [
        {
          __typename: "PullRequestReview",
          submittedAt: at(6),
          state: "COMMENTED",
          author: { login: "pax" },
        },
      ],
    },
  });
  assert.equal(run(pr, 10.9).action, "none");
  assert.equal(run(pr, 11.1).action, "nudge");
});

test("a bot commenting again in an unanswered thread doesn't move the clock", () => {
  const pr = basePr({
    reviewThreads: {
      nodes: [
        {
          isResolved: false,
          comments: {
            nodes: [comment("coderabbitai", 1), comment("coderabbitai", 4)],
          },
        },
      ],
    },
  });
  assert.equal(run(pr, 6.1).action, "nudge");
});

test("a merge conflict is the author's turn and names the base branch", () => {
  const pr = basePr({ mergeable: "CONFLICTING", baseRefName: "develop" });
  const facts = summarize(pr, ["ci"], null);
  assert.equal(facts.reasons[0].kind, "conflict");
  assert.equal(run(pr, 4.9).action, "none");
  const decision = run(pr, 5.1);
  assert.equal(decision.action, "nudge");
  assert.match(
    nudgeBody(facts, decision, T0 + 5.1 * DAY),
    /conflict with `develop`/,
  );
});

test("a failing required legacy status is the author's turn", () => {
  const pr = basePr({
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: {
                nodes: [
                  {
                    __typename: "StatusContext",
                    context: "ci",
                    state: "FAILURE",
                    createdAt: at(1),
                  },
                ],
              },
            },
          },
        },
      ],
    },
  });
  assert.equal(run(pr, 5.9).action, "none");
  assert.equal(run(pr, 6.1).action, "nudge");
});

const withContexts = (nodes) =>
  basePr({
    commits: {
      nodes: [{ commit: { statusCheckRollup: { contexts: { nodes } } } }],
    },
  });
const checkRun = (conclusion, days) => ({
  __typename: "CheckRun",
  name: "ci",
  conclusion,
  completedAt: at(days),
});

test("the newest run of a check wins", () => {
  const fixed = withContexts([checkRun("FAILURE", 2), checkRun("SUCCESS", 3)]);
  assert.equal(run(fixed, 30).why, "not author's turn");
  const broke = withContexts([checkRun("SUCCESS", 2), checkRun("FAILURE", 3)]);
  assert.equal(run(broke, 8.1).action, "nudge");
});

test("a passing legacy status doesn't hide a failing check run of the same name", () => {
  const pr = withContexts([
    checkRun("FAILURE", 2),
    {
      __typename: "StatusContext",
      context: "ci",
      state: "SUCCESS",
      createdAt: at(3),
    },
  ]);
  // The status (day 3) is the earliest record of the head arriving.
  assert.equal(run(pr, 8.1).action, "nudge");
});

test("a PR into another branch isn't judged by main's required checks", async () => {
  const github = fakeGithub(null, {
    baseRefName: "release",
    reviewThreads: { nodes: [] },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: { nodes: [checkRun("FAILURE", 1)] },
            },
          },
        },
      ],
    },
  });
  const { rows } = await liveRun(github, 30, { dryRun: true });
  assert.equal(rows[0].outcome, "not author's turn");
});

test("only a team member's or a bot's change request is the author's turn", () => {
  const review = (author, authorAssociation) => ({
    __typename: "PullRequestReview",
    state: "CHANGES_REQUESTED",
    author,
    authorAssociation,
    submittedAt: at(1),
  });
  const drive = basePr({
    timelineItems: {
      nodes: [review({ login: "passerby", __typename: "User" }, "NONE")],
    },
  });
  assert.equal(run(drive, 30).why, "not author's turn");
  const bot = basePr({
    timelineItems: {
      nodes: [review({ login: "coderabbitai", __typename: "Bot" }, "NONE")],
    },
  });
  assert.equal(run(bot, 8.1).action, "nudge");
});

test("a rerun still in progress replaces the failed run", () => {
  const pr = withContexts([
    {
      __typename: "CheckRun",
      name: "ci",
      conclusion: "FAILURE",
      startedAt: at(1.9),
      completedAt: at(2),
    },
    {
      __typename: "CheckRun",
      name: "ci",
      conclusion: null,
      startedAt: at(3),
      completedAt: null,
    },
  ]);
  assert.equal(run(pr, 30).why, "not author's turn");
});

test("a late heads-up shows the earliest close the next run will allow", () => {
  const pr = basePr({ reviewThreads: { nodes: [thread("coderabbitai", 0)] } });
  const nudge = { id: 9, nudgedAt: at(5) };
  const late = run(pr, 12, nudge);
  assert.equal(late.action, "warn");
  const warned = { ...nudge, warnedAt: at(12) };
  // The first moment the close is allowed is exactly the advertised one.
  assert.equal(run(pr, 12 + 20 / 24 - 0.001, warned).action, "none");
  assert.equal(run(pr, 12 + 20 / 24, warned).action, "close");
  assert.equal(late.closeAt, T0 + 12 * DAY + 20 * 60 * 60 * 1000);
});

test("anyone with push access gets the team timings, whatever GitHub's association says", async () => {
  const outside = { authorAssociation: "CONTRIBUTOR" };
  const pr = basePr({
    ...outside,
    reviewThreads: { nodes: [thread("coderabbitai", 0)] },
  });
  assert.equal(summarize(pr, [], null).tier, "outside");
  assert.equal(summarize(pr, [], null, new Set(["pax"])).tier, "team");

  // A private org member shows up as a collaborator; day 4 is under the team limit.
  const github = fakeGithub(null, outside, ["pax"]);
  const { rows, notes } = await liveRun(github, 4, { dryRun: true });
  assert.equal(rows[0].tier, "team");
  assert.equal(rows[0].outcome, "author's turn, under the limit");
  assert.deepEqual(notes, []);
});

test("a codeowner gets the team timings even when collaborators leave them out", async () => {
  // GitHub reports a private org owner as a CONTRIBUTOR to the workflow's
  // token and leaves them out of its collaborator list.
  const github = fakeGithub(null, {
    authorAssociation: "CONTRIBUTOR",
    author: { login: "Pax", __typename: "User" },
  });
  const facts = async (codeowners) => {
    const collected = await collectFacts({
      github,
      owner: "F3-Nation",
      repo: "f3-nation",
      codeowners,
    });
    return collected.factsFor(collected.prs[0]);
  };
  assert.equal((await facts([])).tier, "outside");
  assert.equal((await facts(["pax"])).tier, "team");
});

test("collectFacts reads the comments and codeowners that close an impact review", async () => {
  const github = fakeGithub(null, {
    labels: { nodes: [{ name: "impact review" }] },
    comments: {
      nodes: [
        {
          author: { login: "Owner" },
          body: "ok\n\n<!-- pr-review-inline:impact-approved sha=abc -->",
        },
      ],
    },
  });
  const { graphql } = github;
  let query;
  github.graphql = async (q, vars) => {
    query = q;
    return graphql(q, vars);
  };
  const impact = async (codeowners) => {
    const collected = await collectFacts({
      github,
      owner: "F3-Nation",
      repo: "f3-nation",
      codeowners,
    });
    return collected.factsFor(collected.prs[0]).impact;
  };
  assert.equal(await impact(["owner"]), null);
  assert.equal(await impact([]), "pending");
  assert.match(
    query,
    /^\s*comments\(last: 100\) \{ nodes \{ author \{ login \} body \} \}/m,
  );
});

test("readCodeowners lists each @handle once, lowercased, without teams or comments", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codeowners-"));
  const file = path.join(dir, "CODEOWNERS");
  fs.writeFileSync(
    file,
    "# @nobody\n* @Amy @dan # @later\n/apps/ @amy @F3-Nation/core\n",
  );
  assert.deepEqual(readCodeowners(file), ["amy", "dan"]);
  assert.equal(readCodeowners(path.join(dir, "missing")), null);
  fs.rmSync(dir, { recursive: true });
  // The repo's own file names at least one codeowner.
  assert.ok(readCodeowners().length > 0);
});

test("if collaborators can't be listed, the run notes it and uses the association", async () => {
  const github = fakeGithub(
    null,
    { authorAssociation: "CONTRIBUTOR" },
    Object.assign(new Error("Resource not accessible by integration"), {
      status: 403,
    }),
  );
  const { rows, notes } = await liveRun(github, 4, { dryRun: true });
  assert.equal(rows[0].tier, "outside");
  assert.equal(rows[0].outcome, "would nudge");
  assert.match(notes[0], /Couldn't list collaborators \(403/);
});

test("a change request from a private org member with push access counts", () => {
  const pr = basePr({
    timelineItems: {
      nodes: [
        {
          __typename: "PullRequestReview",
          state: "CHANGES_REQUESTED",
          author: { login: "BigGillyStyle", __typename: "User" },
          authorAssociation: "CONTRIBUTOR",
          submittedAt: at(1),
        },
      ],
    },
  });
  assert.equal(run(pr, 30).why, "not author's turn");
  const facts = summarize(pr, ["ci"], null, new Set(["BigGillyStyle"]));
  assert.equal(decide(facts, T0 + 8.1 * DAY).action, "nudge");
});

test("a push counts from when CI started on it, not the commit's local date", () => {
  // A bot thread from day 1; a commit made on day 2 but pushed on day 9.5.
  const pr = withContexts([
    {
      __typename: "CheckRun",
      name: "ci",
      conclusion: "SUCCESS",
      startedAt: at(9.5),
      completedAt: at(9.6),
    },
  ]);
  pr.reviewThreads = { nodes: [thread("coderabbitai", 1)] };
  pr.timelineItems = {
    nodes: [
      { __typename: "PullRequestCommit", commit: { committedDate: at(2) } },
    ],
  };
  const decision = run(pr, 10);
  assert.equal(decision.action, "none");
  assert.equal(decision.clockStart, T0 + 9.5 * DAY);
});

test("without the collaborator list, outside-timing heads-ups and closes are held", async () => {
  const unknown = Object.assign(new Error("Server Error"), { status: 502 });
  const outside = { authorAssociation: "CONTRIBUTOR" };
  for (const [state, nowDays, action] of [
    [{ nudgedAt: at(3) }, 6.1, "warn"],
    [{ nudgedAt: at(3), warnedAt: at(6.1) }, 7.1, "close"],
  ]) {
    const github = fakeGithub(state, outside, unknown);
    const { rows } = await liveRun(github, nowDays);
    assert.ok(rows[0].failed);
    assert.equal(rows[0].outcome, `FAILED: ${action} held, team unknown`);
    assert.equal(github.writes.length, 0);
  }
  // A known member's PR isn't held: its association already says team.
  const member = fakeGithub(
    { nudgedAt: at(5), warnedAt: at(9.1) },
    {},
    unknown,
  );
  const { rows } = await liveRun(member, 10.1);
  assert.equal(rows[0].outcome, "closed");
});

test("without the codeowner list, outside-timing heads-ups and closes are held", async () => {
  const outside = { authorAssociation: "CONTRIBUTOR" };
  for (const [state, nowDays, action] of [
    [{ nudgedAt: at(3) }, 6.1, "warn"],
    [{ nudgedAt: at(3), warnedAt: at(6.1) }, 7.1, "close"],
  ]) {
    const github = fakeGithub(state, outside, []);
    const { rows, notes } = await liveRun(github, nowDays, {
      codeowners: null,
    });
    assert.ok(rows[0].failed);
    assert.equal(rows[0].outcome, `FAILED: ${action} held, team unknown`);
    assert.equal(github.writes.length, 0);
    assert.match(notes[0], /Couldn't read \.github\/CODEOWNERS/);
  }
  // With the list read, the same PR closes on the outside timings.
  const github = fakeGithub(
    { nudgedAt: at(3), warnedAt: at(6.1) },
    outside,
    [],
  );
  const { rows } = await liveRun(github, 7.1, { codeowners: [] });
  assert.equal(rows[0].outcome, "closed");
});

test("a reminded PR is paused even while mergeability is unknown", async () => {
  // A conflict hiding behind UNKNOWN costs a repeat reminder; skipping the
  // pause could let the old reminder close the PR later.
  const github = fakeGithub(
    { nudgedAt: at(5) },
    { mergeable: "UNKNOWN", reviewThreads: { nodes: [] } },
  );
  const { rows } = await liveRun(github, 7);
  assert.equal(rows[0].outcome, "not author's turn, paused");
  assert.equal(github.writes.length, 1);
});

test("the run reports whether the heads-up reached Slack", async () => {
  const sent = await liveRun(fakeGithub({ nudgedAt: at(5) }), 9.1);
  assert.equal(sent.slackSent, true);
  const failed = await liveRun(fakeGithub({ nudgedAt: at(5) }), 9.1, {
    notify: async () => {
      throw new Error("invalid_token");
    },
  });
  assert.equal(failed.slackSent, false);
  assert.ok(failed.slackNote);
});

test("a reminded PR moved back to draft needs a new reminder, whoever moves it", async () => {
  const moved = {
    isDraft: true,
    timelineItems: {
      nodes: [
        {
          __typename: "ConvertToDraftEvent",
          createdAt: at(6),
          actor: { login: "taterhead247" },
        },
      ],
    },
  };
  const early = fakeGithub({ nudgedAt: at(5) }, moved);
  const { rows } = await liveRun(early, 9.5);
  assert.equal(rows[0].outcome, "author's turn, under the limit");
  assert.equal(early.writes.length, 0);

  const later = fakeGithub({ nudgedAt: at(5) }, moved);
  const { rows: laterRows } = await liveRun(later, 11.1);
  assert.equal(laterRows[0].outcome, "nudged");
});

test("a commit dated in the future can't hold the PR open", () => {
  // A bot thread from day 1; the head commit says 2099 but reached GitHub on
  // day 2, when its first check suite was created.
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 1)] },
    timelineItems: {
      nodes: [
        {
          __typename: "PullRequestCommit",
          commit: { committedDate: "2099-01-01T00:00:00Z" },
        },
      ],
    },
    commits: {
      nodes: [
        {
          commit: {
            checkSuites: {
              nodes: [{ createdAt: at(2) }, { createdAt: at(2.1) }],
            },
            statusCheckRollup: { contexts: { nodes: [] } },
          },
        },
      ],
    },
  });
  const decision = run(pr, 7.1);
  assert.equal(decision.clockStart, T0 + 2 * DAY);
  assert.equal(decision.action, "nudge");
});

test("GitHub's arrival time wins over a later commit date that is already past", () => {
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 1)] },
    timelineItems: {
      nodes: [
        { __typename: "PullRequestCommit", commit: { committedDate: at(6) } },
      ],
    },
    commits: pushedAt(2),
  });
  assert.equal(run(pr, 9).clockStart, T0 + 2 * DAY);
});

test("with nothing GitHub recorded, a commit date doesn't count as a push", () => {
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 1)] },
    timelineItems: {
      nodes: [
        { __typename: "PullRequestCommit", commit: { committedDate: at(3) } },
      ],
    },
  });
  assert.equal(run(pr, 9).clockStart, T0 + DAY);
});

// Several PRs for one run: each with a bot thread from day `since`, reminded
// on `nudgedAt` days (null for none) and warned on `warnedAt` days.
function fakeBacklog(specs) {
  const writes = [];
  const prs = specs.map(({ since, nudgedAt, warnedAt }, i) =>
    basePr({
      number: 100 + i,
      reviewThreads: { nodes: [thread("coderabbitai", since)] },
      timelineItems: {
        nodes:
          nudgedAt == null
            ? []
            : [
                {
                  __typename: "IssueComment",
                  databaseId: 1000 + i,
                  createdAt: at(nudgedAt),
                  author: { login: "github-actions" },
                },
              ],
      },
    }),
  );
  const state = (i) => ({
    nudgedAt: at(specs[i].nudgedAt),
    ...(specs[i].warnedAt == null ? {} : { warnedAt: at(specs[i].warnedAt) }),
  });
  return {
    writes,
    paginate: async (route) =>
      route.includes("/collaborators")
        ? []
        : [
            {
              type: "required_status_checks",
              parameters: { required_status_checks: [{ context: "ci" }] },
            },
          ],
    graphql: async () => ({
      repository: {
        pullRequests: { pageInfo: { hasNextPage: false }, nodes: prs },
      },
    }),
    request: async (route, params) => {
      if (route.startsWith("GET")) {
        const i = params.id - 1000;
        return { data: { body: `${MARKER} ${JSON.stringify(state(i))} -->` } };
      }
      writes.push({ route, params });
      return { data: {} };
    },
  };
}

test("one run nudges at most the limit, longest-waiting first", async () => {
  // Five PRs due a nudge; the ones waiting longest are #102 and #104.
  const github = fakeBacklog([
    { since: 3 },
    { since: 2 },
    { since: 0 },
    { since: 4 },
    { since: 1 },
  ]);
  const { rows } = await liveRun(github, 20, {
    limits: { nudge: 2, warn: 3, close: 3 },
  });
  const outcome = Object.fromEntries(rows.map((r) => [r.pr, r.outcome]));
  assert.equal(outcome[102], "nudged");
  assert.equal(outcome[104], "nudged");
  for (const pr of [100, 101, 103]) {
    assert.equal(outcome[pr], "nudge held for a later run (limit 2 per run)");
  }
  assert.ok(rows.every((r) => !r.failed));
  assert.equal(github.writes.length, 2);
});

test("closes and heads-ups are limited per run too, dry runs included", async () => {
  const github = fakeBacklog([
    { since: 0, nudgedAt: 5, warnedAt: 9.1 },
    { since: 0.5, nudgedAt: 5.5, warnedAt: 9.6 },
    { since: 0, nudgedAt: 5 },
    { since: 0.5, nudgedAt: 5.5 },
  ]);
  const limits = { nudge: 5, warn: 1, close: 1 };
  const dry = await liveRun(github, 20, { dryRun: true, limits });
  assert.deepEqual(
    dry.rows.map((r) => r.outcome),
    [
      "would close",
      "close held for a later run (limit 1 per run)",
      "would warn",
      "warn held for a later run (limit 1 per run)",
    ],
  );
  assert.equal(github.writes.length, 0);

  const live = await liveRun(github, 20, { limits });
  assert.deepEqual(
    live.rows.map((r) => r.outcome),
    [
      "closed",
      "close held for a later run (limit 1 per run)",
      "warned in Slack",
      "warn held for a later run (limit 1 per run)",
    ],
  );
  assert.match(live.slackNote, /This PR will auto-close/);
});

test("the default limits keep the first live run small", async () => {
  const { MAX_PER_RUN } = require("./pr-author-nudge.cjs");
  const github = fakeBacklog(
    Array.from({ length: 12 }, (_, i) => ({ since: i / 10 })),
  );
  const { rows } = await liveRun(github, 30);
  assert.equal(
    rows.filter((r) => r.outcome === "nudged").length,
    MAX_PER_RUN.nudge,
  );
});

test("marking a draft ready restarts the clock, whoever does it", () => {
  const pr = basePr({
    reviewThreads: { nodes: [thread("BigGillyStyle", 0)] },
    timelineItems: {
      nodes: [
        {
          __typename: "ConvertToDraftEvent",
          createdAt: at(0),
          actor: { login: "pax" },
        },
        {
          __typename: "ReadyForReviewEvent",
          createdAt: at(30),
          actor: { login: "taterhead247" },
        },
      ],
    },
  });
  const decision = run(pr, 31);
  assert.equal(decision.action, "none");
  assert.equal(decision.clockStart, T0 + 30 * DAY);
});

test("a limit left out of `limits` keeps its default", async () => {
  const { MAX_PER_RUN } = require("./pr-author-nudge.cjs");
  const github = fakeBacklog(
    Array.from({ length: 6 }, (_, i) => ({
      since: i / 10,
      nudgedAt: 5 + i / 10,
      warnedAt: 9.1 + i / 10,
    })),
  );
  const { rows } = await liveRun(github, 30, { limits: { nudge: 1 } });
  assert.equal(
    rows.filter((r) => r.outcome === "closed").length,
    MAX_PER_RUN.close,
  );
});

test("PRs held for unknown collaborators don't take the run's slots", async () => {
  // Two outside PRs due a close have waited longest; a team PR due a close
  // comes after them. Collaborators can't be listed, so the outside ones are
  // held and the team PR gets the single slot.
  const github = fakeBacklog([
    { since: 0, nudgedAt: 3, warnedAt: 6.1 },
    { since: 0.1, nudgedAt: 3.1, warnedAt: 6.2 },
    { since: 1, nudgedAt: 6, warnedAt: 10.1 },
  ]);
  const page = await github.graphql();
  const prs = page.repository.pullRequests.nodes;
  prs[0].authorAssociation = "CONTRIBUTOR";
  prs[1].authorAssociation = "CONTRIBUTOR";
  github.graphql = async () => page;
  github.paginate = async (route) => {
    if (route.includes("/collaborators"))
      throw Object.assign(new Error("Server Error"), { status: 502 });
    return [];
  };
  const { rows } = await liveRun(github, 20, {
    limits: { nudge: 1, warn: 1, close: 1 },
  });
  assert.deepEqual(
    rows.map((r) => r.outcome),
    [
      "FAILED: close held, team unknown",
      "FAILED: close held, team unknown",
      "closed",
    ],
  );
});

test("with no push time for the head commit, reminders go out but heads-ups and closes wait", () => {
  const pr = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 1)] },
    commits: {
      nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [] } } } }],
    },
  });
  assert.equal(run(pr, 6.1).action, "nudge");
  const nudged = { id: 9, nudgedAt: at(6.1) };
  assert.equal(run(pr, 30, nudged).why, "push time unknown");
  const warned = { ...nudged, warnedAt: at(10.2) };
  assert.equal(run(pr, 30, warned).why, "push time unknown");
  // Once GitHub records the head commit, the close goes ahead as usual.
  pr.commits = pushedAt(0);
  assert.equal(run(pr, 30, warned).action, "close");
});

test("a legacy status or the force-push that brought the head gives its push time", () => {
  const noChecks = {
    nodes: [
      {
        commit: { oid: "abc", statusCheckRollup: { contexts: { nodes: [] } } },
      },
    ],
  };
  const nudged = { id: 9, nudgedAt: at(6.1), warnedAt: at(10.2) };

  const status = basePr({
    reviewThreads: { nodes: [thread("coderabbitai", 1)] },
    commits: structuredClone(noChecks),
  });
  status.commits.nodes[0].commit.statusCheckRollup.contexts.nodes = [
    {
      __typename: "StatusContext",
      context: "other",
      state: "SUCCESS",
      createdAt: at(0.5),
    },
  ];
  assert.equal(run(status, 30, nudged).action, "close");

  const forced = (oid) =>
    basePr({
      reviewThreads: { nodes: [thread("coderabbitai", 1)] },
      commits: structuredClone(noChecks),
      timelineItems: {
        nodes: [
          {
            __typename: "HeadRefForcePushedEvent",
            createdAt: at(0.5),
            afterCommit: { oid },
          },
        ],
      },
    });
  assert.equal(run(forced("abc"), 30, nudged).action, "close");
  // A force-push to an earlier head says nothing about the current one.
  assert.equal(run(forced("old"), 30, nudged).why, "push time unknown");
});

test("impact follows the newest codeowner impact comment", () => {
  const note = (kind, login = "Owner") => ({
    author: { login },
    body: `text\n\n<!-- pr-review-inline:impact-${kind} sha=abc -->`,
  });
  const state = (labelled, ...nodes) =>
    summarize(
      basePr({
        labels: { nodes: labelled ? [{ name: "impact review" }] : [] },
        comments: { nodes },
      }),
      [],
      null,
      new Set(["owner", "writer"]),
      new Set(["owner"]),
    ).impact;
  assert.equal(state(true), "pending");
  assert.equal(state(true, note("review")), "pending");
  assert.equal(state(true, note("review"), note("denied")), "denied");
  assert.equal(state(true, note("denied"), note("review")), "pending");
  assert.equal(state(true, note("review"), note("approved")), null);
  assert.equal(state(true, note("approved"), note("review")), "pending");
  assert.equal(state(true, note("approved", "writer")), "pending");
  assert.equal(state(false, note("review")), null);
});
