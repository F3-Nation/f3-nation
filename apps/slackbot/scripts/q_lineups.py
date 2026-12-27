import logging
import os
import sys
from http.client import IncompleteRead
from logging import Logger
from urllib.error import URLError

sys.path.append(os.path.join(os.path.dirname(__file__), ".."))

from datetime import date, datetime, timedelta
from typing import Dict, List

import pytz
import requests
from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    EventInstance,
    Org,
    Series_Exception,
    SlackSpace,
)
from f3_data_models.utils import DbManager, session_scope
from slack_sdk import WebClient
from slack_sdk.errors import SlackApiError
from slack_sdk.models.metadata import Metadata
from sqlalchemy import cast, func, or_, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError

from scripts.preblast_reminders import PreblastItem, PreblastList
from utilities import storage
from utilities.database.orm import SlackSettings
from utilities.database.planned_q import is_second_planned_q
from utilities.helper_functions import (
    current_date_cst,
    escape_mrkdwn,
    get_user,
    log_error_event,
    safe_convert,
    safe_get,
)
from utilities.q_lineup_settings import (
    ALL_AOS,
    LineupSettings,
    ao_lineup_settings,
    region_lineup_settings,
    region_posts_per_ao,
)
from utilities.slack import actions
from utilities.slack.orm import (
    ActionsBlock,
    BaseBlock,
    ButtonElement,
    DividerBlock,
    ImageBlock,
    SectionBlock,
)
from utilities.slack_tokens.client import slack_client_for_team


def send_lineups(force: bool = False, now: datetime | None = None):
    """
    Post the Q lineups due now: a combined lineup for each region posting one for all AOs, and one per AO for
    regions posting per AO, where each AO follows its own settings when it has them (see
    ``utilities.q_lineup_settings``). ``force`` posts every lineup that is turned on, whatever its day and hour.

    A send that raises, including a failed token lookup, is logged and recorded, the remaining
    regions and AOs are still sent, and a ``RuntimeError`` afterward reports how many workspaces
    failed so the hourly runner records the incomplete run.
    """
    current_time = now or datetime.now(pytz.timezone("US/Central"))
    failed_team_ids: set[str] = set()
    slack_spaces = DbManager.find_records(SlackSpace, filters=[True])
    slack_settings_list: List[SlackSettings] = [
        SlackSettings.from_stored(s.settings) for s in slack_spaces if safe_get(s.settings, "org_id")
    ]

    def due(settings: LineupSettings) -> bool:
        return settings.send and (force or settings.is_due(current_time.weekday(), current_time.hour))

    combined_regions = {
        r.org_id: r
        for r in slack_settings_list
        if r.send_q_lineups_method == ALL_AOS and due(region_lineup_settings(r))
    }
    per_ao_spaces = [r for r in slack_settings_list if region_posts_per_ao(r)]

    # Each AO due now, with the settings it follows and the workspace that posts it. A region linked to
    # several workspaces posts through the first one whose schedule is due.
    due_aos: Dict[int, tuple[LineupSettings, SlackSettings]] = {}
    if per_ao_spaces:
        aos = DbManager.find_records(Org, filters=[Org.parent_id.in_({r.org_id for r in per_ao_spaces}), Org.is_active])
        for region in per_ao_spaces:
            for ao in aos:
                if ao.parent_id != region.org_id or ao.id in due_aos:
                    continue
                settings = ao_lineup_settings(region, ao.meta)
                if due(settings):
                    due_aos[ao.id] = (settings, region)

    if not combined_regions and not due_aos:
        return

    # The week runs Monday to Sunday; a Sunday run announces the week starting tomorrow.
    current_date = current_time.date()
    start_of_next_week = current_date + timedelta(days=7 - current_date.weekday())
    end_of_next_week = start_of_next_week + timedelta(days=6)
    last_day = start_of_next_week + timedelta(days=7 * max([s.weeks for s, _ in due_aos.values()], default=1) - 1)
    event_list = PreblastList()
    event_list.pull_data(
        filters=[
            EventInstance.start_date >= start_of_next_week,
            EventInstance.start_date <= last_day,
            EventInstance.is_active,  # not canceled
            or_(Org.id.in_(due_aos), Org.parent_id.in_(combined_regions)),
        ]
    )

    event_org_list: Dict[int, List[PreblastItem]] = {}
    for event in event_list.items:
        event_org_list.setdefault(event.org.id, []).append(event)

    for ao_id, (settings, slack_settings) in due_aos.items():
        try:
            week_end = start_of_next_week + timedelta(days=7 * settings.weeks - 1)
            org_events = [e for e in event_org_list.get(ao_id, []) if e.event.start_date <= week_end]
            if not org_events:
                continue
            if settings.unfilled_only and not any(_is_open(e) for e in org_events):
                continue
            org_record = org_events[0].org
            if org_record.parent_id != slack_settings.org_id:
                # The AO moved region since it was found due; its new region's schedule posts it.
                continue
            blocks = ao_lineup_blocks(org_events, org_record, settings.weeks)
            if send_q_lineup_message(org_record, blocks, slack_settings, start_of_next_week, week_end) is False:
                failed_team_ids.add(slack_settings.team_id)
        except Exception as e:
            log_error_event(
                logging.getLogger(__name__),
                "slack.q_lineups.ao_send_failed",
                e,
                team_id=slack_settings.team_id,
                org_id=ao_id,
            )
            failed_team_ids.add(slack_settings.team_id)

    for region_id, slack_settings in combined_regions.items():
        try:
            region_record = DbManager.get(Org, region_id)
            region_name = escape_mrkdwn(region_record.name)
            blocks: List[dict] = [
                SectionBlock(
                    label=f"*Hello HIMs of {region_name}! Here are your Q lineups for the week*\n\n"
                ).as_form_field()
            ]
            for org_events in event_org_list.values():
                org_record = org_events[0].org
                org_events = [e for e in org_events if e.event.start_date <= end_of_next_week]
                if org_record.parent_id == region_id and org_events:
                    blocks.extend(
                        [
                            SectionBlock(label=f"*{escape_mrkdwn(org_record.name)}:*").as_form_field(),
                            DividerBlock().as_form_field(),
                        ]
                    )
                    blocks.extend(build_lineup_blocks(org_events, org_record))
            if (
                send_q_lineup_message(region_record, blocks, slack_settings, start_of_next_week, end_of_next_week)
                is False
            ):
                failed_team_ids.add(slack_settings.team_id)
        except Exception as e:
            log_error_event(
                logging.getLogger(__name__),
                "slack.q_lineups.region_send_failed",
                e,
                team_id=slack_settings.team_id,
                org_id=region_id,
            )
            failed_team_ids.add(slack_settings.team_id)

    if failed_team_ids:
        raise RuntimeError(f"Q lineups skipped for {len(failed_team_ids)} workspace(s)")


# Slack allows 50 blocks per message: the two heading blocks, the calendar button, the "more" line, and this many
# event rows.
MAX_AO_LINEUP_EVENTS = 46


def ao_lineup_blocks(org_events: List[PreblastItem], org: Org, weeks: int) -> List[dict]:
    """An AO's lineup message: its heading, then its earliest event rows that fit, then how many events didn't."""
    period = "the week" if weeks == 1 else "the next two weeks"
    blocks = [
        SectionBlock(
            label=f"*Hello HIMs of {escape_mrkdwn(org.name)}! Here is your Q lineup for {period}*"
        ).as_form_field(),
        DividerBlock().as_form_field(),
    ]
    event_blocks = build_lineup_blocks(org_events, org)  # sorts org_events by start
    if len(event_blocks) <= MAX_AO_LINEUP_EVENTS:
        return blocks + event_blocks
    shown = {e.event.id for e in org_events[:MAX_AO_LINEUP_EVENTS]}
    more = len({e.event.id for e in org_events[MAX_AO_LINEUP_EVENTS:]} - shown)
    blocks.extend(event_blocks[:MAX_AO_LINEUP_EVENTS])
    if more:
        blocks.append(SectionBlock(label=f"_…and {more} more. Open the calendar to see them all._").as_form_field())
    return blocks


def _is_open(item: PreblastItem) -> bool:
    """An event still looking for a Q: none signed up, and not closed."""
    return item.q_user_id is None and item.event.series_exception != Series_Exception.closed


def build_lineup_blocks(org_events: List[PreblastItem], org: Org) -> List[dict]:
    org_events.sort(
        key=lambda x: (
            x.event.start_date
            + timedelta(hours=safe_convert(x.event.start_time[:2] if x.event.start_time else "0", int))
        )
    )
    blocks: List[BaseBlock] = []

    for event in org_events:
        if event.event.series_exception == Series_Exception.closed:
            label = f"*{event.event.start_date.strftime('%A, %m/%d')}*\n{event.event_type.name} {event.event.start_time}\n*CLOSED.*"  # noqa
            accessory = None
        elif event.q_user_id is not None:
            q_label = f"@{escape_mrkdwn(event.q_name)}" if event.q_name else "Q signed up"
            label = f"*{event.event.start_date.strftime('%A, %m/%d')}*\n{event.event_type.name} {event.event.start_time}\n{q_label}"  # noqa
            placeholder_url = "https://www.publicdomainpictures.net/pictures/40000/t2/question-mark.jpg"
            image_url = event.slack_avatar_url or event.q_avatar_url or placeholder_url
            # Slack rejects the whole message if it can't download an image (local emulator avatars).
            if not storage.is_publicly_reachable(image_url):
                image_url = placeholder_url
            accessory = ImageBlock(
                image_url=image_url,
                alt_text="Q Lineup",
            )
        else:
            label = f"*{event.event.start_date.strftime('%A, %m/%d')}*\n{event.event_type.name} {event.event.start_time}\n*OPEN!*"  # noqa
            # image_url = "https://www.publicdomainpictures.net/pictures/40000/t2/question-mark.jpg"
            accessory = ButtonElement(
                label=":calendar: Sign Up to Lead!",
                action=f"{actions.LINEUP_SIGNUP_BUTTON}_{event.event.id}",
                value=str(event.event.id),
                style="primary",
            )
        blocks.append(
            SectionBlock(
                label=label,
                element=accessory,
            )
        )
    # blocks.append(
    #     ActionsBlock(
    #         elements=[
    #             ButtonElement(
    #                 label=":calendar: Open Calendar",
    #                 action=actions.OPEN_CALENDAR_MSG_BUTTON,
    #             )
    #         ]
    #     )
    # )
    return [b.as_form_field() for b in blocks]


HEADER_BLOCKS: List[BaseBlock] = [
    SectionBlock(label="Here is your Q lineup for the week\n\n*Weekly Q Lineup:*"),
    DividerBlock(),
]


def _is_transport_error(error: BaseException) -> bool:
    """A timeout, a dropped connection, or a reply that arrived cut off.

    An update can be tried again, because it targets a message that already exists. A new post
    cannot: the first try may already be in the channel.
    """
    return isinstance(
        error,
        (TimeoutError, ConnectionError, URLError, IncompleteRead, requests.Timeout, requests.ConnectionError),
    )


# The SDK builds this when an HTTP 200 body is not JSON. It is not one of Slack's short error codes.
_NON_JSON_SLACK_REPLY = "Received a response in a non-JSON format:"


def _is_non_json_slack_reply(error: BaseException) -> bool:
    """A SlackApiError for a body the SDK could not read.

    Slack may already have stored the message. Joining the channel and posting again can leave
    two lineups, so this is an unknown delivery, not a confirmed refusal.
    """
    if not isinstance(error, SlackApiError):
        return False
    try:
        code = error.response.get("error")
    except Exception:
        return False
    return isinstance(code, str) and code.startswith(_NON_JSON_SLACK_REPLY)


# Slack documents that these can be returned after the write has already landed.
_AMBIGUOUS_SLACK_CODES = frozenset({"fatal_error", "internal_error"})


def _is_ambiguous_slack_code(error: BaseException) -> bool:
    """A Slack error code that does not prove the message was rejected."""
    if not isinstance(error, SlackApiError):
        return False
    try:
        code = error.response.get("error")
    except Exception:
        return False
    return code in _AMBIGUOUS_SLACK_CODES


def send_q_lineup_message(
    org: Org,
    blocks: List[dict],
    slack_settings: SlackSettings,
    week_start: date = None,
    week_end: date = None,
    update_channel_id: str = None,
    update_ts: str = None,
) -> bool:
    """
    Post the lineup, or update the existing message. Returns False when Slack still refuses after one
    retry, when a new post's reply is lost, or when an update's reply is still lost after one retry.
    Those failures are logged with the team and org ids. Returns True when the message was sent, when
    the workspace has no installation, or when it has no lineup channel.

    A Slack refusal is retried after joining the channel. A timeout, dropped connection, cut-off reply,
    a reply that is not JSON or cannot be decoded, or Slack's internal_error or fatal_error is retried
    only when updating a message that already exists. A new post is not sent again: the first try may
    already be in the channel. Any other error raises, so a database error cannot post the lineup twice.
    A failed write of the new message's ts is logged and does not post again.
    """
    calendar_button_block = ActionsBlock(
        elements=[
            ButtonElement(
                label=":calendar: Open Calendar",
                action=actions.OPEN_CALENDAR_MSG_BUTTON,
            )
        ]
    ).as_form_field()
    blocks.append(calendar_button_block)

    metadata = Metadata(
        event_type="q_lineup", event_payload={"send_q_lineups_method": slack_settings.send_q_lineups_method}
    )
    if week_start and week_end:
        metadata.event_payload["week_start"] = week_start.strftime("%y-%m-%d")
        metadata.event_payload["week_end"] = week_end.strftime("%y-%m-%d")
    try:
        # The SDK retries a lost connection by sending the request again. For a new lineup that
        # second send is a second message, so this client does not retry on its own.
        slack_client = slack_client_for_team(slack_settings.team_id, retry_handlers=[])
    except Exception as e:
        # Re-raised so the scheduled run records the workspace as failed; a missing installation
        # (None) is not an error and is skipped below.
        log_error_event(
            logging.getLogger(__name__),
            "slack.q_lineups.client_lookup_failed",
            e,
            team_id=slack_settings.team_id,
            org_id=org.id,
        )
        raise
    if slack_client:
        if update_channel_id:
            channel_id = update_channel_id
        if slack_settings.send_q_lineups_method == "yes_per_ao" and safe_get(org.meta, "slack_channel_id"):
            channel_id = org.meta.get("slack_channel_id")
        elif slack_settings.send_q_lineups_method == "yes_for_all" and slack_settings.send_q_lineups_channel:
            channel_id = slack_settings.send_q_lineups_channel
        else:
            channel_id = None
        posted_ts = None
        updating = bool(update_channel_id and update_ts)
        for attempt in range(2):
            try:
                if channel_id:
                    if updating:
                        # Update the existing message
                        slack_client.chat_update(
                            channel=channel_id,
                            ts=update_ts,
                            text="Q Lineup",
                            blocks=blocks,
                            metadata=metadata,
                        )
                    else:
                        resp = slack_client.chat_postMessage(
                            channel=channel_id,
                            text="Q Lineup",
                            blocks=blocks,
                            metadata=metadata,
                        )
                        posted_ts = resp["ts"]
                break  # successfully sent, break out of retry loop
            except Exception as e:
                # Slack refusals are retried once. A lost or unreadable reply is retried only for an
                # update. Anything else raises: a resend after a database error can post the lineup twice.
                context = {"team_id": slack_settings.team_id, "org_id": org.id}
                ambiguous = (
                    _is_transport_error(e)
                    or isinstance(e, UnicodeDecodeError)
                    or _is_non_json_slack_reply(e)
                    or _is_ambiguous_slack_code(e)
                )
                slack_refusal = isinstance(e, SlackApiError) and not ambiguous
                if not slack_refusal and not ambiguous:
                    raise
                # A lost or unreadable reply does not prove a new post was rejected. Sending it again
                # can leave two lineups in the channel, and only the second timestamp would be saved.
                if ambiguous and not updating:
                    log_error_event(
                        logging.getLogger(__name__),
                        "slack.q_lineups.send_failed",
                        e,
                        **context,
                    )
                    return False
                if channel_id and attempt == 0:
                    log_error_event(
                        logging.getLogger(__name__),
                        "slack.q_lineups.send_failed_retrying",
                        e,
                        level=logging.WARNING,
                        **context,
                    )
                    if slack_refusal:
                        try:
                            slack_client.conversations_join(channel=channel_id)
                        except SlackApiError as join_error:
                            # The bot can't join (e.g. a private or archived channel), so a resend would fail the
                            # same way. The log keeps Slack's error code and the channel so an operator can tell
                            # which channel needs the bot invited or a different lineup channel.
                            log_error_event(
                                logging.getLogger(__name__),
                                "slack.q_lineups.send_failed",
                                join_error,
                                slack_method="conversations.join",
                                channel_id=channel_id,
                                **context,
                            )
                            return False
                        except Exception as join_error:
                            if not _is_transport_error(join_error):
                                raise
                            log_error_event(
                                logging.getLogger(__name__),
                                "slack.q_lineups.send_failed",
                                join_error,
                                slack_method="conversations.join",
                                channel_id=channel_id,
                                **context,
                            )
                            return False
                else:
                    log_error_event(logging.getLogger(__name__), "slack.q_lineups.send_failed", e, **context)
                    return False
        if posted_ts:
            # Outside the retry loop: a failed save must not post the lineup a second time.
            try:
                _record_lineup_ts(org.id, posted_ts)
            except Exception as e:
                log_error_event(
                    logging.getLogger(__name__),
                    "slack.q_lineups.record_ts_failed",
                    e,
                    team_id=slack_settings.team_id,
                    org_id=org.id,
                )
    return True


def _record_lineup_ts(org_id: int, ts: str) -> None:
    """Merge ``q_lineup_ts`` into the org's current ``meta`` row, leaving every other key as stored now."""
    with session_scope() as session:
        session.execute(
            update(Org)
            .where(Org.id == org_id)
            .values(meta=func.coalesce(Org.meta, cast({}, JSONB)).op("||")(func.jsonb_build_object("q_lineup_ts", ts)))
        )


def handle_lineup_signup(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    event_instance_id = int(body["actions"][0]["value"])
    slack_user_id = body["user"]["id"]
    slack_channel_id = body["channel"]["id"]
    user_id = get_user(slack_user_id, region_record, client, logger).user_id

    metadata = safe_get(body, "message", "metadata", "event_payload")
    week_start = safe_get(metadata, "week_start")
    week_end = safe_get(metadata, "week_end")
    send_q_lineup_method = safe_get(metadata, "send_q_lineups_method")
    if week_start and week_end:
        this_week_start = datetime.strptime(week_start, "%y-%m-%d").date()
        this_week_end = datetime.strptime(week_end, "%y-%m-%d").date()
    else:
        # Default to the current week
        tomorrow_day_of_week = (current_date_cst() + timedelta(days=1)).weekday()
        this_week_start = current_date_cst() + timedelta(days=-tomorrow_day_of_week)
        this_week_end = current_date_cst() + timedelta(days=7 - tomorrow_day_of_week)

    preblast_info = PreblastList()
    preblast_info.pull_data(filters=[EventInstance.id == event_instance_id])
    event_info: PreblastItem = safe_get(preblast_info.items, 0)
    # Check if a user is already signed up for the event
    attendance_record = DbManager.find_records(
        Attendance,
        filters=[Attendance.event_instance_id == event_instance_id, Attendance.user_id == user_id],
    )
    # Set only after the write succeeds. The losing side of the one-planned-Q race raises
    # IntegrityError, and telling that member "You're signed up as Q" is wrong.
    signed_up = False
    if event_info.q_user_id is not None:
        client.chat_postEphemeral(
            user=slack_user_id,
            channel=slack_channel_id,
            text=f"Sorry, {event_info.q_name or 'someone else'} already signed up for this event.",
        )
    else:
        try:
            if attendance_record:
                if attendance_record[0].attendance_type != Attendance_Type.q:
                    DbManager.update_record(
                        Attendance, attendance_record[0].id, fields={Attendance.attendance_type: Attendance_Type.q}
                    )
                    signed_up = True
            else:
                DbManager.create_record(
                    Attendance(
                        event_instance_id=event_instance_id,
                        user_id=user_id,
                        attendance_type=Attendance_Type.q,
                        is_planned=True,
                    )
                )
                signed_up = True
        except IntegrityError as error:
            # Someone else's Q was saved after the check above.
            if not is_second_planned_q(error):
                raise
            client.chat_postEphemeral(
                user=slack_user_id,
                channel=slack_channel_id,
                text="Sorry, someone else already signed up for this event.",
            )
    # Update the Q Lineup
    refreshed = True
    if send_q_lineup_method == "yes_per_ao":
        org_info = PreblastList()
        org_info.pull_data(
            filters=[
                EventInstance.org_id == event_info.org.id,
                EventInstance.start_date >= this_week_start,
                EventInstance.start_date <= this_week_end,
                EventInstance.is_active,
            ],
        )
        weeks = 2 if (this_week_end - this_week_start).days >= 13 else 1
        blocks = ao_lineup_blocks(org_info.items, event_info.org, weeks)
        refreshed = send_q_lineup_message(
            event_info.org,
            blocks,
            region_record,
            week_start=this_week_start,
            week_end=this_week_end,
            update_channel_id=slack_channel_id,
            update_ts=body["message"]["ts"],
        )
    elif send_q_lineup_method == "yes_for_all":
        org_info = PreblastList()
        org_info.pull_data(
            filters=[
                Org.parent_id == event_info.org.parent_id,
                EventInstance.start_date >= this_week_start,
                EventInstance.start_date <= this_week_end,
                EventInstance.is_active,
            ],
        )
        blocks = [
            SectionBlock(label="*Here are your Q lineups for the week*\n\n").as_form_field(),
        ]
        for org in {e.org for e in org_info.items}:
            blocks.append(DividerBlock().as_form_field())
            blocks.append(SectionBlock(label=f"*{escape_mrkdwn(org.name)}:*").as_form_field())
            events = [e for e in org_info.items if e.org.id == org.id]
            blocks.extend(build_lineup_blocks(events, org))
        refreshed = send_q_lineup_message(
            event_info.org,
            blocks,
            region_record,
            week_start=this_week_start,
            week_end=this_week_end,
            update_channel_id=slack_channel_id,
            update_ts=body["message"]["ts"],
        )
    if signed_up and refreshed is False:
        notify_lineup_not_refreshed(client, slack_user_id, region_record.team_id, event_instance_id)


LINEUP_NOT_REFRESHED_TEXT = (
    "You're signed up as Q, but the lineup message couldn't be refreshed. "
    "Ask a region admin to invite the bot to the lineup channel."
)


def notify_lineup_not_refreshed(client: WebClient, slack_user_id: str, team_id: str, event_instance_id: int) -> None:
    """DM the member that their signup was saved but the lineup message wasn't refreshed.

    A DM rather than an ephemeral: an ephemeral in a channel the bot can't access fails the same way the
    refresh did. A failed DM is logged, not raised, because the signup itself was saved.
    """
    try:
        client.chat_postMessage(channel=slack_user_id, text=LINEUP_NOT_REFRESHED_TEXT)
    except Exception as e:
        log_error_event(
            logging.getLogger(__name__),
            "slack.q_lineups.signup_notice_failed",
            e,
            team_id=team_id,
            event_id=event_instance_id,
        )


if __name__ == "__main__":
    send_lineups(force=True)
