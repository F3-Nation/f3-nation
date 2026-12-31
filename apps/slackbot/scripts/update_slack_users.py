import logging
import os
import sys

from sqlalchemy import and_, select

sys.path.append(os.path.join(os.path.dirname(__file__), ".."))
from f3_data_models.models import Org, Org_Type, Org_x_SlackSpace, SlackSpace, SlackUser, User
from f3_data_models.utils import DbManager, get_session
from slack_sdk.errors import SlackApiError

from infrastructure.api_client.client import get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiError
from utilities.constants import is_production_deployment
from utilities.helper_functions import (
    create_user,
    is_deactivated_slack_user,
    log_error_event,
    safe_get,
    slack_identity_error_context,
)
from utilities.slack_tokens.client import slack_client_for_team

# The most users the API accepts in one backfill call.
HOME_REGION_BATCH_SIZE = 500
# The most fallback regions the API accepts for one user.
HOME_REGION_MAX_FALLBACKS = 20
HOME_REGION_TIMEOUT_SECONDS = 60
# Failures in a row that count as an outage. Each can cost a full request timeout.
MAX_CONSECUTIVE_API_FAILURES = 3


def _log_sync_failure(team_id: str, error: Exception) -> None:
    """Log the exception type only: exception text can embed request data."""
    error_type = type(error).__name__
    fields = {"event": "slack.identity.sync_failed", "team_id": team_id, "error_type": error_type}
    if isinstance(error, F3ApiError):
        fields["status"] = str(error.status_code)
    logging.getLogger(__name__).error(
        "slack.identity.sync_failed team_id=%s error_type=%s",
        team_id,
        error_type,
        extra={"json_fields": fields},
    )


def update_slack_users(force=False):
    """
    Update Slack users in the database with their latest information from Slack.

    A workspace that fails is logged and skipped so the rest still sync. A ``SlackApiError`` is
    only logged, so a revoked or misconfigured workspace doesn't fail every run. A member the API
    couldn't save because of a passing conflict is logged and left for the next run. So is one whose
    call timed out or hit a server error, but that workspace counts as failed. Any other error
    is counted, and after the loop a ``RuntimeError`` reports how many workspaces failed, so the
    run is recorded as failed.
    """
    if not is_production_deployment():
        logging.getLogger(__name__).info("Skipping Slack user profile sync outside production.")
        return

    all_slack_users = DbManager.find_records(cls=SlackUser, filters=[True])
    slack_user_dict = {(user.slack_team_id, user.slack_id): user for user in all_slack_users}
    all_slack_spaces: list[tuple[SlackSpace, Org_x_SlackSpace]] = DbManager.find_join_records2(
        SlackSpace,
        Org_x_SlackSpace,
        filters=[True],
    )

    failed_team_ids: list[str] = []
    for slack_space_record in all_slack_spaces:
        slack_space = slack_space_record[0]
        region_org_record = slack_space_record[1]
        try:
            client = slack_client_for_team(slack_space.team_id)
        except Exception as error:
            _log_sync_failure(slack_space.team_id, error)
            failed_team_ids.append(slack_space.team_id)
            continue
        if client is None:
            continue
        try:
            users: list[dict] = []

            response = client.users_list()
            users = response["members"]
            while response.get("response_metadata", {}).get("next_cursor"):
                response = client.users_list(cursor=response["response_metadata"]["next_cursor"])
                users.extend(response["members"])

            created = 0
            api_failures = consecutive_api_failures = 0
            for user in users:
                if user["is_bot"] or user["id"] == "USLACKBOT":
                    continue  # Skip bots and the Slackbot
                if is_deactivated_slack_user(user):
                    continue  # Skip deactivated accounts

                pair = (slack_space.team_id, user["id"])
                slack_user = slack_user_dict.get(pair)
                if not safe_get(slack_user, "user_id"):
                    is_new_identity = slack_user is None
                    try:
                        slack_user = create_user(user, region_org_record.org_id, team_id=slack_space.team_id)
                    except F3ApiError as error:
                        if error.status_code != 409:
                            if error.refused:
                                raise  # a bad key or a rate limit would repeat for every member
                            api_failures += 1
                            consecutive_api_failures += 1
                            if consecutive_api_failures == MAX_CONSECUTIVE_API_FAILURES:
                                raise
                        else:
                            consecutive_api_failures = 0
                        log_error_event(
                            logging.getLogger(__name__),
                            "slack.identity.member_skipped",
                            error,
                            team_id=slack_space.team_id,
                            slack_user_id=user["id"],
                            status=str(error.status_code),
                        )
                        continue
                    if slack_user.user_id is not None:  # None: no email, so no call, or the API refused it
                        consecutive_api_failures = 0
                    slack_user_dict[pair] = slack_user
                    if is_new_identity or slack_user.user_id is not None:
                        created += 1
                if slack_user.slack_updated and slack_user.slack_updated >= user["updated"] and not force:
                    continue
                else:
                    update_fields = {
                        SlackUser.user_name: safe_get(user, "profile", "display_name")
                        or safe_get(user, "profile", "real_name")
                        or safe_get(user, "name"),
                        SlackUser.slack_updated: safe_get(user, "updated"),
                        SlackUser.is_admin: safe_get(user, "is_admin") or False,
                        SlackUser.is_owner: safe_get(user, "is_owner") or False,
                        SlackUser.is_bot: safe_get(user, "is_bot") or False,
                        SlackUser.avatar_url: safe_get(user, "profile", "image_512"),
                    }
                    DbManager.update_record(SlackUser, slack_user.id, update_fields)

            team_id = slack_identity_error_context(slack_space.team_id, Exception())["team_id"]
            logging.getLogger(__name__).info(
                "slack.identity.sync_summary team_id=%s created=%s",
                team_id,
                created,
                extra={"json_fields": {"event": "slack.identity.sync_summary", "team_id": team_id, "created": created}},
            )
            if api_failures:
                failed_team_ids.append(slack_space.team_id)

        except SlackApiError as error:
            context = slack_identity_error_context(slack_space.team_id, error)
            logging.getLogger(__name__).error(
                "slack.identity.sync_failed team_id=%s error_type=%s slack_error=%s",
                context["team_id"],
                context["error_type"],
                context["slack_error"],
                extra={"json_fields": {"event": "slack.identity.sync_failed", **context}},
            )
            continue
        except Exception as error:
            # e.g. a database error while the client reloads a revoked token.
            _log_sync_failure(slack_space.team_id, error)
            failed_team_ids.append(slack_space.team_id)
            continue

    if failed_team_ids:
        # Only the count: each failure was already logged with its team ID.
        raise RuntimeError(f"Slack user sync failed for {len(failed_team_ids)} workspace(s)")


def _users_without_home_region() -> list[dict]:
    """
    Every user with no home region, with the regions of their Slack workspaces as fallbacks.

    The API stores the first usable one, so they are in order of preference: the Slack account
    updated last, then the lowest account ID, then the lowest region ID.
    """
    query = (
        select(User.id, Org.id)
        .select_from(User)
        .outerjoin(SlackUser, SlackUser.user_id == User.id)
        .outerjoin(SlackSpace, SlackSpace.team_id == SlackUser.slack_team_id)
        .outerjoin(Org_x_SlackSpace, Org_x_SlackSpace.slack_space_id == SlackSpace.id)
        .outerjoin(Org, and_(Org.id == Org_x_SlackSpace.org_id, Org.org_type == Org_Type.region))
        .where(User.home_region_id.is_(None))
        .order_by(
            User.id,
            SlackUser.slack_updated.desc().nulls_last(),
            SlackUser.id,
            Org.id,
        )
    )
    fallbacks: dict[int, list[int]] = {}
    with get_session() as session:
        for user_id, region_id in session.execute(query):
            regions = fallbacks.setdefault(user_id, [])
            if region_id is not None and region_id not in regions:
                regions.append(region_id)
    return [
        {"userId": user_id, "fallbackRegionIds": regions[:HOME_REGION_MAX_FALLBACKS]}
        for user_id, regions in fallbacks.items()
    ]


def update_home_regions():
    """
    Ask the API to give a home region to every user who has none.

    The API picks the region from the user's attendance, else from the Slack fallbacks sent here.
    A failed batch is logged and the rest still run; a ``RuntimeError`` afterward reports how many
    failed. The next run sends every user who still has no home region.
    """
    users = _users_without_home_region()
    if not users:
        return

    api_client = get_f3_api_client()
    batches = [users[i : i + HOME_REGION_BATCH_SIZE] for i in range(0, len(users), HOME_REGION_BATCH_SIZE)]
    assigned = ineligible_fallbacks = unauthorized_regions = failed = 0
    for batch in batches:
        try:
            result = api_client.post(
                "/v1/user/home-region/backfill",
                json={"users": batch},
                timeout_seconds=HOME_REGION_TIMEOUT_SECONDS,
            )
            assigned += len(result["assigned"])
            ineligible_fallbacks += len(result["ineligibleFallbackUserIds"])
            unauthorized_regions += len(result["unauthorizedRegionUserIds"])
        except Exception as error:
            _log_home_region_failure(error, batch)
            failed += 1

    logging.getLogger(__name__).info(
        "slack.home_region.refresh_summary candidates=%s assigned=%s ineligible_fallbacks=%s unauthorized_regions=%s",
        len(users),
        assigned,
        ineligible_fallbacks,
        unauthorized_regions,
        extra={
            "json_fields": {
                "event": "slack.home_region.refresh_summary",
                "candidates": len(users),
                "assigned": assigned,
                "ineligible_fallbacks": ineligible_fallbacks,
                "unauthorized_regions": unauthorized_regions,
            }
        },
    )
    if failed:
        raise RuntimeError(f"Home-region backfill failed for {failed} of {len(batches)} batches")


def _log_home_region_failure(error: Exception, batch: list[dict] | None = None) -> None:
    """Log no exception text: it can embed query or response data."""
    fields = {"event": "slack.home_region.refresh_failed", "error_type": type(error).__name__}
    status = getattr(error, "status_code", None)
    if status is not None:
        fields["status"] = str(status)
    if batch:
        fields["first_user_id"] = batch[0]["userId"]
        fields["last_user_id"] = batch[-1]["userId"]
    logging.getLogger(__name__).error(
        "slack.home_region.refresh_failed error_type=%s",
        fields["error_type"],
        extra={"json_fields": fields},
    )


def main():
    """
    Sync Slack users, then refresh home regions even when the sync fails.

    When both steps fail, the home-region failure is logged here and the sync error is the one
    raised, so a home-region error never hides the sync failure from the caller's job log.
    """
    production = is_production_deployment()
    sync_error: Exception | None = None
    try:
        update_slack_users()
    except Exception as e:
        sync_error = e

    if production:
        try:
            update_home_regions()
        except Exception as e:
            if sync_error is None:
                raise
            _log_home_region_failure(e)
    else:
        logging.getLogger(__name__).info("Skipping home-region refresh outside production.")

    if sync_error is not None:
        raise sync_error


if __name__ == "__main__":
    main()
