# Accepted errors

Some errors in PostHog error tracking are noise we have looked at and decided
to live with: scripts we don't own, browser quirks, failures we can't see
into. Left alone, they sit in the active issue list next to real bugs, the
list never gets to zero, and a genuinely new error is easy to miss.

This file is the **register** of those decisions. An error is accepted only
when it has an entry here, added in a reviewed PR. Ignoring an issue in the
PostHog UI without an entry leaves no record of who decided or why, so don't.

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
the fix is in the map's API client, not here
([#1480](https://github.com/F3-Nation/f3-nation/issues/1480)).

Accept an error only when:

- it comes from code we don't own or can't see into (a third-party or
  browser-injected script, a cross-origin `Script error.`), **or**
- what's left after a fix in our code is expected and harmless.

## How to accept an error

1. **Open a GitHub issue** for the error, with the PostHog evidence (volume,
   people, browsers, first seen). The decision is made there.
2. **Add an entry** to the [register](#register) and the [entries](#entries)
   below in a PR. Every entry records:
   - the PostHog issue link;
   - the match pattern: exception type **and** message;
   - why it's accepted;
   - how our code handles it (most browser errors are autocaptured by
     `posthog-js` and nothing in our code catches them; say so);
   - the deciding GitHub issue;
   - the mechanism (below);
   - the date it was accepted;
   - what to re-check, and when.
3. **After the PR merges,** someone with PostHog access applies the mechanism
   and fills in the entry's **Applied** line in a follow-up PR (or the same
   one, if they apply it before merge).

### Mechanisms

Use the lightest one that works.

| Mechanism                    | What it does                                                                                                                                             | When                                          | Undo                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------- |
| **Status `suppressed`**      | Sets the PostHog issue's status to `suppressed`. Events are kept; the issue leaves the active list and stops alerting.                                   | Every accepted error.                         | Set the status back to `active`.          |
| **Sampled suppression rule** | A PostHog suppression rule with `sampling_rate: 0.95`: drops 95% of matching events at ingestion and keeps 5% as a sentinel, so volume is still visible. | Only high-volume noise, on top of the status. | Delete the rule. Dropped events are gone. |

Rules for a suppression rule:

- **Scope it by type and message**, both exact where possible
  (`$exception_types` and `$exception_values`), so it can't swallow a real bug
  that happens to share one of them.
- **Dry-run it first** against all issues in the project and confirm it
  matches only the accepted issue. Put the result in the PR.
- **Never `sampling_rate: 1`.** Dropping everything removes the sentinel, and
  then nothing tells us the error changed.

### Revisiting

Each entry says what to re-check. Look again when:

- its volume changes a lot (roughly 3× up or down over a week);
- its shape changes: a new message, a stack that now points into our code, a
  new browser or platform;
- the third-party code it comes from changes (a new Google Maps version, a
  `posthog-js` upgrade);
- a suppressed issue's events start coming from `prod` server code
  (`posthog-node`), which is always ours.

If the reason no longer holds, set the issue back to `active`, delete any
rule, and mark the entry **Retired** with the date and why. Keep retired
entries; they are the record.

## Register

Status values:

- **Ready:** accepted, but not applied in PostHog yet.
- **Waiting on fix:** will be accepted once the linked code fix ships. Don't
  apply it before then: the error is still actionable.
- **Applied:** the mechanism is live in PostHog.
- **Retired:** no longer accepted.

| Error                                                                                | Status         | Mechanism                    | Decided in                                                  | Accepted   |
| ------------------------------------------------------------------------------------ | -------------- | ---------------------------- | ----------------------------------------------------------- | ---------- |
| [`Script error.`](#script-error)                                                     | Ready          | Status + sampled rule (0.95) | [#1484](https://github.com/F3-Nation/f3-nation/issues/1484) | 2026-12-01 |
| [Google Maps `Could not load "…"`](#google-maps-module-load-failures-could-not-load) | Waiting on fix | Status                       | [#1483](https://github.com/F3-Nation/f3-nation/issues/1483) | —          |
| [`ChunkLoadError` after a deploy](#chunkloaderror-after-a-deploy)                    | Waiting on fix | Status                       | [#1485](https://github.com/F3-Nation/f3-nation/issues/1485) | —          |

## Entries

### `Script error.`

- **PostHog issue:** [01a0d998-030c-78c3-99dd-3fdf4cc5b1d0](https://us.posthog.com/project/499486/error-tracking/01a0d998-030c-78c3-99dd-3fdf4cc5b1d0)
- **Pattern:** `$exception_types` exact `Error` **and** `$exception_values`
  exact `Script error.` (`app = map`). The events have no stack and
  `synthetic: true`.
- **Why it's accepted:** browsers report `Script error.`, with no message or
  stack, when a script from another origin throws and was loaded without
  CORS. On the map these come from scripts we don't own: 62% are Firefox for
  iOS, which injects its own scripts; others line up with injected
  crypto-wallet scripts (`window.ethereum.selectedAddress`) and a few with
  Google Maps. There is nothing in them we can act on. 451 events from 132
  people in the 30 days to the issue, steady since Sep 25.
- **How our code handles it:** it doesn't. `posthog-js` autocaptures it
  (`capture_exceptions: true` in `apps/map/src/instrumentation-client.ts`).
- **Decided in:** [#1484](https://github.com/F3-Nation/f3-nation/issues/1484)
- **Mechanism:** status `suppressed`, plus a suppression rule on the pattern
  above at `sampling_rate: 0.95` (high volume). Dry-run the rule against all
  issues before saving it.
- **Accepted:** 2026-12-01 (proposed in this register; see Applied).
- **Applied:** not yet.
- **Re-check when:** the sentinel volume (5% of events) rises above about 3×
  its first week, or events show a message or stack. If loading the Maps
  script with `crossorigin` starts giving real messages for Google's share
  (an option in #1484), those become ordinary issues and are not covered here.

### Google Maps module load failures (`Could not load`)

- **PostHog issue:** [01a0d9c3-ddbe-7c62-ad85-a7ecb0dc86c9](https://us.posthog.com/project/499486/error-tracking/01a0d9c3-ddbe-7c62-ad85-a7ecb0dc86c9)
- **Pattern:** message `Could not load "<module>".`, thrown by Google's
  loader (`maps.googleapis.com/maps-api-v3/api/js/…/main.js`), `app = map`.
  PostHog groups every module (`onion`, `poly`, `marker`, `util`, `map`, …)
  into this one issue. Confirm the exact `$exception_types` value in PostHog
  before applying.
- **Why it will be accepted:** Google's loader fails to download one of its
  own modules, usually on a flaky mobile connection or when the page is
  backgrounded mid-load (98% iOS). The failure is Google's. What we own is
  what the person sees, and #1483 fixes that first: detect it and offer a
  retry.
- **How our code handles it:** today, it doesn't. `posthog-js` autocaptures
  it. After #1483, the map detects the failure and shows a retry message; the
  remaining events are the noise accepted here.
- **Decided in:** [#1483](https://github.com/F3-Nation/f3-nation/issues/1483)
- **Mechanism:** status `suppressed`. No sampling rule unless volume after the
  fix calls for one (that needs its own PR and dry-run).
- **Accepted:** not yet. **Waiting on** the retry handling in #1483. Don't
  suppress before it ships: until then each event is a person looking at a
  half-rendered map.
- **Applied:** not yet.
- **Re-check when:** one person produces many events (the `poly` / `marker`
  pattern in #1483, which suggests it repeats on every pan or zoom), or the
  share from iOS drops sharply (it may no longer be a connection problem).

### `ChunkLoadError` after a deploy

- **PostHog issue:** [01a14268-5df5-7941-b31d-761f69a565a0](https://us.posthog.com/project/499486/error-tracking/01a14268-5df5-7941-b31d-761f69a565a0)
- **Pattern:** type `ChunkLoadError`, message
  `Failed to load chunk /_next/static/chunks/….js`, `app = map`.
- **Why it will be accepted:** a tab left open across a deploy asks for code
  chunks from the previous build, which no longer exist. #1485 fixes the
  user-facing part (Next's `deploymentId` plus one guarded reload). Any
  `ChunkLoadError` left after that is a tab that recovered by reloading.
- **How our code handles it:** today, it doesn't: the error screen shows until
  the person reloads. After #1485, the error boundaries reload once.
- **Decided in:** [#1485](https://github.com/F3-Nation/f3-nation/issues/1485)
- **Mechanism:** status `suppressed`. Low volume (18 events from 17 people
  between Oct 16 and the issue), so no sampling rule.
- **Accepted:** not yet. **Waiting on** the fix in #1485. Don't suppress
  before it ships: until then each event is someone stuck on the error page.
- **Applied:** not yet.
- **Re-check when:** events show up that aren't within about a day of a map
  deploy (that's a different cause), or the same person gets it more than
  once in a session (the reload guard isn't working).
