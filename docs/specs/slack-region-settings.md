# Region settings in Slack

> Human designer: Moneyball (@evanpetzoldt)

## 1. Summary

A region admin edits the region's name, description, contact details, logo and
default PAX Vault filters in Slack, and chooses which Slack members are region
admins. The save goes through the F3 API as that admin, so the API's permission
checks apply and history names the person who made the change.

## 2. Context & links

- Apps affected: slackbot, api
- Key code: the form and submit handler in
  [`region.py`](../../apps/slackbot/features/region.py), the
  `PATCH /v1/org/region/{id}` endpoint (`saveRegionDetails`) in
  [`org.ts`](../../packages/api/src/router/org.ts), and its input rules and
  transaction in [`region-details.ts`](../../packages/api/src/lib/region-details.ts)
- How an app acts for a person:
  [ADR 0006](../adr/0006-first-party-app-acts-for-a-user.md). Why giving a role
  needs a person: [ADR 0008](../adr/0008-positions-grant-permissions.md)

## 3. User stories

- As a region admin, I can update my region's details and admins without leaving
  Slack.
- As an admin with no Slack account in the workspace, I keep my role when
  someone else saves the form.
- As a maintainer who can read the database history tables, I can see who
  changed a region's admins.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — A save stores the details and the admin list together. If any part
  is refused, neither changes.
- **AC-2** — An admin with a Slack account in the workspace who isn't ticked
  when the form is saved loses the admin role on the region. A ticked member
  has it. Other roles, and roles on other orgs, stay
  as they are.
- **AC-3** — An admin with no Slack account in the workspace isn't on the form
  and keeps the role.
- **AC-4** — The person who submitted the form is recorded as the one who made
  each change.
- **AC-5** — A blank or malformed website or email is cleared. A malformed
  address is one the bot's own check refuses; an address that passes it but that
  the API refuses fails the save, and the user is told which field to fix.
- **AC-6** — Twitter/X, Facebook and Instagram links must be full URLs on the
  matching site and follow the same rules as the Admin portal's URL checks;
  surrounding spaces are removed. A new or changed handle or other invalid value
  fails the save, is shown inline on that field with an example, and the form
  stays open so it can be corrected. A blank field clears it. A stored legacy
  handle sent back unchanged doesn't block unrelated edits: a recognizable
  `@handle` is saved as the matching full profile URL, and any other stored
  value is kept as it is. Replacing or clearing a stored value follows the rules
  for a new value.
- **AC-7** — A PAX Vault region link that includes filters replaces the stored
  ones. A blank or malformed link, or one with no filters, leaves them alone, so
  the form can't clear them. The region's other metadata never changes.
- **AC-8** — If the logo can't be uploaded, the rest is saved and the user is
  told the logo failed.
- **AC-9** — A member whose F3 account isn't active can't be made an admin, and
  the user is told who that is. One who already is an admin doesn't block a
  save.
- **AC-10** — If the API refuses the save because of the member's access or what
  they entered, the user is told why. If it refuses because the bot isn't set up
  to act for members, the user sees a general error.
- **AC-11** — Another change to the same records may make the save wait. After
  waiting, the save can succeed or be refused. If a wait for one record lasts
  too long, or the two changes deadlock and the database cancels the save,
  nothing is stored and the user is asked to try again.
- **AC-12** — The API doesn't require a region to have an admin. The form does,
  because its admin field can't be left empty.

## 5. Roles & authorization (RBAC)

The endpoint requires `entities.manage` and `security.manage` on the region,
through a role on the region or an org above it.

| Action                         | Allowed                                     | Explicitly denied                                                                                                                                               |
| ------------------------------ | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Save region details and admins | Admins of the region or of an org above it. | Editors, admins of other regions, an API key acting as itself whatever roles it holds, and a delegated call for a region outside the key's act-for-users scope. |
| Give or remove a role          | The `admin` role, on that region only.      | Every other role, including `act_for_users`.                                                                                                                    |

The bot's calls need `F3_API_ACT_FOR_USERS` on and a key with the act-for-users
role. Without either, every save fails and nothing is stored.

## 6. Out of scope / non-goals

- Protecting the old logo when a save is refused. The logo is uploaded first,
  under a file name the saved logo URL may already point to, so it can be
  replaced even though the save stores nothing.
- Noticing that the admins changed while the form was open. The save compares
  the ticked members with the admins at that moment, so an admin added in the
  meantime is removed, and a removed one who is still ticked is added back.
- Creating a region and granting its first admin.

## 7. Critical-path test cases

- [API tests](../../packages/api/src/router/org-region-details.test.ts) cover
  what is stored, who is refused, untouched admins and history.
- [Handler tests](../../apps/slackbot/tests/features/test_region_edit.py) drive
  the real submit handler with raw Slack payloads.

## 8. Observability

- `slackbot.region.save_refused` (warning) records the status, error code and
  refused field names, never the submitted values.
- `api.org.save_region_details_failed` (error) records the region id and the
  database error code.
- When `F3_API_ACT_FOR_USERS` is off or the bot's key lacks the act-for-users
  role, the refusal reaches the bot's shared error log as a setup fault instead
  of telling the member they aren't an admin.
