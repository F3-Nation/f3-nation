import logging
import os
import sys

from sqlalchemy import case, select, update

sys.path.append(os.path.join(os.path.dirname(__file__), ".."))
from f3_data_models.models import Attendance, EventInstance, Org, Org_x_SlackSpace, SlackSpace, SlackUser, User
from f3_data_models.utils import DbManager, get_session, session_scope
from slack_sdk.errors import SlackApiError

from utilities.constants import is_production_deployment
from utilities.helper_functions import (
    create_user,
    get_member_email,
    is_deactivated_slack_user,
    safe_get,
    slack_identity_error_context,
)
from utilities.slack_tokens.client import slack_client_for_team


def _reconcile_linked_email(slack_user: SlackUser, slack_member: dict) -> SlackUser:
    """Relink a Slack account when its new email belongs to another F3 user.

    F3 email is a sign-in credential, so this sync never changes a user's
    profile email or creates a user. If no F3 user has the new email, the
    current link stays and an F3 Nation admin can update the profile separately.
    If the current F3 user already has the new email, only the stored Slack
    email is updated so later syncs do not look the address up again.
    Attendance is not moved. If another sync changed the row after this one
    read it, nothing is written and the next sync checks the member again.
    """
    email = get_member_email(safe_get(slack_member, "profile", "email"))
    if not email:
        return slack_user
    if get_member_email(safe_get(slack_user, "email")) == email:
        return slack_user

    matched = DbManager.find_first_record(User, filters=[User.email == email])
    if not matched:
        return slack_user

    # The check and the write are one statement, so an overlapping sync cannot save a newer email in between.
    with session_scope() as session:
        saved_id = session.scalar(
            update(SlackUser)
            .where(
                SlackUser.id == slack_user.id,
                SlackUser.user_id == slack_user.user_id,
                SlackUser.email == slack_user.email,
            )
            .values(email=email, user_id=matched.id)
            .returning(SlackUser.id)
        )
    if saved_id is not None:
        slack_user.email = email
        slack_user.user_id = matched.id
    return slack_user


def _log_sync_failure(team_id: str, error: Exception) -> None:
    """Log the exception type only: exception text can embed request data."""
    error_type = type(error).__name__
    logging.getLogger(__name__).error(
        "slack.identity.sync_failed team_id=%s error_type=%s",
        team_id,
        error_type,
        extra={"json_fields": {"event": "slack.identity.sync_failed", "team_id": team_id, "error_type": error_type}},
    )


def update_slack_users(force=False):
    """
    Update Slack users in the database with their latest information from Slack.

    A workspace that fails is logged and skipped so the rest still sync. A ``SlackApiError`` is
    only logged, so a revoked or misconfigured workspace doesn't fail every run. Any other error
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
            relinked = 0
            for user in users:
                if user["is_bot"] or user["id"] == "USLACKBOT":
                    continue  # Skip bots and the Slackbot
                if is_deactivated_slack_user(user):
                    continue  # Skip deactivated accounts

                pair = (slack_space.team_id, user["id"])
                slack_user = slack_user_dict.get(pair)
                if not safe_get(slack_user, "user_id"):
                    is_new_identity = slack_user is None
                    slack_user = create_user(user, region_org_record.org_id, team_id=slack_space.team_id)
                    slack_user_dict[pair] = slack_user
                    if is_new_identity or slack_user.user_id is not None:
                        created += 1
                elif slack_user.user_id:
                    previous_user_id = slack_user.user_id
                    slack_user = _reconcile_linked_email(slack_user, user)
                    slack_user_dict[pair] = slack_user
                    if slack_user.user_id != previous_user_id:
                        relinked += 1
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
                "slack.identity.sync_summary team_id=%s created=%s relinked=%s",
                team_id,
                created,
                relinked,
                extra={
                    "json_fields": {
                        "event": "slack.identity.sync_summary",
                        "team_id": team_id,
                        "created": created,
                        "relinked": relinked,
                    }
                },
            )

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


def update_home_regions():
    users_without_home_region = DbManager.find_records(cls=User, filters=[User.home_region_id.is_(None)])
    print(f"Found {len(users_without_home_region)} users without home region.")
    # option 1: find the first event they attended and set that region as their home region
    # option 2: find the org_id from their slack user associations
    if users_without_home_region:
        with get_session() as session:
            first_event_subquery = (
                select(
                    case(
                        (Org.org_type == "region", Org.id),
                        else_=Org.parent_id,
                    ).label("region_id")
                )
                .select_from(EventInstance)
                .join(Attendance, Attendance.event_instance_id == EventInstance.id)
                .join(Org, Org.id == EventInstance.org_id)
                .filter(Attendance.user_id == User.id)
                .order_by(EventInstance.start_date, EventInstance.start_time)
                .limit(1)
                .correlate(User)
            )

            slack_space_subquery = (
                select(Org_x_SlackSpace.org_id)
                .join(SlackSpace, SlackSpace.id == Org_x_SlackSpace.slack_space_id)
                .join(SlackUser, SlackUser.slack_team_id == SlackSpace.team_id)
                .filter(SlackUser.user_id == User.id)
                .limit(1)
                .correlate(User)
            )

            update_query = (
                update(User)
                .where(User.id.in_([user.id for user in users_without_home_region]))
                .values(
                    {
                        User.home_region_id: case(
                            (first_event_subquery.exists(), first_event_subquery.scalar_subquery()),
                            (slack_space_subquery.exists(), slack_space_subquery.scalar_subquery()),
                            else_=User.home_region_id,
                        )
                    }
                )
            )
            session.execute(update_query)
            session.commit()


def _log_home_region_failure(error: Exception) -> None:
    """Log the exception type only: exception text can embed query data."""
    error_type = type(error).__name__
    logging.getLogger(__name__).error(
        "slack.home_region.refresh_failed error_type=%s",
        error_type,
        extra={"json_fields": {"event": "slack.home_region.refresh_failed", "error_type": error_type}},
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
