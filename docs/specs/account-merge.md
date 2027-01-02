# Self-service account merge

> Human designer: Tackle (@taterhead247)

## 1. Summary

An F3 account's email is the only way to sign in to it, so a PAX with two
accounts (a new job, a new address, a second Slack workspace) has attendance,
roles and achievements split between logins. A PAX signed in with the email
they want to keep lists their other emails. They prove they control each one
with a one-time code sent to it, make sure no Slack workspace still holds that
email, and then merge: attendance, roles and achievements move to the account
they keep. The old accounts are deleted, and their emails cannot be reused
unless the retirement is lifted.

## 2. Context & links

- Apps affected: api, db, me, admin, auth, slackbot.
- Key code: the merge and retired-email tables in
  [`packages/db/drizzle/schema.ts`](../../packages/db/drizzle/schema.ts)
  (`accountMergeRequests`, `accountMergeRequestEmails`, `retiredEmails`), and
  the triggers on `users` in
  [migration 0057](../../packages/db/drizzle/0057_refuse_retired_emails.sql).
- How Slack identities link to F3 users:
  [Slack identities within a workspace](slackbot-workspace-identities.md).
- The merge tables are in [database audit history](database-audit-history.md).

### Data model

- `account_merge_requests`: one per request, for the kept user. Status is
  `open`, `cancelled`, `declined`, `expired` or `completed`. A user has at
  most one `open` request (a partial unique index). It records when the
  request expires and when Slack was last checked.
- `account_merge_request_emails`: one per old email of a request, pinned to
  the user that held it when the request was made. Status is `awaiting_code`,
  `verified`, `declined` or `override_hold`. It holds the current code's hash
  and expiry, the count of wrong entries, when each code was sent, the decline
  token's hash, the last Slack result, and who overrode or cleared a decline,
  why and when. Deleting the old user sets the pin to NULL and keeps the
  email.
- `retired_emails`: one per email merged away, keyed by the email
  (case-insensitive, no spaces around it), with the user it was merged into,
  the request, and who lifted it, why and when.

## 3. User stories

- As a PAX with two F3 accounts, I want to merge them into the one I sign in
  with so that all my attendance, roles and achievements are in one place.
- As a PAX whose old email was merged away, I want no app to create a new
  account with it so that nobody can sign in to a second, empty account
  instead of mine.

## 4. Acceptance criteria (testable, non-contradictory)

### Proving ownership

- **AC-10** — GIVEN any code or decline token THEN only its hash is stored,
  and history masks the hash as `[redacted]`, or `[redacted: changed]` in the
  new snapshot when that hash changes.

### Retired emails

- **AC-21** — GIVEN a retired email WHEN anything inserts a user with it or
  changes a user's email to it, in any letter case or with spaces around it,
  THEN the database refuses the write with SQLSTATE `F3R01`, and the error
  names no email. A trigger removes the spaces before it stores a user's
  email, so every spelling of an address meets the same unique key. The refusal
  includes a write that was waiting for the merge to commit, at the
  `READ COMMITTED` isolation level the apps write users with. A
  `REPEATABLE READ` write reads an older snapshot and can miss a retirement
  that commits while it waits.
- **AC-22** — GIVEN a Slack member in production whose email is retired and who has no
  linked F3 account WHEN the Slackbot resolves, imports or syncs them THEN
  their Slack identity is stored unlinked, no F3 user is created, and the rest
  of an import carries on. The API refuses the email with `BAD_REQUEST` and
  `data.reason` of `email_retired`, and the FNG form tells the sender that the
  email was merged into another account.
- **AC-23** — GIVEN a retired email WHEN it is lifted THEN a user can be
  created with it again.

### Nation admin

- **AC-27** — The caller must verify nation-admin access before recording an
  override, clearing a decline or lifting a retirement. The database requires
  an existing user ID, a non-blank reason and a timestamp when recording the
  action. Deleting the actor's account clears the ID but preserves the reason
  and timestamp.

## 5. Roles & authorization (RBAC)

The database enforces AC-21 for every writer, including the Slackbot's own
SQL, so no app can bypass it.

| Action                                                                         | Allowed | Explicitly denied                |
| ------------------------------------------------------------------------------ | ------- | -------------------------------- |
| Insert a user, or change a user's email, to a retired email that is not lifted | Nobody  | Every database role the apps use |

## 6. Out of scope / non-goals

- Copying profile fields from an old account.
- Merging into an email that has no account: the PAX registers it first.
- A background job: expiry is checked when a request is read.
- PAX Vault.

## 7. Critical-path test cases

- Inserting or updating a user to a retired email fails, through both the
  TypeScript and the Python models, and a lifted email succeeds (AC-21,
  AC-23).

## 8. Observability

- The Slackbot logs `slack.identity.member_refused` for such a member, with the
  workspace and API status, never the email. It does so on every run of the
  hourly sync.
- The trigger's refusal carries SQLSTATE `F3R01` (`RETIRED_EMAIL_SQLSTATE` in
  `@acme/db`) and no email.
