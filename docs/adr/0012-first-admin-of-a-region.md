# ADR 0012: A region with no admin gives the role to a member of its Slack workspace

- **Date:** 2027-01-02
- **Author(s):** @evanpetzoldt

## Amendments

| #   | Date | Amended by | What changed |
| --- | ---- | ---------- | ------------ |

## Context

[ADR 0008](0008-positions-grant-permissions.md) decided that giving a role
requires `security.manage` on the org, checked against a person. That leaves a
region with no admin of its own stuck: nobody in it can give the role, so
someone above the region has to step in.

The Slack bot avoids that. When a member opens its settings in a region with no
admin, it makes that member one. The person acting holds no role, so no
permission check can express this, and the bot can't be the authority either:
[ADR 0006](0006-first-party-app-acts-for-a-user.md) rules out allowing a change
because the bot is the caller.

An F3 admin approves each connection between a region and a Slack workspace.
That approval is the one decision behind the member's access to the region.

## Decision

**A person may take the admin role on a region that has no admin, without
`security.manage`, when their Slack account is in a workspace connected to that
region.** This is its own endpoint, and the API checks every condition itself:

- The call is made on behalf of a person, by an API key that may act for users,
  and the region is inside that key's scope. A key acting as itself and a person
  signed in on their own are both refused.
- The person's F3 account is active and linked to a Slack account in a workspace
  connected to the region.
- No one holds `admin` on the region itself. Admins above it don't count,
  because they are often not involved in it. The check and the grant hold the
  region's row, so two people can't both pass.
- It gives only `admin`, only on that region, and only to the person acting.

Every other way of giving a role still follows ADR 0008, including approving a
connection, which makes the requester an admin on the approver's authority.

## Alternatives considered

- **Remove the rule.** Simpler, and no exception to ADR 0008. Rejected: every
  region that loses its last admin would wait for someone above it, for a role
  the approved connection already trusts the region's members to hand out.
- **Let only the person whose connection request was approved take it.**
  Rejected: that person already gets the role at approval, and may be the one
  who left.
- **Leave the check in the bot and let its key grant the role.** Rejected: the
  key could then make anyone an admin anywhere, and history would name no one.

## Consequences

**Better:** the rule is enforced and tested in one place, and history names the
person who took the role.

**Accepted risks:**

- **Anyone in a connected workspace can become admin of a region with none**,
  by being first. Removing a region's last admin opens the role to its whole
  workspace.
- **The API trusts the bot's records** of which Slack accounts belong to which
  F3 user and which workspaces are connected to which region. A wrong link there
  can give someone the role.
