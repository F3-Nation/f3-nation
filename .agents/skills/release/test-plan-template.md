<!--
  Staging test plan issue body. Replace every {{PLACEHOLDER}}, delete every
  OPTIONAL block that does not apply, then delete all HTML comments.
-->

| App          | Staging URL                          |
| ------------ | ------------------------------------ |
| Map          | https://staging.map.f3nation.com     |
| Admin        | https://staging.admin.f3nation.com   |
| Auth         | https://staging.auth3.f3nation.com   |
| API          | https://staging.api.f3nation.com     |
| Me           | https://staging.me.f3nation.com      |
| Region Pages | https://staging.regions.f3nation.com |

<!-- Keep only rows for apps in this release. -->

**Need a test account?** Ask the Release lead by commenting here or in `#monorepo`; accounts are sent privately, never posted here.{{OPTIONAL: the roles a story needs}}
**Found a problem?** Comment on this issue (or post in `#monorepo`) with the time, the app, and what you did.<!-- Added by an edit once the release plan is filed: " It blocks the go/no-go in #{{RELEASE_PLAN_ISSUE}}." -->

<!-- OPTIONAL (Staging only, when Slackbot is in the release): -->

**Slackbot after Staging has been idle:** the first interaction may time out while the service starts. Record the time and error, wait 10 seconds, and retry the same action once. For actions that change data, retry only after confirming nothing was saved or posted; if you're unsure, report it instead. Report both outcomes, even if the retry succeeds. Flag repeated failures for investigation.

<!-- OPTIONAL (when an app with a Staging service is in the release, or the release has a migration): -->

**Start after Staging is ready:** begin only once every step before the test step in this release's release plan is checked off.

**Before you start a section,** comment its name here so two people don't take the same one. Can't tick the boxes? Comment which checks passed.

## Stories

<!-- One block per story, in the order they must run. Delete this section if there are none. -->

### {{STORY_NAME}}

~{{N}} min

{{OPTIONAL_ONE_SENTENCE_OF_CONTEXT}}

- [ ] **{{App}}:** {{action}}. {{what you should see}}.
- [ ] **{{App}}:** {{action}}. {{what you should see}}.

## Quick checks by app

<!-- One block per releasing app: its lines from smoke-checks.md, then at most 3 checks for this release. -->

### {{App}}

~{{N}} min

- [ ] {{smoke check}}
- [ ] {{this release's check}}

<!-- OPTIONAL (only if a story changed Staging data): -->

## Cleanup

- [ ] {{undo one thing}}
