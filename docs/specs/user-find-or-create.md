# Finding or creating users by email

> Human designer: Evan Petzoldt (@evanpetzoldt)

## 1. Summary

An app that meets a person for the first time needs their F3 user, or a new one
if they have none. These two API calls match people by email under one rule, and
every user they create appears in the change history. The Slackbot uses them the
first time someone uses it, when it imports a workspace's members, and for
`/fng`.

## 2. Context & links

- Apps affected: API and Slackbot.
- API procedures `user.findOrCreate` and `user.findOrCreateMany`:
  [user router](../../packages/api/src/router/user.ts) and
  [the matching rule](../../packages/api/src/lib/find-or-create-users.ts).
- Bot calls: [`f3_users.py`](../../apps/slackbot/infrastructure/f3_users.py).
- How the bot links a Slack account to the user:
  [Slack identities within a workspace](slackbot-workspace-identities.md).
- What the bot sends outside production:
  [non-production profile privacy](slackbot-nonproduction-profile-privacy.md).
- Calls with no acting user: [ADR 0006](../adr/0006-first-party-app-acts-for-a-user.md).

## 3. User stories

- As a PAX using a region's Slack for the first time, I get one F3 user, or keep
  the one I have.
- As a PAX bringing an FNG, I can add him without changing a profile he already
  has.

## 4. Acceptance criteria

- **AC-1** — GIVEN no user with an email WHEN it is submitted THEN one user is
  stored with the submitted name, phone, picture, home region and metadata, and
  the response has the new ID and `created: true`. The email is stored trimmed
  and in lowercase, and unverified. Blank text is stored as null.
- **AC-2** — GIVEN a user with the email, in any letter case, WHEN it is
  submitted THEN the response has their ID and `created: false`, and none of
  their fields change.
- **AC-3** — GIVEN several calls for one new email at the same time THEN one
  user is stored and every call returns that user's ID.
- **AC-4** — GIVEN a home region that is inactive, isn't a region, or has an
  inactive ancestor WHEN a user is created THEN they are stored with no home
  region. Creating a user with a home region that doesn't exist returns
  `NOT_FOUND`, and with one that moves in the org tree during the call returns
  `CONFLICT`; both store nothing. An existing user's call never checks it.
- **AC-5** — An invalid email or a top-level `strava_*` metadata key returns
  `BAD_REQUEST` and stores nothing. So does creating a user with an email
  [merged into another account](account-merge.md), unless its retirement was
  lifted.
- **AC-6** — The bulk call returns one result per entry in the order sent. All
  of its new users are saved or none are. An email listed twice creates one
  user, from its first entry. More than 500 entries returns `PAYLOAD_TOO_LARGE`
  and stores nothing.
- **AC-7** — GIVEN an FNG whose email already has a user WHEN `/fng` is
  submitted THEN that user is unchanged and the submitter is told he already had
  a profile, even if the user was added while the form was being handled.
- **AC-8** — GIVEN a workspace import WHEN a batch of members can't be saved
  THEN the failure is logged, those members get no Slack identity, and the other
  members are imported. The scheduled Slack user sync adds the missing members
  once the workspace is linked to a region.
- **AC-9** — GIVEN a member whose details the API refuses, such as an email it
  doesn't accept, WHEN they are imported, synced or first use the bot THEN the
  refusal is logged and their Slack identity is stored without an F3 user. The
  rest of their import batch is linked.
- **AC-10** — GIVEN the scheduled sync WHEN saving a member returns `CONFLICT`
  THEN that member is logged and left for the next run. A timeout, network error
  or server error does the same, but the run is reported as failed; three in a
  row stop that workspace. An API failure that would repeat for every member,
  such as a bad key or the rate limit, stops the workspace at once and also
  fails the run.
- **AC-11** — GIVEN a failed `/fng` THEN no invite is sent, and the submitter is
  told to check the details if the API refused them, or to submit again if the
  profile may have been saved. If the API can't be used to look up the
  submitter, `/fng` fails before the FNG is created, so an API outage never
  saves him without his battle buddy. A submitter with no usable email, or whose
  email the API refuses, can still add an FNG, who then has no battle buddy.

## 5. Roles & authorization (RBAC)

| Action                          | Allowed                                                                     | Denied                                                  |
| ------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------- |
| Find or create users by email   | A person or API key with the `entities.manage` permission on the nation org | Region-level roles, signed-out callers, delegated calls |
| Add an FNG with `/fng` in Slack | Any member of a workspace linked to a region                                | Members of a workspace with no region                   |

The bot calls with its own key and no acting user, so audit history records no
person. The home region isn't checked separately: the nation-level permission
covers choosing any.

## 6. Out of scope / non-goals

- Updating a user who already exists.
- Linking a Slack account to a user, which the bot does in its own table.
- Deciding whether two different emails belong to one person.

## 7. Critical-path test cases

- [API tests](../../packages/api/src/router/user-find-or-create.test.ts) cover
  AC-1 to AC-6 and authorization against PostgreSQL, including a call that waits
  on another transaction's uncommitted user.
- Bot tests cover AC-7 to AC-11 with the API faked:
  [`/fng`](../../apps/slackbot/tests/features/test_fng.py),
  [import](../../apps/slackbot/tests/utilities/test_helper_functions.py) and
  [sync](../../apps/slackbot/tests/scripts/test_update_slack_users_privacy.py).

## 8. Observability

- `api.user.find_or_create_failed` records an unexpected database failure by
  user count, SQLSTATE and error class.
- `slack.identity.import_failed` records each failed import batch by workspace,
  API status and member count.
- `slack.identity.member_refused` records a member whose details the API
  refused, `slack.identity.member_skipped` one the sync left for the next run,
  and `slack.identity.link_failed` one who used a feature that needs no F3
  account while the API couldn't be used, by workspace and API status.
  `slack.identity.member_skipped` also records the Slack member ID.
- None of them hold names, emails, phone numbers or API response text.
