<!--
  Release plan issue body. Replace every {{PLACEHOLDER}}, delete every
  OPTIONAL block that does not apply, then delete all HTML comments.
  Production: apply the "Staging and Production" table in SKILL.md.
  Every command and check follows commands.md.
-->

## Overview

{{ONE_TO_THREE_SHORT_PARAGRAPHS: what ships, what is unusual, the order of settings, approvals and migration, what is broken in between and for how long}}

<!-- OPTIONAL (Staging only, when Homepage is in the release): -->

**Homepage has no Staging.** Its production deploy (apps.f3nation.com) waits for a `github-pages` approval, which the Production release plan gives.

Every command below is a block to copy, and every check prints `true` or `false` (`t` or `f` in `psql`). Run shell blocks from the repository root, signed in to `gcloud` and `gh`. The Release lead coordinates the plan. Database grants require separate authority.

## Who's who

| Role            | What they do                                                                                                                                              | Person                     |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Release lead    | Coordinates settings, deploy approvals, the migration and its checks, testing, and the go/no-go call                                                      | @taterhead247 (Tackle)     |
| Deploy approver | Only for a deploy run the Release lead started or re-ran, in an environment that blocks approving your own deployment. Any one person listed for that app | {{EACH_APP_AND_APPROVERS}} |

<!-- Deploy approver: one line per released app whose environment in this plan's stage (for Homepage, only github-pages, in Production) has prevent_self_review on, listing its reviewers other than the Release lead; delete the row when none has. -->

**Slack channel:** `#monorepo`. Announce the start there.

## Stop rule

Except for the Staging refresh follow-up in Step 5, if anything under **Stop if** happens, pause and post in `#monorepo` what happened. Approve no more deployments until you've decided what to do next; ask a codeowner there when you want a second opinion.

---

## Checklist

### Step 0: Before you start

- [ ] **Check your access** before anything else. Owner: Release lead

  ```bash
  {{ACCESS_CHECK_BLOCK}}
  ```

  - **Stop if:** any line prints anything but `true`, or a line is missing. Don't work around it: hand the release to someone who has that access, and say so in `#monorepo`.

<!-- OPTIONAL (only if the plan has a database step): -->

- [ ] **Start the database proxy** in a second terminal and leave it running until the release is done. The first time on a machine, run `gcloud auth application-default login` before it. Owner: Release lead

  ```bash
  {{PROXY_COMMAND}}
  ```

  Unless a check names another service, connect with `psql "service={{PG_SERVICE}}"`. If `~/.pg_service.conf` has no `[{{PG_SERVICE}}]` entry yet, add one with your own read-only login, and put its password in `~/.pgpass` (`127.0.0.1:{{PROXY_PORT}}:{{DATABASE_NAME}}:<login>:<password>`, then `chmod 600 ~/.pgpass`):

  ```ini
  [{{PG_SERVICE}}]
  host=127.0.0.1
  port={{PROXY_PORT}}
  dbname={{DATABASE_NAME}}
  user=your-read-only-login
  ```

  Then check it:

  ```bash
  pg_isready -h 127.0.0.1 -p {{PROXY_PORT}} >/dev/null && echo "proxy ready: true" || echo "proxy ready: false"
  psql "service={{PG_SERVICE}}" -X -Atc "SELECT current_database() = '{{DATABASE_NAME}}'" | grep -qx t && echo "read-only login connects: true" || echo "read-only login connects: false"
  ```

  - **Stop if:** the proxy exits or either line prints `false`.

<!-- OPTIONAL (Production migration only): -->

- [ ] **Check refresh access before making changes.** Start the Staging proxy in another terminal. Use your own read-only `staging` service for `f3_staging` at 127.0.0.1:5482. Owner: Release lead

  ```bash
  cloud-sql-proxy f3data:us-central1:f3data-nonprod --port 5482
  ```

  ```bash
  gcloud run jobs describe f3-staging-refresh --project f3data --region us-central1 >/dev/null && echo "refresh job readable: true" || echo "refresh job readable: false"
  if STAGING=$(psql "service=staging" -X -v ON_ERROR_STOP=1 -Atc "SELECT current_database() = 'f3_staging'") && [ "$STAGING" = t ]; then
    echo "Staging login connects: true"
  else
    echo "Staging login connects: false"
  fi
  ```

  - **Stop if:** either check is missing or false. Keep both proxies available through Step 5.

<!-- OPTIONAL (Production only; one item per app in the release deployed by its stacks): -->

- [ ] **Check {{APP}}'s Production stack.** Its deploy applies `{{STACK_DIR}}`, so that stack must already hold the live service, and nothing else may be waiting in it. Owner: Release lead

  ```bash
  gcloud storage cat gs://f3-tofu-state/{{STACK_STATE_PREFIX}}/default.tfstate | jq -e 'any(.resources[]?; .type == "google_cloud_run_v2_service")' >/dev/null && echo "{{APP}} stack has state: true" || echo "{{APP}} stack has state: false"
  ISSUES=$(gh api --paginate 'repos/F3-Nation/f3-nation/issues?state=open&per_page=100') \
    && OPEN=$(jq -rs '[.[][] | select(.pull_request == null and .user.login == "github-actions[bot]" and .title == "Infrastructure drift: live state differs from infra/")] | first | .number // empty' <<<"$ISSUES") \
    && REPORT=$(test -z "$OPEN" || { ISSUE=$(gh api "repos/F3-Nation/f3-nation/issues/$OPEN") \
      && COMMENTS=$(gh api --paginate "repos/F3-Nation/f3-nation/issues/$OPEN/comments?per_page=100") \
      && jq -rs '[.[0].body] + [.[1:][][] | select(.user.login == "github-actions[bot]") | .body] | last' <<<"$ISSUE$COMMENTS"; }) \
    && ! grep -q '`{{STACK_KEY}}`' <<<"$REPORT" && ! grep -q 'ended with' <<<"$REPORT" \
    && echo "{{APP}} stack has no drift: true" || echo "{{APP}} stack has no drift: false"
  ```

  - **Stop if:** either line prints `false`. With no Cloud Run service in its state, the deploy would try to create the service from scratch and fail; with drift, or a drift run that failed, it would also apply whatever is drifting. Settle it in `#monorepo` before approving the deploy.

<!-- OPTIONAL (Production only, when a released deploy workflow reads repository or environment secrets or variables): -->

- [ ] **Check the deploys' GitHub secrets and variables exist.** Names only; this never reads a value. Owner: Release lead

  ```bash
  {{SECRETS_AND_VARIABLES_CHECK}}
  ```

  - **Stop if:** any line prints `false`. Add the missing secret or variable before approving that app's deploy.

<!-- OPTIONAL (Production only): -->

- [ ] **Confirm it's a go.** The Staging plan (#{{STAGING_PLAN_ISSUE}}) has a **Go** comment{{AND_ANY_ROLLOUT_GATES}}. Owner: Release lead
  - **Stop if:** it doesn't.

- [ ] **Announce the start** in `#monorepo`. Owner: Release lead

<!-- OPTIONAL (only if the migration can refuse data): Production adds "Run it a day early" to the Overview. -->

- [ ] **Run the pre-migration checks.** Owner: Release lead

  ```bash
  psql "service={{PG_SERVICE}}" -X -v ON_ERROR_STOP=1 <<'SQL'
  SET default_transaction_read_only = on;
  -- Expect: t.
  SELECT current_database() = '{{DATABASE_NAME}}' AS right_database;
  -- Expect: all_ok = t. {{WHAT_A_NONZERO_DETAIL_MEANS}}
  {{PRE_CHECK_QUERY}}
  SQL
  ```

  - **Expected:** every result is `t`.
  - **Stop if:** any is `f`. Don't migrate.

<!-- OPTIONAL (only if the release needs a setting changed before or while it deploys; one item per setting): -->

### Step 1: Settings (~{{N}} min)

- [ ] **{{WHAT_THE_SETTING_DOES}}** {{WHEN_TO_RUN_IT_AND_WHY_IT_IS_SAFE}}. Owner: Release lead

  ```bash
  {{CHANGE_COMMAND}}
  ```

  Check:

  ```bash
  {{CHECK_COMMAND}}
  ```

  - **Expected:** `true`.
  - **Stop if:** the change fails or the check prints `false`.

<!-- OPTIONAL (whenever an app with an approval-gated deploy is in the release). Split into one step per approval group when the migration sits between them. {{APPROVE_AND_WATCH_LOOP}} is "Staging deploy approvals" in a Staging plan and "Deploy approvals" in a Production plan (commands.md). -->

### Step 2: Deploy {{WHICH_APPS}} (~{{N}} min)

- [ ] **Approve {{WHICH_APPS}},** then wait for them. Or use the [Actions page](https://github.com/F3-Nation/f3-nation/actions). Owner: Release lead

  ```bash
  {{APPROVE_AND_WATCH_LOOP}}
  ```

  <!-- Production only: the two stack bullets below. -->
  - **Before approving {{APP}}** (once per app deployed by its stacks): open its run on the Actions page and read the summary's `{{STACK_DIR}}: changes` … `planned before approval` section, which the `plan-prod` job wrote from Production's own plan. The deploy applies exactly that list after approval, and stops before applying anything if its plan differs. Read it before starting the block above: the block approves a run that reaches its approval later by itself. **Stop if** it lists a change no PR in this release explains, or the `plan-prod` job failed.
  - **If the deploy stops with "the plan differs from the change list published before approval":** nothing was applied. Read the differences it lists; if a PR in this release or a settled change explains them, stop the block above if it is still running (it approves a watched run's new deployment by itself), re-run the run's `plan-prod` job, read its new list, and only then approve the deploy again.
  - **Watch:** each service shows a new Ready revision.
  - **Staging: if an `approved` line prints `false`:** GitHub refused the approval. Check that the access check's reviewer line for that app still prints `true` and that `gh auth status` works, then run the block again.
  - **Staging: if a tag prints no `approved` line for several minutes, or ends with `green: false (running)`:** CI may still be running on the release commit, or another run of that app's deploy workflow may be waiting for its Staging approval and holding the app's deploy queue, so this release's job can't reach its own approval. Look for that run on the [Actions page](https://github.com/F3-Nation/f3-nation/actions); if it is another tag, post in `#monorepo` and reject it there, then run the block again.
  - **Production: if an `approved` line prints `false (only its Staging deployment is waiting)`:** that run's Staging job is waiting for approval, because it was re-run or never approved. Go back to the Staging plan's deploy step for that app, and its "Confirm Staging runs this release" check, before approving its Production deploy. Once that Staging check passes, run this block again: it approves the run's remaining Production deployment and watches it.
  - **Production: if an `approved` line prints `false` for a run you started or re-ran:** its environment blocks approving your own deployment. Ask that app's Deploy approver (Who's who) to approve it on the Actions page, then run the block again: a run they approved counts as approved and is watched. A later job of that run needs their approval too.
  - **Stop if:** any other line prints `false`.

<!-- OPTIONAL (Staging only, when an app with a Staging service is in the release). Place it after the last Staging deploy step. When the approvals are split around the migration, also place a copy right before the migration, with only the rows of the apps the migration needs live and "Nothing below" in place of "Nothing below, and no test in the test plan,". -->

- [ ] **Confirm Staging runs this release.** Nothing below, and no test in the test plan, starts until every app prints `serves: true` and `deploy in flight: false`: its Staging service serves a ready revision of this release's exact image with all its traffic, and no run of its deploy workflow can still replace it. An app deployed by its stacks runs the tag's digest rather than the tag, so the check accepts either. Owner: Release lead

  ```bash
  for ROW in {{EACH_STAGING_SERVICE_ROW}}; do
    read -r APP SERVICE PROJECT REGION IMAGE <<<"$ROW"
    VERSION="${IMAGE##*:}"
    if DIGEST=$(gcloud artifacts docker images describe "$IMAGE" --format='value(image_summary.fully_qualified_digest)') \
      && [ -n "$DIGEST" ] \
      && SVC=$(gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format=json); then
      SERVES=$(jq --arg image "$IMAGE" --arg digest "$DIGEST" '.status.latestReadyRevisionName as $ready
        | .status.observedGeneration == .metadata.generation
        and any(.status.conditions[]?; .type == "Ready" and .status == "True")
        and (.spec.template.spec.containers[0].image | . == $image or . == $digest)
        and $ready == .status.latestCreatedRevisionName
        and ([.status.traffic[] | select(.latestRevision == true or .revisionName == $ready) | .percent] | add // 0) == 100' <<<"$SVC")
    else
      SERVES="lookup failed"
    fi
    IN_FLIGHT=false
    for STATUS in requested queued pending waiting in_progress; do
      RUNS=$(gh run list -R F3-Nation/f3-nation --workflow "deploy-$APP.yml" --status "$STATUS" --limit 1000 --json databaseId --jq '.[].databaseId') \
        || { IN_FLIGHT="lookup failed"; break; }
      for RUN in $RUNS; do
        STAGING_PENDING=$(gh run view "$RUN" -R F3-Nation/f3-nation --json jobs \
          --jq '[.jobs[] | select(.name | endswith("deploy-staging"))] | length == 0 or any(.status != "completed")') \
          || STAGING_PENDING="lookup failed"
        [ "$STAGING_PENDING" = false ] || IN_FLIGHT="$STAGING_PENDING"
      done
    done
    echo "$APP serves $VERSION: $SERVES"
    echo "$APP deploy in flight: $IN_FLIGHT"
  done
  ```

  - **`lookup failed`:** fix your access (`gcloud auth login`, `gh auth status`) and run the check again. Don't redeploy for this.
  - **`deploy in flight: true`:** a run of the app's deploy workflow on the [Actions page](https://github.com/F3-Nation/f3-nation/actions) hasn't finished its `deploy-staging` job (or hasn't reached it, or is waiting for its Staging approval). Approve it only if it is this release's tag; for any other tag, post in `#monorepo` and reject it there. Wait for that job, not the whole run (its `deploy-prod` job waits for a Production approval), then run the check again.
  - **`serves: false` with nothing in flight:** the deploy failed, was cancelled, or a deploy of another tag replaced it. Run the app's deploy workflow from `main` with this release's tag, approve and wait for its `deploy-staging` job (the deploy block above does both once that run's ID is added at the end of the app's row), and run the check again. If that deploy fails too, post in `#monorepo` and stop.
  - **Until the go/no-go,** nobody approves a Staging deploy of another tag of a released app; say so when announcing the start. If one is needed, post in `#monorepo` first and run this check again afterwards.

<!-- OPTIONAL (only if there is a migration). Place it per the order in the Overview. -->

### Step 3: Run the database migration (~5 min)

<!-- OPTIONAL (Production only, when deploys are approved before the migration): -->

- [ ] **Check the deploys the migration needs finished green.** Owner: Release lead

  ```bash
  for RUN in {{RUNS_THE_MIGRATION_NEEDS}}; do
    test "$(gh run view "$RUN" -R F3-Nation/f3-nation --json status,conclusion --jq '.status + "/" + .conclusion')" = completed/success \
      && echo "run $RUN green: true" || echo "run $RUN green: false"
  done
  ```

  - **Stop if:** any line prints `false`. Don't migrate until every run is green.

- [ ] **Check out this release.** Owner: Release lead

  ```bash
  test -z "$(git status --porcelain)" && echo "clean tree: true" || echo "clean tree: false"
  ```

  Only if that printed `true`:

  ```bash
  git fetch origin main && git switch --detach {{RELEASE_SHA}} && pnpm install --frozen-lockfile && echo "checkout and install: true" || echo "checkout and install: false"
  test "$(git rev-parse HEAD)" = {{RELEASE_SHA}} && echo "right commit: true" || echo "right commit: false"
  test "$(ls packages/db/drizzle/*.sql | tail -n 1)" = packages/db/drizzle/{{NEWEST_MIGRATION_FILE}} && echo "newest migration: true" || echo "newest migration: false"
  ```

  - **Stop if:** any line prints `false`, or fetch, checkout or install fails.

- [ ] **Check the database proxy from Step 0 is still running.** Owner: Release lead

  ```bash
  pg_isready -h 127.0.0.1 -p {{PROXY_PORT}} >/dev/null && echo "proxy ready: true" || echo "proxy ready: false"
  ```

  - **If it prints `false`:** start it again in its terminal, then re-run the check.

<!-- OPTIONAL (Production migration only): -->

- [ ] **Record the refresh image before migrating.** The migration can start an image rebuild automatically. Run from the repository root. Keep the private, release-specific record in `.personal/` through rollback. A retry reuses it; if lost after migration, stop rather than recording the new image as the old one. Stop on `false`, missing evidence or any active execution in the Cloud Run executions list (the command checks only the latest). If setup deployed a tag, match the job deployment to its successful Cloud Build by timestamp and exact tagged image. Set `VERIFIED_IMAGE` below to that build’s full pushed image digest, not the tag’s current target. Stop if the mapping is ambiguous. Never replace the baseline on retry. Owner: Release lead

  ```bash
  VERIFIED_IMAGE=paste-only-if-the-job-shows-a-tag
  BASELINE=.personal/refresh-{{RELEASE_SHA}}.json
  refresh_state() {
    (set -o pipefail
      gcloud run jobs describe f3-staging-refresh --project f3data --region us-central1 --format=json |
        jq -ce '{
          image: .spec.template.spec.template.spec.containers[0].image,
          count: .status.executionCount,
          latest: .status.latestCreatedExecution.name,
          state: .status.latestCreatedExecution.completionStatus
        } | select((.image | test("^[^@]+(@sha256:[0-9a-f]{64}|:[A-Za-z0-9_.-]+)$")) and
                   (.count | type == "number") and
                   (.count == 0 or ((.latest | type == "string") and
                     (.state | IN("EXECUTION_SUCCEEDED","EXECUTION_FAILED","EXECUTION_CANCELLED")))))'
    )
  }
  load_baseline() {
    jq -ces 'select(length == 1) | .[0] |
      select((.previous | test("^[^@]+@sha256:[0-9a-f]{64}$")) and
             (.count | type == "number") and (.count == 0 or (.latest | type == "string")))' "$BASELINE"
  }
  record_baseline() (
    umask 077
    mkdir -p .personal || exit 1
    if [ ! -e "$BASELINE" ]; then
      state=$(refresh_state) || exit 1
      image=$(jq -er .image <<<"$state") || exit 1
      case "$image" in
        *@sha256:*) previous=$image ;;
        *)
          printf 'Deployed tag: %s\n' "$image" >&2
          previous=$VERIFIED_IMAGE
          jq -en --arg image "$previous" --arg repo "${image%:*}" \
            '($image | startswith($repo + "@sha256:")) and ($image | test("@sha256:[0-9a-f]{64}$"))' >/dev/null || exit 1 ;;
      esac
      set -C
      jq -c --arg previous "$previous" '. + {previous: $previous}' <<<"$state" >"$BASELINE" || exit 1
    fi
    load_baseline
  )
  if saved=$(record_baseline); then
    BEFORE=$saved
    PREVIOUS_IMAGE=$(jq -r .previous <<<"$BEFORE")
    echo "baseline recorded: true"
    printf '%s\n' "$BEFORE"
  else
    echo "baseline recorded: false"
    echo "Check job access, active executions, verified digest and private baseline file."
  fi
  ```

<!-- OPTIONAL (only if a migration merges, moves or deletes rows): -->

- [ ] **Back up the rows the migration changes,** right before it runs, so the copy holds every row it will touch: {{WHAT_IT_HOLDS}}. The file goes in `.personal/`, which git ignores; never put it in Slack or anywhere else in the repo. Run this again before every migration attempt; each run writes a new, time-stamped file. Owner: Release lead

  ```bash
  {{BACKUP_BLOCK}}
  ```

  - **Stop if:** the block prints `false`. It keeps the new copy only when it checks out, so a failed run never leaves a partial file. It also prints `false` once the migration is in: the copy from before it is already saved.

- [ ] **Run the migration.** It reads the database login from Secret Manager, checks the checkout's migrations are main's and agree with the database, lists the pending migrations, and asks you to type the database name. Owner: Release lead

  ```bash
  pnpm db:migrate:{{staging or prod}}
  ```

  - **Expected:** it lists {{EACH_MIGRATION_IN_THIS_RELEASE}} as pending, nothing else; lines starting `note:` are informational. Type `{{DATABASE_NAME}}` and it prints `Done: {{DATABASE_NAME}} is at <that migration>.` On Production it then says whether it started the Staging refresh image rebuild (Step 5 uses that). If nothing is pending, the migration already ran: go on to the check.
  - **Stop if:** it prints `REFUSED`, or lists a migration this release doesn't include. Don't work around a refusal: post it in `#monorepo` and pause.

  - **If it fails with `deadlock detected` or `lock timeout`:** nothing was applied. Run the backup above again, then the migration **once** more. If the retry fails the same way, live traffic is holding the tables: use the quiet-window item below. Any other error: stop.

<!-- OPTIONAL (only when live services write to the tables the migration changes): -->

- [ ] **Only if the retry failed on a lock: migrate in a quiet window.** This sets {{SERVICES_TO_PAUSE}} to accept only internal traffic, so their writes stop; requests meanwhile fail ({{WHAT_USERS_SEE}}). It takes the backup again while they're stopped, then migrates. Type the database name when asked, as before. The block puts each service back to its old setting when it ends, even if the migration fails, and ends itself after 5 minutes; a migration stopped that way rolls back. Owner: Release lead

  ```bash
  {{QUIET_WINDOW_BLOCK}}
  ```

  - **Stop if:** any `reopened` line prints `false`, or the block ended without one `reopened` line per service (the terminal closed, or the laptop slept). Set each such service back by hand right away to the value its `ingress was:` line printed (`gcloud run services update <service> --project <project> --region us-central1 --ingress <that value>`), then stop.

- [ ] **Check the migration.** Owner: Release lead

  ```bash
  psql "service={{PG_SERVICE}}" -X -v ON_ERROR_STOP=1 <<'SQL'
  SET default_transaction_read_only = on;
  -- Expect: t.
  SELECT current_database() = '{{DATABASE_NAME}}' AS right_database;
  -- Expect: all_ok = t.
  {{CHECK_QUERY}}
  SQL
  ```

  - **Expected:** every result is `t`. {{WHAT_IS_BROKEN_UNTIL_NOW_AND_FIXED_AFTER}}
  - **Stop if:** the migration shows an error, or any result is `f`.

<!-- Staging migration only: -->

- [ ] **Return to your branch.** Owner: Release lead

  ```bash
  git switch -
  ```

### Step 4: Test

- [ ] **Work through the Staging test plan, #{{TEST_PLAN_ISSUE}},** with any volunteers who claimed sections there. Owner: Release lead
  - **Watch:** keep the app error logs streaming. Post any new error not on the [known-noise list](#known-noise-ignore-these) in `#monorepo` with the time and what you were doing. {{ANYTHING_ELSE_TO_WATCH}}

<!-- OPTIONAL (Production migration only): -->

### Step 5: Staging refresh follow-up

{{REFRESH_RISKS}} Check effective access, not just the migration text. This step does not authorize a refresh. A stop in this step holds the next Staging refresh, not this release: post it in `#monorepo` so nobody runs the refresh until it's fixed, and still return to your branch.

- [ ] **Check both databases read-only.** Use the proxies and read-only services from Step 0. Restart any stopped proxy before checking. Owner: Release lead

  ```bash
  if REPORT=$(psql "service=prod" -X -qAt -v ON_ERROR_STOP=1 -c 'BEGIN READ ONLY' \
    -c "SELECT current_database() = 'f3_prod' AS right_database" \
    -f packages/db/refresh-access-prod.sql -c COMMIT) && [ "$REPORT" = t ]; then
    echo "prod access: true"
  else
    echo "prod access: false"; printf '%s\n' "$REPORT"
  fi
  if REPORT=$(psql "service=staging" -X -qAt -v ON_ERROR_STOP=1 -c 'BEGIN READ ONLY' \
    -c "SELECT current_database() = 'f3_staging' AS right_database" \
    -f packages/db/refresh-access-staging.sql -c COMMIT) && [ "$REPORT" = t ]; then
    echo "staging access: true"
  else
    echo "staging access: false"; printf '%s\n' "$REPORT"
  fi
  ```

  - **Expected:** both lines print `true` (right database and no gaps). Skip all grants.
  - **Stop if:** either line is missing or false. The first report line checks the database; any further lines list object, requirement, owner, repair and inverse. Save the gaps privately. Follow `docs/STAGING_REFRESH.md#check-refresh-access`: verify the owner or grant option per object, record prior grants and the exact inverse, apply only approved missing privileges and repeat both checks. Blank repair means stop, not permission to expand access. Never use full provisioning for a grant gap.

- [ ] **Check the Staging refresh image rebuild** that `pnpm db:migrate:prod` started after the migration. In Actions → Rebuild Staging refresh image, match the run to the migration time, actor and main commit. Stop if ambiguous or unsuccessful. Owner: Release lead
  - **If the migration printed `Couldn't start the Staging refresh image rebuild`,** or no run started after the migration: start one and watch it with the block below. Anyone with write access to the repo can run it.

    ```bash
    OUT=$(gh workflow run rebuild-staging-refresh.yml -R F3-Nation/f3-nation --ref main 2>&1) && STARTED=true || STARTED=false
    RUN=$(printf '%s' "$OUT" | grep -oE 'actions/runs/[0-9]+' | head -n 1 | cut -d/ -f3)
    if [ "$STARTED" = false ]; then
      echo "rebuild started: false"; printf '%s\n' "$OUT"
    elif [ -n "$RUN" ]; then
      gh run watch "$RUN" -R F3-Nation/f3-nation --exit-status >/dev/null 2>&1 \
        && echo "rebuild green: true" || echo "rebuild green: false"
    else
      echo "run found: false"
    fi
    ```

    `rebuild started: false` means no run was created (the line after it says why); `run found: false` means it started but `gh` printed no link, so check the Actions page instead of starting another.

- [ ] **Verify the image without running the job.** From the repository root, set `EXPECTED_IMAGE` to the full image digest from the rebuild summary. The block reloads the private baseline, even in a new terminal. Match the deployed digest to the successful build's pushed digest and verify the execution count and latest execution are unchanged. Stop on `false`, missing evidence or a mismatch. Retain the previous digest for image-only rollback as described in `docs/STAGING_REFRESH.md#check-refresh-access`. Running the refresh requires a separate decision. Owner: Release lead

  ```bash
  EXPECTED_IMAGE=paste-the-full-image-digest-from-the-rebuild-summary
  BASELINE=.personal/refresh-{{RELEASE_SHA}}.json
  refresh_state() {
    (set -o pipefail
      gcloud run jobs describe f3-staging-refresh --project f3data --region us-central1 --format=json |
        jq -ce '{
          image: .spec.template.spec.template.spec.containers[0].image,
          count: .status.executionCount,
          latest: .status.latestCreatedExecution.name,
          state: .status.latestCreatedExecution.completionStatus
        } | select((.image | test("^[^@]+(@sha256:[0-9a-f]{64}|:[A-Za-z0-9_.-]+)$")) and
                   (.count | type == "number") and
                   (.count == 0 or ((.latest | type == "string") and
                     (.state | IN("EXECUTION_SUCCEEDED","EXECUTION_FAILED","EXECUTION_CANCELLED")))))'
    )
  }
  load_baseline() {
    jq -ces 'select(length == 1) | .[0] |
      select((.previous | test("^[^@]+@sha256:[0-9a-f]{64}$")) and
             (.count | type == "number") and (.count == 0 or (.latest | type == "string")))' "$BASELINE"
  }
  AFTER=
  if BEFORE=$(load_baseline) && PREVIOUS_IMAGE=$(jq -er .previous <<<"$BEFORE") && AFTER=$(refresh_state) &&
    jq -en --argjson before "$BEFORE" --argjson after "$AFTER" --arg image "$EXPECTED_IMAGE" \
      '($image | test("@sha256:[0-9a-f]{64}$")) and $after.image == $image and $after.count == $before.count and $after.latest == $before.latest' >/dev/null; then
    echo "image verified and no new execution: true"
  else
    printf 'before:   %s\nafter:    %s\nexpected: %s\n' "${BEFORE:-missing}" "${AFTER:-lookup failed, or the latest execution is still active}" "$EXPECTED_IMAGE"
    echo "image verified and no new execution: false"
  fi
  ```

- [ ] **Return to your branch.** Owner: Release lead

  ```bash
  git switch -
  ```

### Step 6: Decide whether to proceed to Production

- [ ] **Verify Staging tests.** If this release has a Staging test plan, verify that its tests passed. If the release ships an app other than Homepage but the plan is missing, stop before Go. Owner: Release lead
- [ ] **Complete rollout checks.** Wait out any observation period the rollout requires and run its required infrastructure drift checks. Decide whether extra observation or checks are warranted and complete them before Go. Owner: Release lead
- [ ] **Review Staging errors.** Just before Go, run the [app error query](#monitoring-reference) for every app this release deployed to Staging and every running Staging app its migrations affected, even if no app shipped. Review from the start of the deploy or the first migration affecting that app through now. If both apply, use the earlier start time. Owner: Release lead
- [ ] **Go/no-go for Production.** The Release lead posts the decision as a comment. **Go** means every box above is checked and no errors are unexplained. Production then gets its own release plan. Owner: Release lead

<!-- OPTIONAL (follow-ups the release needs that aren't part of the deploy; one item each, with its command, check and rollback): -->

### Step 7: Later

- [ ] **{{FOLLOW_UP}}** {{WHEN_AND_WHAT_IS_AFFECTED_MEANWHILE}}. Owner: Release lead

  ```bash
  {{CHANGE_COMMAND}}
  ```

  Check:

  ```bash
  {{CHECK_COMMAND}}
  ```

  If it fails:

  ```bash
  {{ROLLBACK_COMMAND}}
  ```

---

## If something goes wrong

- **One app (Cloud Run service) misbehaves:** post it in `#monorepo` first. If rolling back makes sense, the Release lead sends traffic back to the revision before this release (set `SERVICE` and `PROJECT` from the [Monitoring reference](#monitoring-reference)):

  ```bash
  SERVICE=service-name PROJECT=project-id
  gcloud run revisions list --service "$SERVICE" --project "$PROJECT" --region us-central1 --limit 3 \
    --format='table(metadata.name,metadata.creationTimestamp)'
  REV=paste-the-revision-before-this-release
  gcloud run services update-traffic "$SERVICE" --project "$PROJECT" --region us-central1 --to-revisions "$REV=100"
  ```

  Traffic then stays on that revision until `--to-latest` sends it back.{{APPS_NOT_TO_ROLL_BACK_AND_WHY}}

<!-- OPTIONAL (Production, only when Homepage is in the release): -->

- **Homepage misbehaves:** post it in `#monorepo` first. If rolling back makes sense, the Release lead re-deploys, from `main`, the tag that last published before this release's. Runs can publish out of tag order and an older tag may never have published, so go by GitHub Pages' own record: the block lists each successful `github-pages` deployment by the time it succeeded, newest first. A deploy started from `main` lists `main`; its tag is the `homepage@` tag on its commit. A `github-pages` reviewer other than the Release lead approves the rollback's `deploy` job. If a newer Homepage deploy replaces the rollback while it waits, its run ends cancelled: start it again.

  ```bash
  gh api 'repos/F3-Nation/f3-nation/deployments?environment=github-pages&per_page=30' --jq '.[] | [.id, .ref, .sha] | @tsv' |
    while IFS=$'\t' read -r id ref sha; do
      at=$(gh api "repos/F3-Nation/f3-nation/deployments/$id/statuses" --jq '[.[] | select(.state == "success")][0].created_at // empty')
      [ -n "$at" ] && printf '%s\t%s\t%s\n' "$at" "$ref" "$sha"
    done | sort -r | head -6
  git fetch --tags origin && git tag --points-at paste-the-sha-of-a-main-row 'homepage@*'
  TAG=paste-the-tag-that-last-published-before-this-release
  gh workflow run deploy-homepage.yml --repo F3-Nation/f3-nation --ref main -f tag="$TAG"
  ```

<!-- OPTIONAL (only if there is a migration): one bullet on how to undo it, naming the backup (the newest of the time-stamped files; the backup refuses to run once the migration is in, so every file is from before it) and any restore notes. -->
<!-- OPTIONAL (one bullet per setting change, with its rollback block). -->

- **In every case:** don't approve any more deploys, in Staging or Production, except a rollback above.

## Monitoring reference

Opening these needs a Google account with at least viewer access to the project.

<!-- Keep rows for apps in this release and, on Staging, running apps affected by its migrations, even if they did not deploy. -->

| What                                                         | Where                                                                                                                                                                                                                        |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deploy progress                                              | [GitHub Actions](https://github.com/F3-Nation/f3-nation/actions)                                                                                                                                                             |
| API                                                          | [Cloud Run](https://console.cloud.google.com/run/detail/us-central1/f3-api/revisions?project=f3-api-app-staging) · [Logs](https://console.cloud.google.com/logs/query?project=f3-api-app-staging)                            |
| Auth                                                         | [Cloud Run](https://console.cloud.google.com/run/detail/us-central1/f3-auth3/revisions?project=f3-authentication-staging) · [Logs](https://console.cloud.google.com/logs/query?project=f3-authentication-staging)            |
| Admin                                                        | [Cloud Run](https://console.cloud.google.com/run/detail/us-central1/f3-admin/revisions?project=f3-admin-portal-staging) · [Logs](https://console.cloud.google.com/logs/query?project=f3-admin-portal-staging)                |
| Map                                                          | [Cloud Run](https://console.cloud.google.com/run/detail/us-central1/f3-map/revisions?project=f3-map-app-staging) · [Logs](https://console.cloud.google.com/logs/query?project=f3-map-app-staging)                            |
| Me                                                           | [Cloud Run](https://console.cloud.google.com/run/detail/us-central1/f3-me/revisions?project=f3-me-app-staging) · [Logs](https://console.cloud.google.com/logs/query?project=f3-me-app-staging)                               |
| Region Pages                                                 | [Cloud Run](https://console.cloud.google.com/run/detail/us-central1/f3-region-pages/revisions?project=f3-region-pages-app-staging) · [Logs](https://console.cloud.google.com/logs/query?project=f3-region-pages-app-staging) |
| Slackbot                                                     | [Cloud Run](https://console.cloud.google.com/run/detail/us-central1/f3-slackbot/revisions?project=f3-slackbot-staging) · [Logs](https://console.cloud.google.com/logs/query?project=f3-slackbot-staging)                     |
| Database (Cloud SQL `f3data-nonprod`, database `f3_staging`) | [Overview and metrics](https://console.cloud.google.com/sql/instances/f3data-nonprod/overview?project=f3data) · [Logs](https://console.cloud.google.com/logs/query?project=f3data)                                           |

**App error query:** paste into Logs. For the Staging Go decision, start at this release's deploy time for the app or the start of its first applicable migration, whichever came first, and end at the current time. For live monitoring, select "Last 1 hour" and turn on **Stream logs**.

```
(resource.type="cloud_run_revision" OR resource.type="cloud_run_job") AND severity>=ERROR
```

#### Known noise (ignore these)

- `api.openapi.handler_error`, only at the rate seen before the release. A new path or a jump in volume is a real error.
- `api.map_revalidate.missing_config`
- Slackbot: `The request was aborted because there was no available instance`
