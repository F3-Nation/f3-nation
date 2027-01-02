#!/usr/bin/env node
// Fails when a file breaks one of the AGENTS.md rules below, each checked from
// file paths and contents alone. Every rule here is also stated in the
// AGENTS.md file each message names: agents read that sentence before they
// write the code, and this check catches what gets past them, whichever
// assistant or person wrote it.
//
// Scans every file git tracks or would track (untracked but not ignored), so
// ignored checkouts such as `.claude/worktrees/` and local `.env` files are
// skipped. Run from the repo root, or pass a root directory as the first
// argument.

import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import process from "node:process";

const root = process.argv[2] ?? process.cwd();
const realRoot = realpathSync(root);

const files = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
)
  .split("\0")
  .filter(Boolean);

const cache = new Map();
function read(path) {
  if (!cache.has(path)) {
    let text = null;
    try {
      // A symlink, or a symlinked directory on the path, can lead to an ignored
      // file or outside the checkout, and some messages quote the line they
      // flag, so links are never followed. A link's target is still checked
      // under its own path when git lists it.
      const real = realpathSync(join(root, path));
      if (real === join(realRoot, path) && statSync(real).isFile()) {
        text = readFileSync(real, "utf8");
      }
    } catch (err) {
      // Deleted from the working tree but still in the index; any other
      // read error fails the run instead of skipping the file's rules.
      if (err.code !== "ENOENT") throw err;
    }
    cache.set(path, text);
  }
  return cache.get(path);
}

const require = createRequire(import.meta.url);

// JS/TS with each comment replaced by spaces, keeping line breaks. TypeScript's
// parser decides what is a comment, so a comment marker inside a string,
// template literal or regular expression hides nothing. Text inside string
// literals is still checked.
function stripJsComments(path, text) {
  if (!/\/[/*]/.test(text)) return text;
  const ts = require("typescript");
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  let out = "";
  const visit = (node) => {
    // JSDoc nodes repeat text that is also the next token's leading trivia. At
    // the end of a file, that token's only children are JSDoc nodes.
    const children = node.getChildren(source).filter((c) => !ts.isJSDoc(c));
    if (children.length > 0) {
      children.forEach(visit);
      return;
    }
    // Between a token's full start and its start is only space and comments.
    const start = node.getStart(source);
    out += text.slice(node.getFullStart(), start).replace(/[^\r\n]/g, " ");
    out += text.slice(start, node.getEnd());
  };
  visit(source);
  // Text the walk missed would go unchecked, so stop instead.
  if (out.length !== text.length) {
    throw new Error(`${path}: could not separate comments from code`);
  }
  return out;
}

const isJsPath = (path) => /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(path);

// SQL with each `--` and block comment replaced by spaces, keeping line breaks.
// Postgres block comments nest. Quoted text is copied as is, so a comment
// marker inside a string or quoted name doesn't start a comment. A
// dollar-quoted body is usually a function's SQL, so its comments are blanked
// too, but separately: one left open in the body ends with the body. String
// contents stay checked, because EXECUTE can run them.
function stripSqlComments(sql) {
  // A quote right after a lone `E` starts a string with backslash escapes; a
  // `$` inside a name doesn't start a dollar quote.
  const escapeString = /(?<![\w$])E'(?:[^'\\]|\\[^]|'')*'/iy;
  const dollarTag = /(?<![\w$])\$(?:[a-z_]\w*)?\$/iy;
  const matchAt = (pattern, index) => {
    pattern.lastIndex = index;
    return pattern.exec(sql)?.[0];
  };
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const start = i;
    const escaped = matchAt(escapeString, i);
    const tag = matchAt(dollarTag, i);
    const close = tag ? sql.indexOf(tag, i + tag.length) : -1;
    if (escaped) {
      i += escaped.length;
      out += escaped;
    } else if (close !== -1) {
      out += tag + stripSqlComments(sql.slice(i + tag.length, close)) + tag;
      i = close + tag.length;
    } else if (sql[i] === "'" || sql[i] === '"') {
      const end = sql.indexOf(sql[i], i + 1);
      i = end === -1 ? sql.length : end + 1;
      out += sql.slice(start, i);
    } else if (sql.startsWith("--", i)) {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end;
      out += " ".repeat(i - start);
    } else if (sql.startsWith("/*", i)) {
      let depth = 0;
      do {
        if (sql.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else if (sql.startsWith("*/", i)) {
          depth--;
          i += 2;
        } else {
          i++;
        }
      } while (depth > 0 && i < sql.length);
      out += sql.slice(start, i).replace(/[^\n]/g, " ");
    } else {
      out += sql[i++];
    }
  }
  return out;
}

// The file's text with comments blanked, so line numbers still match: every
// comment in SQL and JS/TS, comment-only `#` lines elsewhere.
function codeText(path) {
  const text = read(path);
  if (text === null) return null;
  if (path.endsWith(".sql")) return stripSqlComments(text);
  if (isJsPath(path)) return stripJsComments(path, text);
  return text.replace(/^[^\S\n]*#.*$/gm, "");
}

// Yields [lineNumber, line] for each line whose code matches `pattern`.
function* matchingLines(path, pattern) {
  const code = codeText(path);
  if (code === null) return;
  const lines = read(path).split("\n");
  for (const [i, line] of code.split("\n").entries()) {
    if (pattern.test(line)) yield [i + 1, lines[i].trim()];
  }
}

// Yields [lineNumber, line] for each match of `pattern` (which needs the `g`
// flag) in the file's code, so a match may span line breaks. The line is the
// one where the match starts.
function* matchingSpans(path, pattern) {
  const code = codeText(path);
  if (code === null) return;
  const lines = read(path).split("\n");
  for (const match of code.matchAll(pattern)) {
    const n = code.slice(0, match.index).split("\n").length;
    yield [n, lines[n - 1].trim()];
  }
}

const isShell = (f) => f.endsWith(".sh");
// This check's own test writes the hazards into its fixtures on purpose.
const isLocalDevScript = (f) =>
  f.startsWith("scripts/") &&
  isShell(f) &&
  !/cloud-run-env/.test(f) &&
  f !== "scripts/check-repo-rules.test.sh";
const isDockerfile = (f) => {
  const name = basename(f);
  return (
    name === "Dockerfile" ||
    name.startsWith("Dockerfile.") ||
    name.endsWith(".Dockerfile")
  );
};
const isSource = (f) =>
  /^(apps|packages)\/[^/]+\/src\//.test(f) && /\.(ts|tsx|js|jsx)$/.test(f);
const isTest = (f) => /(\.test\.|\.spec\.|__tests__\/|__mocks__\/)/.test(f);

const errors = [];
function fail(where, message, source) {
  errors.push(`${where}: ${message} (${source})`);
}

function checkGrep(filter, pattern, message, source) {
  const matches = pattern.global ? matchingSpans : matchingLines;
  for (const f of files.filter(filter)) {
    for (const [n, line] of matches(f, pattern)) {
      fail(`${f}:${n}`, `${message}: ${line}`, source);
    }
  }
}

// ── Repository layout ───────────────────────────────────────────────────────

for (const f of files) {
  const name = basename(f);
  if (name === "CLAUDE.md" || name === "CLAUDE.local.md") {
    fail(
      f,
      "a CLAUDE.md or CLAUDE.local.md makes Claude Code skip AGENTS.md; put the guidance in AGENTS.md",
      "AGENTS.md",
    );
  }
  if (/^\.env(\..+)?$/.test(name) && !name.endsWith(".example")) {
    fail(
      f,
      "never commit .env files; only .env.example templates",
      "AGENTS.md",
    );
  }
  if (/^apps\/[^/]+\/(src\/)?middleware\.(ts|js)$/.test(f)) {
    fail(
      f,
      "Next.js apps use proxy.ts, not middleware.ts",
      "apps/identity/AGENTS.md",
    );
  }
}

// ── Shell scripts ───────────────────────────────────────────────────────────

for (const f of files.filter(isShell)) {
  const text = read(f);
  if (text === null) continue;
  const first = text.split("\n", 1)[0];
  if (first !== "#!/usr/bin/env bash") {
    fail(
      f,
      `shell scripts start with #!/usr/bin/env bash, not ${first || "(none)"}`,
      "AGENTS.md",
    );
  }
}

checkGrep(
  isLocalDevScript,
  /declare -A|readlink -f|\bmapfile\b|\breadarray\b/,
  "local-dev scripts run on macOS bash 3.2",
  "AGENTS.md",
);
checkGrep(
  isLocalDevScript,
  // A mktemp template under /tmp is randomized, so it is not a fixed path;
  // any other /tmp path on the same line is still checked.
  {
    test: (line) =>
      /(^|[\s"'=(<>])\/tmp\//.test(
        line.replace(
          /\bmktemp((\s+-\S+)*)\s+["']?\/tmp\/[^\s;|&<>()"'`]*/g,
          "mktemp$1",
        ),
      ),
  },
  "use mktemp, never a fixed /tmp path",
  "AGENTS.md",
);
checkGrep(
  (f) => isLocalDevScript(f) && f !== "scripts/lib/local-ports.sh",
  /f3-postgres|:5433\b/,
  "derive container names and ports from scripts/lib/local-ports.sh",
  "AGENTS.md",
);

// ── Local services ──────────────────────────────────────────────────────────

// Only `- 127.0.0.1:<host>:<container>` items pass. Compose's other forms (a
// single port, a mapping with `target:`, an inline list) can publish on every
// interface, and accepting the safe ones would take a YAML parser.
for (const f of files) {
  if (!/^(docker-)?compose[^/]*\.ya?ml$/.test(basename(f))) continue;
  let portsIndent = -1;
  let itemIndent = -1;
  (read(f) ?? "").split(/\r?\n/).forEach((line, index) => {
    const content = line.trim();
    if (content === "" || content.startsWith("#")) return;
    const indent = line.length - line.trimStart().length;
    const flag = () =>
      fail(
        `${f}:${index + 1}`,
        `publish local ports as 127.0.0.1:<host port>:<container port>, not on every network interface: ${content}`,
        "AGENTS.md",
      );
    const key = /^ports:\s*(.*)$/.exec(content);
    if (key) {
      portsIndent = indent;
      itemIndent = -1;
      if (key[1] !== "" && !key[1].startsWith("#")) flag();
      return;
    }
    if (portsIndent === -1) return;
    const isItem = /^-(\s|$)/.test(content);
    if (indent < portsIndent || (indent === portsIndent && !isItem)) {
      portsIndent = -1;
      return;
    }
    if (itemIndent === -1) itemIndent = indent;
    if (isItem && indent === itemIndent) {
      if (!/^-\s+["']?127\.0\.0\.1:/.test(content)) flag();
    }
  });
}

// Each `next dev` or `next start` needs the flag itself: one passed to another
// command in the script does nothing. When the flag repeats, Next uses the last.
// Quoting or a comment from there on is refused, because this doesn't read shell
// syntax and could take text inside it for the command.
const commandsIn = (script) => script.split(/&&|\|\||[;|&\n]/);

function nextOnEveryInterface(script) {
  if (/\bnext\s+(?:dev|start)\b[^]*["'`\\#]/.test(script)) return true;
  return commandsIn(script).some((command) => {
    const next = /\bnext\s+(?:dev|start)\b(.*)$/.exec(command);
    if (!next) return false;
    const hosts = [...next[1].matchAll(/\s(?:-H|--hostname)(?:\s+|=)(\S+)/g)];
    return hosts.at(-1)?.[1] !== "127.0.0.1";
  });
}

// apps/api listens on every interface unless F3_API_HOST is set, which a
// deployment needs. The whole script must have this one form: plain settings, the
// host, then a single command that ends in the server's file. This doesn't read
// shell syntax, so anything else could hide a server with another address.
const API_ON_LOOPBACK =
  /^(?:[A-Za-z_]\w*=[\w.:/${}-]* +)*F3_API_HOST=127\.0\.0\.1 pnpm with-env tsx(?: [\w./=-]+)* src\/server\.ts$/;

for (const f of files.filter((f) => basename(f) === "package.json")) {
  const text = read(f);
  if (text === null) continue;
  const scripts = JSON.parse(text).scripts ?? {};
  if (
    f === "apps/api/package.json" &&
    !API_ON_LOOPBACK.test(scripts.dev ?? "")
  ) {
    fail(
      f,
      "scripts.dev must be one command, `F3_API_HOST=127.0.0.1 pnpm with-env tsx … src/server.ts` after any plain settings, so the API binds only to loopback",
      "AGENTS.md",
    );
  }
  for (const [name, script] of Object.entries(scripts)) {
    if (nextOnEveryInterface(script)) {
      fail(
        f,
        `scripts.${name} must run next with a plain -H 127.0.0.1 and no quotes or comment after it, or every device on the network could reach it`,
        "AGENTS.md",
      );
    }
  }
}

// ── Docker and runtime pins ─────────────────────────────────────────────────

const nvmrc = (read(".nvmrc") ?? "").trim();
const rootPackage = read("package.json");
if (!nvmrc || rootPackage === null) {
  console.error(
    "check-repo-rules: .nvmrc or package.json is missing or empty; run it from the repo root",
  );
  process.exit(2);
}

for (const f of files.filter(isDockerfile)) {
  const stages = new Set();
  for (const [n, line] of matchingLines(f, /^\s*FROM\s/i)) {
    const tokens = line.split(/\s+/).slice(1);
    if (tokens.some((t) => t.startsWith("--platform"))) {
      fail(
        `${f}:${n}`,
        "never pin --platform in FROM; pass it at build time",
        "AGENTS.md",
      );
    }
    const image = tokens.find((t) => !t.startsWith("--"));
    const as = tokens.findIndex((t) => t.toUpperCase() === "AS");
    // Looked up before this line's own stage name is added: in
    // `FROM postgres AS postgres` the image is not an earlier stage. Docker
    // ignores case in stage names.
    const isStage = image && stages.has(image.toLowerCase());
    if (as !== -1 && tokens[as + 1]) stages.add(tokens[as + 1].toLowerCase());
    if (!image || image === "scratch" || isStage) continue;
    if (!/:[^:@/]+@sha256:[0-9a-f]{64}$/.test(image)) {
      fail(
        `${f}:${n}`,
        `base images use name:version@sha256:<64 hex digits>, not ${image}`,
        "AGENTS.md",
      );
    }
    // The tag's version is everything before the variant (`-alpine`), so a
    // short tag like `node:24-alpine` is compared as `24`.
    const node = /^node(?::([^@]*))?(?:@|$)/.exec(image);
    const version = node ? (node[1] ?? "").split("-")[0] : null;
    if (node && version !== nvmrc) {
      fail(
        `${f}:${n}`,
        `node image tag ${version || "(none)"} differs from .nvmrc ${nvmrc}; a Node bump updates every pin together`,
        "AGENTS.md",
      );
    }
  }
  for (const [n] of matchingLines(f, /\$\{?BUILDPLATFORM\b/)) {
    fail(
      `${f}:${n}`,
      "don't cross-build with $BUILDPLATFORM: sharp's native binaries are platform-specific",
      "AGENTS.md",
    );
  }
}

const engine = JSON.parse(rootPackage).engines?.node ?? "";
if (engine.replace(/^[\^~>=]+/, "") !== nvmrc) {
  fail(
    "package.json",
    `engines.node ${engine} differs from .nvmrc ${nvmrc}; a Node bump updates every pin together`,
    "AGENTS.md",
  );
}

// ── Dependencies ────────────────────────────────────────────────────────────

for (const f of files.filter((f) => basename(f) === "package.json")) {
  const text = read(f);
  if (text === null) continue;
  const pkg = JSON.parse(text);
  for (const field of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
  ]) {
    for (const [name, range] of Object.entries(pkg[field] ?? {})) {
      if (!/^(catalog:|workspace:)/.test(range)) {
        fail(
          f,
          `${field}.${name} is "${range}"; versions live in the pnpm-workspace.yaml catalog (catalog: or workspace:*)`,
          "AGENTS.md",
        );
      }
    }
  }
}

// ── GitHub workflows ────────────────────────────────────────────────────────

checkGrep(
  (f) => /^\.github\/(workflows|actions)\//.test(f) && /\.ya?ml$/.test(f),
  /^\s*node-version:/,
  "drive Node from .nvmrc with node-version-file",
  ".github/AGENTS.md",
);

// ── Database migrations ─────────────────────────────────────────────────────

checkGrep(
  (f) => /^packages\/db\/drizzle\/[^/]+\.sql$/.test(f),
  /\bINDEX\s+CONCURRENTLY\b/gi,
  "migrations run in a transaction, so CREATE INDEX CONCURRENTLY fails",
  "packages/db/AGENTS.md",
);

// ── App and package source ──────────────────────────────────────────────────

// True when "use client" is among the string directives that open the file. It
// can follow another one, such as "use strict".
function isClientModule(path, text) {
  if (!text.includes("use client")) return false;
  const ts = require("typescript");
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement)) return false;
    if (!ts.isStringLiteral(statement.expression)) return false;
    if (statement.expression.text === "use client") return true;
  }
  return false;
}

for (const f of files.filter((f) => isSource(f) && !isTest(f))) {
  const text = read(f);
  if (text === null) continue;
  if (
    isClientModule(f, text) &&
    /from\s+["'](@acme\/logger|[^"']*\/lib\/logging)["']/.test(codeText(f))
  ) {
    fail(
      f,
      'never import @acme/logger (Node-only) into a "use client" module',
      "apps/AGENTS.md",
    );
  }
}

checkGrep(
  (f) => isSource(f),
  /from\s+["']lodash["']|require\(["']lodash["']\)/,
  "use per-function lodash imports (lodash/omit)",
  "apps/AGENTS.md",
);
checkGrep(
  (f) => /^apps\/[^/]+\/src\/.*\/(global-)?error\.tsx$/.test(f),
  /error\.message/,
  "error boundaries render digest, never error.message",
  "apps/AGENTS.md",
);
checkGrep(
  (f) => f.startsWith("apps/region-pages/src/") && !isTest(f),
  /dangerouslySetInnerHTML/,
  "never use dangerouslySetInnerHTML; render through useSanitizedHtml",
  "apps/region-pages/AGENTS.md",
);
checkGrep(
  (f) =>
    /^(apps\/identity|packages\/(auth|sso[^/]*))\/src\//.test(f) && !isTest(f),
  /Math\.random/,
  "never Math.random for codes or secrets; use crypto.randomInt",
  "apps/identity/AGENTS.md",
);
checkGrep(
  (f) => f.startsWith("packages/api/src/") && !isTest(f),
  /z\.coerce\.boolean\(/,
  'z.coerce.boolean() turns "false" into true; use queryBooleanSchema',
  "packages/api/AGENTS.md",
);

if (errors.length > 0) {
  console.error("check-repo-rules: these files break an AGENTS.md rule:");
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
