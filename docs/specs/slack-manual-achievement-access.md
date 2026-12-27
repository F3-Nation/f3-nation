# Manual achievement access in Slack

> Human designer: Chubbs (@michaeldpotter)

## 1. Summary

Only an admin of the awarding region can give an achievement by hand in Slack.
An open form is not proof of permission: the role or Slack account link can change.

## 2. Context & links

The Slackbot [award handlers](../../apps/slackbot/features/achievements.py) use
[region admins and their workspace identities](../../apps/slackbot/utilities/database/special_queries.py)
to check the person making the request, not the recipients.

## 3. User stories

- As a region admin, I can recognize a visiting PAX who already has an F3 account without
  changing his home region.
- As a member, I can trust that another region's admins cannot give awards on my region's behalf.

## 4. Acceptance criteria

- **AC-1** — In a region enabled for achievements, both `/tag-achievement` and
  the Tag an Achievement shortcut show the form only to a current region admin.
- **AC-2** — If the submitter loses the role or linked identity, or their F3
  account is deactivated after opening the form, submission is refused.
- **AC-3** — A valid submission accepts active regional or nationwide achievements
  and announces awards according to the region's settings.
- **AC-4** — A missing, inactive or foreign regional achievement is refused,
  both before and after recipient lookup.
- **AC-5** — Refusal saves no awards and announces nothing. Slackbot explains
  the refusal privately to the requester when it can reach them.
- **AC-6** — If a selected PAX already holds the award for the period, Slackbot
  refuses the whole batch and privately identifies the existing holders.
- **AC-7** — A workspace mismatch triggers a settings refresh and a private
  request to reopen the form.

## 5. Roles & authorization (RBAC)

Both opening and submitting require a Slack identity linked in the workspace to
an active F3 user with the admin role on the configured region. Slackbot
checks the stored workspace settings on each request, refuses a mismatch with
the cached region and uses the stored announcement settings. Before saving,
it checks the workspace binding under a shared row lock. A reassignment that
commits first prevents the award; otherwise it waits for the entire batch to
commit or roll back. Slack delivery happens after the transaction ends.

Membership, an admin role elsewhere and `ALL_USERS_ARE_ADMINS` do not grant access.
If the bot cannot verify access, it refuses the request.

## 6. Out of scope / non-goals

Automatic qualification, existing awards, achievement setup and award periods.

## 7. Critical-path test cases

[Handler tests](../../apps/slackbot/tests/features/test_achievements.py) exercise
both entry points, revoked access, cross-region attempts and authorized submissions.

## 8. Observability

A private refusal distinguishes denied access from a successful award without
disclosing the region's admin list.
