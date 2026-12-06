#!/usr/bin/env node
// Reports what your pr-review-inline and pr-local-test runs cost in tokens, read
// from the session transcripts Claude Code keeps on this machine. It prints
// numbers only (dates, skill, PR number, model, token counts), never any
// transcript text, and sends nothing anywhere: paste the table where it's wanted.
//
// Usage: node scripts/review-usage.mjs [--days N] [--dir PATH] [--json]
//   --days N    Look at sessions started in the last N days (default 30).
//   --dir PATH  Claude Code's config directory (default $CLAUDE_CONFIG_DIR,
//               else ~/.claude).
//   --json      Print the per-session rows as JSON instead of tables.
//
// Sessions run in other assistants aren't counted: only Claude Code transcripts
// are read.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// One number per run, in input-token equivalents: each kind of token weighted by
// its API price relative to plain input. Plan limits aren't published as a
// formula, so this is an approximation that ranks runs, not a bill.
export const WEIGHTS = {
  input: 1,
  cacheWrite: 1.25,
  cacheRead: 0.1,
  output: 5,
};

// A session that stopped this early never ran the skill's work.
const MIN_MAIN_CALLS = 4;

const SKILL = "(pr-review-inline[\\w-]*|pr-local-test)";
const COMMAND_RE = new RegExp(
  `<command-name>/?${SKILL}</command-name>(?:[\\s\\S]*?<command-args>([^<]*)</command-args>)?`,
);
const SKILL_NAME_RE = new RegExp(`^(?:.*:)?${SKILL}$`);

const emptyTally = () => ({
  calls: 0,
  input: 0,
  cacheWrite: 0,
  cacheRead: 0,
  output: 0,
  startContext: 0,
  maxContext: 0,
});

export function weighted(t) {
  return Math.round(
    t.input * WEIGHTS.input +
      t.cacheWrite * WEIGHTS.cacheWrite +
      t.cacheRead * WEIGHTS.cacheRead +
      t.output * WEIGHTS.output,
  );
}

function parseLines(text) {
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // A session still being written can end in a partial line.
    }
  }
  return out;
}

function userText(entry) {
  const content = entry.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text")
    .map((part) => part.text ?? "")
    .join(" ");
}

// The PR number and whether it was a dry run: all a row says about the request.
function target(args) {
  const text = String(args ?? "");
  const pr =
    text.match(/pull\/(\d+)/)?.[1] ?? text.match(/(?:^|\s)#?(\d+)\b/)?.[1];
  return { pr: pr ? Number(pr) : null, dryRun: /--dry-run\b/.test(text) };
}

// Reads one transcript. Sub-agent turns kept inside the main file are tallied
// apart from the session's own, so both layouts of transcript give the same split.
export function readTranscript(text) {
  const seen = new Map();
  const runs = [];
  const sideAgents = new Set();
  let first = null;
  for (const entry of parseLines(text)) {
    // The session started at its first event, which is the user's request.
    if (!entry.isSidechain) first ??= entry.timestamp ?? null;
    if (entry.type === "user" && !entry.isSidechain) {
      const match = userText(entry).match(COMMAND_RE);
      if (match) runs.push({ skill: match[1], ...target(match[2]) });
      continue;
    }
    if (entry.type !== "assistant") continue;
    const message = entry.message ?? {};
    if (!entry.isSidechain && Array.isArray(message.content)) {
      for (const part of message.content) {
        const name =
          part?.type === "tool_use" &&
          part.name === "Skill" &&
          part.input?.skill;
        const match = typeof name === "string" && name.match(SKILL_NAME_RE);
        if (match) runs.push({ skill: match[1], ...target(part.input.args) });
      }
    }
    if (!message.id || !message.usage) continue;
    // A response is written once per content block with the same usage; keep the last.
    seen.set(message.id, {
      usage: message.usage,
      side: Boolean(entry.isSidechain),
      model: message.model,
    });
    if (entry.isSidechain) sideAgents.add(entry.agentId ?? "");
  }
  const main = emptyTally();
  const side = emptyTally();
  const models = new Map();
  for (const { usage, side: isSide, model } of seen.values()) {
    const t = isSide ? side : main;
    if (!isSide && model && model !== "<synthetic>") {
      models.set(model, (models.get(model) ?? 0) + 1);
    }
    const input = usage.input_tokens ?? 0;
    const cacheWrite = usage.cache_creation_input_tokens ?? 0;
    const cacheRead = usage.cache_read_input_tokens ?? 0;
    const context = input + cacheWrite + cacheRead;
    if (t.calls === 0) t.startContext = context;
    t.calls += 1;
    t.input += input;
    t.cacheWrite += cacheWrite;
    t.cacheRead += cacheRead;
    t.output += usage.output_tokens ?? 0;
    t.maxContext = Math.max(t.maxContext, context);
  }
  const model =
    [...models.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { main, side, sideAgents: sideAgents.size, runs, model, first };
}

function add(a, b) {
  return {
    calls: a.calls + b.calls,
    input: a.input + b.input,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cacheRead: a.cacheRead + b.cacheRead,
    output: a.output + b.output,
    startContext: a.startContext || b.startContext,
    maxContext: Math.max(a.maxContext, b.maxContext),
  };
}

// The transcript's own strings reach the report only in these shapes, so nothing
// else written in a transcript can ride along into a pasted table.
const cleanDate = (value) =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)
    ? value.slice(0, 10)
    : null;
const cleanModel = (value) =>
  typeof value === "string" && /^[A-Za-z0-9._-]{1,60}$/.test(value)
    ? value.replace(/^claude-/, "")
    : null;

// One row per session that ran a review skill. `loadSubagents` returns the text of
// each sub-agent transcript stored beside the session; it is called only for a
// session that gets a row. `since` (ms) drops a session that started earlier.
export function sessionRow(text, loadSubagents = () => [], since = 0) {
  const session = readTranscript(text);
  if (session.runs.length === 0 || session.main.calls < MIN_MAIN_CALLS)
    return null;
  // An old session someone resumed carries its old reviews with it.
  const started = Date.parse(session.first ?? "");
  if (Number.isFinite(started) && started < since) return null;
  const subs = loadSubagents().map((sub) => {
    const read = readTranscript(sub);
    return add(read.main, read.side);
  });
  const reviewers = subs.reduce(add, session.side);
  // Sub-agents kept inside the main transcript count too; their turns aren't
  // split per agent, so they share one starting context.
  const starts = subs.map((s) => s.startContext);
  if (session.sideAgents > 0) starts.push(session.side.startContext);
  const [run] = session.runs;
  // A session that ran both skills belongs to neither one's median.
  const skills = [...new Set(session.runs.map((r) => r.skill))].sort();
  return {
    date: cleanDate(session.first),
    skill: skills.join(" + "),
    pr: run.pr,
    dryRun: run.dryRun,
    // More than one means the session ran several reviews; its cost covers them all.
    runs: session.runs.length,
    model: cleanModel(session.model),
    subAgents: subs.length + session.sideAgents,
    mainCalls: session.main.calls,
    startContext: session.main.startContext,
    subAgentStartContext: starts.length
      ? Math.round(starts.reduce((n, s) => n + s, 0) / starts.length)
      : 0,
    mainTokens: weighted(session.main),
    subAgentTokens: weighted(reviewers),
    totalTokens: weighted(session.main) + weighted(reviewers),
  };
}

export function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

// Medians per skill and model, since a different model changes the cost of the same run.
export function summarize(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.skill}\t${row.model ?? "unknown"}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, group]) => {
      const [skill, model] = key.split("\t");
      const of = (field) => median(group.map((row) => row[field]));
      return {
        skill,
        model,
        sessions: group.length,
        totalTokens: of("totalTokens"),
        mainTokens: of("mainTokens"),
        subAgentTokens: of("subAgentTokens"),
        subAgents: of("subAgents"),
        mainCalls: of("mainCalls"),
      };
    });
}

// Some read errors don't say which file they were for, so the path is added here.
function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    error.path ??= path;
    throw error;
  }
}

// `onUnreadable` is called with the path and error code of each file that couldn't be
// read, whether the session's transcript or one of its sub-agents'; that session is left out and
// the rest are still reported.
export function collect({
  dir,
  days,
  now = Date.now(),
  onUnreadable = () => {},
}) {
  const projects = join(dir, "projects");
  if (!existsSync(projects)) {
    throw new Error(`no Claude Code sessions found: ${projects} doesn't exist`);
  }
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  const rows = [];
  for (const project of readdirSync(projects, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const projectDir = join(projects, project.name);
    for (const name of readdirSync(projectDir)) {
      if (!name.endsWith(".jsonl")) continue;
      const file = join(projectDir, name);
      try {
        if (statSync(file).mtimeMs < cutoff) continue;
        const subDir = join(file.slice(0, -".jsonl".length), "subagents");
        const loadSubagents = () =>
          existsSync(subDir)
            ? readdirSync(subDir)
                .filter(
                  (sub) => sub.startsWith("agent-") && sub.endsWith(".jsonl"),
                )
                .map((sub) => readText(join(subDir, sub)))
            : [];
        const row = sessionRow(readText(file), loadSubagents, cutoff);
        if (row) rows.push(row);
      } catch (error) {
        onUnreadable(error?.path ?? file, error?.code ?? "unknown");
      }
    }
  }
  return rows.sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

const thousands = (n) => `${Math.round(n / 1000)}K`;

function table(header, lines) {
  return [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...lines.map((line) => `| ${line.join(" | ")} |`),
  ].join("\n");
}

export function render(rows, days) {
  if (rows.length === 0) {
    return `No pr-review-inline or pr-local-test sessions in the last ${days} days.`;
  }
  const summary = table(
    [
      "Skill",
      "Model",
      "Sessions",
      "Median total",
      "Main session",
      "Sub-agents",
      "Sub-agent count",
      "Main round trips",
    ],
    summarize(rows).map((s) => [
      s.skill,
      s.model,
      s.sessions,
      thousands(s.totalTokens),
      thousands(s.mainTokens),
      thousands(s.subAgentTokens),
      s.subAgents,
      s.mainCalls,
    ]),
  );
  const sessions = table(
    [
      "Date",
      "Skill",
      "PR",
      "Model",
      "Total",
      "Main session",
      "Sub-agents",
      "Sub-agent count",
      "Main round trips",
      "Sub-agent start",
    ],
    rows.map((r) => [
      r.date ?? "?",
      r.skill,
      `${r.pr ?? "?"}${r.dryRun ? " (dry run)" : ""}${r.runs > 1 ? ` (+${r.runs - 1} more)` : ""}`,
      r.model ?? "?",
      thousands(r.totalTokens),
      thousands(r.mainTokens),
      thousands(r.subAgentTokens),
      r.subAgents,
      r.mainCalls,
      thousands(r.subAgentStartContext),
    ]),
  );
  return [
    `Review skill token use, last ${days} days (${rows.length} sessions). Tokens are input-token equivalents: input ×${WEIGHTS.input}, cache write ×${WEIGHTS.cacheWrite}, cache read ×${WEIGHTS.cacheRead}, output ×${WEIGHTS.output}.`,
    "",
    "Medians per skill and model:",
    "",
    summary,
    "",
    "Each session:",
    "",
    sessions,
  ].join("\n");
}

export function parseArgs(argv, env = process.env) {
  const options = {
    days: 30,
    dir: env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--days" || arg === "--dir") {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      // pnpm runs the script from the repository root; a relative path is the caller's.
      if (arg === "--dir")
        options.dir = resolve(env.INIT_CWD || process.cwd(), value);
      else {
        options.days = Number(value);
        if (!Number.isFinite(options.days) || options.days <= 0) {
          throw new Error(`--days must be a positive number, got ${value}`);
        }
      }
    } else throw new Error(`unknown option: ${arg}`);
  }
  return options;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(
      `${error.message}\nUsage: node scripts/review-usage.mjs [--days N] [--dir PATH] [--json]`,
    );
    process.exit(2);
  }
  if (options.help) {
    console.log(
      "Usage: node scripts/review-usage.mjs [--days N] [--dir PATH] [--json]",
    );
    return;
  }
  let rows;
  const unreadable = [];
  try {
    rows = collect({
      ...options,
      onUnreadable: (file, code) => unreadable.push(`${file} (${code})`),
    });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  console.log(
    options.json ? JSON.stringify(rows, null, 2) : render(rows, options.days),
  );
  if (unreadable.length > 0) {
    console.error(
      `Couldn't read ${unreadable.length} transcript(s); the report leaves them out:\n${unreadable.join("\n")}`,
    );
    // Not process.exit: the report on stdout must finish writing first.
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
