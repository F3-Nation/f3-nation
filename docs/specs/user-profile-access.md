# User profile and PII access

> Human designer: Tackle (@taterhead247)

## 1. Summary

Org editors and admins manage other users through the `user` API and the admin
app's user editor. Permission to edit another user's profile or read their PII
follows the user's **home region**. A role on another org grants its admins
neither permission, because admins can give anyone a role on their org.
Slack workspace and member IDs are non-PII identifiers available to anyone
who can look up the user by ID.

Terms used below:

- **Profile**: every field of a user other than their roles.
- **PII**: email, email-verified date, phone, and the emergency contact name,
  phone and notes.
- **Profile editor** of a user: an editor or admin of the user's home region or
  of an org above it. For a user with no home region: an editor or admin of the
  nation.

## 2. Context & links

- Apps affected: api, admin, me, slackbot.
- Key code: [`packages/api/src/lib/user.ts`](../../packages/api/src/lib/user.ts),
  [`packages/api/src/router/user.ts`](../../packages/api/src/router/user.ts),
  [`packages/api/src/router/me/index.ts`](../../packages/api/src/router/me/index.ts),
  [`apps/admin/src/app/_components/modal/user-editor-config.ts`](../../apps/admin/src/app/_components/modal/user-editor-config.ts).

## 3. User stories

- As a region editor or admin, I want to correct the profile and contact details
  of users homed in my region so that my region's records stay accurate.
- As an org admin, I want to grant or remove a role on my org for any user so
  that I can staff it.
- As a user, I want my contact details visible only to the people who run my
  home region so that taking a role elsewhere does not share them.
- As an integration, I want a user's Slack workspace and member IDs so that I
  can mention them in the right workspace.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN a caller who is a profile editor of a user WHEN they change
  the user's profile other than their email through `user.crupdate` THEN the
  change is saved and the response includes the user's PII.
- **AC-2** — GIVEN a caller who is neither the user nor a profile editor WHEN
  they send a profile field with a changed value THEN the call fails with
  `UNAUTHORIZED` and nothing is written, roles included.
- **AC-3** — GIVEN a caller who is not a profile editor but is an admin of an
  org WHEN they grant or remove the user's role on that org and resend the
  profile unchanged THEN the role change is saved and the response has no PII.
- **AC-4** — GIVEN a user with no home region who holds a role on the caller's
  org WHEN the caller, who is not a nation editor or admin, sets the user's home
  region or changes their email THEN the call fails with `UNAUTHORIZED`.
- **AC-5** — GIVEN `user.byId` or `user.byEmail` with `includePii` WHEN the
  caller is a profile editor THEN PII is returned and `includePii` is `true`;
  otherwise `includePii` is `false` and no PII is returned, except that
  `user.byEmail` always returns the email that was searched for.
- **AC-6** — GIVEN `user.byOrgs` with `includePii` WHEN the caller is an admin
  of every requested org THEN PII is returned only for users homed in a
  requested org or an org below one (for every user when the nation is
  requested), and each user's `piiVisible` says whether their PII is included.
- **AC-7** — GIVEN a user list WHEN the caller searches by part of an email, or
  sorts by email or phone, THEN the search and the ordering use only the rows
  whose PII the caller is shown. Searching for a whole email address finds its
  user in any row.
- **AC-8** — GIVEN the admin app's user editor WHEN the signed-in admin is not a
  profile editor of the user THEN the profile fields are locked and the roles
  the admin may grant stay editable.
- **AC-9** — GIVEN the admin app's "my users" table WHEN a row's `piiVisible` is
  `false` THEN its email and phone cells read "Hidden".
- **AC-10** — GIVEN an API key whose act-for-users grant is on F3 Nation WHEN it
  calls `me.updateProfile` on behalf of a member THEN only that member's own
  row changes and audit history records the member as `changed_by`. GIVEN a
  key with no act-for-users grant calling on behalf of a member, THEN the call
  fails with `ACTING_USER_NOT_ALLOWED`; GIVEN a key calling as itself or one
  whose act-for-users grant is on a region, THEN the call fails with
  `UNAUTHORIZED`. In all refused cases nothing is written.
- **AC-11** — GIVEN an authorized `user.byId` request WHEN `includeSlackIds`
  is omitted or false THEN the response omits `user.slackUsers` and the
  lookup does not read `slack_users`.
- **AC-12** — GIVEN an existing user WHEN `includeSlackIds` is true THEN one
  additional query selects only the linked workspace and member IDs for that
  user. `user.slackUsers` lists every qualifying `{ slackTeamId, slackUserId }`
  pair in ascending order by team ID then member ID, including distinct accounts
  in one workspace and accounts in workspaces without a region mapping.
- **AC-13** — GIVEN `includeSlackIds=true` WHEN a row is marked as a bot or
  its member ID is `USLACKBOT` THEN it is excluded. An existing user with no
  qualifying accounts has `slackUsers: []`.
- **AC-14** — GIVEN `includeSlackIds=true` WHEN the user is missing THEN
  `user` is `null` and the lookup does not read `slack_users`.
- **AC-15** — GIVEN an authorized caller WHEN they request Slack IDs across
  regions THEN the same IDs are returned regardless of `includePii` and
  profile editor status. AC-5 still governs the user's PII.
- **AC-16** — GIVEN an authorized caller WHEN they supply `includeSlackIds`
  THEN REST accepts `true`, `1`, `false` and `0`, RPC accepts native booleans,
  and an invalid value fails with `BAD_REQUEST`.

## 5. Roles & authorization (RBAC)

Every procedure here except `me.updateProfile` is an `editorProcedure` or
`adminProcedure`, which proves only a role on some org; the per-user checks are
below. `me.updateProfile` is a personal endpoint that only ever changes the
caller's own row (AC-10).

| Action                                                                                                           | Allowed                                                                                                                                                                                                                                        | Explicitly denied                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Edit another user's profile (`user.crupdate`)                                                                    | Profile editors of that user                                                                                                                                                                                                                   | Editors and admins of any other org, including one the user holds a role on                                                             |
| Change an existing user's email                                                                                  | Nation admins, their own email included                                                                                                                                                                                                        | Everyone else, including profile editors and the user                                                                                   |
| Edit your own profile, PII excluded (`user.crupdate`)                                                            | The signed-in user                                                                                                                                                                                                                             | An API key, which never counts as its owner                                                                                             |
| Edit your own profile (`me.updateProfile`); a changed home region must be an active region with active ancestors | The signed-in user; an API key acting for that user whose act-for-users grant is on F3 Nation                                                                                                                                                  | Any other API key, including one whose act-for-users grant is on a region                                                               |
| Set a user's home region                                                                                         | A profile editor who is also an editor or admin of the new region; an admin of the user's current home region or an org above it, for any active region with active ancestors ([home-region corrections](admin-user-home-region.md)); the user | A profile editor with no role over the new region who is not an admin of the current one                                                |
| Read a user's PII (`user.byId`, `user.byEmail`, `crupdate` response)                                             | Profile editors of that user                                                                                                                                                                                                                   | Everyone else, including admins of an org the user holds a role on                                                                      |
| Read linked Slack IDs (`user.byId`)                                                                              | Users and API keys with an editor or admin role on any org, regardless of the target's home region                                                                                                                                             | Anonymous callers, users without either role and keys without either grant (`UNAUTHORIZED`)                                             |
| Read PII in `user.byOrgs`                                                                                        | An admin of every requested org, for users homed in those orgs or below them, and for every matched user when the nation is requested                                                                                                          | Editors; an admin of only some of the requested orgs; any caller, for users matched only through a role, unless the nation is requested |
| Read PII in `user.all`                                                                                           | Nation admins                                                                                                                                                                                                                                  | Everyone else                                                                                                                           |
| Grant or remove a user's role on an org                                                                          | Admins of that org or an org above it, whatever the user's home region                                                                                                                                                                         | Editors; admins of orgs that are neither that org nor above it                                                                          |

## 6. Out of scope / non-goals

- A user reading their own PII (`me.profile`) or removing their own roles and
  positions (`me.deleteRole`, `me.deletePosition`).
- Assigning a home region to users who have none. The scheduled
  [home-region backfill](home-region-backfill.md) does it when attendance or a
  Slack workspace names a region; nation editors and admins handle the rest.

## 7. Critical-path test cases

- An org admin grants a role to a user homed elsewhere: the role is saved, no
  PII comes back, and a later email change is refused.
- A region editor edits the profile and phone of a user homed in their region.
- A nation admin edits a user with no home region; a region admin cannot.
- An editor requests both Slack IDs and PII for a user homed in an unrelated
  region. The response includes the linked IDs and withholds PII.

## 8. Observability

- No events are specific to this rule. A refused write returns `UNAUTHORIZED`
  with a message that says whether the profile, the PII, the home region or a
  role was refused.
