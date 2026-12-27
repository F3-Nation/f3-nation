# PAXminer mapping

> Human designer: Crash (@BigGillyStyle)

## 1. Summary

A region that moved to the F3 Nation bot from PAXminer has old backblasts
that were imported from a Slack channel, sometimes without the right AO. In
Slack, a region admin matches that channel to an AO and an event type, and
every event imported from the channel moves there. The API makes the change,
so it checks that the caller may edit the events and the AO, and that the AO
and the event type can be used.

## 2. Context & links

- Apps affected: `packages/api`, `apps/slackbot`
- Key code:
  - [`packages/api/src/lib/event-instance-reassign.ts`](../../packages/api/src/lib/event-instance-reassign.ts):
    the rules behind `eventInstance.reassign`
    (`POST /v1/event-instance/reassign`)
  - [`apps/slackbot/features/paxminer_mapping.py`](../../apps/slackbot/features/paxminer_mapping.py):
    the form, the channel lookup and the calls to the API

An imported event records its Slack channel in `meta.og_channel`. Only the bot
reads it: the API takes event instance ids and knows nothing about the channel.

## 3. User stories

- As a region admin, I want to match an old channel to an AO once, so that all
  of its history counts for that AO.
- As a region admin, I want to know when only part of a mapping was saved, so
  that I can finish it.

## 4. Acceptance criteria

- **AC-1 — What changes:** GIVEN a list of event instances, WHEN they are
  reassigned, THEN each one is in the chosen AO with the chosen event type as
  its only one, and nothing else about it changes. A canceled event moves too,
  and stays canceled.
- **AC-2 — All or nothing:** GIVEN a call, WHEN any event instance in it is
  refused, THEN none of them changes.
- **AC-3 — Checked at save:** GIVEN a call, WHEN an event instance, the AO or
  the event type doesn't exist, THEN it is refused as not found; WHEN the
  target isn't an active AO, or the event type is inactive or belongs to
  another region, THEN it is refused as a bad request.
- **AC-4 — Limit:** GIVEN an empty list or one longer than the endpoint's
  documented maximum, WHEN it is sent, THEN it is refused as a bad request.
- **AC-5 — Slack, matching events:** GIVEN a mapping, WHEN it is submitted,
  THEN it covers every event imported from the channel, in any region and
  whether or not it is active. With no such event, nothing happens.
- **AC-6 — Slack, large mappings:** GIVEN more events than one call accepts,
  WHEN the mapping is submitted, THEN the bot sends them in several calls and
  stops at the first that fails.
- **AC-7 — Slack, refusal:** GIVEN the API refuses a call, WHEN earlier calls
  succeeded or not, THEN the admin is told how many events were reassigned,
  the API's reason, and that submitting the mapping again finishes it if
  nobody has mapped the channel again since. WHEN the bot's access or the API
  route is at fault, THEN the admin is also told to contact the dev team.
- **AC-8 — Slack, unknown outcome:** GIVEN the API doesn't answer, or
  answers with a request timeout (408) or a server error, THEN the admin is
  told the result couldn't be confirmed and that submitting the mapping again is safe if nobody has mapped the
  channel again since.
- **AC-9 — Slack, form:** GIVEN the form, WHEN it lists event types, THEN it
  offers only active ones. WHEN the chosen region has no active AO or no
  active event type, THEN the form says so and the admin can pick another
  region.
- **AC-10 — Busy event:** GIVEN another change is holding one of the event
  instances, WHEN a call has waited for it longer than the endpoint's lock
  timeout, THEN the call fails and none of its event instances changes.

## 5. Roles & authorization (RBAC)

The endpoint is an `editorProcedure`, checked against each event instance's
stored org and the target AO. The caller must be able to edit all of them at
the same moment. The Slack app calls as itself with its API key.
The bot shows the form from its region settings menu, which it offers only to
region admins. An admin may map to an AO in another region, because the form
has a region picker.

| Action                    | Allowed                                                                  | Explicitly denied                                                |
| ------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Reassign event instances  | Editors of the target AO and of every org the event instances are in now | Editors of only some of those orgs; callers without editor roles |
| Submit a mapping in Slack | Region admins, through the region settings menu                          | Everyone else                                                    |

## 6. Out of scope / non-goals

- Importing PAXminer data.
- Calling the API on behalf of the admin who submits the mapping.
- Confirming a successful mapping in Slack.
- Resuming a mapping by itself when the bot stops between two calls. The form
  shows how many of the channel's events each AO has, and submitting the
  mapping again finishes it.
- Telling apart AOs with the same name in those counts. The form groups them by
  name, so it adds their events together.
- Ordering two mappings of the same channel submitted at the same time. When
  they need several calls each, the channel's events can end up split between
  the two AOs. The form shows the split, and submitting one of the mappings
  again settles it.
- Canceling a call the bot stopped waiting for. The API can still finish it, so
  it can replace a mapping submitted after it. The form shows which AO has the
  events, and submitting the wanted mapping again settles it.

## 7. Critical-path test cases

- AC-1 with AC-2: a list with one refused event changes none of them.
- AC-6 with AC-7: a mapping that fails partway reports what was saved.

## 8. Observability

- `slack.paxminer_mapping.reassign_refused` (warning, or error when the bot's
  access or the API route is at fault) and
  `slack.paxminer_mapping.reassign_outcome_unknown` (error): a call failed,
  with the AO and event type ids, how many events were already reassigned, the
  total, the HTTP status (0 for no answer) and the cause's type. A refusal also
  records the API's reason.
