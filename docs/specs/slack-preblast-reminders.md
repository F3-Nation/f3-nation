# Slack preblast reminders

> Human designer: Chubbs (@michaeldpotter)

## 1. Summary

Regions where site Qs handle preblasts can turn off reminder DMs to beatdown
Qs without changing when or where preblasts are posted.

## 2. Context & links

The [Slackbot settings form](../../apps/slackbot/features/config.py) saves the
choice in the workspace's settings. The [reminder job](../../apps/slackbot/scripts/preblast_reminders.py)
uses the [event workspace's Q identity](slackbot-workspace-identities.md).

## 3. User stories

- As a region admin, I can pause reminders and resume them at the saved hour.

## 4. Acceptance criteria

- **AC-1** — With no saved choice, Backblast & Preblast Settings shows On
  beside the reminder time. Eligible Qs receive reminders the day before the
  event at the configured hour, or 10 a.m. Central if unset.
- **AC-2** — After saving Off, reopening shows Off. Neither scheduled nor
  forced runs send reminder DMs for that workspace. Other workspaces are unaffected.
- **AC-3** — Saving On restores reminders to the same eligible Qs at the
  saved hour. A submission without the switch leaves the choice unchanged.
- **AC-4** — Only an active admin of the linked region sees the switch. If
  the region changes or the admin loses access before submitting, the form
  reports that nothing was saved and leaves the workspace settings unchanged.

## 5. Roles & authorization (RBAC)

| Action                               | Allowed                            | Explicitly denied                     |
| ------------------------------------ | ---------------------------------- | ------------------------------------- |
| Turn preblast reminder DMs on or off | Active admins of the linked region | Other members and unlinked workspaces |

## 6. Out of scope

Recipient selection, Q lineups, automatic and scheduled preblast posts, and
backblast reminders are independent of this switch.

## 7. Critical-path test cases

- Save Off, reopen the form, and save On with midnight selected throughout.
- Run reminders for enabled and disabled workspaces together and check the
  destination of each DM. Repeat with the hour check bypassed.

## 8. Observability

An opted-out workspace needs no Slack client lookup. Skipping it is not a
delivery failure.
