# ADR 0006: How a first-party app calls the API on behalf of an F3 user

- **Date:** 2026-11-15
- **Author(s):** @BigGillyStyle

## Amendments

| #   | Date       | Amended by                                      | What changed                                                                                                                                 |
| --- | ---------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 2026-12-08 | [ADR 0008](0008-positions-grant-permissions.md) | An API key acting as itself never satisfies `security.manage`, so it can't grant or remove roles or assign positions that grant permissions. |
| 2   | 2026-12-23 | [ADR 0009](0009-vanilla-oidc-provider.md)       | NextAuth is replaced by one OIDC provider, so once every app has moved to it no cookie session carries roles.                                |
| 3   | 2026-12-22 | Correction to this ADR                          | The API refuses a user who sets the Co-Q type on their own attendance unless they edit the event's org or already lead that event's roster.  |

## Context

The Slackbot is moving every change it makes to shared F3 data out of its own
database code and into the API. Some of those changes are made by a person: a
region admin edits the region or its admin list, a member edits their own
profile. For those, the API has to answer two questions the bot answers for
itself today: _is this person allowed to do this?_ and _who made this change?_

The API cannot answer either from a bot request as it stands:

- The bot authenticates with a database API key. The API resolves a key to
  the key's own role grants (`roles_x_api_keys_x_org`) and treats the key's
  owner as the session user (`getSession` in `packages/api/src/shared.ts`).
  The person in Slack never appears.
- Audit history records no actor for an API-key request: the audit context
  sets `userId` to null for API-key sessions and `source` to null for every
  request.
- Endpoints that act on "the signed-in user" (`personalUserProcedure`) reject
  API keys outright.

A person using Slack has no F3 credential to hand over. Slack authenticates
them, and the bot knows which F3 user they are from its own link between a
Slack account and an F3 user (`slack_users.user_id`), which it creates by
matching the Slack profile's email to an F3 user's email. The Auth service
issues user access tokens only through the authorization-code and
refresh-token grants, which need the person to sign in through a browser.

So the bot must tell the API which F3 user is acting, and the API must decide
how far to trust that.

Two other decisions bound this one. [ADR 0002](0002-permission-based-authorization.md)
owns what a principal may do: code checks permissions, people and keys are
granted roles per org, each role is a bundle of permissions, and grants are
checked up the org tree. The service-principals work owns how an app gets
a key of its own rather than a person's. This ADR adds only the missing piece
between them: an app acting for a person.

## Decision

**A trusted first-party app names the acting F3 user in a request header, and
the API honors it only from an API key that holds a delegation grant. The API
then authorizes the call as that user, within the limits of the app's grant,
and records the user as the actor.**

### The request

- The app sends its API key as it does today, plus an acting-user header
  carrying one F3 user id.
- The app takes that id only from its own account link for the platform
  account that the platform authenticated on the request it is handling (for
  the Slackbot, the Slack user id). It never takes it from text a person
  typed or from data that round-trips through the platform's client.
- A request with no acting-user header is the app acting as itself. ~~How it is
  authorized does not change.~~ _(see [Amendment 1](#amendments))_
  How it is attributed in audit history does: the
  app is recorded as `changed_via` once service principals give the key an app
  identity. Until then the source is null and `changed_via` stays empty (see
  "Calls with no acting user").

### Who may send it

- The right to act for users is a role granted to the API key in
  `roles_x_api_keys_x_org`, like every other key grant. Granting or removing
  that row turns delegation on or off for that key with no deploy.
- It is a dedicated role that exists only for this. It maps to one
  permission, acting for users, that no other role includes, so `admin`
  never implies it. The same exact match applies when the role is granted:
  the rule that `admin` satisfies any requested role does not let an admin
  grant it. Only a nation admin can grant it to a key, and every path that
  grants roles to people rejects it. An admin key cannot act for users unless
  it also holds this grant.
- The org the role is granted on is the delegation's scope. A delegated call
  can touch only resources at or beneath that org.
- If the acting-user header arrives with any other credential (a cookie
  session, a user access token, a key without the grant), the API rejects the
  request. It does not ignore the header and continue as the caller, because
  a misconfigured app would then make changes as itself without anyone
  noticing.

### What the API checks

Every delegated call must pass all of these:

1. The key is valid and holds the delegation grant.
2. The acting user exists and is active.
3. The procedure has opted in to delegated calls. Delegation is off by
   default, so a new endpoint is not reachable this way until someone decides
   it should be. Managing API keys and nation-admin-only procedures never opt
   in.
4. The acting user passes the procedure's normal authorization, using that
   user's own permissions, resolved from the database for this request the
   same way as for any other caller.
5. The resource is inside the delegation's scope. A procedure that acts on
   the acting user's own record, with no org to check, requires the
   delegation grant to be on the root of the org tree.

The result is the intersection: a delegated call can do what the user may do
**and** the app has been allowed to relay. When the two disagree, the call is
refused. The app's own role grants (for example, `admin` on the nation for
its scheduled jobs) add nothing to a delegated call.

On a delegated call the session is the acting user's: its id and grants are
that user's, so every authorization check, whether `permissionProcedure` and
`checkHasPermissionsOnOrg` or a role check not yet replaced by one, sees
only the acting user's grants. The session still records the calling key,
so every check that refuses API keys (key management first) keeps refusing
it, and each check that treats a key as never "self" states whether a
delegated call counts as the acting user acting on their own record.

### Rules the app enforces that the API does not

An app that decides who may act can hold rules the API has no way to
express. The Slackbot has these:

- A user who holds the Site Q position on any AO in a region may do what a
  region admin does to that region's calendar, preblasts and backblasts:
  assign a Q, close or reopen an event, and edit someone else's preblast or
  backblast.
- The Q of an event may manage it: change the event's properties (its
  location and event tags among them), add people to or remove them from its
  preblast and backblast, and add or remove Co-Qs.
- A Co-Q has the same access as the Q. That includes removing themselves as
  Co-Q, adding other Co-Qs, and removing the Q to become the Q themselves.
- Any user may create an event, but can manage it afterwards only by signing
  up as its Q.

A delegated call carries only what the API knows about the acting user, so
it would refuse these people. Each such rule moves into the API, as
permissions that a position grants or as a check on the procedure, before
the action it governs moves to a delegated call. Until then the action stays
under the app's own grant and the app keeps enforcing the rule. Whether a
rule keeps its current reach when it moves (a Site Q of one AO acting across
the whole region) is decided with the rule, not here.

~~One rule runs the other way.~~ _(see [Amendment 3](#amendments))_ The Slackbot does not let a user make
themselves a Co-Q, but the API does: a user may add the Co-Q type to their
own attendance. _(see [Amendment 3](#amendments))_ ~~That check moves into the API before Co-Q sign-ups move to
delegated calls, or a delegated call would allow what the app refuses.~~
_(see [Amendment 3](#amendments))_

A user's own attendance needs no rule to move. The API already lets any
user HC or un-HC an event and sign up as its Q when it has none, and it
refuses a second Q.

### Audit history

- `changed_by` is the acting user.
- `changed_via` is the calling app, taken from the key's own record and never
  from a request header. Until service principals give the key an app
  identity, there is nothing trusted to record, so `changed_via` stays empty.
- A call with no acting user records no person. It must not fall back to the
  key's owner: that would name someone who did nothing.

Each delegated call is also logged with the key id, the acting user id and
the procedure, so use of the grant can be reviewed.

### Calls with no acting user

Scheduled jobs and other work the app does on its own (awarding
achievements, filling in missing home regions, creating a user the first
time someone appears in a workspace) send no acting-user header. They are
authorized by the key's own role grants _(see
[Amendment 1](#amendments))_, as today, and audit history records no person.
It names the app once service principals give the key an app identity.

### Other first-party clients

A mobile app or a web app does not use delegation. The person signs in to the
Auth service on their own device and the client sends that person's access
token, which the API already accepts. Delegation is only for a surface where
another platform authenticates the person and no F3 credential can be
presented. A second such app would get its own key and its own grant.

### What waits for this

Until delegation is built, these Slackbot changes stay where they are,
because moving them would either lose the person's identity or require
giving the bot's key the right to do them for anyone:

- granting or removing admin roles, and editing a region's details;
- creating a region and granting its first admin;
- a member's edits to their own profile and home region.

Changes the bot already makes through the API under its own grant (such as
attendance and event changes) keep working without it. They should move to
delegated calls afterwards so audit history names the person, each one once
the API can express every rule that governs it.

### Dependencies

- **ADR 0002** defines permissions, roles and org scoping. This ADR adds one
  role and the one permission it maps to, and reuses the rest.
- **Service principals** make the bot's key belong to the app instead of a
  volunteer, and give `changed_via` a name that can be trusted. Delegation
  can be built on today's person-owned key; it does not wait for that work,
  but it is only fully attributable once it lands.

## Alternatives considered

- **The app gets a short-lived token for the user from the Auth service**
  (a token-exchange grant). The API would need no new path: it already
  accepts user access tokens and attributes them. Rejected because it buys
  less than it costs. The bot would still be vouching for the user with
  nothing from the user themself, so its credential could mint a token for
  anyone, which is the same trust as the header. In exchange, the Auth
  service gains a new grant type on a sign-in stack that is mid-migration,
  the bot gains a second network dependency inside Slack's three-second
  acknowledgement window, and it must cache tokens per user. Worth revisiting
  if the Auth service gains token exchange for another reason.
- **Leave authorization in the app; the API trusts the app.** The bot keeps
  deciding who may do what and calls the API with a key powerful enough for
  all of it. Rejected: it keeps a second copy of every permission rule in
  Python, which is the problem being solved, and the API still cannot say who
  made a change. Passing the user id for audit only, without authorizing as
  that user, would make the audit trail look more trustworthy than the
  enforcement behind it.
- **Each person links their Slack account by signing in to F3 once**, and the
  bot stores a refresh token per person. This is the only option where the
  user presents proof. Rejected because every member of every workspace would
  have to complete a sign-in before the bot worked for them, and the bot
  would hold a long-lived credential for each of them.
- **A request signed by the app with its own key pair** in place of a bearer
  key plus header. Same trust as the chosen design with replay protection
  added, at the cost of key distribution and a verifier the API does not
  have. Not worth it while F3 operates both the app and the API and they talk
  over TLS.

## Consequences

**Better:**

- One copy of each permission rule. Each of the Slackbot's own admin checks
  can be deleted once the change it guards moves and the API expresses the
  rule it enforces.
- Audit history names the person who acted and the app they used.
- Turning delegation off for an app is one row, with no deploy.
- A new endpoint cannot be reached through delegation by accident.

**Accepted risks:**

- **The key is as powerful as the most privileged user it can name**, on the
  procedures that opt in. Anyone holding the bot's key and able to reach the
  API can act as any admin within the delegation's scope. The Slackbot needs
  self-record procedures (profile and home-region edits), so its grant sits
  on the nation and its scope is every org: for it, the scope check narrows
  nothing, and naming a nation admin reaches every region. This is narrower
  than today, where the bot writes to the database directly, but it is the
  reason the opt-in list, the exact-match role and the exclusion of key
  management and nation-admin procedures are part of the decision and not
  implementation detail.
- **The API cannot verify the app's claim about who is acting.** Its trust is
  capped by the app's account link, which rests on a Slack profile email
  matching an F3 user's email. A weakness in how that link is made becomes a
  way to act as someone else through the API. Strengthening the link (for
  example, confirming it by email before it can be used for a user who holds
  roles) is separate work, and it matters more once this exists.
- **Role changes apply at once** for delegated calls, because the user's
  grants are read per request. ~~That differs from cookie sessions, which keep
  the roles read at sign-in until the session is refreshed or the person
  signs in again.~~ (see [Amendment 2](#amendments))
- **Two more things to keep correct on every delegated endpoint:** the opt-in
  and the scope check. An endpoint that opts in but checks only "has the role
  on some org" lets a region admin act outside their region through the bot,
  exactly as it would through any other client.

**Watch for:**

- A caller that sets the acting-user header for a scheduled job to make audit
  history look complete. A job has no acting user.
- Pressure to honor the header from user sessions "for support". That is
  impersonation by people, a different decision with different safeguards.
