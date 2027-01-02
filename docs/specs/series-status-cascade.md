# Series status cascade

> Human designer: Human-approved request

## 1. Summary

Reactivating an existing event series reactivates its already-existing current
and future instances through the inclusive end date, including instances individually deactivated, without
recreating instances or changing their history and relationships. Reactivating
an inactive one-off event whose `dayOfWeek` is null with a request that supplies
a non-null `dayOfWeek` generates its series instances. Deactivating an active
AO cascades to its event series and today's/future instances only; other events
and past instances are unchanged. This change adds a resource-scoped admin gate
for active AO deactivation via `org.crupdate`. Reactivating an inactive AO does
not cascade to event series or instances. An update that clears `dayOfWeek` on
an existing series, or combines active-series deactivation with an effective
structural schedule change, is rejected with `BAD_REQUEST` rather than
hard-deleting or regenerating instances.

## 2. Context & links

- App(s) affected: API
- Key code: `packages/api/src/router/event.ts`, `packages/api/src/lib/cascade-service.ts`
- Related: [Slackbot series time exceptions](slackbot-series-time-exceptions.md)

## 3. User stories

- As an authorized event editor, I want to reactivate an inactive series and
  its existing current/future instances so the series is available again.
- As an authorized event editor, I want to reactivate an inactive one-off event
  with `dayOfWeek: null` by supplying a non-null `dayOfWeek` and generate its
  series instances.
- As an AO editor, I want AO reactivation to leave event statuses unchanged so
  AO administration does not implicitly alter event decisions.
- As an AO admin, I want active AO deactivation to cascade to its event series
  and today's/future instances, without changing other events or past
  instances, while preventing editors from deactivating the AO.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN an inactive series with active or inactive instances dated
  today or later WHEN an editor reactivates the series THEN only instances through the
  inclusive end date are reactivated. An open series has no cutoff.
- **AC-2** — GIVEN past instances or instances belonging to another series
  WHEN a series is reactivated THEN their statuses are unchanged.
- **AC-3** — GIVEN an instance with `seriesException: "closed"` WHEN its series
  is reactivated THEN its exception, ID, attendance, and associations are
  unchanged.
- **AC-4** — GIVEN an existing series with `dayOfWeek` and an effective
  structural schedule change WHEN its status is changed THEN the request fails
  with `BAD_REQUEST` and no instances are deleted, recreated, or generated.
- **AC-5** — GIVEN an inactive AO with inactive events or instances WHEN an
  editor reactivates the AO THEN event and instance statuses remain unchanged.
- **AC-6** — GIVEN an active event WHEN an editor deactivates it through
  `event.crupdate` THEN the new resource-scoped admin requirement in this change
  denies an editor without admin permission. Inactive-to-active series edits
  remain editor-authorized.
- **AC-7** — GIVEN an active AO with event series and past, current, or future
  instances WHEN it is deactivated through `org.crupdate` THEN the event series
  and today's/future instances are deactivated, while other events and past
  instances are unchanged; an editor without resource-scoped admin permission
  is denied.
- **AC-8** — GIVEN an inactive one-off event with `dayOfWeek: null` WHEN an
  authorized editor reactivates it with a request supplying non-null
  `dayOfWeek` THEN its series instances are generated. See
  [`creates instances when an inactive one-off becomes an active series`](../../packages/api/src/router/event.test.ts).
- **AC-9** — GIVEN an existing event series WHEN an update clears `dayOfWeek`
  to convert it to a one-off THEN the request fails with `BAD_REQUEST` and does
  not hard-delete or regenerate its existing instances.
- **AC-10** — GIVEN an active event series WHEN a deactivation update through
  `event.crupdate` includes an effective structural schedule change THEN the
  request fails with `BAD_REQUEST` and does not hard-delete or regenerate
  instances.
- **AC-11** — GIVEN a series instance dated today or later that has a series
  exception (closed, different time) and whose start time, end time, location,
  description or name differs from the series' value before the edit WHEN the
  series is edited through `event.crupdate` without a structural change (in
  place or as a status change) THEN that field keeps the instance's value.
  Start and end time are judged together: when either differs, both are kept,
  so the date can't end before it starts.
- **AC-12** — GIVEN the same edit THEN it writes only the fields that changed
  on the series, in place or as a status change. An instance without a series
  exception takes the series' value for each changed field, even where it had
  drifted from the series, and keeps its own value for every field the edit
  didn't change. Start and end time count as one field: when either changes,
  both are written, so a drifted date can't end before it starts. The [drift repair](../../packages/api/src/scripts/series-drift-repair.ts)
  can reconcile unchanged fields and event types on unprotected dates. Without
  `--skip-event-types` it replaces an unprotected date's own event types, which
  AC-14 otherwise keeps. It never moves an existing workout to another AO.
- **AC-13** — GIVEN the same edit THEN whichever of `isPrivate`, `orgId`,
  `highlight` and `meta` it writes go to every instance dated today or later,
  exception or not; a series made private hides every date.
- **AC-14** — GIVEN the same edit THEN instance event types are written only
  when the series' event types changed, and instance tags only when the edit
  sends tags that differ from the series' (compared as sets, in any order).
  When they are written, every instance dated today or later takes the
  series' new types or tags except a closed one, which keeps its own; that
  includes an open date that had its own types. An edit that leaves them
  unchanged (say, only the description)
  leaves every date's own types and tags alone. See
  [`should keep a date's own event types when only the series description changes`](../../packages/api/src/router/event.test.ts).

- **AC-15** — WHEN only the schedule end changes THEN keep existing IDs,
  assignments, attendance, blasts and exceptions. Deactivate active dates
  from today onward strictly after a new or earlier cutoff. Never change
  past workouts. Apply accompanying field edits under AC-11 through AC-14.
- **AC-16** — WHEN an active series is extended or reopened THEN restore
  only dates deactivated by the cutoff in the newly eligible range. Keep
  individual cancellations inactive, including cancellations made while
  hidden. Generate missing dates once in that range, through the normal
  generation horizon when the end date is cleared. Saving the same cutoff
  again does not change the schedule.
- **AC-17** — WHEN a series is shortened while inactive THEN workouts active
  at series or AO shutdown remain eligible for restoration on later extension.
  Unmarked inactive dates have unknown history and stay inactive on extension.
  Routine Admin and Slack preblast edits omit unchanged status. Admin can
  explicitly cancel a hidden workout by sending `keepCanceled: true` with
  `isActive: false`. An inactive status alone preserves the cutoff marker.
  Schedule repair marks dates it deactivates beyond an active series’ end
  for restoration, not dates removed for another reason.
- **AC-18** — WHEN a cutoff changes visibility for a workout hosted by
  another AO THEN require editor access on that AO or reject the whole edit.
  This also applies when deactivating, deleting or reactivating a series.
  Reject restoration if any affected host AO is inactive.
- **AC-19** — WHEN a linked workout moves THEN reserve its original scheduled
  date and its actual date during extension, including after repeated moves.
  Returning to the original date or leaving the series clears the reservation.
  Moves through workout edits and backblast saves serialize with extensions on the series; reject a placement that
  would duplicate an occupied date. Individually canceled dates stay reserved:
  extending the cutoff skips them, but reactivating the series can restore them.
  For a canceled workout on the requested date, Admin offers **Edit existing
  workout** to editors of its host AO. Opening it does not reactivate it:
  the editor must set Status to Active and save. Do not offer this action for
  a moved workout's original slot, a series cutoff, or an inactive series or host.
  Inactive ancestors of either organization also prevent the offer.
  Reactivation of a linked workout requires both organization chains and
  the series to be active and the date to fall on or before any cutoff.
  Do not infer unrecorded historical slots.

### Drift repair safeguards

- Preview and apply hold a candidate instead of updating or deactivating it
  when it has an exception, a reserved original date, a different host AO,
  planned or actual attendance (including Q and Co-Q), positive PAX or FNG
  counts, or a preblast or backblast (including rich content or a timestamp).
  This applies to inactive series and broad scans too. Report one reason per
  held workout and group counts by series, reason and withheld action, even
  when nothing can be written.
- If a series needs new dates and an off-schedule workout must stay active,
  skip both the new dates and all off-schedule deactivations for that series.
  Flag the reschedule for manual review so a replacement cannot overlap a
  protected workout. An active exception on the old schedule blocks the swap
  unless it marks a closure. Report otherwise unprotected field updates on
  retained off-schedule workouts as held, not as changes to apply.
  When no dates are being added, an earlier end date can
  still deactivate unprotected workouts.
- A moved workout occupies both its scheduled and actual dates. Do not
  regenerate a reserved date, even when the workout moved into the past.
- Apply locks the affected series and workouts before checking the plan again.
  A changed destination AO for a new date, a newly protected workout or a
  changed list of actions aborts the transaction. These safeguards apply to
  the operator tool, not to intentional series reactivation.

## 5. Roles & authorization (RBAC)

Changing workout visibility through a series requires editor access at each
affected host AO in addition to permission on the series. A failed check
rolls back the entire edit. Only restoration requires active hosts.

| Action                                                                | Allowed                                                            | Explicitly denied                                                            |
| --------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Reactivate a series                                                   | Series editor or admin with editor access at each affected host AO | Missing series or host access; restoring at an inactive host (`BAD_REQUEST`) |
| Change a series' end date                                             | Series editor or admin with editor access at each affected host AO | Missing series or host access; restoring at an inactive host (`BAD_REQUEST`) |
| Deactivate an active event through `event.crupdate` or `event.delete` | Event admin with editor access at each affected host AO            | Missing event admin or host editor access                                    |
| Deactivate an active AO through `org.crupdate`                        | AO admin                                                           | Editor without admin permission                                              |
| Reactivate an AO                                                      | Existing resource-scoped AO editor or admin                        | Callers without editor permission on the AO                                  |

## 6. Out of scope / non-goals

- Creating missing instances during status-only reactivation of an existing
  series with `dayOfWeek`.
- Changing past instances, unrelated series, closed exceptions, attendance,
  associations, or instance IDs.
- Cascading AO reactivation to events or instances.
- Converting an existing series to a one-off by clearing `dayOfWeek`; such
  updates are rejected with `BAD_REQUEST` rather than taking a hard-delete or
  regeneration path.
- Combining active-series deactivation with an effective structural schedule
  change; such updates are rejected with `BAD_REQUEST`. Do not treat a separate
  structural edit as a safe workaround, since the ordinary structural-edit
  path can hard-delete instances.

## 7. Critical-path test cases

- Shorten a series, cancel one hidden date, then extend it. Verify IDs and
  Qs survive and the canceled date stays inactive.
- Reactivate a series and verify only current and future instances through
  the end date reactivate. Past and unrelated instances stay intact.
- Reactivate an existing series with a structural schedule edit and verify
  `BAD_REQUEST` with no instances deleted, recreated, or generated.
- Reactivate an inactive one-off event with `dayOfWeek: null`, supplying
  non-null `dayOfWeek`, and verify its series instances are generated (see the
  linked `event.test.ts` case above).
- Reactivate an AO and verify event and instance statuses remain unchanged.
- Deactivate an active AO and verify its event series and today's/future
  instances are deactivated, while other events and past instances are
  unchanged; verify an editor without resource-scoped admin permission is
  denied.
- Clear `dayOfWeek` on an existing series and verify `BAD_REQUEST` with no
  hard-deletion or regeneration of instances.
- Deactivate an active series while applying an effective structural schedule
  change and verify `BAD_REQUEST` with no hard-deletion or regeneration of
  instances; do not substitute separate structural and deactivation updates.

## 8. Observability

- No new events or metrics.

### Repair rollback

A failed transaction leaves no repair writes. After a commit, identify the
affected workouts in both `public_history.event_instances` and
`public_history.event_instances_x_event_types`. Filter by the
`series-drift-repair` source and the run's `changed_at` transaction timestamp.
A type-only change may appear only in link history. Compare each history row's `old_row` and `new_row`
with the workout's current values and event type links. Review later edits and new activity before
restoring only the affected fields, cutoff markers and links in a separately
approved transaction. Do not delete generated workouts with activity or
reactivate a whole series to undo individual changes. Verify the resulting
schedule and attendance against the reviewed records.
