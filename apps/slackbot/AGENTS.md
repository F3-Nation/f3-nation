# apps/slackbot

`apps/slackbot` is a Python app. Follow Python conventions: use `snake_case` for
modules, files, functions, and variables, and use pytest for tests. Name test
files `test_*.py` and test functions `test_*` so pytest discovers them. These
app-specific conventions take precedence over the repository's general
TypeScript/Vitest test filename guidance; do not rename Python tests to
`*.test.ts[x]`.

## Python conventions (all Python packages)

These also apply to `apps/analytics` and `packages/db-python`.

- Ruff owns lint and format. The root `pyproject.toml` holds the shared
  configuration, including the 120-column limit, which is real; each
  package's `pyproject.toml` extends it (`extend = "../../pyproject.toml"`)
  and adds only local overrides.
- Dependencies are managed with uv; a dependency, `requires-python` or
  version change in a `pyproject.toml` also changes `uv.lock`.
- A Python bump updates every pin together and never downgrades:
  `.python-version` (root and `apps/slackbot`), `requires-python` in every
  `pyproject.toml`, mypy `python_version`, the Dockerfile base images and
  `uv.lock`.
- In best-effort batches where items are independent (each recipient, org or
  region), catch, log and continue so one failure doesn't stop the batch.
  Inside one shared DB transaction, let errors propagate (or isolate each item
  with a savepoint); a caught DB error leaves the transaction aborted.
- Never log emails, names, phone numbers or credentials.
- Use `is not None` when `0` or `""` is a meaningful value.

## How Python is checked

Python checks participate in the same pnpm/Turborepo pipeline as JavaScript and
TypeScript. Searching only workflow files for `pytest` or `ruff` misses the
package scripts that Turbo executes:

- CI's shared [setup action](../../.github/actions/setup/action.yml) installs
  `uv`; its `pnpm install` runs the root `postinstall` script through
  [`postinstall-uv-sync.sh`](../../scripts/postinstall-uv-sync.sh). That runs
  `uv sync --all-packages`, provisioning the pinned Python interpreter and
  dependencies for the members in the root [Python workspace](../../pyproject.toml).
- Each Python member's `package.json` registers its checks as Turbo tasks.
  Route Python checks through [`python-task.sh`](../../scripts/python-task.sh)
  to preserve local skips, CI failures, and shared argument handling.
  Ruff handles `format` and `lint`, pytest handles `test`, and packages with a
  `typecheck` script run mypy. The root pnpm commands reach these scripts
  through [Turbo's task configuration](../../turbo.json).
- CI normally selects affected workspaces on pull requests, with
  full-workspace fallbacks. Python checks are not cached; they run whenever
  selected. See
  [CI scope and caching](../../docs/CI_PIPELINE.md).

From the repository root, inspect the task plan without executing the checks:

```bash
pnpm exec turbo run format lint test typecheck --dry=json
```

Use `pnpm exec turbo run <task> --dry=json` for one task. Inspect each entry's
`package` and `command` to see which Python checks it schedules; a dry run shows
planned commands, not proof that tests passed. Package scripts are the source of
truth for which checks a member provides.

The shared [`python-task.sh`](../../scripts/python-task.sh) wrapper prints
`Skipping <task> for <label>: uv is not installed` and exits successfully
locally when `uv` is absent. That message means the Python check did not run,
not that it passed. Contributors who do not touch Python may leave `uv`
uninstalled. When the wrapper executes with `CI` set to a nonempty value,
missing `uv` is an error instead of a skip.

Python contributors should install `uv` and run `pnpm python:install` from the
root. After installing `uv`, rerun the same command to execute the check.
For example, the normal checks for Slackbot are:

```bash
pnpm format --filter=f3-slackbot
pnpm lint --filter=f3-slackbot
pnpm test --filter=f3-slackbot
pnpm typecheck --filter=f3-slackbot
```

Use the target member's `package.json` name in these checks for other packages.
For fix commands, follow the [root command guidance](../../AGENTS.md#build-test-and-development-commands).
Installation instructions are in
[local development](../../docs/LOCAL_DEV_DOCKER.md#uv-python-package-manager-for-slackbot).

GitHub also runs CodeQL's `Analyze (python)` security analysis through **default
setup**, configured in repository settings rather than a checked-in workflow.
Look for the CodeQL run in Actions; maintainers can inspect its configuration
in the repository’s code scanning settings. Keep this description in
sync when changing that external configuration.

## Slack platform rules

The bot deploys independently of the TypeScript apps and calls the API over
HTTP.

- Treat a message `ts` as an opaque string; never round-trip it through
  `float`. The exception is `event_instances.preblast_ts` / `backblast_ts`,
  stored as `double precision`: format them back with six decimals
  (`f"{ts:.6f}"`) before passing them to Slack.
- Call `ack()` before opening a loading modal, and make no blocking HTTP calls
  before `views.open`: `trigger_id` expires in seconds.
- Read pickers by type, never `value`: `datepicker` → `selected_date`,
  `timepicker` → `selected_time`. Keep the three state parsers
  (`extract_state_values`, `sdk_orm.py`, `orm.py`) in sync.
- Respect Block Kit limits: 100 blocks per modal, 50 per message; section text
  3,000 characters; option labels and button text 75 (Slack accepts 150 for
  radio button and checkbox options, but only the `utilities/slack/orm.py`
  elements can send it: `slack_sdk`'s `Option` raises above 75); keep `text`
  fallback ≤ 4,000 (Slack's recommended cap; it truncates at 40,000). For posted
  messages, fall back to plain `text` on `invalid_blocks`,
  `msg_blocks_too_long` or `msg_too_long`.
- Never pass `None` to `set_initial_values` (omit the key), and deep-copy
  shared form or element instances before mutating them.
- Escape user- and org-supplied text before putting it in mrkdwn, so
  `<!channel>` and `<@U…>` are neutralized.
- Handle slash-command payloads (`body.user_id`) as well as interactive ones.

## Reliability and data

- Headless paths (cron, auto-preblast, `scripts/`) never call view-update
  helpers.
- Surface failed Slack or API writes to the user (ephemeral or error view);
  never log and then report success.
- Never hold a DB row lock across a Slack API call.
- API-client updates read prior state first and raise if it's missing or
  mismatched. Clear a field only through an explicit flag, never by omission.
- Re-validate the selected id at submit (exists, active, in this region);
  don't trust modal options built earlier.
- Update `slack_spaces.settings` with targeted writes, not a whole-blob
  read-modify-write.
- Post to the channel a region saved in its settings; use the default channel
  only when none is saved.
- Outside production, users the bot creates get the staging email sink
  address and no phone number. Don't email or announce on behalf of an
  existing user using data someone else typed.
- Shared constants live in `utilities/constants.py`. Register new interactions
  in `utilities/routing.py`; shared action ids go in
  `utilities/slack/actions.py`.
- Bug-fix tests drive the real handler with a raw `view.state.values` payload
  rather than patching the parser.

## Strava

The bot stores and refreshes a member's Strava connection through
`packages/api/src/router/strava.ts`, called from
`infrastructure/strava_credentials.py` with the bot's own key and no acting
user. The key needs `strava_credentials` on F3 Nation. The API holds
`STRAVA_CLIENT_SECRET`. The bot keeps `STRAVA_CLIENT_ID` for the authorize URL.
