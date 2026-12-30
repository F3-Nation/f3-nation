# Accepted errors

Some errors in PostHog error tracking are noise we have looked at and decided
to live with: scripts we don't own, browser quirks, failures we can't see
into. Left alone, they sit in the active issue list next to real bugs, the
list never gets to zero, and a genuinely new error is easy to miss.

This file is the **register** of those decisions. An error is accepted only
when it has an entry here, approved by a named reviewer in a PR. Hiding an
issue in the PostHog UI without an entry leaves no record of who decided or
why, so don't.

Related: [`OBSERVABILITY_PLAN.md`](OBSERVABILITY_PLAN.md) (how errors reach
PostHog) and [`LOGGING.md`](LOGGING.md#errors-and-posthog) (server-side
reporting).

## Contents

- [Fix it first if you can](#fix-it-first-if-you-can)
- [How to accept an error](#how-to-accept-an-error)
- [Register](#register)
- [Entries](#entries)

## Fix it first if you can

Accepting is the last resort. If our own code can tell the noise from a real
failure, stop reporting the noise there instead. For example, a request the
browser cancelled because the person left the page is not an API outage, so
the fix is in the map's API client, not here.

Accept an error only when:

- it comes from code we don't own or can't see into (a third-party or
  browser-injected script, a cross-origin `Script error.`), **or**
- what's left after a fix in our code is expected and harmless.

## How to accept an error

1. **Write the evidence into the entry** (what the events look like, which
   apps, whether a stack exists). The reason for accepting it lives in the
   entry.
2. **Add an entry** to the [register](#register) and the [entries](#entries)
   below in a PR. It starts as **Waiting on fix** when a change in our code
   must ship before the remaining events are noise, and as **Proposed**
   otherwise. Every entry records:
   - the PostHog issue link;
   - the match pattern: exception type **and** message;
   - why it's accepted;
   - how our code handles it (say which boundary or client catches it, or
     that `posthog-js` autocaptures it and nothing in our code does);
   - who decided (a named person, not an agent);
   - the mechanism (below);
   - the date it was accepted;
   - what to re-check, and when.
3. **A named reviewer approves it.** They fill in **Decided by** and
   **Accepted** (the date), and the status moves from **Proposed** to
   **Accepted**. Until then nothing is applied in PostHog. An entry that
   started as **Waiting on fix** moves to **Proposed** once that code change
   is on main, and only then can a reviewer accept it.
4. **Someone with PostHog access applies the mechanism**, then the status
   moves to **Applied** in a follow-up PR that records the entry's **Applied**
   line (date, by whom). Approval alone does not apply it.

### Mechanisms

PostHog has two tools for this, and they don't combine well. Pick one per
error by volume.

| Mechanism                                         | What it does                                                                                                                                                                                                 | When               | Undo                                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ | -------------------------------------------------------------------------------------- |
| **Sampled suppression rule** (issue stays active) | A project-wide rule that drops a share of matching exceptions before they're stored, so a small share still arrives as a sentinel and the error's volume and shape stay visible. The issue stays **active**. | High-volume noise. | Delete the rule. Exceptions it dropped are gone; the rule doesn't apply retroactively. |
| **Issue status `suppressed`**                     | PostHog drops **every** new exception for that issue. Nothing about it is recorded while suppressed, so volume and shape can't be watched; re-checks rely on the entry's **Re-check by** date.               | Low-volume noise.  | Set the status back to `active`. Exceptions dropped while it was suppressed are gone.  |

What PostHog's docs say, and what they don't:

- Suppressed status: "suppressing an issue will drop any associated
  exceptions"
  ([Managing issues](https://posthog.com/docs/error-tracking/managing-issues)).
  So **never combine a sampling rule with `suppressed` status**: the status
  drops the sentinel too.
- Suppression rules "drop matching future exceptions before they are ingested
  as `$exception` events", "only filter based on the exception type and
  message attributes", and "do not apply retroactively"
  ([Capture exceptions](https://posthog.com/docs/error-tracking/capture)).
  So a rule **can't be scoped to one app**: it applies to every app in the
  shared project.
- Not documented, so **confirm in the PostHog UI before applying** and write
  what you found in the PR:
  - which way the sampling rate counts (whether `0.95` means 95% dropped or
    95% kept);
  - which match operators a rule offers (exact, contains);
  - whether rules can be tested. PostHog's documented **Test** button belongs
    to assignment rules
    ([Assign issues](https://posthog.com/docs/error-tracking/assigning-issues)),
    not suppression rules. If there's no test, check the pattern by hand:
    filter the issue list on the same type and message over the last 30 days
    and confirm only the accepted issue matches.

Why the issue stays **active** under a rule, not resolved: a resolved issue
reopens on its next exception, so every sentinel would reopen it and fire the
"issue reopened" alert.

Rules for a suppression rule:

- **Match type and message**, both exact where the UI allows, so it can't
  swallow a real bug that shares one of them.
- **Check it matches nothing else**, in every app, before saving (see
  [Mechanisms](#mechanisms)).
- **Never drop everything.** Dropping 100% removes the sentinel, and then
  nothing tells us the error changed.

### Revisiting

Each entry says what to re-check.

- **Under a sampling rule**, watch the sentinel. Look again when its volume
  changes a lot (roughly 3× up or down over a week), its shape changes (a new
  message, a stack that now points into our code, a new browser or platform),
  or it starts arriving from server code (`posthog-node`), which is always
  ours.
- **Under `suppressed` status** none of that is visible. On the entry's
  **Re-check by** date (no more than 6 months out), set the issue back to
  `active` for a week, look at what arrives, then suppress it again or retire
  the entry. Put the next date on the entry.
- **Either way**, look again when the third-party code it comes from changes
  (a new Google Maps version, a `posthog-js` upgrade).

If the reason no longer holds, set the issue back to `active`, delete any
rule, and mark the entry **Retired** with the date and why. Keep retired
entries; they are the record.

## Register

Status values:

- **Waiting on fix:** the entry starts here when a change in our code must
  ship before the remaining events are noise. Don't apply it: the error is
  still actionable. Once that change is on main, move the entry to
  **Proposed**.
- **Proposed:** written up, waiting for a named reviewer. Don't apply it.
- **Accepted:** a named reviewer approved it, but it isn't applied in PostHog
  yet.
- **Applied:** the mechanism is live in PostHog. Move here only in the
  follow-up that records the Applied line (date and who). Approval alone
  does not apply it.
- **Retired:** no longer accepted. Set the issue back to active, delete any
  rule, and record why. Keep the entry.

| Error                                                                                | Status         | Mechanism                  | Decided by | Accepted |
| ------------------------------------------------------------------------------------ | -------------- | -------------------------- | ---------- | -------- |
| [`Script error.`](#script-error)                                                     | Proposed       | Sampled rule, issue active | —          | —        |
| [Google Maps `Could not load "…"`](#google-maps-module-load-failures-could-not-load) | Waiting on fix | Chosen after the retry     | —          | —        |
| [`ChunkLoadError` after a deploy](#chunkloaderror-after-a-deploy)                    | Waiting on fix | Status `suppressed`        | —          | —        |

## Entries

### `Script error.`

- **PostHog issue:** [01a0d998-030c-78c3-99dd-3fdf4cc5b1d0](https://us.posthog.com/project/499486/error-tracking/01a0d998-030c-78c3-99dd-3fdf4cc5b1d0)
- **Pattern:** exception type exact `Error` **and** message exact
  `Script error.`. The events have no stack and `synthetic: true`. The rule
  can't filter on `app`, so it also matches `Script error.` events from every
  other app in the shared project. Review the matching events in every app
  before applying it.
- **Why it's proposed:** browsers report `Script error.`, with no message or
  stack, when a script from another origin throws and was loaded without
  CORS. On the map these come from scripts we don't own: many are Firefox for
  iOS, which injects its own scripts; others line up with injected
  crypto-wallet scripts (`window.ethereum.selectedAddress`) and a few with
  Google Maps. There is nothing in them we can act on. They have been steady
  for as long as the issue has been open.
- **How our code handles it:** it doesn't. `posthog-js` autocaptures it
  (`capture_exceptions: true` in `apps/map/src/instrumentation-client.ts`).
- **Decided by:** not yet (needs a named reviewer).
- **Mechanism:** a suppression rule on the pattern above that keeps about 5%
  as a sentinel (`sampling_rate: 0.95` if that means 95% dropped; **confirm
  in the PostHog UI before applying**, along with the match operators and
  that the pattern matches no other issue). The issue stays **active**; don't
  set it to `suppressed`, which would drop the sentinel too.
- **Accepted:** not yet.
- **Applied:** not yet.
- **Re-check when:** the sentinel's volume rises above about 3× its first
  week, or events show a message or stack. If loading the Maps script with
  `crossorigin` starts giving real messages for Google's share, those become
  ordinary issues and are not covered here.

### Google Maps module load failures (`Could not load`)

- **PostHog issue:** [01a0d9c3-ddbe-7c62-ad85-a7ecb0dc86c9](https://us.posthog.com/project/499486/error-tracking/01a0d9c3-ddbe-7c62-ad85-a7ecb0dc86c9)
- **Pattern:** message `Could not load "<module>".`, thrown by Google's
  loader (`maps.googleapis.com/maps-api-v3/api/js/…/main.js`), only seen on
  the map. PostHog groups every module (`onion`, `poly`, `marker`, `util`,
  `map`, …) into this one issue, so the message varies by module. **Confirm
  in the PostHog UI before applying:** the exact exception type, and, for a
  rule, whether a message match other than exact is available.
- **Why it will be proposed:** Google's loader fails to download one of its
  own modules, usually on a flaky mobile connection or when the page is
  backgrounded mid-load, mostly on iOS. The failure is Google's. What we own
  is what the person sees: detect the failure and offer a retry before
  accepting what's left.
- **How our code handles it:** today, it doesn't. `posthog-js` autocaptures
  it. Once the map detects the failure and shows a retry, the remaining
  events are the noise to accept here.
- **Decided by:** not yet.
- **Mechanism:** chosen when it's proposed, from the volume left after the
  retry: a sampled rule (issue active) if it's still high, otherwise status
  `suppressed` with a re-check date. `suppressed` drops every exception in
  the issue, and PostHog may group a failed retry into the same issue, so
  choose `suppressed` only after confirming in PostHog that a failed retry
  appears in a different, active issue: a map that stays broken after the
  retry must still be seen.
- **Accepted:** not yet. **Waiting on** the retry. Don't hide it before that
  ships: until then each event is a person looking at a half-rendered map.
- **Applied:** not yet.
- **Re-check when:** under a rule, one person produces many events (it may
  repeat on every pan or zoom), or the share from iOS drops sharply (it may
  no longer be a connection problem). Under `suppressed`, on its re-check
  date.

### `ChunkLoadError` after a deploy

- **PostHog issue:** [01a14268-5df5-7941-b31d-761f69a565a0](https://us.posthog.com/project/499486/error-tracking/01a14268-5df5-7941-b31d-761f69a565a0)
- **Pattern:** type `ChunkLoadError`, message
  `Failed to load chunk /_next/static/chunks/….js`, only seen on the map.
- **Why it will be proposed:** a tab left open across a deploy can ask for a
  code chunk from the previous build, which no longer exists. The same error
  appears when the connection drops while a chunk is loading. The error
  boundaries reload the page on their own and don't report a chunk error that
  leads to a reload. A `ChunkLoadError` that still arrives was caught while
  the server didn't answer successfully or `sessionStorage` was blocked, or
  was thrown outside render.
- **How our code handles it:** the map's route error boundary
  (`apps/map/src/app/error.tsx`) and root error boundary
  (`apps/map/src/app/global-error.tsx`) pass it to `handleBoundaryError`
  (`apps/map/src/lib/handle-boundary-error.ts`). It asks the server for the
  current page and reloads if that succeeds. Otherwise, or when
  `sessionStorage` is blocked and nothing could stop a reload loop, it
  reports the original error, with the reason in its `reload_skipped`
  property, and the error screen stays up. If a chunk fails within
  `RELOAD_WINDOW_MS` of such a reload, it reports a `ChunkReloadError` ("A
  code chunk failed to load again after reloading the page") instead of
  reloading. After that window the tab may reload again, so a chunk that
  keeps failing further apart than that isn't reported. The route boundary
  skips an error that already carries a digest. A chunk that fails to load
  outside render is autocaptured by `posthog-js`.
- **Decided by:** not yet.
- **Mechanism:** status `suppressed`. Volume is low, so no sampling rule. All
  its exceptions are dropped while suppressed.
- **Accepted:** not yet. **Waiting on** the automatic reload reaching main.
  `suppressed` drops every `ChunkLoadError`, so choose it only once a failed
  reload is seen as a separate issue. A different type and message are not
  enough on their own, because PostHog also groups by stack trace and
  fingerprint: confirm in PostHog that `ChunkReloadError` appears in a
  different, active issue before applying suppression. Suppression also hides
  people left on the error screen because the server didn't answer
  successfully or `sessionStorage` was blocked.
- **Applied:** not yet.
- **Re-check by:** 3 months after it's applied. Set it back to `active` for a
  week and look at what arrives. Events on days without a map deploy are
  expected (a dropped connection), and one person producing many may be
  tapping "Try again" while the server check keeps failing
  (`reload_skipped` says why). About as many
  events as before the automatic reload means the reload isn't working. Never
  suppress `ChunkReloadError`: it is the only sign that a reload didn't help.
