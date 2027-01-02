# ADR 0008: Positions grant permissions alongside roles

- **Date:** 2026-11-25
- **Author(s):** @taterhead247

## Amendments

| #   | Date       | Amended by                                  | What changed                                                                                                      |
| --- | ---------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1   | 2027-01-02 | [ADR 0012](0012-first-admin-of-a-region.md) | A member of a connected Slack workspace may take the admin role on a region with none, without `security.manage`. |

## Context

[ADR 0002](0002-permission-based-authorization.md) decided that **code checks
permissions; humans are granted roles.** An endpoint asks "may this caller
`messages.send` on this org?", and a map in code says which permissions each
role includes. Roles are granted per org and checked up the org tree.

F3 also has **positions**: jobs a person holds in F3. A position is defined
either by the nation, for every org, or by one org for its own use, and a
person holds it on an org. Nothing in the API's authorization reads positions.

The Slack bot does. It gives people who hold the Site Q position, and the Q
and Co-Qs of an event, access the API has no way to express. As the bot's
changes move into the API and are made as the person acting in Slack
([ADR 0006](0006-first-party-app-acts-for-a-user.md)), the API has to enforce
that access itself, or those people lose it.

With roles alone, a role has to stand in for a position: grant a role to
everyone who holds the position, by hand or automatically, or add a role named
after it. Either way an org keeps two records of one fact in step.

The two words mean different things and should stay that way. A **role** is a
term of this codebase: a named bundle of permissions an admin grants. A
**position** is something a person does in the F3 world.

Giving someone permissions is a security change, and the API treats such
changes unevenly. Managing API keys refuses every call made with a key.
Granting a role does not: a key acting as itself may grant any role its own
grants allow, so an app that holds `admin` on the nation can make anyone an
admin of any org. Only the app's own checks stand in the way, and audit history
records no person. Once positions grant permissions, assigning one is the
same kind of change.

## Decision

**Endpoints keep checking only permissions. Positions become a second source
of permissions, mapped in code the same way roles are.** For each call, the
API gathers the caller's role grants and, when the caller is a person, the
positions they hold, turns each into the permissions it includes on the org it
is held on, and checks the requested permission against that set with the
existing walk up the org tree. No endpoint asks for a role or a position by
name.

- A person, however they are signed in and including the acting user of a
  delegated call, gets permissions from their roles and their positions. An
  API key acting as itself holds no positions.
- A permission from a position covers the org the position is held on and
  everything beneath it, as a role grant does. A position with an org type
  grants nothing when it is held on an org of another type.
- Position assignments are read on each request, not carried in the session
  token, so assigning or removing a position takes effect on the caller's next
  request.
- The map identifies a position by a fixed id that the nation's seed gives it
  in every environment, never by its name. Names can be edited, and any org
  can define a position of its own with the same name as a nation one.
- The map also fixes the org type each mapped position grants permissions on.
  Authorization never reads the position's editable org type, so editing a
  position's definition cannot change what holding it grants.
- Giving or taking away permissions, by granting or removing a role or by
  assigning or removing a position that grants permissions, requires
  `security.manage` on the org, checked against a person: the signed-in
  caller, or the acting user of a delegated call. _(see [Amendment 1](#amendments))_ An API key acting as itself
  never satisfies it, whatever roles it holds, so no app's own grants stand
  in for a person's. Managing API keys stays closed to every call made with a
  key, delegated or not. This narrows
  [ADR 0006](0006-first-party-app-acts-for-a-user.md)'s rule that a call with
  no acting user is authorized by the key's own role grants.
- The rule covers every call that removes another person's roles or
  permission-granting positions, including one that does so as part of a
  larger change, such as deleting an account.
- A person may always remove their own role or position without
  `security.manage`: doing so takes away only their own permissions.

Access that follows from a person's place on one event instance, such as
being its Q or a Co-Q, is not a position and is not in the map. The endpoints
that change event instances and attendance check those rules in code: a call
passes when the caller has the permission on the event's org or one of those
rules allows it.

## Alternatives considered

- **Hard-wire an exception for the Slack bot**, so its calls skip the
  permission check where the bot's own rules apply. Rejected: the API would
  hold a second, unreviewed set of rules that only one app gets, and the
  mobile app would have none of them.
- **Grant a role to everyone who holds a position**, by hand or automatically
  when the position is assigned. Rejected: regions must keep the role and the
  position in step, and a job at one AO becomes rights over whatever org the
  role is granted on. An automatic grant also has to decide what to remove
  when the position ends and the person held the role anyway.
- **A role named after a position.** Rejected: a role that means the same as a
  position is two records of one fact, and the two drift apart.
- **Let endpoints check a permission _or_ a position.** Rejected: every
  endpoint would have to know which positions matter to it, which is the
  role-name check ADR 0002 removed, under a different name.
- **A `positions_x_permissions` table.** Rejected for the reasons ADR 0002
  gives for leaving `roles_x_permissions` unused: a code map is type-checked,
  reviewed and the same in every environment, and nobody needs to change it
  at runtime.
- **Find mapped positions by name.** Rejected: an org can name its own
  position "Site Q", and a rename would silently take the permissions away.
- **Require a person only for positions.** Rejected: a role grant gives at
  least as much as a position, so an app could still give through a role what
  it may not give through a position.
- **Let a key's own grants authorize giving permissions.** Rejected: the only
  check on who may give permissions would be each app's own, one mistake
  there would let anyone give themselves access, and audit history would
  record no person.

## Consequences

**Better:**

- Endpoints still know only permissions. Adding what a position allows is one
  entry in a map, the same as for a role.
- An org records a position once, and that record is what gives the access.
- The Slack bot's position and Q rules can be deleted once the actions they
  govern move to the API, and the mobile app gets the same rules from the
  same place.
- Every change to who holds permissions names the person who made it, and no
  app's own checks decide who may give permissions.

**Accepted risks and changes in behavior:**

- **Access follows the position records.** A person missing from the records
  loses access the Slack bot gives them today, and a person left in them
  keeps it.
- **A position grants nothing above the org it is held on.** Where the Slack
  bot gives someone reach across a region because of a position they hold on
  one AO, the API gives them only that AO. A region that wants the wider reach
  grants a role on the region.
- **Giving permissions needs a person who holds `security.manage`.**
  _(see [Amendment 1](#amendments))_ Someone
  who assigns permission-granting positions today without it needs an admin
  to do it. An app that grants roles or assigns such positions as itself must
  first move those calls to calls made on behalf of the person, and the Slack
  bot's SLT form makes that move before any position in the map grants
  permissions.
- **One more query per call** for a person: their position assignments.
- **The fixed position ids are a coupling** between the seed migration and the
  code map. Changing either means changing both. The same holds for a mapped
  position's org type: the map's value is what grants permissions, so the
  seeded row should match it.
