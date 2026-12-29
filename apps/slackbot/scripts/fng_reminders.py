"""Remind an FNG's battle buddy and whoever brought him when he still hasn't joined Slack after /fng."""

import html
import logging
import os
import sys
from datetime import date, datetime, time, timedelta

import pytz
from f3_data_models.models import Org_x_SlackSpace, SlackSpace, SlackUser, User
from f3_data_models.utils import DbManager
from slack_sdk import WebClient

sys.path.append(os.path.join(os.path.dirname(__file__), ".."))

from features.fng import (
    FNG_META_BATTLE_BUDDY,
    dm_fng_contacts,
    fng_display_name,
    fng_reminder_days,
)
from infrastructure.api_client.client import get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiError
from infrastructure.api_client.refusal import is_api_not_found
from utilities.database.orm import SlackSettings
from utilities.helper_functions import error_stack, safe_get, usable_invite_link
from utilities.slack_tokens.client import slack_client_for_team

REMINDER_HOUR = 17  # US/Central, same as the home region nudge
# These only limit which FNGs the job asks the API about. The API decides who is due, so they must cover its rules:
# this many reminders, the last of which can be claimed until this many days after it falls due.
MAX_REMINDERS = 3
CATCH_UP_DAYS = 7
REMINDER_PATH = "/v1/reminder/fng_followup"

logger = logging.getLogger(__name__)


def send_fng_reminders(force: bool = False):
    """DM the contacts of each FNG who is due a reminder and hasn't joined Slack.

    A region or an FNG that fails is logged and the rest still go out. A ``RuntimeError`` afterward reports how many
    failed so the hourly runner records the incomplete run.
    """
    now = datetime.now(pytz.timezone("US/Central"))
    if not force and now.hour != REMINDER_HOUR:
        return

    spaces: list[tuple[SlackSpace, Org_x_SlackSpace]] = DbManager.find_join_records2(
        SlackSpace, Org_x_SlackSpace, filters=[True]
    )
    sent = failed_regions = failed_fngs = 0
    for space, org_x_space in spaces:
        # One region's bad settings or outage must not cost every region after it its reminders.
        try:
            space_sent, space_failed = _remind_space(space, org_x_space, now)
            sent += space_sent
            failed_fngs += space_failed
        except Exception as exc:
            failed_regions += 1
            logger.error(
                "fng.reminders_region_failed error_type=%s",
                type(exc).__name__,
                extra={
                    "json_fields": {
                        "event": "fng.reminders_region_failed",
                        "team_id": space.team_id,
                        "error_type": type(exc).__name__,
                        "error_stack": error_stack(exc),
                    }
                },
            )
    print(f"FNG reminders complete. Sent {sent} DMs.")
    if failed_regions or failed_fngs:
        raise RuntimeError(f"FNG reminders failed for {failed_regions} region(s) and {failed_fngs} FNG(s)")


def _remind_space(space: SlackSpace, org_x_space: Org_x_SlackSpace, now: datetime) -> tuple[int, int]:
    """Returns how many DMs were sent and how many FNGs failed."""
    settings = SlackSettings.from_stored(space.settings)
    interval = fng_reminder_days(settings)
    if not interval:
        return 0, 0
    # Whole days, from the last catch-up day to the day the first reminder falls due.
    oldest = _central_day_start(now.date() - timedelta(days=interval * MAX_REMINDERS + CATCH_UP_DAYS))
    newest = _central_day_start(now.date() - timedelta(days=interval - 1))
    fngs = DbManager.find_records(
        User,
        filters=[User.home_region_id == org_x_space.org_id, User.created >= oldest, User.created < newest],
    )
    client = slack_client_for_team(space.team_id)
    if client is None:
        return 0, 0
    sent = failed = 0
    for fng in fngs:
        try:
            fng_sent, released = _remind_fng(client, space, settings, interval, fng)
            sent += fng_sent
            failed += not released
        except Exception as exc:
            failed += 1
            logger.error(
                "fng.reminder_failed error_type=%s",
                type(exc).__name__,
                extra={
                    "json_fields": {
                        "event": "fng.reminder_failed",
                        "team_id": space.team_id,
                        "user_id": fng.id,
                        "error_type": type(exc).__name__,
                        "status": getattr(exc, "status_code", None),
                        "error_stack": error_stack(exc),
                    }
                },
            )
    return sent, failed


def _central_day_start(day: date) -> datetime:
    """When a Central calendar day, which is how the API counts an FNG's age, starts: naive UTC, like User.created."""
    start = pytz.timezone("US/Central").localize(datetime.combine(day, time.min))
    return start.astimezone(pytz.utc).replace(tzinfo=None)


def claim_reminder(fng_id: int, interval: int) -> dict | None:
    """The reminder due now and who to send it to, or None. The API has already recorded it as sent to them, so an
    overlapping or repeated run gets None, and one that dies before sending loses the reminder rather than repeating
    it."""
    try:
        response = get_f3_api_client().post(
            f"{REMINDER_PATH}/claim", json={"subjectId": fng_id, "intervalDays": interval}
        )
    except F3ApiError as error:
        if is_api_not_found(error):
            return None  # deleted since the job read him
        raise
    return response["reminder"]


def release_claims(fng_id: int, claims: list[dict]) -> None:
    """Hands back claims whose reminder wasn't delivered, so the next run retries them."""
    if not claims:
        return
    try:
        get_f3_api_client().post(
            f"{REMINDER_PATH}/release", json={"subjectId": fng_id, "claimIds": [claim["id"] for claim in claims]}
        )
    except F3ApiError as error:
        if not is_api_not_found(error):  # he was deleted, so there is nothing left to retry
            raise


def _remind_fng(
    client: WebClient, space: SlackSpace, settings: SlackSettings, interval: int, fng: User
) -> tuple[int, bool]:
    """Returns how many DMs were sent, and False if undelivered claims couldn't be released."""
    if not safe_get(fng.meta, FNG_META_BATTLE_BUDDY):
        return 0, True
    if DbManager.find_first_record(
        SlackUser, filters=[SlackUser.user_id == fng.id, SlackUser.slack_team_id == space.team_id]
    ):
        return 0, True  # he joined
    reminder = claim_reminder(fng.id, interval)
    if reminder is None:
        return 0, True
    claims: list[dict] = reminder["claims"]
    delivered: list[int] = []
    in_flight: int | None = None
    try:
        # His name and contact details as they are now, not as they were when the job read the region's FNGs.
        current = DbManager.find_first_record(User, filters=[User.id == fng.id])
        if current is None:
            return 0, True  # deleted since the claim
        message = _reminder_text(settings, current, reminder["daysSinceAdded"], reminder["isLast"])
        # One contact at a time, so an error that escapes dm_fng_contacts leaves the earlier ones counted as sent.
        for claim in claims:
            in_flight = claim["userId"]
            delivered += dm_fng_contacts(client, space.team_id, fng, message, logger, contact_ids=[in_flight])
    except Exception:
        # The contact in flight may have received it, so his claim is kept.
        _safe_release(space, fng.id, [claim for claim in claims if claim["userId"] not in [*delivered, in_flight]])
        raise
    released = _safe_release(space, fng.id, [claim for claim in claims if claim["userId"] not in delivered])
    if not delivered and released:
        logger.warning(
            "fng.reminder_undeliverable",
            extra={
                "json_fields": {
                    "event": "fng.reminder_undeliverable",
                    "team_id": space.team_id,
                    "user_id": fng.id,
                    "due": reminder["step"],
                }
            },
        )
    return len(delivered), released


def _safe_release(space: SlackSpace, fng_id: int, claims: list[dict]) -> bool:
    """Releases without letting a failure replace the send's own error. Contacts whose claims aren't released stay
    counted as reminded and aren't retried, so a release that can't be confirmed gets its own event with the claims to
    release by hand, and returns False."""
    try:
        release_claims(fng_id, claims)
        return True
    except Exception as exc:
        logger.error(
            "fng.reminder_hand_back_failed error_type=%s",
            type(exc).__name__,
            extra={
                "json_fields": {
                    "event": "fng.reminder_hand_back_failed",
                    "team_id": space.team_id,
                    "user_id": fng_id,
                    "claim_ids": [claim["id"] for claim in claims],
                    "error_type": type(exc).__name__,
                    "status": getattr(exc, "status_code", None),
                    "error_stack": error_stack(exc),
                }
            },
        )
        return False


def _reminder_text(settings: SlackSettings, fng: User, days: int, is_last: bool) -> str:
    contact = html.escape(" · ".join(filter(None, (fng.phone, fng.email))), quote=False)
    message = f"*{fng_display_name(fng)}* hasn't joined Slack with the email from /fng yet, {days} days later."
    message += f" A text or call from you might help: {contact}." if contact else " A text from you might help."
    invite_link = usable_invite_link(settings.downrange_invite_link)
    if invite_link:
        message += f" Here's the invite link to send him: {invite_link}"
    if is_last:
        message += " This is the last reminder."
    return message


if __name__ == "__main__":
    send_fng_reminders(force=True)
