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
  The merge itself is
  [`packages/api/src/lib/account-merge.ts`](../../packages/api/src/lib/account-merge.ts),
  and its endpoints are in
  [`packages/api/src/router/account-merge.ts`](../../packages/api/src/router/account-merge.ts).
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

### Merging

- **AC-18** — GIVEN a completed merge THEN attendance, roles, positions,
  achievements, API keys and expansion requests from the old accounts are on
  the kept account. Where both accounts held the same item, one copy is kept,
  and the higher of Q, Co-Q or PAX credit for the same event is kept. Where
  several old accounts held it, the earliest award or expansion request moves.
  Preferences and sent reminders move too: the kept account's preference wins,
  then the one an old account changed last.
  Old Slack identities are linked to the kept account, not deleted, and the
  sign-in clients an old account registered become the kept account's. Old
  sign-in accounts, sessions, OAuth codes, tokens and consents, and Strava
  connections are deleted, no profile field is copied, the old accounts are deleted, and no
  row references them. Another user's profile that names an old account as who
  brought him or as his battle buddy names the kept account. A profile saved
  after the merge from a form opened before it can still name the old account,
  as it can any deleted account.
- **AC-19** — GIVEN a completed merge THEN each old email is retired against
  the kept account, as is every email retired earlier against an old account.
  An old account stored with spaces around its email is matched by the trimmed
  email, and that is the email retired. The kept account's email is stored
  without those spaces too, so signing in finds it, and nothing merges when
  another account already has it.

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
- **AC-23** — GIVEN a retired email WHEN it is lifted THEN a user can be
  created with it again.

### Nation admin

- **AC-27** — The caller must verify nation-admin access before recording an
  override, clearing a decline or lifting a retirement. The database requires
  an existing user ID, a non-blank reason and a timestamp when recording the
  action. Deleting the actor's account clears the ID but preserves the reason
  and timestamp. Merging it moves the ID to the kept account, because that is
  the same person.
- **AC-28** — GIVEN a nation admin WHEN they call the direct-merge endpoint
  with a kept email, one to five old emails and a reason THEN it returns the
  summary without changes, naming each profile field that would be lost, or,
  when asked to commit, merges under AC-18 and AC-19 and stores the merge as a completed request with the admin and reason
  on each old email. The merge is one transaction: any failure, or a result
  that differs from the summary, leaves nothing changed. It is refused while an
  old account is linked to a Slack identity or a Slack identity has its email,
  while an old account has an open request of its own, while another open request
  has proven the old or the kept account's email, and when an old account is the admin's own. The
  summary is refused for the same reasons. A retired email finds no account, so
  repeating a call that already merged changes nothing. The caller's role is read from the
  database on each call, so someone who has lost it since signing in is refused.
  Committing also needs an `Authorization` header, which a browser won't send
  for another site, so none can trigger a merge with the admin's cookie. The
  caller is resolved as on every other endpoint: when a valid session cookie is
  sent too, the cookie's user is the admin the merge is recorded with.

## 5. Roles & authorization (RBAC)

The database enforces AC-21 for every writer, including the Slackbot's own
SQL, so no app can bypass it.

| Action                                                                         | Allowed                                          | Explicitly denied                |
| ------------------------------------------------------------------------------ | ------------------------------------------------ | -------------------------------- |
| Direct merge                                                                   | Signed-in nation admins (`nationAdminProcedure`) | Everyone else, API keys included |
| Insert a user, or change a user's email, to a retired email that is not lifted | Nobody                                           | Every database role the apps use |

## 6. Out of scope / non-goals

- Copying profile fields from an old account.
- Merging into an email that has no account: the PAX registers it first.
- A background job: expiry is checked when a request is read.
- PAX Vault.

## 7. Critical-path test cases

- Inserting or updating a user to a retired email fails, through both the
  TypeScript and the Python models, and a lifted email succeeds (AC-21,
  AC-23).
- Attendance, roles, positions, awards and expansion requests held by several
  accounts merge with the best credit kept, and every column that references a
  user is accounted for (AC-18).
- A merge the database refuses changes nothing (AC-28).

## 8. Observability

- The trigger's refusal carries SQLSTATE `F3R01` (`RETIRED_EMAIL_SQLSTATE` in
  `@acme/db`) and no email.
- `api.account_merge.completed` and `api.account_merge.failed` carry account and
  admin IDs, never emails. Completion adds the request ID. Failure adds the
  error name and, when there is one, the Postgres code and constraint.
