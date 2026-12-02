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
the fix is in the map's API client, not here
([#1480](https://github.com/F3-Nation/f3-nation/issues/1480)).

Accept an error only when:

- it comes from code we don't own or can't see into (a third-party or
  browser-injected script, a cross-origin `Script error.`), **or**
- what's left after a fix in our code is expected and harmless.

## How to accept an error

1. **Open a GitHub issue** for the error, with the PostHog evidence (volume,
   people, browsers, first seen). The case for accepting it is made there.
2. **Add an entry** to the [register](#register) and the [entries](#entries)
   below in a PR, with status **Proposed**. Every entry records:
   - the PostHog issue link;
   - the match pattern: exception type **and** message;
   - why it's accepted;
   - how our code handles it (most browser errors are autocaptured by
     `posthog-js` and nothing in our code catches them; say so);
   - the deciding GitHub issue;
   - who decided (a named person, not an agent);
   - the mechanism (below);
   - the date it was accepted;
   - what to re-check, and when.
3. **A named reviewer approves it.** They fill in **Decided by** and
   **Accepted** (the date), and the status moves to **Accepted**. Until then
   nothing is applied in PostHog.
4. **Someone with PostHog access applies the mechanism**, then records it on
   the entry's **Applied** line (date, by whom) in a follow-up PR.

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
- **Check it matches nothing else**, in every app, before saving (above).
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

- **Proposed:** written up, waiting for a named reviewer. Don't apply it.
- **Waiting on fix:** will be proposed once the linked code fix ships. Don't
  apply it before then: the error is still actionable.
- **Accepted:** a named reviewer approved it, but it isn't applied in PostHog
  yet.
- **Applied:** the mechanism is live in PostHog.
- **Retired:** no longer accepted.

| Error                                                                                | Status         | Mechanism                     | Decided in                                                  | Decided by | Accepted |
| ------------------------------------------------------------------------------------ | -------------- | ----------------------------- | ----------------------------------------------------------- | ---------- | -------- |
| [`Script error.`](#script-error)                                                     | Proposed       | Sampled rule, issue active    | [#1484](https://github.com/F3-Nation/f3-nation/issues/1484) | —          | —        |
| [Google Maps `Could not load "…"`](#google-maps-module-load-failures-could-not-load) | Waiting on fix | Chosen after the fix (volume) | [#1483](https://github.com/F3-Nation/f3-nation/issues/1483) | —          | —        |
| [`ChunkLoadError` after a deploy](#chunkloaderror-after-a-deploy)                    | Waiting on fix | Status `suppressed`           | [#1485](https://github.com/F3-Nation/f3-nation/issues/1485) | —          | —        |

## Entries

### `Script error.`

- **PostHog issue:** [01a0d998-030c-78c3-99dd-3fdf4cc5b1d0](https://us.posthog.com/project/499486/error-tracking/01a0d998-030c-78c3-99dd-3fdf4cc5b1d0)
- **Pattern:** exception type exact `Error` **and** message exact
  `Script error.`. The events have no stack and `synthetic: true`. All of them
  are from the map today, but the rule can't filter on `app`, so it would also
  apply to any other app's `Script error.` events, which are the same
  cross-origin noise.
- **Why it's proposed:** browsers report `Script error.`, with no message or
  stack, when a script from another origin throws and was loaded without
  CORS. On the map these come from scripts we don't own: 62% are Firefox for
  iOS, which injects its own scripts; others line up with injected
  crypto-wallet scripts (`window.ethereum.selectedAddress`) and a few with
  Google Maps. There is nothing in them we can act on. 451 events from 132
  people in the 30 days to the issue, steady since Sep 25.
- **How our code handles it:** it doesn't. `posthog-js` autocaptures it
  (`capture_exceptions: true` in `apps/map/src/instrumentation-client.ts`).
- **Decided in:** [#1484](https://github.com/F3-Nation/f3-nation/issues/1484)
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
  `crossorigin` starts giving real messages for Google's share (an option in
  #1484), those become ordinary issues and are not covered here.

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
  backgrounded mid-load (98% iOS). The failure is Google's. What we own is
  what the person sees, and #1483 fixes that first: detect it and offer a
  retry.
- **How our code handles it:** today, it doesn't. `posthog-js` autocaptures
  it. After #1483, the map detects the failure and shows a retry message; the
  remaining events are the noise to accept here.
- **Decided in:** [#1483](https://github.com/F3-Nation/f3-nation/issues/1483)
- **Decided by:** not yet.
- **Mechanism:** chosen when it's proposed, from the volume left after the
  fix: a sampled rule (issue active) if it's still high (it was about 1,000
  events a month), otherwise status `suppressed` with a re-check date.
- **Accepted:** not yet. **Waiting on** the retry handling in #1483. Don't
  hide it before that ships: until then each event is a person looking at a
  half-rendered map.
- **Applied:** not yet.
- **Re-check when:** under a rule, one person produces many events (the
  `poly` / `marker` pattern in #1483, which suggests it repeats on every pan
  or zoom), or the share from iOS drops sharply (it may no longer be a
  connection problem). Under `suppressed`, on its re-check date.

### `ChunkLoadError` after a deploy

- **PostHog issue:** [01a14268-5df5-7941-b31d-761f69a565a0](https://us.posthog.com/project/499486/error-tracking/01a14268-5df5-7941-b31d-761f69a565a0)
- **Pattern:** type `ChunkLoadError`, message
  `Failed to load chunk /_next/static/chunks/….js`, only seen on the map.
- **Why it will be proposed:** a tab left open across a deploy asks for code
  chunks from the previous build, which no longer exist. #1485 fixes the
  user-facing part (Next's `deploymentId` plus one guarded reload). Any
  `ChunkLoadError` left after that is a tab that recovered by reloading.
- **How our code handles it:** today, it doesn't: the error screen shows until
  the person reloads. After #1485, the error boundaries reload once.
- **Decided in:** [#1485](https://github.com/F3-Nation/f3-nation/issues/1485)
- **Decided by:** not yet.
- **Mechanism:** status `suppressed`. Low volume (18 events from 17 people
  between Oct 16 and the issue), so no rule. All its exceptions are dropped
  while suppressed.
- **Accepted:** not yet. **Waiting on** the fix in #1485. Don't suppress
  before it ships: until then each event is someone stuck on the error page.
- **Applied:** not yet.
- **Re-check by:** 3 months after it's applied. Set it back to `active` for a
  week and look for events that aren't within about a day of a map deploy (a
  different cause), or the same person getting it more than once in a session
  (the reload guard isn't working).
