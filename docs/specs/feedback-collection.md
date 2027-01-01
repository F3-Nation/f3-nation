# Feedback collection

> Human designer: Tackle (@taterhead247)

## 1. Summary

People using F3's apps can report a problem, share an idea or ask a question
without a GitHub account. An app sends the message to the API, which creates a
ticket where F3 tech support works and says truthfully whether that worked.
The apps don't know which tool holds the tickets, so it can change without
changing them.

## 2. Context & links

- App(s) affected: api
- Key code:
  - Endpoint: [`router/feedback.ts`](../../packages/api/src/router/feedback.ts)
  - Input and output: [`validators/src/feedback.ts`](../../packages/validators/src/feedback.ts)
  - Confirmation email: [`lib/feedback/confirmation.ts`](../../packages/api/src/lib/feedback/confirmation.ts)
  - Destination interface and implementations:
    [`lib/feedback`](../../packages/api/src/lib/feedback/destination.ts)
  - Settings: [`feedback-config.ts`](../../packages/api/src/feedback-config.ts)

F3's database holds no copy of the feedback. The ticket is F3's record, so how
long it is kept is up to the tool that holds it. The sender may also have a copy
by email, which deleting the ticket doesn't remove.

## 3. User stories

- As a signed-in person, I want to send feedback from the app I'm using so that
  I don't need another account to be heard.
- As a sender, I want to know whether my message arrived so that I can send it
  again if it didn't.
- As a sender, I want a copy of what I wrote and a reference I can quote.
- As the owner of a site that uses the API, I want to pass on feedback with my
  API key.
- As F3 tech support, I want to find out who sent a ticket without their
  contact details being public.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN a signed-in person WHEN they submit feedback THEN one ticket
  is created and the response holds its reference, and its link when it has
  one.
- **AC-2** — GIVEN an API key WHEN it submits without a contact email THEN the
  call fails with `BAD_REQUEST` and no ticket is created. GIVEN a signed-in
  person WHEN they send a contact email THEN the same happens, because their
  account already identifies them.
- **AC-3** — GIVEN a caller with no valid credential, an API key with no role
  that grants access, or an API key naming an acting user WHEN they submit THEN
  the call is refused and no ticket is created. A call with no `client` header
  is refused too, with `BAD_REQUEST` when the caller is signed in, so that
  another site can't post a form to the API as them. Admin's proxy, which adds
  that header, refuses a write that didn't come from Admin.
- **AC-4** — GIVEN a message that is blank or over 5,000 characters WHEN it is
  submitted THEN the call fails with `BAD_REQUEST` and no ticket is created.
- **AC-5** — GIVEN a person or API key with 10 submissions in the last hour
  WHEN they submit again THEN the call fails with `TOO_MANY_REQUESTS`. Attempts
  that failed at the destination count too. Each running API instance counts
  separately.
- **AC-6** — The response is a success only when the destination confirmed the
  ticket. It is `BAD_GATEWAY` when no ticket was created, `GATEWAY_TIMEOUT`
  when one may have been, and `SERVICE_UNAVAILABLE` when no destination is set.
- **AC-7** — GIVEN the destination is GitHub WHEN an issue is created THEN it
  shows the F3 user ID, linked to that person's page in Admin, or the API key's
  ID. It never holds the account's name or email, or the contact email, so
  support reaches an API key's sender through the key's owner.
- **AC-8** — GIVEN the destination is GitHub WHEN an issue is created THEN the
  message appears as plain text in which mentions, issue references, links and
  images have no effect, and recognizable email addresses and phone numbers are
  removed. For every destination, the page has no query string or fragment.
- **AC-9** — GIVEN the destination is GitHub WHEN an issue is created THEN it
  has the `feedback` label, and the app's own label when the app is `map`,
  `admin` or `me`.
- **AC-10** — The API doesn't start with the local stand-in in production, with
  an unknown destination, or with GitHub chosen and any of its settings missing
  or malformed.

- **AC-11** — GIVEN a ticket was created and the email can be sent WHEN the API answers THEN it has
  emailed the type, message, reference and any link to the account email of a
  signed-in person, as their session carries it, or to an API key's contact
  email, and `emailSent` is true.
  No email is sent when there is no ticket.
- **AC-12** — GIVEN the email fails, or takes more than 5 seconds, WHEN the
  ticket exists THEN the submission still succeeds with `emailSent` false. A
  send that timed out may still arrive.
- **AC-13** — GIVEN Staging WHEN the account email or contact email isn't
  `dev.staging-email-sink+<n>@f3nation.com`, with `<n>` a whole number above 0,
  THEN the call fails with `BAD_REQUEST`, the error names that form, and no
  ticket or email is created.

## 5. Roles & authorization (RBAC)

`feedback.submit` uses `protectedProcedure`. It reads and changes no F3
resource, so there is no per-org check.

| Action          | Allowed                                                       | Explicitly denied                                                                        |
| --------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Submit feedback | Any signed-in person; an API key with an editor or admin role | Anonymous callers; API keys with no editor or admin role; API keys naming an acting user |

## 6. Out of scope / non-goals

- Feedback from signed-out visitors.
- Showing people the status of their feedback.
- Attachments.
- Finding every contact detail in a message. Common formats are removed. An app
  that collects feedback must tell people that the message and their F3 user ID
  may become public.
- Preventing duplicates when someone resends after `GATEWAY_TIMEOUT`.

## 7. Critical-path test cases

- A signed-in person submits and gets a reference (AC-1).
- A signed-out caller is refused (AC-3).
- An issue holds no name, account email or contact email (AC-7).

## 8. Observability

- Events/metrics emitted via `@acme/logger`:
  - `api.feedback.github_failed`: `step` (`sign_in` or `issue`) and GitHub's
    `status`, when it answered, and the submitter's `userId` or `apiKeyId`. For
    an error answer it also holds `githubRequestId`, `rateLimitRemaining` and
    `retryAfter`, which tell a rate limit from a missing permission.
  - `api.feedback.submit_failed`: an unexpected failure in a destination.
  - `api.feedback.confirmation_failed`: the ticket's `reference`, the
    submitter's `userId` or `apiKeyId`, `reason` (`timeout`, `send_failed` or
    `no_address`) and the errors' class names and the mail server's codes. A
    send that fails after timing out is logged a second time only if the
    instance is still running and has CPU, so a `timeout` with no second line
    doesn't mean the email arrived.
- None holds the message, a name or an email address.
