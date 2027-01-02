"use strict";

/**
 * The Road to Convergence 1.0: finds the open `cvg 1.0` issues someone could
 * start today, ranks them, and builds the Slack message that lists the top few.
 * The convergence-road-report agent skill runs it and posts the message.
 *
 *   node .github/scripts/convergence-road-report.cjs list
 *   node .github/scripts/convergence-road-report.cjs message <picks.json>
 *
 * `list` prints JSON: the ranked candidates, a suggested pick, and why every
 * other issue was left out. `message` takes `[{ "number", "title" }]`, where
 * `title` is a plain-language title for the reader. It fetches GitHub again and
 * refuses a pick that isn't available any more, and everything in the message
 * except the titles comes from GitHub.
 *
 * Read-only. Exits 1 with the reason on stderr when anything can't be read in
 * full, because a missing blocker or PR would advertise work nobody can start.
 */

const fs = require("node:fs");
const { toSlackMarkdown } = require("./codeowners-pr-report.cjs");
const { slackEscape } = require("./pr-author-nudge.cjs");

const REPO = { owner: "F3-Nation", repo: "f3-nation" };
const LABEL = "cvg 1.0";
const MAX_PICKS = 5;
// Issues under one Epic tend to touch the same code, so people who pick up
// several at once would collide.
const MAX_PER_EPIC = 2;
const TITLE_CHARS = 80;
const TITLE = "The Road to Convergence 1.0";
// Containers and open questions: neither is work one person can pick up.
const NOT_WORK = ["Epic", "Discussion"];
const PRIORITIES = ["Urgent", "High", "Medium", "Low"];
const EFFORTS = ["Low", "Medium", "High"];

const ISSUES_QUERY = `query($owner:String!,$repo:String!,$label:String!,$cursor:String){
  repository(owner:$owner,name:$repo){
    issues(first:50,after:$cursor,states:OPEN,labels:[$label]){
      pageInfo{ hasNextPage endCursor }
      nodes{
        number title url createdAt
        issueType{ name }
        assignees(first:10){ nodes{ login } }
        parent{ number title issueType{ name } blockedBy(first:50){ totalCount nodes{ number url state } } }
        subIssuesSummary{ total completed }
        blockedBy(first:50){ totalCount nodes{ number url state } }
        closedByPullRequestsReferences(first:50,includeClosedPrs:false){ totalCount nodes{ number url state } }
        issueFieldValues(first:20){ nodes{
          ... on IssueFieldSingleSelectValue{ name field{ ... on IssueFieldSingleSelect{ name } } }
          ... on IssueFieldMultiSelectValue{ options{ name } field{ ... on IssueFieldMultiSelect{ name } } }
        } }
      }
    }
  }
}`;

// Every open issue, labeled or not: a chain of waiting issues can run through
// ones Convergence doesn't track.
const BLOCKING_QUERY = `query($owner:String!,$repo:String!,$cursor:String){
  repository(owner:$owner,name:$repo){
    issues(first:100,after:$cursor,states:OPEN){
      pageInfo{ hasNextPage endCursor }
      nodes{ number url blocking(first:50){ totalCount nodes{ url state } } }
    }
  }
}`;

const PRS_QUERY = `query($owner:String!,$repo:String!,$cursor:String){
  repository(owner:$owner,name:$repo){
    pullRequests(first:50,after:$cursor,states:OPEN){
      pageInfo{ hasNextPage endCursor }
      nodes{ number title url isDraft body }
    }
  }
}`;

async function fetchAll(github, query, key, vars) {
  const nodes = [];
  let cursor = null;
  for (;;) {
    const data = await github.graphql(query, { ...vars, cursor });
    const page = data.repository[key];
    nodes.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return nodes;
    if (!page.pageInfo.endCursor || page.pageInfo.endCursor === cursor)
      throw new Error(`Paging through ${key} did not advance.`);
    cursor = page.pageInfo.endCursor;
  }
}

/** Every node of a nested list; throws when GitHub returned only some. */
function complete(list, what) {
  if (list.totalCount > list.nodes.length)
    throw new Error(
      `${what}: read ${list.nodes.length} of ${list.totalCount}; raise the page size.`,
    );
  return list.nodes;
}

const isOpen = (node) => node.state === "OPEN";

const REF = `(?:${REPO.owner}/${REPO.repo}#|https://github\\.com/${REPO.owner}/${REPO.repo}/issues/|#)(\\d+)\\b`;
// No two neighboring \s* may match the same spaces, or a long run of them takes
// quadratic time.
const CLAIM = new RegExp(
  `\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|part of)\\b:?\\s+(${REF}(?:\\s*(?:,\\s*(?:(?:and|&)\\s*)?|(?:and|&)\\s*)${REF})*)`,
  "gi",
);
const refsIn = (text) =>
  [...text.matchAll(new RegExp(`(?<![\\w/])${REF}`, "gi"))].map((m) =>
    Number(m[1]),
  );

// HTML comments, fenced code and inline code as one alternation, so the one that
// starts first wins: a "<!--" shown in code doesn't open a comment. An unclosed
// comment or fence runs to the end, as it does on GitHub; "(?![\s\S])" is the end
// of the text, since "$" also matches at line ends here. Inline code can span
// lines but not a blank one.
const COMMENT_OR_CODE = new RegExp(
  [
    /<!--[\s\S]*?(?:-->|(?![\s\S]))/,
    /^ {0,3}(?<fence>(?<mark>[`~])\k<mark>{2,})[^`\n]*\n[\s\S]*?(?:^ {0,3}\k<fence>\k<mark>*[ \t]*$|(?![\s\S]))/,
    /(?<!`)(?<ticks>`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\k<ticks>(?!`)/,
  ]
    .map((part) => part.source)
    .join("|"),
  "gm",
);
const QUOTED_LINE = /^[ \t]*>.*$/gm;

/**
 * The issues a PR's text says it works on, and those it only mentions. GitHub
 * links "Closes #n" only when the PR targets the default branch, so a PR
 * stacked on another branch is found by its text alone. A claim shown in code
 * or a quote is an example, so it counts as a mention.
 */
function readPr(pr) {
  const raw = `${pr.title}\n\n${pr.body ?? ""}`.replace(/\r\n?/g, "\n");
  const text = raw.replace(COMMENT_OR_CODE, (token) =>
    token.startsWith("<!--") ? " " : token,
  );
  const prose = raw.replace(COMMENT_OR_CODE, " ").replace(QUOTED_LINE, " ");
  const claims = new Set(
    [...prose.matchAll(CLAIM)].flatMap((m) => refsIn(m[1])),
  );
  const mentions = new Set(refsIn(text).filter((n) => !claims.has(n)));
  return { claims, mentions };
}

const field = (issue, name) =>
  issue.issueFieldValues.nodes.find((v) => v.field?.name === name);

/** Open issues that can't start until this one is done, directly or not. */
function waitingOn(url, blockingByUrl) {
  const seen = new Set();
  const visit = (from) => {
    for (const next of blockingByUrl.get(from) ?? []) {
      if (next === url || seen.has(next)) continue;
      seen.add(next);
      visit(next);
    }
  };
  visit(url);
  return seen.size;
}

// A missing or unknown value sorts last.
const rank = (order, value) => {
  const index = order.indexOf(value);
  return index === -1 ? order.length : index;
};
const compare = (a, b) =>
  rank(PRIORITIES, a.priority) - rank(PRIORITIES, b.priority) ||
  b.waiting - a.waiting ||
  rank(EFFORTS, a.effort) - rank(EFFORTS, b.effort) ||
  a.createdAt.localeCompare(b.createdAt) ||
  a.number - b.number;

function whyNot(issue, { type, prs, blockers }) {
  const open = issue.subIssuesSummary.total - issue.subIssuesSummary.completed;
  const list = (numbers) => numbers.map((n) => `#${n}`).join(", ");
  if (NOT_WORK.includes(type)) return `type is ${type}`;
  if (open > 0) return `has ${open} open sub-issue(s)`;
  if (issue.assignees.nodes.length)
    return `assigned to ${issue.assignees.nodes.map((a) => a.login).join(", ")}`;
  if (prs.length) return `open PR ${list(prs)}`;
  if (blockers.length) return `blocked by ${list(blockers)}`;
  return null;
}

/** Reads GitHub and returns `{ total, candidates, excluded }`, ranked. */
async function collect(github) {
  const issues = await fetchAll(github, ISSUES_QUERY, "issues", {
    ...REPO,
    label: LABEL,
  });
  const prs = (await fetchAll(github, PRS_QUERY, "pullRequests", REPO)).map(
    (pr) => ({ ...pr, ...readPr(pr) }),
  );
  const open = await fetchAll(github, BLOCKING_QUERY, "issues", REPO);
  const blockingByUrl = new Map(
    open.map((issue) => [
      issue.url,
      complete(issue.blocking, `Issues #${issue.number} blocks`)
        .filter(isOpen)
        .map((n) => n.url),
    ]),
  );

  const candidates = [];
  const excluded = [];
  for (const issue of issues) {
    const what = `#${issue.number}`;
    const type = issue.issueType?.name ?? null;
    const linked = complete(
      issue.closedByPullRequestsReferences,
      `PRs linked to ${what}`,
    ).filter(isOpen);
    const claimed = prs.filter((pr) => pr.claims.has(issue.number));
    const parentBlockers = issue.parent
      ? complete(issue.parent.blockedBy, `Blockers of ${what}'s parent`)
      : [];
    const blockers = [
      ...complete(issue.blockedBy, `Blockers of ${what}`),
      ...parentBlockers,
    ].filter(isOpen);
    const reason = whyNot(issue, {
      type,
      prs: [...new Set([...linked, ...claimed].map((pr) => pr.number))],
      blockers: [...new Set(blockers.map((b) => b.number))],
    });
    if (reason) {
      excluded.push({ number: issue.number, title: issue.title, type, reason });
      continue;
    }
    candidates.push({
      number: issue.number,
      title: issue.title,
      url: issue.url,
      type,
      priority: field(issue, "Priority")?.name ?? null,
      effort: field(issue, "Effort")?.name ?? null,
      apps: field(issue, "App")?.options.map((o) => o.name) ?? [],
      waiting: waitingOn(issue.url, blockingByUrl),
      epic:
        issue.parent?.issueType?.name === "Epic" ? issue.parent.number : null,
      createdAt: issue.createdAt,
      // Not proof of a claim, so the reader of the list decides.
      mentionedByPrs: prs
        .filter((pr) => pr.mentions.has(issue.number))
        .map((pr) => ({ number: pr.number, title: pr.title })),
    });
  }
  candidates.sort(compare);
  const notWork = excluded.filter((e) => NOT_WORK.includes(e.type)).length;
  return { total: issues.length - notWork, candidates, excluded };
}

/** The highest-ranked candidates, at most MAX_PER_EPIC from one Epic. */
function suggest(candidates) {
  const perEpic = new Map();
  const picks = [];
  for (const issue of candidates) {
    if (picks.length === MAX_PICKS) break;
    const used = perEpic.get(issue.epic) ?? 0;
    if (issue.epic != null && used >= MAX_PER_EPIC) continue;
    perEpic.set(issue.epic, used + 1);
    picks.push(issue.number);
  }
  return picks;
}

/** Checks the picks and returns the chosen candidates in ranked order. */
function resolvePicks(picks, { candidates, excluded }) {
  if (!Array.isArray(picks) || !picks.length || picks.length > MAX_PICKS)
    throw new Error(`Picks must be a list of 1 to ${MAX_PICKS} issues.`);
  const titles = new Map();
  for (const { number, title } of picks) {
    if (titles.has(number)) throw new Error(`#${number} is picked twice.`);
    if (!candidates.some((c) => c.number === number)) {
      const why = excluded.find((e) => e.number === number)?.reason;
      throw new Error(
        `#${number} can't be listed: ${why ?? `not an open "${LABEL}" issue`}.`,
      );
    }
    const flat =
      typeof title === "string" ? title.replace(/\s+/g, " ").trim() : "";
    if (!flat || flat.length > TITLE_CHARS)
      throw new Error(
        `#${number} needs a title of 1 to ${TITLE_CHARS} characters.`,
      );
    titles.set(number, flat);
  }
  const chosen = candidates
    .filter((c) => titles.has(c.number))
    .map((c) => ({ ...c, title: titles.get(c.number) }));
  for (const { epic } of chosen)
    if (
      epic != null &&
      chosen.filter((c) => c.epic === epic).length > MAX_PER_EPIC
    )
      throw new Error(
        `More than ${MAX_PER_EPIC} picks belong to Epic #${epic}.`,
      );
  return chosen;
}

function buildMessage(picks, found) {
  const chosen = resolvePicks(picks, found);
  const lines = chosen.map((issue, index) => {
    const details = [
      ...(issue.apps.length ? [slackEscape(issue.apps.join(", "))] : []),
      ...(issue.effort ? [`${slackEscape(issue.effort)} effort`] : []),
      ...(issue.waiting
        ? [
            `${issue.waiting} ${issue.waiting === 1 ? "issue waits" : "issues wait"} on it`,
          ]
        : []),
    ];
    const link = `<${issue.url}|${slackEscape(issue.title)}>`;
    return `${index + 1}. ${[link, ...details].join(" · ")}`;
  });
  const n = chosen.length;
  const section = (text) => ({
    type: "section",
    text: { type: "mrkdwn", text },
  });
  return toSlackMarkdown({
    blocks: [
      { type: "header", text: { type: "plain_text", text: TITLE } },
      section(
        `${n} ${n === 1 ? "issue" : "issues"} ready to pick up. Assign yourself on GitHub to claim one.`,
      ),
      section(lines.join("\n")),
      section(
        `${found.candidates.length} of ${found.total} open 1.0 issues look available: unassigned, unblocked and with no open PR. More issues are still being written.`,
      ),
    ],
  });
}

/** What a command prints. */
const render = (command, picks, found) =>
  command === "message"
    ? buildMessage(picks, found)
    : JSON.stringify(
        { suggested: suggest(found.candidates), ...found },
        null,
        2,
      );

module.exports = { readPr, collect, suggest, buildMessage, render };

if (require.main === module) {
  const { createGhClient } = require("./gh-local-client.cjs");
  const [command, file, ...rest] = process.argv.slice(2);
  const valid =
    !rest.length &&
    ((command === "list" && !file) || (command === "message" && file));
  if (!valid) {
    console.error(
      "Usage: node .github/scripts/convergence-road-report.cjs list | message <picks.json>",
    );
    process.exit(2);
  }
  (async () => {
    const picks = file ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    const found = await collect(createGhClient());
    process.stdout.write(`${render(command, picks, found)}\n`);
  })().catch((error) => {
    console.error(`FAIL: ${error.message}`);
    process.exit(1);
  });
}
