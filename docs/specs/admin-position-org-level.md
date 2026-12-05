# Position organization levels

> Human designer: Michael (@michaeldpotter)

## 1. Summary

Editors can clear a position's Org Level to All without changing the
Organization that owns the position. All makes the position applicable at
any organization level; ownership still controls who can edit it.

## 2. Context & links

- Apps affected: admin, shared API.
- Key code: [position editor](../../apps/admin/src/app/_components/modal/admin-positions-modal.tsx)
  and [position router](../../packages/api/src/router/position.ts).

## 3. User stories

- As an editor, I want to remove a position's level restriction without
  changing its owning organization.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — Clearing Org Level displays All and saves `orgType: null`.
- **AC-2** — Clearing the level preserves the selected Organization and its
  displayed name, including while organization options load.
- **AC-3** — An editor on the owning organization can clear the level; an
  editor of another organization receives `UNAUTHORIZED` and changes no data.
- **AC-4** — Clearing a national position requires editor access on Nation through
  the API; the editor UI requires a nation administrator.
- **AC-5** — Only nation administrators see the Nation level and the
  Organization clear control.
- **AC-6** — Restoring the concrete level selected immediately before clearing
  preserves Organization only if it matches its value at clear time. Selecting a different
  concrete level, or restoring after changing Organization, clears Organization.

## 5. Roles & authorization (RBAC)

| Action                            | Allowed                                                          | Explicitly denied                  |
| --------------------------------- | ---------------------------------------------------------------- | ---------------------------------- |
| Clear a scoped position's level   | Editor on its current organization                               | Editors of unrelated organizations |
| Clear a national position's level | Editor on Nation through the API; nation administrator in the UI | Editors without Nation access      |

The `position.crupdate` current-organization check applies to level changes.
Clearing a level does not rescope ownership or bypass destination checks.

## 6. Out of scope / non-goals

- Changing permissions, database schema, or shared select defaults.

## 7. Critical-path test cases

- Clear a region position's level and save; its organization stays selected
  and persisted while the level becomes null.
- Clear and restore the same level without changing Organization; ownership stays.
- Change Organization while the level is All, then restore the old level;
  Organization clears rather than retaining the new selection under that level.
- Select a different concrete level and verify Organization clears.
- Reject unrelated-org and non-Nation edits without mutating the position.

## 8. Observability

No additional events or metrics are emitted.
