// What a check script imports. The script registers checks; this file runs them in order and
// writes report.json, screenshots and page text to $RESULTS. How to write one: ../sandbox.md.
//
// It runs beside the pull request's code, which can change anything it writes. The reviewer's
// computer trusts none of it: sandbox-results.py decides what is let through.
import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const stateFile = fileURLToPath(new URL("../state.json", import.meta.url));
const state = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
// The run folder as prt.sh spells it, which is the only spelling it accepts.
const runDir = path.dirname(state().wt);
const results = process.env.RESULTS ?? path.join(runDir, "evidence");
const runner = process.env.PRT_RUNNER ?? "";

const CHECK_SECONDS = Number(process.env.SANDBOX_CHECK_SECONDS ?? 240);
const REQUEST_SECONDS = Number(process.env.SANDBOX_REQUEST_SECONDS ?? 90);
// Leaves time for both a graceful shutdown and a forced one.
const STOP_SECONDS = 30;
const MAX_SHOTS = 40;

export const SIZES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true },
  tablet: { viewport: { width: 768, height: 1024 }, hasTouch: true },
  desktop: { viewport: { width: 1440, height: 900 }, hasTouch: false },
};

const planned = [];
const report = [];
// What the check script asked the API outside its checks.
const setupRequests = [];
let setupOver = false;
const usage = { mapLoads: 0, searchSuggestions: 0, placeLookups: 0 };
const browsers = new Map();
let shots = 0;

// The check each helper was called from. JavaScript can't stop a check that ran out of time, so
// its helpers refuse it instead, and what it still reports stays with it and not the next check.
const callers = new AsyncLocalStorage();

function caller() {
  const own = callers.getStore();
  if (own?.over) throw new Error(`"${own.name}" has already ended`);
  // Nothing would wait for what it starts, so it could change what a check sees.
  assert(own || !setupOver, "once checks run, use helpers only inside a check");
  return own;
}

export function check(name, fn) {
  assert(!setupOver, "register every check before the first one runs");
  planned.push({ name, fn });
}

/** Registers `fn` once per size (and browser), with a fresh page each time. */
export function checkAtEachSize(name, options, fn) {
  const { sizes = Object.keys(SIZES), engines = ["chromium"] } = options;
  for (const engine of engines) {
    for (const size of sizes) {
      const label = typeof size === "string" ? size : `${size.width}px`;
      const suffix = engine === "chromium" ? label : `${label}, ${engine}`;
      check(`${name} (${suffix})`, async () => {
        const page = await openPage({ ...options, size, engine });
        await fn(page, size);
        await screenshot(page, `${name} ${suffix}`);
      });
    }
  }
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function note(text) {
  addNote(callers.getStore(), text);
}

function addNote(own, text) {
  own?.notes.push(String(text).slice(0, 500));
}

/** Playwright's own `expect`, whose locator assertions wait and retry. */
export const expect = (...args) => playwright().expect(...args);

function playwright() {
  return createRequire(path.join(state().wt, "apps/map/package.json"))(
    "@playwright/test",
  );
}

function run(args, input) {
  const own = caller();
  // No timer fires while a command runs, so it gets the time its check has left.
  return command(args, own && Math.max(1, own.deadline - Date.now()), input);
}

function command(args, timeout, input) {
  return execute("bash", [runner, ...args], args[0], { timeout, input });
}

function execute(program, args, name, options) {
  const done = spawnSync(program, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
    // It leads its own process group, so that whatever it started can be stopped with it.
    killSignal: "SIGKILL",
    detached: true,
  });
  // It ran out of time, printed more than maxBuffer or was killed.
  if (done.pid && (done.error || done.signal)) {
    try {
      process.kill(-done.pid, "SIGKILL");
    } catch {
      // Nothing it started is left.
    }
    const code = done.error?.code ?? done.signal;
    const why =
      code === "ETIMEDOUT" ? "didn't finish in time" : `was cut off (${code})`;
    throw Object.assign(new Error(`${name} ${why}`), { cutOff: true });
  }
  if (done.status !== 0) {
    const output = `${done.stdout}\n${done.stderr}`.trim().slice(-1500);
    throw new Error(`${name} failed: ${output}`);
  }
  return done.stdout.trim();
}

/**
 * Starts an app if it isn't up yet: map, api, admin, me, auth or homepage. An app that is up is
 * restarted only for a `mode` it isn't in. Every other app calls the API, so that starts first.
 */
export function serve(app, mode) {
  caller();
  assert(!stuck, stuck);
  // Without it, a page can still look loaded while its requests fail.
  if (app !== "api") serve("api");
  const running = state().servers.find((server) => server.app === app);
  if (running && (mode ?? running.mode) === running.mode) return;
  const args = ["serve", runDir, app, mode ?? "dev"];
  try {
    run(running ? [...args, "--restart"] : args);
  } catch (error) {
    forget(app, error.cutOff);
    throw error;
  }
}

/**
 * Runs `fn` with the pull request's changes to `paths` undone, then puts them back. Every app is
 * stopped both times, unless only Python files change, so `serve` what `fn` needs. The database and
 * installed packages stay as they are.
 */
export async function withoutChange(paths, fn) {
  const own = caller();
  assert(own, "use withoutChange only inside a check");
  assert(!own.putBack, "the changes are already undone");
  const { wt, merge_base: before, tested_sha: after } = state();
  const patch = path.join(runDir, "without-change.patch");
  const git = (...args) => {
    // A path such as app/[id]/page.tsx is a name here, not a pattern.
    const env = { ...process.env, GIT_LITERAL_PATHSPECS: "1" };
    const options = { cwd: wt, env, timeout: STOP_SECONDS * 1000 };
    return execute("git", args, `git ${args[0]}`, options);
  };
  const diff = (files, ...flags) =>
    git(
      "diff",
      "--binary",
      "--no-renames",
      ...flags,
      before,
      after,
      "--",
      ...files,
    );
  const files = [paths].flat();
  const changed = files.flatMap((file) => {
    const names = diff([file], "--name-only", "-z").split("\0").filter(Boolean);
    assert(names.length > 0, `the pull request doesn't change ${file}`);
    return names;
  });
  diff(files, `--output=${patch}`);
  const onlyPython = files.every((file) => file.endsWith(".py"));
  const apply = (...flags) => {
    try {
      for (const { app } of onlyPython ? [] : state().servers) {
        command(["stop", runDir, app], STOP_SECONDS * 1000);
      }
      git("apply", ...flags, patch);
      forgetCompiled(wt, changed);
    } catch (error) {
      stuck ??= `couldn't undo the changes or put them back: ${error.message}`;
      throw error;
    }
  };
  apply("--reverse");
  // The end of the check does this too, for one that ran out of time.
  own.putBack = () => {
    own.putBack = undefined;
    apply();
  };
  try {
    return await fn();
  } finally {
    own.putBack?.();
  }
}

// Python reuses what it compiled from a file while the file's size and its time, in whole seconds,
// stay the same. Both can when a change is undone and put back quickly.
function forgetCompiled(wt, files) {
  for (const file of files.filter((name) => name.endsWith(".py"))) {
    const folder = path.join(wt, path.dirname(file), "__pycache__");
    const compiled = `${path.basename(file, ".py")}.`;
    for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
      if (name.startsWith(compiled)) fs.rmSync(path.join(folder, name));
    }
  }
}

// Set when something an ended check left behind could still change the results of later ones.
let stuck;

// prt.sh lists an app before it answers, so one that never does would look started to the next check.
function forget(app, cutOff) {
  // For a moment after an app starts, it isn't listed yet and `stop` can't find it.
  const listed = state().servers.some((server) => server.app === app);
  if (cutOff && !listed) stuck ??= `${app} may still be running`;
  try {
    command(["stop", runDir, app], STOP_SECONDS * 1000);
  } catch (error) {
    stuck ??= `${app} didn't start and couldn't be stopped: ${error.message}`;
  }
}

export function url(app, pathname = "") {
  return `http://localhost:${state().ports[app]}${pathname}`;
}

/** Runs SQL. `vars` are psql variables: `:'name'` quotes one, so never build SQL from strings. */
export function sql(query, vars = {}) {
  const flags = Object.entries(vars).flatMap(([k, v]) => ["-v", `${k}=${v}`]);
  try {
    return run(["psql", runDir, "-qAt", ...flags], query);
  } catch (error) {
    // Only the client was stopped. The database can still be working on what it was sent.
    if (error.cutOff) stuck ??= "a query may still be running";
    throw error;
  }
}

/** The rows of one SELECT, as objects. */
export function rows(select, vars = {}) {
  const query = select.trim().replace(/;$/, "");
  return JSON.parse(
    sql(`select coalesce(json_agg(t), '[]') from (${query}) t;`, vars),
  );
}

const keys = new Map();

/** An API key holding `role` (editor or admin) on `org`. Org 1 is the Nation. */
export function apiKey(role, org = 1) {
  const id = `${role}:${org}`;
  if (!keys.has(id)) {
    const key = `f3_${randomBytes(24).toString("hex")}`;
    addUser("sandbox-keys@f3nation.test");
    const granted = sql(
      `insert into api_keys (key, name, owner_id)
         select :'key', :'name', id from users where email = 'sandbox-keys@f3nation.test';
       insert into roles_x_api_keys_x_org (api_key_id, role_id, org_id)
         select k.id, r.id, :'org'::int from api_keys k, roles r
         where k.key = :'key' and r.name::text = :'role' returning 1;`,
      { key, role, org, name: `sandbox ${id}` },
    );
    assert(granted === "1", `there is no '${role}' role to give a key`);
    keys.set(id, key);
  }
  return keys.get(id);
}

/** Calls apps/api. Returns { status, body }, with body parsed when it is JSON. */
export function api(pathname, options = {}) {
  const own = caller();
  const sent = request(pathname, options);
  (own?.requests ?? setupRequests).push(sent);
  // Node ends the whole run when a promise fails before anything waits for it. Whoever awaits this
  // one still gets the error.
  sent.catch(() => undefined);
  return sent;
}

async function request(pathname, options) {
  const { method = "GET", key, body, headers = {} } = options;
  serve("api");
  const target = url("api", pathname);
  const init = {
    method,
    headers: {
      client: "pr-local-test",
      ...(key && { authorization: `Bearer ${key}` }),
      ...(body !== undefined && { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_SECONDS * 1000),
  };
  let response;
  let text;
  try {
    response = await fetch(target, init);
    text = await response.text();
  } catch (error) {
    // Only a refused connection proves that nothing was sent. After any other failure, such as a
    // timeout or a dropped connection, the API may still be working on it.
    if (error?.cause?.code !== "ECONNREFUSED") {
      stuck ??= "a request to the API may still be running";
    }
    throw error;
  }
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    return { status: response.status, body: text };
  }
}

/** Waits for every request to end. Returns why each failed one did. */
async function failures(requests) {
  const ended = await Promise.allSettled(requests);
  return ended
    .filter(({ status }) => status === "rejected")
    .map(({ reason }) => reason?.cause?.code ?? reason?.message ?? reason);
}

/** Waits for what the check script asked for outside its checks, then allows no more of it. */
async function endSetup() {
  const failed = [];
  while (setupRequests.length > 0) {
    failed.push(...(await failures(setupRequests.splice(0))));
    // Lets the script act on those answers first, since it may send another request.
    await new Promise((resolve) => setImmediate(resolve));
  }
  setupOver = true;
  return failed;
}

/** Creates a user who has finished onboarding, with an optional role on an org. */
export function addUser(email, { role, org = 1 } = {}) {
  const granted = sql(
    `insert into users (email, f3_name, first_name, last_name, meta)
       values (:'email', 'Sandbox', 'Test', 'User', '{"onboarding_completed": "2026-01-01T00:00:00Z"}')
       on conflict (email) do nothing;
     insert into roles_x_users_x_org (role_id, user_id, org_id)
       select r.id, u.id, :'org'::int from roles r, users u
       where r.name::text = :'role' and u.email = :'email'
       on conflict do nothing;
     select count(*) from roles_x_users_x_org x
       join roles r on r.id = x.role_id join users u on u.id = x.user_id
       where r.name::text = :'role' and u.email = :'email' and x.org_id = :'org'::int;`,
    { email, role: role ?? "", org },
  );
  assert(!role || granted === "1", `${email} didn't get the '${role}' role`);
  return email;
}

/** Connects a Slack workspace to a region (an org id). Returns its team id for `slackbot`. */
export function slackWorkspace(region) {
  const team = `TSANDBOX${region}`;
  sql(
    `with space as (
       insert into slack_spaces (team_id, workspace_name, settings)
         values (:'team', 'Sandbox', jsonb_build_object('team_id', :'team', 'org_id', :'region'::int,
           'migration_date', '2020-01-01'))
         returning id)
     insert into orgs_x_slack_spaces (org_id, slack_space_id) select :'region'::int, id from space;`,
    { team, region },
  );
  return team;
}

/** Creates a member of a workspace, with an optional role on an org. Returns { slackId, userId }. */
export function slackUser(team, name, { role, org } = {}) {
  const slackId = `U${name.toUpperCase()}`;
  const email = addUser(`${name}@f3nation.test`.toLowerCase(), { role, org });
  const userId = sql(
    `insert into slack_users (slack_id, user_name, email, is_admin, is_owner, is_bot, user_id, slack_team_id)
       select :'slackId', :'name', email, false, false, false, id, :'team' from users where email = :'email'
       returning user_id;`,
    { slackId, name, email, team },
  );
  return { slackId, userId: Number(userId) };
}

// The button in `window` whose value or action id is `click`, as Slack sends it.
function clicked(window, click) {
  const buttons = window.blocks.flatMap((block) =>
    [...(block.elements ?? []), block.accessory]
      .filter((item) => item?.type === "button")
      .map((button) => ({ ...button, block_id: block.block_id ?? "sandbox" })),
  );
  const found = buttons.filter((button) =>
    [button.value, button.action_id].includes(String(click)),
  );
  assert(
    found.length === 1,
    `${found.length} buttons have the value or action id "${click}"`,
  );
  return { type: "block_actions", view: window, actions: found };
}

// The windows that were below each one the stand-in showed, by its id. Each request starts a new
// stand-in, and a bot that gets a pushed form can change the window below it.
const below = new Map();

/**
 * Sends the Slackbot one signed request from `user` (a Slack id) in `team`, and waits until it is
 * done. Send a slash command (`command`, `text`), a click on a button in a window an earlier call
 * returned (`window`, `click`), or any other `payload`. `answers` sets what Slack's methods answer.
 * Returns { window, windows, refused, errors, calls, status, answer }, with `window` the one on top
 * and `windows` all of them, that one last.
 */
export function slackbot(options) {
  const { team, user, command: name, text = "", window, click } = options;
  assert(
    name || options.payload || (window && click !== undefined),
    "slackbot needs a command, a click on a window, or a payload",
  );
  const sent = { api_app_id: "ASANDBOX", trigger_id: "1.1.sandbox" };
  const payload =
    options.payload ?? (name ? undefined : clicked(window, click));
  const fields = payload
    ? {
        payload: JSON.stringify({
          ...sent,
          team: { id: team, domain: "sandbox" },
          user: { id: user, team_id: team },
          ...payload,
        }),
      }
    : {
        ...sent,
        command: name,
        text,
        team_id: team,
        team_domain: "sandbox",
        user_id: user,
        channel_id: "CSANDBOX",
      };
  serve("api");
  const top = payload?.view ?? window;
  const request = {
    team,
    fields,
    windows: top ? [...(below.get(top.id) ?? []), top] : [],
    answers: options.answers,
  };
  const running = "a request from the bot may still be running";
  let seen;
  try {
    seen = JSON.parse(run(["slackbot", runDir], JSON.stringify(request)));
  } catch (error) {
    // Only the bot was stopped. The API can still be working on what it was sent.
    if (error.cutOff) stuck ??= running;
    throw error;
  }
  const { finished, unanswered, ...shown } = seen;
  if (unanswered.length > 0) stuck ??= `${running}: ${unanswered.join(", ")}`;
  if (!finished) stuck ??= running;
  assert(finished, "the bot was still working when its time was up");
  for (const [index, { id }] of shown.windows.entries()) {
    below.set(id, shown.windows.slice(0, index));
  }
  return shown;
}

/** A browser page of its own. `size` is a name from SIZES or { width, height, touch }. */
export async function openPage(options = {}) {
  const { size = "desktop", engine = "chromium", context: extra } = options;
  const own = caller();
  if (!browsers.has(engine)) {
    browsers.set(engine, await playwright()[engine].launch());
  }
  const shape = SIZES[size] ?? {
    viewport: { width: size.width, height: size.height },
    hasTouch: size.touch ?? size.width < 1024,
  };
  const context = await browsers.get(engine).newContext({ ...shape, ...extra });
  context.on("request", (request) => countGoogleUse(request.url()));
  const page = await context.newPage();
  page.on("pageerror", (error) => addNote(own, `page error: ${error.message}`));
  own?.pages.push(page);
  if (own?.over) await context.close();
  return page;
}

// The Maps test key's daily caps are shared by every run, so each run reports what it used.
function countGoogleUse(target) {
  const { hostname, pathname } = new URL(target);
  if (hostname === "maps.googleapis.com" && pathname === "/maps/api/js") {
    usage.mapLoads += 1;
  } else if (hostname === "places.googleapis.com") {
    const field = pathname.endsWith(":autocomplete")
      ? "searchSuggestions"
      : "placeLookups";
    usage[field] += 1;
  }
}

async function mailedCode(email, pattern) {
  const inbox = url("mailpit", "/api/v1");
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const query = encodeURIComponent(`to:"${email}"`);
    const found = await (await fetch(`${inbox}/search?query=${query}`)).json();
    if (found.messages?.length) {
      const id = found.messages[0].ID;
      const mail = await (await fetch(`${inbox}/message/${id}`)).json();
      const code = pattern.exec(`${mail.Subject}\n${mail.HTML}`)?.[1];
      if (code) return code;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`no sign-in code arrived for ${email}`);
}

let signIns = 0;

/** Signs `page` in to map, admin or me as a new user. Returns the user's email. */
export async function signIn(page, app, { role, org } = {}) {
  // Each address gets one code at a time and few an hour, so every sign-in uses a new one.
  signIns += 1;
  const email = addUser(`sandbox-${signIns}@f3nation.test`, { role, org });
  const http = page.context().request;
  serve(app);
  if (app !== "map") serve("auth");
  const issuer = url(app === "map" ? "map" : "auth");
  const { csrfToken } = await (
    await http.get(`${issuer}/api/auth/csrf`)
  ).json();

  if (app === "map") {
    const sent = await http.post(`${issuer}/api/auth/signin/otp`, {
      form: { csrfToken, email, callbackUrl: issuer, json: "true" },
    });
    assert(sent.ok(), `the Map didn't send a code (${sent.status()})`);
    const token = await mailedCode(email, /code: ([0-9A-Z]{6})\b/);
    const query = new URLSearchParams({ email, token, callbackUrl: issuer });
    await http.get(`${issuer}/api/auth/callback/otp?${query}`);
    const session = await (await http.get(`${issuer}/api/auth/session`)).json();
    assert(session?.user?.email === email, "the Map sign-in didn't take");
    return email;
  }

  const sent = await http.post(`${issuer}/api/verify-email?action=send`, {
    data: { email },
  });
  assert(sent.ok(), `auth didn't send a code (${sent.status()})`);
  const code = await mailedCode(email, /code=([0-9]{6})/);
  await http.post(`${issuer}/api/auth/callback/email-mfa`, {
    form: { csrfToken, email, code, callbackUrl: `${issuer}/`, json: "true" },
  });
  await http.get(url(app, "/api/auth/login?returnTo=/"));
  const me = await (await http.get(url(app, "/api/auth/me"))).json();
  assert(me?.user?.email === email, `the ${app} sign-in didn't take`);
  return email;
}

const fileName = (label) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);

export async function screenshot(page, label) {
  await saveScreenshot(caller(), page, label);
}

async function saveScreenshot(own, page, label) {
  if (shots >= MAX_SHOTS) {
    addNote(own, `no screenshot: over ${MAX_SHOTS}`);
    return;
  }
  shots += 1;
  const name = `shot-${String(shots).padStart(2, "0")}-${fileName(label)}.png`;
  await page.screenshot({
    path: path.join(results, name),
    animations: "disabled",
    timeout: 30_000,
  });
  own?.files.push(name);
}

// What the agent needs to fix a wrong script without spending another run on a look around.
async function saveFailure(own, index) {
  for (const page of own.pages.filter((open) => !open.isClosed())) {
    try {
      await saveScreenshot(own, page, `failed ${own.name}`);
      const text = await page.locator("body").innerText({ timeout: 10_000 });
      const name = `page-${index}-${own.pages.indexOf(page)}.txt`;
      fs.writeFileSync(
        path.join(results, name),
        `${page.url()}\n\n${text}`.slice(0, 50_000),
      );
      own.files.push(name);
    } catch (error) {
      addNote(own, `couldn't save the page: ${error.message}`);
    }
  }
}

function writeReport(started, complete, error) {
  const { pr, tested_sha: sha } = state();
  const disk = fs.statfsSync(runDir);
  const body = {
    version: 1,
    pr,
    sha,
    complete,
    error,
    checks: report,
    usage: {
      ...usage,
      checkSeconds: Math.round((Date.now() - started) / 1000),
      diskFreeGb: Math.round((disk.bavail * disk.bsize) / 1e8) / 10,
    },
  };
  const file = path.join(results, "report.json");
  fs.writeFileSync(file, JSON.stringify(body, null, 2));
}

async function runCheck({ name, fn }, index) {
  const started = Date.now();
  const deadline = started + CHECK_SECONDS * 1000;
  const own = {
    name,
    notes: [],
    files: [],
    pages: [],
    requests: [],
    deadline,
    over: false,
  };
  let status = "pass";
  let error;
  let timer;
  try {
    const late = new Error(`not finished after ${CHECK_SECONDS} seconds`);
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(late), CHECK_SECONDS * 1000);
    });
    await Promise.race([callers.run(own, fn), limit]);
    // Code that never waits also keeps the timer from firing.
    if (Date.now() >= deadline) throw late;
  } catch (thrown) {
    status = "fail";
    own.over = true;
    const message = String(thrown?.message ?? thrown).slice(0, 3000);
    error = message || "it failed without a message";
    await saveFailure(own, index);
  }
  own.over = true;
  clearTimeout(timer);
  // A request outlives a check that ran out of time, and could change data during the next one.
  const failed = await failures(own.requests);
  // A check that didn't wait for its request passes without knowing that it failed.
  if (status === "pass") {
    for (const why of failed)
      addNote(own, `a request to the API failed: ${why}`);
  }
  for (const page of own.pages) {
    await page
      .context()
      .close()
      .catch(() => undefined);
  }
  try {
    own.putBack?.();
  } catch (thrown) {
    addNote(own, thrown.message);
  }
  const { notes, files } = own;
  report.push({ name, status, ms: Date.now() - started, error, notes, files });
  console.log(`${status.toUpperCase()} ${name}${error ? `: ${error}` : ""}`);
}

async function runPlan() {
  const started = Date.now();
  const stopped = "the run stopped before every check ran";
  // Kept only if the script ends the whole process, as an error that nothing catches does.
  writeReport(started, false, stopped);
  try {
    await import("./plan.mjs");
    const [why] = await endSetup();
    assert(!stuck, stuck);
    assert(!why, `a request sent outside a check failed: ${why}`);
    assert(planned.length > 0, "the check script registered no checks");
    for (const [index, item] of planned.entries()) {
      await runCheck(item, index + 1);
      // After each one, so a run that is cut short still reports what it finished.
      writeReport(started, false, stopped);
      assert(!stuck, stuck);
    }
    writeReport(started, true);
    // What the script left running can still fail before the process ends.
    process.once("exit", (code) => {
      if (code !== 0)
        writeReport(started, false, "the script failed after its last check");
    });
  } catch (error) {
    writeReport(started, false, String(error?.stack ?? error).slice(0, 3000));
    process.exitCode = 1;
  }
  for (const browser of browsers.values()) await browser.close();
}

// Node resolves links in import.meta.url but not in argv. runPlan isn't awaited because the check
// script imports this module, which has to finish loading first.
const started = process.argv[1] && fs.realpathSync(process.argv[1]);
if (started === fileURLToPath(import.meta.url)) void runPlan();
