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
  the Slack check is
  [`packages/api/src/lib/account-merge-slack.ts`](../../packages/api/src/lib/account-merge-slack.ts),
  requests, codes and declines are in
  [`packages/api/src/lib/account-merge-requests.ts`](../../packages/api/src/lib/account-merge-requests.ts),
  what nation admins do is in
  [`packages/api/src/lib/account-merge-admin.ts`](../../packages/api/src/lib/account-merge-admin.ts),
  and the endpoints are in
  [`packages/api/src/router/account-merge.ts`](../../packages/api/src/router/account-merge.ts).
  The requester's page is
  [`apps/me/src/app/account-merge`](../../apps/me/src/app/account-merge/page.tsx),
  and the page behind an email's "This wasn't me" link is
  [`apps/me/src/app/account-merge/decline`](../../apps/me/src/app/account-merge/decline/page.tsx).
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
- As a PAX who gets a merge code I didn't ask for, I want to stop the merge
  from the email so that nobody takes my account.
- As a PAX whose old email was merged away, I want no app to create a new
  account with it so that nobody can sign in to a second, empty account
  instead of mine.

## 4. Acceptance criteria (testable, non-contradictory)

### Requesting

A refusal below carries a machine-readable reason in the error's `data.reason`.
A request, email or link that isn't the caller's fails with `NOT_FOUND`.

- **AC-1** — GIVEN a signed-in user WHEN they submit one to five old emails
  THEN a merge request is created for their account. Each email is pinned to
  the F3 user ID that holds it at that moment, the request expires 14 days
  later, and no account data changes.
- **AC-2** — GIVEN a submission WHEN any email has no F3 user, is the
  requester's own email (case-insensitive), is already proven in another open
  request, or belongs to an account that is the kept account of another open
  request THEN the call fails with `BAD_REQUEST` and no request is created. The
  refusal shows which emails have an account, so a user gets 20 tries an hour,
  counted by each API instance. An email that another request lists but hasn't
  proven blocks nobody, because anyone can list anyone's email.
- **AC-3** — GIVEN a requester whose account's email is proven in
  another open request, or who already has an open request, WHEN they submit
  THEN the call fails with `CONFLICT` and nothing is created.
- **AC-4** — GIVEN an open request WHEN the requester reads it THEN they get
  each old email's status (awaiting code, verified, declined, override hold
  until a stated time). For the emails already proven, they also get the
  summary of what moves, what is already on the kept account, what is deleted,
  and which profile fields exist only on an old account. An email still
  awaiting its code shows nothing about its account or its Slack profiles.
- **AC-5** — GIVEN an open request WHEN the requester cancels it THEN it is
  cancelled, its codes are rejected, and its decline links show that the
  request is no longer active. Each old email that was sent a code is told.
- **AC-6** — GIVEN a request past its expiry WHEN anyone sends a code, enters
  a code or declines THEN the action is refused and the request shows as
  expired. The requester may start a new request.

### Proving ownership

- **AC-7** — GIVEN an open request WHEN the requester asks for a code for an
  old email THEN a 6-digit code is emailed to that address and to no other.
  The email names the destination email and F3 name, says that entering the
  code merges the old account into it and deletes the old account, says never
  to share the code, and has a "This wasn't me" link. The code is valid for 10
  minutes, and sending a new one invalidates the previous one. Every email
  about the same old email in a request has the same link.
- **AC-8** — GIVEN five codes already sent to one old email in the last 24
  hours, over all requests, WHEN another is requested THEN the call fails with
  `TOO_MANY_REQUESTS` and no email is sent. A code that could not be
  delivered counts too, because each code allows more guesses.
- **AC-9** — GIVEN a valid code WHEN the requester enters it from their own
  signed-in session THEN that old email is verified. The same code entered for
  a different request or from another user's session is rejected. After five
  wrong entries the code is invalid and a new one must be sent. When several
  open requests list one email, the first to prove it keeps it: a right code in
  another is refused with `CONFLICT` until that request closes. Once an old
  account is deleted, for example by another merge, its email can't be sent or
  proven with a code.
- **AC-10** — GIVEN any code or decline token THEN only its hash is stored,
  history masks the hash as `[redacted]`, or `[redacted: changed]` in the new
  snapshot when that hash changes, and no endpoint response or log line contains
  the code, the token or its hash.

### Declining

- **AC-11** — GIVEN a "This wasn't me" link WHEN it is opened THEN a page
  shows the destination email and F3 name with a Decline button, and opening
  the page alone changes nothing. It needs no sign-in: the link's token is the
  credential. The token is in the URL fragment, so no server logs it.
- **AC-12** — GIVEN that page for an open request WHEN Decline is pressed THEN
  the whole request is declined and nothing merges. One email each goes to the
  requester, the old email and the IT group (`EMAIL_IT_DESTINATIONS`). The
  decline stands even if an email fails.
- **AC-13** — GIVEN a declined old email WHEN the same requester submits a new
  request listing it THEN the call fails with `FORBIDDEN` until a nation admin
  clears the decline.

### Slack

- **AC-14** — GIVEN an open request WHEN it is created or the requester
  presses Refresh THEN the API asks Slack about each profile that is linked to
  an old account or whose stored email matches an old email, and stores the
  result. A profile is clear when Slack reports it deleted or deactivated, or
  when its email matches none of the merge's old emails. A workspace that F3's
  Slack app can't read counts as clear and is shown as "couldn't check", because
  F3 may never get access again. If it does, the retired email (AC-21) still
  stops a new account. When Slack doesn't answer, the profile is not clear.
- **AC-15** — GIVEN a Slack profile that is not clear, for an email that is
  proven, WHEN the requester reads the request THEN they get the workspace
  name, the profile's name and why it isn't clear. Refresh runs at most once a
  minute per request, and refuses sooner with `TOO_MANY_REQUESTS`.

### Merging

- **AC-16** — GIVEN an open request WHEN the requester merges it THEN it merges
  only if every old email is verified or past its override hold and every Slack
  profile is clear (AC-14). Otherwise the call fails with `PRECONDITION_FAILED`
  and names the emails that aren't proven, or else the Slack profiles that
  aren't clear. The call needs an `Authorization` header, for the reason given
  in AC-28.
- **AC-17** — GIVEN a merge WHEN it runs THEN Slack is checked again and the
  summary is computed again, and the merge is one transaction. If an old
  account no longer has the email it was listed with, nothing merges and that
  email has to be proven again, for the account that has it now. When no other
  account has it, it can't be proven, and the requester starts a new request.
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
  another account already has it. One email each goes to the kept email
  and to every old email. It says that the merge is done, what moved, that the
  old email must never be used to sign in to F3 or Slack again, and to use the
  kept email instead. The merge stands even if an email fails.
- **AC-20** — GIVEN a merge that fails THEN no account data changed, the
  request stays open and can be merged again, and the call fails with an error.
  When the connection is lost while the merge commits, the error says that it
  may have finished, and the request's status tells which.

### The page in Me

- **AC-29** — GIVEN a signed-in user WHEN they open `/account-merge` in Me THEN
  they can do every step there: list old emails, send and enter each code, see
  what each Slack workspace still needs and check it again, merge, and cancel.
  A request that is no longer open says how it ended, and a new one can be
  started.
- **AC-30** — GIVEN a proven old email WHEN the page shows the request THEN it
  lists what moves and what is a duplicate, and warns that no profile field is
  copied, naming each field that is filled in on an old account and empty on
  the kept one, and saying that where both have a value only the kept one
  stays.
- **AC-31** — GIVEN an email that isn't proven, or a Slack profile that isn't
  clear, THEN the Merge button is disabled and the page says why. Otherwise
  merging takes a second confirmation that names the accounts it deletes.
- **AC-32** — GIVEN a page on another site, or on another `*.f3nation.com`
  host, WHEN it posts to Me's merge route with the user's cookies THEN the
  route refuses it, because it accepts only `application/json`, which a
  browser won't send there without a permission Me doesn't give.
- **AC-33** — GIVEN a merge whose answer is lost WHEN the page asks again THEN
  it shows how the request ended, and never reports a finished merge as failed.
- **AC-34** — GIVEN a browser still signed in to an account that was merged away
  WHEN it opens Me's profile or merge page THEN it gets the sign-in screen.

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
- **AC-23** — GIVEN a retired email WHEN a nation admin lifts it with a reason
  THEN a user can be created with it again. The merge itself isn't undone.

### Nation admin

- **AC-24** — GIVEN a nation admin on Admin's Account Merges page THEN they see
  open, declined and expired requests with each email's status, and the emails
  that were merged away. Nobody else can load or change any of it.
- **AC-25** — GIVEN an old email awaiting a code in an open request WHEN a nation
  admin overrides it with a reason THEN it enters a 72-hour hold, and codes
  already sent stop working. Emails go to the old email, with a "This wasn't me"
  link, and to the requester. If the old email can't be told, the override isn't
  saved. A decline during the hold behaves as in AC-12. Once the hold ends, the
  email counts as verified, and the request stays open for at least seven days
  more. An email that another open request has proven or overridden can't be
  overridden.
- **AC-26** — GIVEN a declined email THEN a nation admin cannot override it, and
  can only clear the decline. The declined request stays closed, and the
  requester can list the email in a new one.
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
  that differs from the summary, leaves nothing changed. It asks Slack first
  and is refused while a Slack profile isn't clear (AC-14), while an old account
  has an open request of its own, while another open request has proven the old
  or the kept account's email, and when an old account is the admin's own. The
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

| Action                                                                         | Allowed                                                             | Explicitly denied                            |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------- | -------------------------------------------- |
| Create a request                                                               | Any signed-in user, for their own account (`personalUserProcedure`) | API keys                                     |
| Read, cancel or merge a request, send or enter a code, refresh Slack           | The signed-in requester                                             | Every other user, nation admins and API keys |
| Open or press Decline                                                          | Whoever holds the link's token (`publicProcedure`)                  | Everyone without it                          |
| Direct merge                                                                   | Signed-in nation admins (`nationAdminProcedure`)                    | Everyone else, API keys included             |
| List requests and merged-away emails, override, clear a decline, lift an email | Signed-in nation admins (`nationAdminProcedure`)                    | Everyone else, API keys included             |
| Insert a user, or change a user's email, to a retired email that is not lifted | Nobody                                                              | Every database role the apps use             |

## 6. Out of scope / non-goals

- Copying profile fields from an old account.
- Merging into an email that has no account: the PAX registers it first.
- A background job: expiry is checked when a request is read.
- PAX Vault.

## 7. Critical-path test cases

- A code entered from another user's session is rejected (AC-9).
- A merge asked for twice at once runs once, and one that fails leaves the
  request open (AC-17, AC-20).
- Decline closes the request and notifies all three recipients (AC-12).
- Two people who list each other's accounts at once get one request (AC-3).
- Inserting or updating a user to a retired email fails, through both the
  TypeScript and the Python models, and a lifted email succeeds (AC-21,
  AC-23).
- Attendance, roles, positions, awards and expansion requests held by several
  accounts merge with the best credit kept, and every column that references a
  user is accounted for (AC-18).
- A merge the database refuses changes nothing (AC-28).
- An override merges only after its hold, and a decline during the hold stops it
  (AC-25).

## 8. Observability

- The trigger's refusal carries SQLSTATE `F3R01` (`RETIRED_EMAIL_SQLSTATE` in
  `@acme/db`) and no email.
- `api.account_merge.request_created`, `code_sent`, `code_verified`,
  `code_rejected`, `cancelled` and `declined` follow a request. They carry
  user, request and email row IDs.
- `api.account_merge.override_started`, `decline_cleared` and
  `retirement_lifted` carry the admin's ID. `override_notice_failed` means the
  old email could not be told and the override was taken back.
- `api.account_merge.code_send_failed` and `api.account_merge.notice_failed`
  mean an email was not delivered to the mail server. They leave out the mail
  error, which can hold an address. `api.account_merge.notice_slow` means a
  merge was answered before its emails were sent.
- `api.account_merge.slack_check_failed` carries the workspace's Slack team ID
  and why Slack gave no answer. `api.account_merge.slack_check_errored` means
  the check at creation didn't run.
- `api.account_merge.completed` and `api.account_merge.failed` carry account and
  admin IDs, never emails. Completion adds the request ID. Failure adds the
  error name and, when there is one, the Postgres code and constraint.
