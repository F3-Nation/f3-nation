// Tests for scripts/review-usage.mjs: which sessions count as a review run, how
// their tokens are tallied and weighted, and what the report prints.
// Run: node --test scripts/review-usage.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  collect,
  median,
  parseArgs,
  readTranscript,
  render,
  sessionRow,
  summarize,
  weighted,
} from "./review-usage.mjs";

const usage = (input, cacheWrite, cacheRead, output) => ({
  input_tokens: input,
  cache_creation_input_tokens: cacheWrite,
  cache_read_input_tokens: cacheRead,
  output_tokens: output,
});
const command = (skill, args) => ({
  type: "user",
  message: {
    content: `<command-name>/${skill}</command-name><command-args>${args}</command-args>`,
  },
});
const reply = (id, use, extra = {}) => ({
  type: "assistant",
  timestamp: "2026-03-04T10:00:00Z",
  message: { id, model: "claude-opus-5-5", usage: use, content: [] },
  ...extra,
});
const lines = (...entries) => entries.map((e) => JSON.stringify(e)).join("\n");
// Four replies, the fewest a session needs to count as a run.
const fourReplies = (extra = {}) =>
  [1, 2, 3, 4].map((n) => reply(`m${n}`, usage(100, 0, 1000, 10), extra));

test("weighted prices each kind of token against plain input", () => {
  assert.equal(
    weighted({ input: 100, cacheWrite: 100, cacheRead: 100, output: 100 }),
    100 + 125 + 10 + 500,
  );
});

test("a response written once per content block is counted once", () => {
  const read = readTranscript(
    lines(
      reply("a", usage(10, 0, 0, 1)),
      reply("a", usage(10, 0, 0, 7)),
      reply("b", usage(5, 0, 0, 2)),
    ),
  );
  assert.equal(read.main.calls, 2);
  assert.equal(read.main.input, 15);
  assert.equal(read.main.output, 9);
});

test("context sizes come from the first and the largest request", () => {
  const read = readTranscript(
    lines(reply("a", usage(10, 20, 30, 1)), reply("b", usage(10, 0, 400, 1))),
  );
  assert.equal(read.main.startContext, 60);
  assert.equal(read.main.maxContext, 410);
});

test("sub-agent turns inside the main transcript are tallied apart", () => {
  const read = readTranscript(
    lines(
      reply("a", usage(10, 0, 0, 1)),
      reply("s", usage(70, 0, 0, 3), { isSidechain: true }),
    ),
  );
  assert.equal(read.main.input, 10);
  assert.equal(read.side.input, 70);
});

test("a typed command and a Skill tool call both count as runs", () => {
  const read = readTranscript(
    lines(
      command("pr-review-inline", "https://github.com/o/r/pull/42 --dry-run"),
      {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              name: "Skill",
              input: { skill: "pr-local-test", args: "#7" },
            },
          ],
        },
      },
    ),
  );
  assert.deepEqual(read.runs, [
    { skill: "pr-review-inline", pr: 42, dryRun: true },
    { skill: "pr-local-test", pr: 7, dryRun: false },
  ]);
});

test("other skills and a partial last line are ignored", () => {
  const read = readTranscript(
    `${lines(command("release", "12"))}\n{"type":"assis`,
  );
  assert.deepEqual(read.runs, []);
});

test("a session row adds sub-agent transcripts to the reviewers' share", () => {
  const sub = lines(
    reply("s1", usage(60000, 0, 0, 100), { isSidechain: true }),
    reply("s2", usage(0, 0, 60000, 100), { isSidechain: true }),
  );
  const row = sessionRow(
    lines(command("pr-review-inline", "42"), ...fourReplies()),
    () => [sub, sub],
  );
  assert.equal(row.skill, "pr-review-inline");
  assert.equal(row.pr, 42);
  assert.equal(row.date, "2026-03-04");
  assert.equal(row.model, "opus-5-5");
  assert.equal(row.subAgents, 2);
  assert.equal(row.subAgentStartContext, 60000);
  assert.equal(row.mainTokens, 4 * (100 + 100 + 50));
  assert.equal(row.subAgentTokens, 2 * (60000 + 500 + 6000 + 500));
  assert.equal(row.totalTokens, row.mainTokens + row.subAgentTokens);
});

test("a session with no review skill, or one that stopped at once, gets no row", () => {
  assert.equal(
    sessionRow(lines(command("release", "1"), ...fourReplies())),
    null,
  );
  assert.equal(
    sessionRow(
      lines(command("pr-local-test", "1"), ...fourReplies().slice(0, 3)),
    ),
    null,
  );
});

test("median takes the middle value, or the mean of the middle two", () => {
  assert.equal(median([]), 0);
  assert.equal(median([9, 1, 5]), 5);
  assert.equal(median([1, 3, 10, 20]), 7);
});

test("summarize groups by skill and model", () => {
  const row = (skill, model, totalTokens) => ({
    skill,
    model,
    totalTokens,
    mainTokens: 1,
    subAgentTokens: 2,
    subAgents: 3,
    mainCalls: 4,
  });
  const summary = summarize([
    row("pr-review-inline", "opus-5-5", 100),
    row("pr-review-inline", "opus-5-5", 300),
    row("pr-review-inline", "sonnet-5-5", 50),
  ]);
  assert.deepEqual(
    summary.map((s) => [s.skill, s.model, s.sessions, s.totalTokens]),
    [
      ["pr-review-inline", "opus-5-5", 2, 200],
      ["pr-review-inline", "sonnet-5-5", 1, 50],
    ],
  );
});

test("collect reads recent sessions and their sub-agents from the config directory", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-usage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "projects", "some-project");
  mkdirSync(join(project, "recent", "subagents"), { recursive: true });
  const session = lines(command("pr-review-inline", "42"), ...fourReplies());
  writeFileSync(join(project, "recent.jsonl"), session);
  writeFileSync(
    join(project, "recent", "subagents", "agent-1.jsonl"),
    lines(reply("s1", usage(500, 0, 0, 0), { isSidechain: true })),
  );
  const earlier = lines(
    command("pr-review-inline", "41"),
    ...fourReplies({ timestamp: "2026-01-25T10:00:00Z" }),
  );
  writeFileSync(join(project, "old.jsonl"), earlier);
  // Started before the window and written to again inside it.
  writeFileSync(join(project, "resumed.jsonl"), earlier);
  // A session that ran no review skill: its sub-agent file must never be opened.
  mkdirSync(join(project, "other", "subagents"), { recursive: true });
  writeFileSync(join(project, "other.jsonl"), lines(...fourReplies()));
  mkdirSync(join(project, "other", "subagents", "agent-1.jsonl"));
  const now = Date.parse("2026-03-10T00:00:00Z");
  const day = 24 * 60 * 60 * 1000;
  for (const name of ["recent.jsonl", "resumed.jsonl", "other.jsonl"]) {
    utimesSync(join(project, name), new Date(now), new Date(now));
  }
  utimesSync(
    join(project, "old.jsonl"),
    new Date(now - 40 * day),
    new Date(now - 40 * day),
  );

  const unreadable = [];
  const onUnreadable = (file) => unreadable.push(file);
  const rows = collect({ dir, days: 30, now, onUnreadable });
  assert.deepEqual(
    rows.map((row) => row.pr),
    [42],
  );
  assert.equal(rows[0].subAgents, 1);
  assert.equal(rows[0].subAgentTokens, 500);
  assert.equal(collect({ dir, days: 60, now, onUnreadable }).length, 3);
  // Opening the other session's sub-agent file would have failed and been reported.
  assert.deepEqual(unreadable, []);
});

test("the session's model is the one most responses used, however many blocks each had", () => {
  const other = { message: { model: "claude-sonnet-5-5" } };
  const blocks = (id) =>
    [1, 2, 3, 4, 5].map(() => ({
      ...reply(id, usage(1, 0, 0, 1)),
      message: { ...reply(id, usage(1, 0, 0, 1)).message, ...other.message },
    }));
  const read = readTranscript(
    lines(
      ...blocks("x"),
      reply("a", usage(1, 0, 0, 1)),
      reply("b", usage(1, 0, 0, 1)),
    ),
  );
  assert.equal(read.model, "claude-opus-5-5");
});

test("sub-agents kept inside the main transcript are counted, with their starting context", () => {
  const side = (id, agentId, input) =>
    reply(id, usage(input, 0, 0, 0), { isSidechain: true, agentId });
  const row = sessionRow(
    lines(
      command("pr-review-inline", "42"),
      ...fourReplies(),
      side("s1", "one", 70000),
      side("s2", "two", 100),
      side("s3", "one", 100),
    ),
  );
  assert.equal(row.subAgents, 2);
  assert.equal(row.subAgentStartContext, 70000);
  assert.equal(row.subAgentTokens, 70200);
});

test("a session that ran both skills is reported apart from either one", () => {
  const row = sessionRow(
    lines(
      command("pr-review-inline", "42"),
      command("pr-local-test", "42"),
      ...fourReplies(),
    ),
  );
  assert.equal(row.skill, "pr-local-test + pr-review-inline");
  assert.equal(row.runs, 2);
});

test("a model or date that isn't shaped like one is left out of the row", () => {
  const odd = fourReplies({ timestamp: "| pasted | text |" }).map((entry) => ({
    ...entry,
    message: { ...entry.message, model: "[pasted link](target) | x" },
  }));
  const row = sessionRow(lines(command("pr-review-inline", "42"), ...odd));
  assert.equal(row.model, null);
  assert.equal(row.date, null);
  assert.ok(!render([row], 30).includes("pasted link"));
});

test("a relative --dir is the caller's, not the repository root's", () => {
  assert.equal(
    parseArgs(["--dir", "cfg"], { INIT_CWD: "/caller/sub" }).dir,
    "/caller/sub/cfg",
  );
});

test("collect says so when the directory holds no sessions", () => {
  assert.throws(
    () => collect({ dir: join(tmpdir(), "no-such-claude-dir"), days: 30 }),
    /no Claude Code sessions/,
  );
});

test("the report shows numbers and nothing from the transcript", () => {
  const secret = "the text of the review";
  const row = sessionRow(
    lines(
      command("pr-review-inline", `42 ${secret}`),
      { type: "user", message: { content: secret } },
      ...fourReplies(),
    ),
  );
  const report = render([row], 30);
  assert.match(
    report,
    /\| 2026-03-04 \| pr-review-inline \| 42 \| opus-5-5 \| 1K \|/,
  );
  assert.ok(!report.includes(secret));
  assert.ok(!JSON.stringify(row).includes(secret));
  assert.match(
    render([], 30),
    /^No pr-review-inline or pr-local-test sessions/,
  );
});

test("parseArgs reads its flags and rejects bad ones", () => {
  assert.deepEqual(parseArgs(["--days", "7", "--dir", "/x", "--json"], {}), {
    days: 7,
    dir: "/x",
    json: true,
    help: false,
  });
  assert.equal(parseArgs([], { CLAUDE_CONFIG_DIR: "/cfg" }).dir, "/cfg");
  assert.throws(() => parseArgs(["--days"], {}), /needs a value/);
  assert.throws(() => parseArgs(["--days", "soon"], {}), /positive number/);
  assert.throws(() => parseArgs(["--nope"], {}), /unknown option/);
});

test("the session starts at the user's request, not at the first response", () => {
  const session = lines(
    { ...command("pr-review-inline", "42"), timestamp: "2026-01-01T00:00:00Z" },
    ...fourReplies({ timestamp: "2026-03-04T10:00:00Z" }),
  );
  assert.equal(sessionRow(session).date, "2026-01-01");
  assert.equal(
    sessionRow(session, () => [], Date.parse("2026-02-01T00:00:00Z")),
    null,
  );
});

test("responses that name no model leave the row's model empty", () => {
  const unnamed = fourReplies().map((entry) => ({
    ...entry,
    message: { ...entry.message, model: undefined },
  }));
  assert.equal(
    sessionRow(lines(command("pr-review-inline", "42"), ...unnamed)).model,
    null,
  );
});

test("one unreadable transcript is reported and the rest are still read", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-usage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "projects", "some-project");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    join(project, "good.jsonl"),
    lines(command("pr-review-inline", "42"), ...fourReplies()),
  );
  // A directory with a transcript's name can't be read as a file.
  mkdirSync(join(project, "broken.jsonl"));
  const unreadable = [];
  const rows = collect({
    dir,
    days: 30,
    now: Date.parse("2026-03-10T00:00:00Z"),
    onUnreadable: (file, code) => unreadable.push([file, code]),
  });
  assert.deepEqual(
    rows.map((row) => row.pr),
    [42],
  );
  assert.deepEqual(unreadable, [[join(project, "broken.jsonl"), "EISDIR"]]);
});

test("an unreadable sub-agent transcript is the file reported", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-usage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "projects", "some-project");
  const broken = join(project, "run", "subagents", "agent-1.jsonl");
  mkdirSync(broken, { recursive: true });
  writeFileSync(
    join(project, "run.jsonl"),
    lines(command("pr-review-inline", "42"), ...fourReplies()),
  );
  const unreadable = [];
  const rows = collect({
    dir,
    days: 30,
    now: Date.parse("2026-03-10T00:00:00Z"),
    onUnreadable: (file, code) => unreadable.push([file, code]),
  });
  assert.deepEqual(rows, []);
  assert.deepEqual(unreadable, [[broken, "EISDIR"]]);
});

test("a pr-local-test cleanup is not a review run", () => {
  assert.equal(
    sessionRow(
      lines(command("pr-local-test", "cleanup all"), ...fourReplies()),
    ),
    null,
  );
  const skillCall = {
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          name: "Skill",
          input: { skill: "pr-local-test", args: "cleanup" },
        },
      ],
    },
  };
  const row = sessionRow(
    lines(command("pr-review-inline", "42"), skillCall, ...fourReplies()),
  );
  assert.equal(row.skill, "pr-review-inline");
  assert.equal(row.runs, 1);
  // With no argument the skill tests the current branch's PR.
  assert.equal(
    sessionRow(lines(command("pr-local-test", ""), ...fourReplies())).skill,
    "pr-local-test",
  );
});

test("messages Claude Code wrote itself aren't model calls", () => {
  const placeholder = (id) => ({
    ...reply(id, usage(0, 0, 0, 0)),
    message: {
      id,
      model: "<synthetic>",
      usage: usage(0, 0, 0, 0),
      content: [],
    },
  });
  const placeholders = ["p1", "p2", "p3"].map(placeholder);
  assert.equal(
    sessionRow(
      lines(
        command("pr-review-inline", "42"),
        reply("m1", usage(100, 0, 0, 10)),
        ...placeholders,
      ),
    ),
    null,
  );
  assert.equal(
    sessionRow(
      lines(
        command("pr-review-inline", "42"),
        ...fourReplies(),
        ...placeholders,
      ),
    ).mainCalls,
    4,
  );
});

test("only the review skills' exact names count, and only they are printed", () => {
  assert.equal(
    sessionRow(
      lines(command("pr-review-inline-pasted-text", "42"), ...fourReplies()),
    ),
    null,
  );
  for (const skill of ["pr-review-inline", "pr-review-inline-multi-agent"]) {
    assert.equal(
      sessionRow(lines(command(skill, "42"), ...fourReplies())).skill,
      skill,
    );
  }
});

test("a one-hour cache write is priced above a five-minute one", () => {
  const mixed = {
    ...usage(0, 200, 0, 0),
    cache_creation: {
      ephemeral_5m_input_tokens: 100,
      ephemeral_1h_input_tokens: 100,
    },
  };
  const read = readTranscript(lines(reply("a", mixed)));
  assert.equal(weighted(read.main), 325);
  assert.equal(read.main.startContext, 200);
  // Without the breakdown, every write is the five-minute kind.
  assert.equal(
    weighted(readTranscript(lines(reply("a", usage(0, 200, 0, 0)))).main),
    250,
  );
});

test("a token count that isn't a number stops the transcript, unquoted", () => {
  const secret = "pasted text";
  for (const bad of [
    usage(secret, 0, 0, 1),
    usage(1, 0, 0, "7"),
    usage(1, -5, 0, 1),
    {
      ...usage(1, 5, 0, 1),
      cache_creation: { ephemeral_1h_input_tokens: secret },
    },
  ]) {
    assert.throws(
      () =>
        readTranscript(lines(reply("a", usage(1, 0, 0, 1)), reply("b", bad))),
      (error) =>
        error.code === "malformed token count, line 2" &&
        !error.message.includes(secret),
    );
  }
  // A count left out is none at all.
  const read = readTranscript(lines(reply("a", { input_tokens: 3 })));
  assert.equal(read.main.input, 3);
  assert.equal(read.main.output, 0);
});

test("a malformed record is reported with its line, and the other sessions are still read", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-usage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "projects", "some-project");
  mkdirSync(project, { recursive: true });
  const session = lines(command("pr-review-inline", "42"), ...fourReplies());
  writeFileSync(join(project, "good.jsonl"), session);
  // Still being written: the last line stops partway.
  writeFileSync(
    join(project, "writing.jsonl"),
    `${lines(command("pr-review-inline", "43"), ...fourReplies())}\n{"type":"assis`,
  );
  writeFileSync(
    join(project, "damaged.jsonl"),
    `${lines(command("pr-review-inline", "44"))}\n{"type":"assis\n${lines(...fourReplies())}`,
  );
  writeFileSync(
    join(project, "counts.jsonl"),
    lines(
      command("pr-review-inline", "45"),
      ...fourReplies(),
      reply("bad", usage("many", 0, 0, 1)),
    ),
  );
  const unreadable = [];
  const rows = collect({
    dir,
    days: 30,
    now: Date.parse("2026-03-10T00:00:00Z"),
    onUnreadable: (file, code) => unreadable.push([file, code]),
  });
  assert.deepEqual(rows.map((row) => row.pr).sort(), [42, 43]);
  for (const row of rows) {
    for (const field of ["startContext", "mainTokens", "totalTokens"]) {
      assert.equal(typeof row[field], "number");
    }
  }
  assert.deepEqual(unreadable.sort(), [
    [join(project, "counts.jsonl"), "malformed token count, line 6"],
    [join(project, "damaged.jsonl"), "malformed record, line 2"],
  ]);
});

test("a project folder that can't be listed is reported and the rest are still read", (t) => {
  // Nothing is unreadable to root, so there is no failure to report.
  if (process.getuid?.() === 0) return t.skip("running as root");
  const dir = mkdtempSync(join(tmpdir(), "review-usage-"));
  const locked = join(dir, "projects", "locked-project");
  t.after(() => {
    chmodSync(locked, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });
  const project = join(dir, "projects", "some-project");
  mkdirSync(project, { recursive: true });
  mkdirSync(locked);
  writeFileSync(
    join(project, "good.jsonl"),
    lines(command("pr-review-inline", "42"), ...fourReplies()),
  );
  chmodSync(locked, 0o000);
  const unreadable = [];
  const rows = collect({
    dir,
    days: 30,
    now: Date.parse("2026-03-10T00:00:00Z"),
    onUnreadable: (file, code) => unreadable.push([file, code]),
  });
  assert.deepEqual(
    rows.map((row) => row.pr),
    [42],
  );
  assert.deepEqual(unreadable, [[locked, "EACCES"]]);
});

test("the command still prints its report, and fails, when a transcript can't be read", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-usage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "projects", "some-project");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    join(project, "good.jsonl"),
    lines(
      command("pr-review-inline", "42"),
      ...fourReplies({ timestamp: new Date().toISOString() }),
    ),
  );
  const broken = join(project, "broken.jsonl");
  mkdirSync(broken);
  const script = fileURLToPath(new URL("./review-usage.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [script, "--json", "--dir", dir], {
    encoding: "utf8",
  });
  assert.equal(run.status, 1);
  assert.deepEqual(
    JSON.parse(run.stdout).map((row) => row.pr),
    [42],
  );
  assert.ok(run.stderr.includes(`${broken} (EISDIR)`));
});

test("the command runs when its path goes through a symlink", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-usage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "projects", "some-project");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    join(project, "good.jsonl"),
    lines(
      command("pr-review-inline", "42"),
      ...fourReplies({ timestamp: new Date().toISOString() }),
    ),
  );
  const script = fileURLToPath(new URL("./review-usage.mjs", import.meta.url));
  const link = join(dir, "scripts-link");
  symlinkSync(dirname(script), link, "dir");
  const run = spawnSync(
    process.execPath,
    [join(link, "review-usage.mjs"), "--json", "--dir", dir],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0);
  assert.deepEqual(
    JSON.parse(run.stdout).map((row) => row.pr),
    [42],
  );
});
