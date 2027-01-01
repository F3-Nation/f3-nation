import os
import sys
from typing import List

sys.path.append(os.path.join(os.path.dirname(__file__), ".."))

import hashlib
import json
import logging
import random
import re
from copy import copy, deepcopy
from datetime import UTC, datetime, timedelta
from math import isnan
from numbers import Real
from uuid import uuid4

import pytz
from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    EventInstance,
    EventTag,
    EventTag_x_EventInstance,
    EventType,
    EventType_x_EventInstance,
    Location,
    Org,
    Org_Type,
    Org_x_SlackSpace,
    Series_Exception,
    SlackSpace,
    User,
)
from f3_data_models.utils import DbManager, get_session
from slack_sdk.errors import SlackApiError
from slack_sdk.models import blocks
from sqlalchemy import Integer, Text, and_, bindparam, case, cast, func, or_, select
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import aliased, joinedload

from scripts.calendar_render import export_table_png
from utilities import storage
from utilities.constants import (
    EVENT_TAG_COLORS,
    LOCAL_DEVELOPMENT,
    MAX_CALENDAR_WEEKS,
    WEEK_ALT_TEXT,
    WEEK_LABELS,
)
from utilities.database.settings import calendar_region_lock_key
from utilities.helper_functions import (
    current_date_cst,
    listed_name,
    log_error_event,
    safe_convert,
    update_local_region_records,
)
from utilities.slack import actions
from utilities.slack.sdk_orm import image_or_link_block
from utilities.slack_tokens.client import slack_client_for_team

logger = logging.getLogger(__name__)

DB_SCHEMA = os.getenv("DATABASE_SCHEMA", "f3_staging")
CALENDAR_REGION_BIND_PARAMETER = "calendar_region_id"
CALENDAR_IMAGE_TIMESTAMP_FORMAT = "%Y%m%dT%H%M%S%fZ"
CALENDAR_IMAGE_V1_PATTERN = re.compile(
    r"(?P<region_id>[1-9][0-9]*)-(?P<week>current|next|third)-v1-"
    r"(?P<generated_at>[0-9]{8}T[0-9]{12}Z)-(?P<fingerprint>[0-9a-f]{64})-[a-z]{10}\.png"
)


def parse_calendar_image_filename(
    filename, region_id: int, week: str, query_started_at: datetime
) -> tuple[datetime, str] | None:
    """Read metadata only from this region/week's valid, non-future v1 filename."""
    if not isinstance(filename, str):
        return None
    match = CALENDAR_IMAGE_V1_PATTERN.fullmatch(filename)
    if match is None or match["region_id"] != str(region_id) or match["week"] != week:
        return None
    try:
        generated_at = datetime.strptime(match["generated_at"], CALENDAR_IMAGE_TIMESTAMP_FORMAT).replace(tzinfo=UTC)
    except ValueError:
        return None
    if generated_at > query_started_at:
        return None
    return generated_at, match["fingerprint"]


def calendar_image_is_safe_to_delete(filename, region_id: int, week: str, query_started_at: datetime) -> bool:
    if not isinstance(filename, str) or region_id <= 0 or week not in WEEK_LABELS:
        return False
    return (
        re.fullmatch(rf"{region_id}-{week}-[a-z]{{10}}\.png", filename) is not None
        or parse_calendar_image_filename(filename, region_id, week, query_started_at) is not None
    )


def time_int_to_str(time: int) -> str:
    return f"{time // 100:02d}{time % 100:02d}"


def _normalize_label_value(value) -> str:
    if value is None or type(value).__name__ in {"NAType", "NaTType"}:
        return ""
    if isinstance(value, Real) and not isinstance(value, bool):
        if isnan(value):
            return ""
        if float(value).is_integer():
            return str(int(value))
    return str(value)


def _normalize_label_series(series):
    return series.map(_normalize_label_value)


def _normalize_event_time_value(value) -> str:
    if value is None or type(value).__name__ in {"NAType", "NaTType"}:
        return ""
    if isinstance(value, Real) and not isinstance(value, bool):
        if isnan(value):
            return ""
        return time_int_to_str(int(value))
    return str(value)


def _calendar_time_sort_key(value: str) -> str:
    return "9999" if value == "" else value


def _debug_csv_path(region_id, region_name, week) -> str:
    safe_region = re.sub(r"[\\/]", "_", str(region_name))
    return f"debug_{region_id}_{safe_region}_{week}.csv"


def _write_debug_csv(df, region_id, region_name, week) -> None:
    try:
        df.to_csv(_debug_csv_path(region_id, region_name, week), index=False)
    except OSError as error:
        log_error_event(
            logger,
            "slack.calendar_images.debug_csv_write_failed",
            error,
            level=logging.WARNING,
            region_id=region_id,
            week=week,
        )


def _prepare_calendar_labels(df):
    q_name_missing = df["q_name"].isna()
    event_tag_mask = df["event_tag"].notnull()

    for label_column in (
        "q_name",
        "event_acronym",
        "event_tag",
    ):
        df.loc[:, label_column] = _normalize_label_series(df[label_column])
    df.loc[:, "event_time"] = df["start_time"].map(_normalize_event_time_value)
    df.loc[q_name_missing, "q_name"] = "OPEN!"
    df.loc[:, "q_name"] = df["q_name"].str.replace(r"\s\(([\s\S]*?\))", "", regex=True)

    # if pax_count is not null then second line is pax_count otherwise event_acronym + event_time # noqa
    df.loc[:, "label"] = df["q_name"] + "\n" + df["event_acronym"] + " " + df["event_time"]
    df.loc[df["pax_count"].notna(), "label"] = (
        df["q_name"] + "\nPAX: " + df["pax_count"].astype(str).str.replace(".0", "")
    )

    df.loc[event_tag_mask, "label"] = df["q_name"] + "\n" + df["event_tag"] + "\n" + df["event_time"]
    df.loc[(df["pax_count"].notna()) & event_tag_mask, "label"] = (
        df["q_name"] + "\n" + df["event_tag"] + "\nPAX: " + df["pax_count"].astype(str).str.replace(".0", "")
    )


def highlight_cells(s, color_dicts):
    import pandas as pd

    highlight_cells_list = []
    for cell in s:
        cell_str = str(cell)
        tags = cell_str.split("\n")
        found = False
        if tags:
            for tag in tags:
                if tag in color_dicts["region"].keys():
                    highlight_cells_list.append(f"background-color: {EVENT_TAG_COLORS[color_dicts['region'][tag]][0]}")
                    found = True
                    break
                elif tag in color_dicts["nation_not_black"].keys():
                    highlight_cells_list.append(
                        f"background-color: {EVENT_TAG_COLORS[color_dicts['nation_not_black'][tag]][0]}"
                    )
                    found = True
                    break
                elif tag in color_dicts["nation_black"].keys():
                    highlight_cells_list.append(
                        f"background-color: {EVENT_TAG_COLORS[color_dicts['nation_black'][tag]][0]}"
                    )
                    found = True
                    break
                elif tag in color_dicts["generic"].keys():
                    highlight_cells_list.append(f"background-color: {EVENT_TAG_COLORS[color_dicts['generic'][tag]][0]}")
                    found = True
                    break
        if not found:
            highlight_cells_list.append("background-color: #000000")
    return pd.Series(highlight_cells_list)


def set_text_color(s, color_dicts):
    text_color_list = []
    for cell in s:
        cell_str = str(cell)
        tags = cell_str.split("\n")
        found = False
        if tags:
            for tag in tags:
                if tag in color_dicts["region"].keys():
                    text_color_list.append(f"color: {EVENT_TAG_COLORS[color_dicts['region'][tag]][1]}")
                    found = True
                    break
                elif tag in color_dicts["nation_not_black"].keys():
                    text_color_list.append(f"color: {EVENT_TAG_COLORS[color_dicts['nation_not_black'][tag]][1]}")
                    found = True
                    break
                elif tag in color_dicts["nation_black"].keys():
                    text_color_list.append(f"color: {EVENT_TAG_COLORS[color_dicts['nation_black'][tag]][1]}")
                    found = True
                    break
                elif tag in color_dicts["generic"].keys():
                    text_color_list.append(f"color: {EVENT_TAG_COLORS[color_dicts['generic'][tag]][1]}")
                    found = True
                    break
        if not found:
            text_color_list.append("color: #F0FFFF")
    return text_color_list


def _style_calendar_table(df, styles, color_dicts):
    # Table text comes from user-edited records; escape every cell and header before Chromium renders it.
    return (
        df.style.format(escape="html")
        .format_index(escape="html", axis=1)
        .set_table_styles(styles)
        .apply(highlight_cells, color_dicts=color_dicts)
        .hide(axis="index")
    )


def _remove_week_image(
    slack_app_settings: dict,
    region_id: int,
    week: str,
    pending_deletions: list | None = None,
    query_started_at: datetime | None = None,
) -> bool:
    """Remove settings and queue file cleanup, including stable-file retries."""
    removed = f"calendar_image_{week}" in slack_app_settings
    stale_file = slack_app_settings.pop(f"calendar_image_{week}", None)
    query_started_at = query_started_at or datetime.now(UTC)
    stale_filenames = (
        [stale_file] if calendar_image_is_safe_to_delete(stale_file, region_id, week, query_started_at) else []
    )
    if DB_SCHEMA == "f3_prod":
        # Retry even when settings were cleared by an earlier successful commit.
        stale_filenames.append(f"{region_id}-{week}.png")
    if pending_deletions is not None:
        pending_deletions.extend(stale_filenames)
        return removed
    for filename in stale_filenames:
        try:
            storage.delete(storage.CALENDAR_IMAGES, filename)
        except FileNotFoundError:
            pass
        except Exception as e:
            log_error_event(logger, "slack.calendar_images.stale_image_delete_failed", e, region_id=region_id)
    return removed


def remove_stale_week_images(
    slack_app_settings: dict,
    region_id: int,
    num_weeks: int,
    pending_deletions: list | None = None,
    query_started_at: datetime | None = None,
) -> bool:
    """Drop weeks a region no longer displays and indicate whether its Slack post needs refreshing."""
    removed = False
    for stale_week in WEEK_LABELS[num_weeks:]:
        removed = (
            _remove_week_image(slack_app_settings, region_id, stale_week, pending_deletions, query_started_at)
            or removed
        )
    return removed


class CalendarSlackPostError(RuntimeError):
    """Failed posting; exports are discardable only after every attempt was rejected."""

    def __init__(self, safe_to_discard: bool):
        super().__init__("Slack calendar posting failed")
        self.safe_to_discard = safe_to_discard


def _slack_attempt_was_rejected(error: Exception) -> bool:
    return (
        isinstance(error, CalendarSlackPostError)
        and error.safe_to_discard
        # The SDK raises even when Slack returned an explicit rejection response.
        or isinstance(error, SlackApiError)
        and error.response is not None
        and error.response.get("ok") is False
    )


def _replacement_was_rejected(error):
    return (
        isinstance(error, SlackApiError)
        and error.response is not None
        and error.response.get("error")
        in {
            "channel_not_found",
            "not_in_channel",
            "is_archived",
            "invalid_auth",
            "token_revoked",
            "account_inactive",
            "missing_scope",
            "no_permission",
            "restricted_action",
            "invalid_arguments",
            "invalid_blocks",
            "invalid_blocks_format",
            "msg_blocks_too_long",
            "msg_too_long",
            "invalid_metadata_format",
            "invalid_metadata_schema",
            "ratelimited",
            "rate_limited",
        }
    )


def retry_calendar_message_deletions(settings: dict, client=None, *, attempted=None) -> bool:
    pending = settings.get("q_image_pending_message_deletions") or []
    if not pending:
        return False
    if client is None:
        client = slack_client_for_team(settings["team_id"])
    if client is None:
        log_error_event(
            logger,
            "slack.calendar_images.message_delete_no_client",
            RuntimeError("Slack client unavailable"),
            team_id=settings["team_id"],
            pending_count=len(pending),
        )
        return False
    remaining = []
    for message in pending:
        identity = (message["channel"], message["ts"])
        if attempted is not None:
            if identity in attempted:
                remaining.append(message)
                continue
            attempted.add(identity)
        try:
            response = client.chat_delete(channel=message["channel"], ts=message["ts"])
            if response["ok"] is not True:
                raise CalendarSlackPostError(safe_to_discard=False)
        except Exception as error:
            if (
                isinstance(error, SlackApiError)
                and error.response is not None
                and error.response.get("error") == "message_not_found"
            ):
                continue
            remaining.append(message)
            log_error_event(logger, "slack.calendar_images.message_delete_failed", error, team_id=settings["team_id"])
    settings["q_image_pending_message_deletions"] = remaining
    return remaining != pending


def calendar_repost_is_due(settings: dict, now: datetime) -> bool:
    saved_at = settings.get("q_image_last_repost_at")
    if not saved_at:
        return True
    try:
        previous = datetime.fromisoformat(saved_at)
        if previous.tzinfo is None:
            previous = previous.replace(tzinfo=UTC)
    except (TypeError, ValueError) as error:
        log_error_event(
            logger, "slack.calendar_images.invalid_repost_timestamp", error, team_id=settings.get("team_id")
        )
        return True
    return now - previous >= timedelta(hours=1)


class CalendarRegionSnapshotChanged(RuntimeError):
    pass


def _save_delivery_attempt(settings, attempt, session, lock_key):
    if session is None:
        return True
    query = session.query(SlackSpace).filter(SlackSpace.team_id == settings["team_id"])
    if attempt is not None:
        query = query.filter(
            SlackSpace.settings["q_image_repost_on_changes"].as_boolean().is_(True),
            SlackSpace.settings["q_image_posting_enabled"].as_boolean().is_(True),
            SlackSpace.settings["q_image_posting_channel"].astext == attempt["channel"],
            SlackSpace.settings["q_image_posting_ts"].astext == settings.get("q_image_posting_ts"),
            SlackSpace.settings["q_image_delivery_attempt"].astext.is_(None),
        )
    updated = query.update({"settings": _calendar_settings_update({}, {"q_image_delivery_attempt": attempt})})
    if updated != 1:
        return False
    session.commit()
    if lock_key is not None:
        session.connection(execution_options={"isolation_level": "READ COMMITTED"})
        session.execute(select(func.pg_advisory_xact_lock(lock_key)))
    if attempt is not None:
        recorded = session.query(SlackSpace.settings).filter(SlackSpace.team_id == settings["team_id"]).scalar()
        if not recorded or (recorded.get("q_image_delivery_attempt") or {}).get("id") != attempt["id"]:
            raise CalendarRegionSnapshotChanged("Calendar delivery ownership changed while reacquiring the region lock")
        if (
            not recorded.get("q_image_posting_enabled")
            or not recorded.get("q_image_repost_on_changes")
            or recorded.get("q_image_posting_channel") != attempt["channel"]
            or recorded.get("q_image_posting_ts") != settings.get("q_image_posting_ts")
            or recorded.get("q_image_posted_channel") != settings.get("q_image_posted_channel")
        ):
            session.query(SlackSpace).filter(
                SlackSpace.team_id == settings["team_id"],
                SlackSpace.settings["q_image_delivery_attempt"]["id"].astext == attempt["id"],
            ).update({"settings": _calendar_settings_update({}, {"q_image_delivery_attempt": None})})
            session.commit()
            raise CalendarRegionSnapshotChanged("Calendar delivery settings changed before dispatch")
    return True


def _adopt_calendar_delivery(settings, attempt, ts):
    predecessor_images = list(attempt.get("previous_images") or [])
    if settings.get("q_image_posting_ts") == attempt.get("previous_ts"):
        predecessor_images.extend(settings.get("q_image_posted_images") or [])
    predecessor_images = list(dict.fromkeys(predecessor_images))
    settings.update(attempt["images"])
    settings["q_image_posted_images"] = [
        attempt["images"][f"calendar_image_{week}"]
        for week in WEEK_LABELS
        if attempt["images"].get(f"calendar_image_{week}")
    ]
    settings["q_image_posting_ts"] = ts
    settings["q_image_posted_channel"] = attempt["channel"]
    settings["q_image_posted_content_hash"] = attempt["content_hash"]
    settings["q_image_last_repost_at"] = datetime.now(UTC).isoformat()
    settings["q_image_repost_pending"] = False
    settings["q_image_delivery_attempt"] = None
    if attempt.get("previous_ts"):
        pending = list(settings.get("q_image_pending_message_deletions") or [])
        message = {"channel": attempt["previous_channel"], "ts": attempt["previous_ts"]}
        if attempt.get("previous_images") is not None or predecessor_images:
            message["images"] = predecessor_images
        if message not in pending:
            pending.append(message)
        settings["q_image_deferred_file_deletions"] = list(
            dict.fromkeys([*(settings.get("q_image_deferred_file_deletions") or []), *predecessor_images])
        )
        settings["q_image_pending_message_deletions"] = pending


def _recover_calendar_delivery(settings, client):
    attempt = settings["q_image_delivery_attempt"]
    cursor = None
    for _ in range(20):
        response = client.conversations_history(
            channel=attempt["channel"],
            oldest=attempt["oldest"],
            limit=100,
            include_all_metadata=True,
            **({"cursor": cursor} if cursor else {}),
        )
        if response.get("ok") is not True:
            raise CalendarSlackPostError(safe_to_discard=False)
        for message in response.get("messages", []):
            metadata = message.get("metadata") or {}
            if (
                metadata.get("event_type") == "f3_calendar_replacement"
                and metadata.get("event_payload", {}).get("delivery_id") == attempt["id"]
            ):
                _adopt_calendar_delivery(settings, attempt, message["ts"])
                return
        cursor = response.get("response_metadata", {}).get("next_cursor")
        if not cursor:
            break
    # Absence from history cannot prove that a timed-out write was rejected.
    raise CalendarSlackPostError(safe_to_discard=False)


def post_calendar_to_slack(
    slack_app_settings: dict,
    num_weeks: int,
    first_sunday_run: bool,
    session=None,
    lock_key=None,
    previous_images=None,
    check_only=False,
) -> None:
    print("Posting to Slack channel")
    client = slack_client_for_team(slack_app_settings["team_id"])
    if client is None:
        if slack_app_settings.get("q_image_delivery_attempt"):
            raise CalendarSlackPostError(safe_to_discard=False)
        print("No Slack installation for this region; skipping Slack post")
        return
    uncertain_delivery = slack_app_settings.get("q_image_delivery_attempt")
    if uncertain_delivery and slack_app_settings.get("q_image_repost_on_changes"):
        _recover_calendar_delivery(slack_app_settings, client)
        return
    if uncertain_delivery and not slack_app_settings.get("q_image_posting_ts"):
        log_error_event(
            logger,
            "slack.calendar_images.delivery_paused_unresolved_attempt",
            RuntimeError("Unresolved delivery has no confirmed message"),
            level=logging.ERROR,
            team_id=slack_app_settings["team_id"],
        )
        return
    block_list = [blocks.HeaderBlock(text=":calendar: Q Calendar")]
    for week in WEEK_LABELS[:num_weeks]:
        image_name = slack_app_settings.get(f"calendar_image_{week}")
        if image_name:
            block_list.append(
                image_or_link_block(
                    image_url=storage.public_url(storage.CALENDAR_IMAGES, image_name),
                    alt_text=WEEK_ALT_TEXT[week],
                )
            )
    block_list.append(
        blocks.ActionsBlock(
            elements=[
                blocks.ButtonElement(
                    text=":calendar: Open Full Calendar",
                    action_id=actions.OPEN_CALENDAR_BUTTON,
                ),
                blocks.ButtonElement(
                    text=":world_map: Nearby Special Events",
                    action_id=actions.NEARBY_EVENTS_OPEN,
                ),
            ]
        )
    )
    block_list.extend(create_special_events_blocks(slack_app_settings, session))
    repost_enabled = slack_app_settings.get("q_image_repost_on_changes") is True
    serialized_blocks = json.dumps([block.to_dict() for block in block_list], sort_keys=True)
    stable_content = CALENDAR_IMAGE_V1_PATTERN.sub(
        lambda match: (
            f"{match['region_id']}-{match['week']}-"
            + str(slack_app_settings.get(f"calendar_visible_{match['week']}") or match["fingerprint"])
            + ".png"
        ),
        serialized_blocks,
    )
    content_hash = hashlib.sha256(stable_content.encode()).hexdigest()
    changed = slack_app_settings.get("q_image_posted_content_hash") != content_hash
    repost_due = calendar_repost_is_due(slack_app_settings, datetime.now(UTC))
    posted_channel = slack_app_settings.get("q_image_posted_channel") or slack_app_settings["q_image_posting_channel"]
    channel_changed = posted_channel != slack_app_settings["q_image_posting_channel"]
    delivery_channel = slack_app_settings["q_image_posting_channel"]
    should_repost = (
        repost_enabled
        and repost_due
        and (
            changed
            or channel_changed
            or slack_app_settings.get("q_image_repost_pending")
            or not slack_app_settings.get("q_image_posting_ts")
        )
    )
    if (
        check_only
        and not changed
        and not channel_changed
        and not slack_app_settings.get("q_image_repost_pending")
        and slack_app_settings.get("q_image_posting_ts")
    ):
        return
    if repost_enabled and (changed or channel_changed):
        slack_app_settings["q_image_repost_pending"] = not should_repost
    if not repost_enabled:
        slack_app_settings["q_image_repost_pending"] = False
    all_attempts_rejected = True
    try:
        if should_repost:
            previous_ts = slack_app_settings.get("q_image_posting_ts")
            previous_channel = (
                slack_app_settings.get("q_image_posted_channel") or slack_app_settings["q_image_posting_channel"]
            )
            attempt = {
                "id": str(uuid4()),
                "channel": delivery_channel,
                "previous_ts": previous_ts,
                "previous_channel": previous_channel,
                "previous_images": slack_app_settings.get("q_image_posted_images") or previous_images,
                "content_hash": content_hash,
                "oldest": str(int(datetime.now(UTC).timestamp()) - 60),
                "images": {
                    key: value
                    for key, value in slack_app_settings.items()
                    if key.startswith("calendar_image_") or key.startswith("calendar_visible_")
                },
            }
            if not _save_delivery_attempt(slack_app_settings, attempt, session, lock_key):
                latest = session.execute(
                    select(SlackSpace.settings).where(SlackSpace.team_id == slack_app_settings["team_id"])
                ).scalar_one()
                for key in (
                    "q_image_repost_on_changes",
                    "q_image_posting_enabled",
                    "q_image_posting_channel",
                    "q_image_posted_channel",
                    "q_image_posting_ts",
                    "q_image_delivery_attempt",
                    "q_image_posted_content_hash",
                    "q_image_last_repost_at",
                    "q_image_posted_images",
                    "q_image_repost_pending",
                ):
                    slack_app_settings[key] = latest.get(key)
                if not slack_posting_enabled(slack_app_settings):
                    return
                return post_calendar_to_slack(
                    slack_app_settings, num_weeks, first_sunday_run, session, lock_key, previous_images
                )
            slack_app_settings["q_image_delivery_attempt"] = attempt
            try:
                replacement_client = copy(client)
                replacement_client.retry_handlers = []
                response = replacement_client.chat_postMessage(
                    channel=delivery_channel,
                    text="Q Sheet",
                    blocks=block_list,
                    metadata={"event_type": "f3_calendar_replacement", "event_payload": {"delivery_id": attempt["id"]}},
                )
                if response["ok"] is not True:
                    raise SlackApiError("Calendar replacement rejected", response)
            except Exception as error:
                rejected = _replacement_was_rejected(error)
                if rejected:
                    _save_delivery_attempt(slack_app_settings, None, session, lock_key)
                    slack_app_settings["q_image_delivery_attempt"] = None
                raise CalendarSlackPostError(safe_to_discard=rejected) from error
            _adopt_calendar_delivery(slack_app_settings, attempt, response["ts"])
        elif slack_app_settings.get("q_image_posting_ts") and (
            repost_enabled or uncertain_delivery or not first_sunday_run
        ):
            delivery_channel = posted_channel if repost_enabled or uncertain_delivery else delivery_channel
            try:
                response = client.chat_update(
                    channel=delivery_channel,
                    ts=slack_app_settings["q_image_posting_ts"],
                    blocks=block_list,
                    text="Q Sheet",
                )
                if response["ok"] is not True:
                    raise CalendarSlackPostError(safe_to_discard=response["ok"] is False)
            except Exception as e:
                if uncertain_delivery and not repost_enabled:
                    if isinstance(e, SlackApiError) and e.response.get("error") == "message_not_found":
                        log_error_event(
                            logger,
                            "slack.calendar_images.confirmed_message_missing",
                            e,
                            level=logging.ERROR,
                            team_id=slack_app_settings["team_id"],
                        )
                        return
                    raise
                if repost_enabled:
                    if isinstance(e, SlackApiError) and e.response.get("error") == "message_not_found":
                        slack_app_settings["q_image_repost_pending"] = True
                        if repost_due:
                            return post_calendar_to_slack(
                                slack_app_settings, num_weeks, first_sunday_run, session, lock_key, previous_images
                            )
                        log_error_event(
                            logger,
                            "slack.calendar_images.replacement_deferred",
                            e,
                            level=logging.WARNING,
                            team_id=slack_app_settings["team_id"],
                        )
                        return
                    raise
                all_attempts_rejected = _slack_attempt_was_rejected(e)
                log_error_event(
                    logger,
                    "slack.calendar_images.message_update_failed",
                    e,
                    level=logging.WARNING,
                    team_id=slack_app_settings["team_id"],
                )
                response = client.chat_postMessage(
                    channel=slack_app_settings["q_image_posting_channel"],
                    text="Q Sheet",
                    blocks=block_list,
                )
                if response["ok"] is not True:
                    raise CalendarSlackPostError(safe_to_discard=response["ok"] is False) from e
                slack_app_settings["q_image_posting_ts"] = response["ts"]
        else:
            response = client.chat_postMessage(
                channel=slack_app_settings["q_image_posting_channel"],
                text="Q Sheet",
                blocks=block_list,
            )
            if response["ok"] is not True:
                raise CalendarSlackPostError(safe_to_discard=response["ok"] is False)
            slack_app_settings["q_image_posting_ts"] = response["ts"]
        slack_app_settings["q_image_posted_channel"] = delivery_channel
        slack_app_settings["q_image_posted_images"] = [
            slack_app_settings[f"calendar_image_{week}"]
            for week in WEEK_LABELS
            if slack_app_settings.get(f"calendar_image_{week}")
        ]
        slack_app_settings["q_image_posted_content_hash"] = content_hash
    except Exception as e:
        log_error_event(logger, "slack.calendar_images.post_failed", e, team_id=slack_app_settings["team_id"])
        raise CalendarSlackPostError(safe_to_discard=all_attempts_rejected and _slack_attempt_was_rejected(e)) from e


def slack_posting_enabled(slack_app_settings: dict) -> bool:
    return bool(slack_app_settings.get("q_image_posting_enabled") and slack_app_settings.get("q_image_posting_channel"))


def calendar_weeks_shown(slack_app_settings: dict) -> int:
    num_weeks = safe_convert(slack_app_settings.get("calendar_weeks_shown"), int) or 2
    return max(1, min(num_weeks, MAX_CALENDAR_WEEKS))


def calendar_image_is_stale(
    filename, region_id: int, week: str, max_changed: datetime, query_started_at: datetime, fingerprint: str
) -> bool:
    metadata = parse_calendar_image_filename(filename, region_id, week, query_started_at)
    if metadata is None:
        return True
    generated_at, saved_fingerprint = metadata
    # DB timestamp-without-timezone columns contain UTC values.
    if max_changed.tzinfo is None:
        max_changed = max_changed.replace(tzinfo=UTC)
    return max_changed > generated_at or saved_fingerprint != fingerprint


def _build_calendar_query(session, current_week_start, overall_end):
    calendar_region_id = bindparam(CALENDAR_REGION_BIND_PARAMETER, type_=Integer)
    firstq_subquery = (
        select(
            Attendance.event_instance_id,
            Attendance.user_id,
            func.row_number().over(partition_by=Attendance.event_instance_id, order_by=Attendance.created).label("rn"),
        )
        .select_from(Attendance)
        .join(EventInstance, EventInstance.id == Attendance.event_instance_id)
        .join(Org, EventInstance.org_id == Org.id)
        .filter(
            Attendance.attendance_type == Attendance_Type.q,
            EventInstance.start_date >= current_week_start,
            EventInstance.start_date < overall_end,
            Org.parent_id == calendar_region_id,
        )
        .alias()
    )

    attendance_subquery = (
        select(
            Attendance.event_instance_id,
            func.max(Attendance.updated).label("q_last_updated"),
        )
        .select_from(Attendance)
        .join(EventInstance, EventInstance.id == Attendance.event_instance_id)
        .join(Org, EventInstance.org_id == Org.id)
        .filter(
            Attendance.attendance_type == Attendance_Type.q,
            EventInstance.start_date >= current_week_start,
            EventInstance.start_date < overall_end,
            Org.parent_id == calendar_region_id,
        )
        .group_by(Attendance.event_instance_id)
        .alias()
    )

    RegionOrg = aliased(Org)

    query = (
        session.query(
            EventInstance.start_date,
            EventInstance.start_time,
            EventInstance.updated.label("event_updated"),
            EventInstance.pax_count,
            EventInstance.series_exception,
            EventTag.name.label("event_tag"),
            EventTag.color.label("event_tag_color"),
            EventType.name.label("event_type"),
            EventType.acronym.label("event_acronym"),
            Org.name.label("ao_name"),
            Org.description.label("ao_description"),
            Org.parent_id.label("ao_parent_id"),
            User.f3_name.label("q_name"),
            Location.name.label("location_name"),
            Location.description.label("location_description"),
            Location.address_street.label("location_address_street"),
            attendance_subquery.c.q_last_updated,
            RegionOrg.name.label("region_name"),
            RegionOrg.id.label("region_id"),
        )
        .select_from(EventInstance)
        .outerjoin(EventTag_x_EventInstance, EventInstance.id == EventTag_x_EventInstance.event_instance_id)
        .outerjoin(EventTag, EventTag_x_EventInstance.event_tag_id == EventTag.id)
        .join(EventType_x_EventInstance, EventInstance.id == EventType_x_EventInstance.event_instance_id)
        .join(EventType, EventType_x_EventInstance.event_type_id == EventType.id)
        .join(Org, EventInstance.org_id == Org.id)
        .join(RegionOrg, RegionOrg.id == Org.parent_id)
        .outerjoin(Location, EventInstance.location_id == Location.id)
        .outerjoin(
            firstq_subquery,
            and_(EventInstance.id == firstq_subquery.c.event_instance_id, firstq_subquery.c.rn == 1),
        )
        .outerjoin(User, User.id == firstq_subquery.c.user_id)
        .outerjoin(attendance_subquery, EventInstance.id == attendance_subquery.c.event_instance_id)
        .filter(
            (EventInstance.start_date >= current_week_start),
            (EventInstance.start_date < overall_end),
            (EventInstance.is_active),
            # (EventInstance.series_id.is_not(None)),
            or_(EventTag.name.is_(None), EventTag.name != "Off-The-Books"),
        )
    )
    return query, RegionOrg


def _calendar_settings_update(previous: dict, current: dict):
    preferences = {"q_image_repost_on_changes", "q_image_posting_enabled", "q_image_posting_channel"}
    removed = [key for key in previous if key not in current and key not in preferences]
    patch = {
        key: value
        for key, value in current.items()
        if key not in preferences and (key not in previous or previous[key] != value)
    }
    if "q_image_delivery_attempt" in current:
        patch["q_image_delivery_attempt"] = current["q_image_delivery_attempt"]
    payload = cast(patch, JSONB)
    if patch.get("q_image_repost_pending") is True:
        payload = case(
            (
                SlackSpace.settings["q_image_repost_on_changes"].as_boolean().is_(False),
                cast({**patch, "q_image_repost_pending": False}, JSONB),
            ),
            else_=payload,
        )
    return func.coalesce(SlackSpace.settings, cast({}, JSONB)).op("-")(cast(removed, ARRAY(Text))).op("||")(payload)


def generate_calendar_images(force: bool = False):
    import pandas as pd

    with get_session() as session:
        tomorrow_day_of_week = (current_date_cst() + timedelta(days=1)).weekday()
        current_week_start = current_date_cst() + timedelta(days=-tomorrow_day_of_week + 1)
        overall_end = current_week_start + timedelta(weeks=MAX_CALENDAR_WEEKS)
        query, RegionOrg = _build_calendar_query(session, current_week_start, overall_end)

        region_org_records = (
            session.query(Org, Org_x_SlackSpace, SlackSpace)
            .select_from(Org)
            .join(Org_x_SlackSpace, Org.id == Org_x_SlackSpace.org_id)
            .join(SlackSpace, Org_x_SlackSpace.slack_space_id == SlackSpace.id)
            .filter(Org.org_type == Org_Type.region)
            .all()
        )

        for region_org_record in region_org_records:
            region_id = region_org_record[0].id
            try:
                # Release discovery/previous reads before waiting for another run:
                # retaining their connection or table locks can block the holder.
                session.close()
                with session:
                    lock_key = calendar_region_lock_key(region_id)
                    session.connection(execution_options={"isolation_level": "READ COMMITTED"})
                    session.execute(select(func.pg_advisory_xact_lock(lock_key)))
                    session.add(region_org_record[2])
                    session.refresh(region_org_record[2], attribute_names=["settings"])
                    # Read a fresh region snapshot only after acquiring its lock.
                    # Use query start, not export completion, as the watermark.
                    generation_started_at = datetime.now(UTC)
                    results = (
                        query.filter(RegionOrg.id == region_id)
                        .params(**{CALENDAR_REGION_BIND_PARAMETER: region_id})
                        .all()
                    )
                    df_full = pd.DataFrame(results, columns=[column.key for column in query.statement.selected_columns])
                    event_tags = session.query(EventTag).all()
                    original_settings = deepcopy(region_org_record[2].settings)
                    slack_app_settings: dict = deepcopy(original_settings)
                    recovered_delivery = bool(slack_app_settings.get("q_image_delivery_attempt"))
                    if recovered_delivery and slack_app_settings.get("q_image_repost_on_changes"):
                        recovery_client = slack_client_for_team(slack_app_settings["team_id"])
                        if recovery_client is None:
                            raise CalendarSlackPostError(safe_to_discard=False)
                        _recover_calendar_delivery(slack_app_settings, recovery_client)
                        session.query(SlackSpace).filter(SlackSpace.team_id == slack_app_settings["team_id"]).update(
                            {"settings": _calendar_settings_update(original_settings, slack_app_settings)}
                        )
                        session.commit()
                        session.connection(execution_options={"isolation_level": "READ COMMITTED"})
                        session.execute(select(func.pg_advisory_xact_lock(lock_key)))
                        session.refresh(region_org_record[2], attribute_names=["settings"])
                        original_settings = deepcopy(region_org_record[2].settings)
                        slack_app_settings = deepcopy(original_settings)
                    attempted_deletions = set()
                    cleanup_updated = retry_calendar_message_deletions(
                        slack_app_settings, attempted=attempted_deletions
                    )
                    pending_deletions = []
                    pending_deletions.extend(slack_app_settings.get("q_image_deferred_file_deletions", []) or [])
                    cleanup_updated = cleanup_updated or bool(pending_deletions)
                    generated_backing_files = []
                    region_name = region_org_record[0].name
                    print(f"Running for {region_name}")

                    group_by_option = slack_app_settings.get("calendar_group_by_option") or "ao"
                    color_dict_region = {t.name: t.color for t in event_tags if t.specific_org_id == region_id}
                    color_dict_nation_not_black = {
                        t.name: t.color for t in event_tags if t.specific_org_id is None and t.color != "Black"
                    }
                    color_dict_nation_black = {
                        t.name: t.color for t in event_tags if t.specific_org_id is None and t.color == "Black"
                    }
                    color_dict_generic = {
                        "OPEN!": slack_app_settings.get("open_event_color") or "Green",
                        "CLOSED": "Closed",
                    }
                    all_color_dicts = {
                        "region": color_dict_region,
                        "nation_not_black": color_dict_nation_not_black,
                        "nation_black": color_dict_nation_black,
                        "generic": color_dict_generic,
                    }
                    num_weeks = calendar_weeks_shown(slack_app_settings)
                    calendar_updated = bool(
                        slack_app_settings.get("q_image_repost_on_changes")
                        and (
                            slack_app_settings.get("q_image_repost_pending")
                            or (
                                slack_app_settings.get("q_image_posted_channel")
                                and slack_app_settings.get("q_image_posted_channel")
                                != slack_app_settings.get("q_image_posting_channel")
                            )
                        )
                        and calendar_repost_is_due(slack_app_settings, datetime.now(UTC))
                    )
                    calendar_updated = (
                        remove_stale_week_images(
                            slack_app_settings, region_id, num_weeks, pending_deletions, generation_started_at
                        )
                        or calendar_updated
                    )
                    now_cst = datetime.now(pytz.timezone("US/Central"))
                    first_sunday_run = now_cst.weekday() == 6 and now_cst.hour < 1

                    for week_index, week in enumerate(WEEK_LABELS[:num_weeks]):
                        week_start = current_week_start + timedelta(weeks=week_index)
                        week_end = week_start + timedelta(days=7)
                        df = df_full[(df_full["start_date"] >= week_start) & (df_full["start_date"] < week_end)].copy()
                        # Remove obsolete images instead of rendering empty calendars.
                        if df.empty:
                            calendar_updated = (
                                _remove_week_image(
                                    slack_app_settings, region_id, week, pending_deletions, generation_started_at
                                )
                                or calendar_updated
                            )
                            continue

                        max_event_updated = (
                            datetime(year=1900, month=1, day=1)
                            if df["event_updated"].isnull().all()
                            else df["event_updated"].max()
                        )
                        max_q_last_updated = (
                            datetime(year=1900, month=1, day=1)
                            if df["q_last_updated"].isnull().all()
                            else df["q_last_updated"].max()
                        )
                        max_changed = max(max_event_updated, max_q_last_updated)
                        # Hash rendering inputs, not timestamps or unused query metadata.
                        content = df.drop(
                            columns=[
                                "event_updated",
                                "q_last_updated",
                                "ao_parent_id",
                                "region_name",
                                "region_id",
                                "event_type",
                                "event_tag_color",
                            ]
                        )
                        # Sort serialized rows so database row order does not invalidate images.
                        # Include week boundaries so the displayed range rolls forward on Sundays.
                        fingerprint = hashlib.sha256(
                            (
                                str(week_start)
                                + str(week_end)
                                + str(group_by_option)
                                + json.dumps(all_color_dicts, sort_keys=True)
                                + repr(
                                    sorted(
                                        json.dumps(row, sort_keys=True)
                                        for row in json.loads(content.to_json(orient="records", date_format="iso"))
                                    )
                                )
                            ).encode()
                        ).hexdigest()
                        max_changed = datetime(year=1900, month=1, day=1) if pd.isnull(max_changed) else max_changed

                        if (
                            calendar_image_is_stale(
                                slack_app_settings.get(f"calendar_image_{week}"),
                                region_id,
                                week,
                                max_changed,
                                generation_started_at,
                                fingerprint,
                            )
                            or first_sunday_run
                            or LOCAL_DEVELOPMENT
                            or force
                        ):
                            # convert start_date from date to string
                            df.loc[:, "event_date"] = pd.to_datetime(df["start_date"])
                            df.loc[:, "event_date_fmt"] = df["event_date"].dt.strftime("%Y/%m/%d")
                            _prepare_calendar_labels(df)

                            # Override label for closed events
                            df.loc[df["series_exception"] == Series_Exception.closed, "label"] = "CLOSED"

                            if group_by_option == "ao":
                                df.loc[:, "AO\nLocation"] = (
                                    df["ao_name"].str.cat(df["ao_description"], sep="\n", na_rep="").str.rstrip("\n")
                                )
                                row_key_col = "AO\nLocation"
                                value_col = "label"
                                sort_key_col = "ao_name"
                            else:
                                # Create a readable location label similar to `get_location_display_name`.
                                location_name = df["location_name"].fillna("")
                                location_description = df["location_description"].fillna("")
                                location_address_street = df["location_address_street"].fillna("")

                                df.loc[:, "Location"] = location_name
                                desc_mask = (df["Location"] == "") & (location_description != "")
                                df.loc[desc_mask, "Location"] = location_description[desc_mask].str[:30]
                                street_mask = (df["Location"] == "") & (location_address_street != "")
                                df.loc[street_mask, "Location"] = location_address_street[street_mask].str[:30]
                                # Fallback to ao name if no location info is available
                                df.loc[df["Location"] == "", "Location"] = df["ao_name"]

                                # Include AO name in the cell now that the row header is the location.
                                df.loc[:, "cell_label"] = df["ao_name"] + "\n" + df["label"]
                                row_key_col = "Location"
                                value_col = "cell_label"
                                sort_key_col = "Location"

                            df.loc[:, "event_day_of_week"] = df["event_date"].dt.day_name()
                            _write_debug_csv(df, region_id, region_name, week)

                            # Combine cells for days within the chosen grouping (AO vs location).
                            df.sort_values(
                                [sort_key_col, "event_date", "event_time"],
                                key=lambda column: (
                                    column.map(_calendar_time_sort_key) if column.name == "event_time" else column
                                ),
                                ignore_index=True,
                                inplace=True,
                            )
                            prior_date = ""
                            prior_label = ""
                            prior_group_key = ""
                            include_list = []
                            for i in range(len(df)):
                                row2 = df.loc[i]
                                if (row2["event_date_fmt"] == prior_date) & (row2[sort_key_col] == prior_group_key):
                                    df.loc[i, value_col] = prior_label + "\n" + df.loc[i, value_col]
                                    prior_label = df.loc[i, value_col]
                                    include_list.append(False)
                                else:
                                    if prior_label != "":
                                        include_list.append(True)
                                    prior_date = row2["event_date_fmt"]
                                    prior_group_key = row2[sort_key_col]
                                    prior_label = row2[value_col]

                            include_list.append(True)

                            # filter out duplicate dates
                            df = df[include_list]

                            # Reshape to wide format by date
                            df2 = df.pivot(
                                index=row_key_col,
                                columns=["event_day_of_week", "event_date_fmt"],
                                values=value_col,
                            ).fillna("")

                            # Sort and enforce word wrap on labels
                            df2.sort_index(axis=1, level=["event_date_fmt"], inplace=True)
                            df2.columns = df2.columns.map("\n".join).str.strip("\n")
                            df2.reset_index(inplace=True)

                            # Take out "The " for sorting
                            grouping_sort_col = f"{row_key_col}2"
                            df2[grouping_sort_col] = df2[row_key_col].str.replace("The ", "")
                            df2.sort_values(by=[grouping_sort_col], axis=0, inplace=True)
                            df2.drop([grouping_sort_col], axis=1, inplace=True)
                            df2.reset_index(inplace=True, drop=True)

                            # Add timestamp footer row
                            now_cst = datetime.now(pytz.timezone("US/Central"))
                            timestamp_str = f"Last updated at {now_cst.strftime('%m/%d %I:%M %p')} CST"
                            footer_row = dict.fromkeys(df2.columns, "")
                            footer_row[row_key_col] = timestamp_str
                            df2 = pd.concat([df2, pd.DataFrame([footer_row])], ignore_index=True)

                            # Set CSS properties for th elements in dataframe
                            th_props = [
                                ("font-size", "15px"),
                                ("text-align", "center"),
                                ("font-weight", "bold"),
                                ("color", "#F0FFFF"),
                                ("background-color", "#000000"),
                                ("white-space", "pre-wrap"),
                                ("border", "1px solid #F0FFFF"),
                            ]

                            # Set CSS properties for td elements in dataframe
                            td_props = [
                                ("font-size", "15px"),
                                ("text-align", "center"),
                                ("white-space", "pre-wrap"),
                                # ('background-color', '#000000'),
                                # ("color", "#F0FFFF"),
                                ("border", "1px solid #F0FFFF"),
                            ]

                            # Set table styles
                            styles = [
                                {"selector": "th", "props": th_props},
                                {"selector": "td", "props": td_props},
                            ]

                            # set style and export png
                            # df_styled = df2.style.set_table_styles(styles).apply(highlight_cells).hide_index()
                            # apply styles, hide the index
                            visible_table = _style_calendar_table(df2.iloc[:-1], styles, all_color_dicts)
                            visible_table = visible_table.apply(set_text_color, color_dicts=all_color_dicts, axis=1)
                            slack_app_settings[f"calendar_visible_{week}"] = hashlib.sha256(
                                visible_table.to_html(table_uuid="calendar").encode()
                            ).hexdigest()
                            df_styled = _style_calendar_table(df2, styles, all_color_dicts)
                            df_styled = df_styled.apply(set_text_color, color_dicts=all_color_dicts, axis=1)

                            # create calendar image
                            random_chars = "".join(random.choices("abcdefghijklmnopqrstuvwxyz", k=10))
                            filename = (
                                f"{region_id}-{week}-v1-"
                                f"{generation_started_at.strftime(CALENDAR_IMAGE_TIMESTAMP_FORMAT)}-"
                                f"{fingerprint}-{random_chars}.png"
                            )
                            filename_static = f"{region_id}-{week}.png"
                            with storage.writable_path(storage.CALENDAR_IMAGES, filename, "image/png") as path:
                                export_table_png(df_styled, path)
                            generated_backing_files.append((week, filename))
                            if DB_SCHEMA == "f3_prod":
                                storage.copy(storage.CALENDAR_IMAGES, filename, filename_static)

                            existing_file = slack_app_settings.get(f"calendar_image_{week}")
                            if calendar_image_is_safe_to_delete(existing_file, region_id, week, generation_started_at):
                                pending_deletions.append(existing_file)
                            slack_app_settings[f"calendar_image_{week}"] = filename
                            calendar_updated = True

                    delivery_refresh_required = calendar_updated
                    calendar_updated = calendar_updated or slack_app_settings.get("q_image_repost_on_changes") is True
                    if calendar_updated or cleanup_updated:
                        if calendar_updated and slack_posting_enabled(slack_app_settings):
                            try:
                                post_calendar_to_slack(
                                    slack_app_settings,
                                    num_weeks,
                                    first_sunday_run,
                                    session,
                                    lock_key,
                                    [
                                        original_settings[f"calendar_image_{week}"]
                                        for week in WEEK_LABELS
                                        if original_settings.get(f"calendar_image_{week}")
                                    ],
                                    check_only=not delivery_refresh_required,
                                )
                            except CalendarSlackPostError as posting_error:
                                if not posting_error.safe_to_discard:
                                    raise
                                # Only definite rejection of every attempt permits cleanup.
                                # A later DB failure may leave Slack referencing these files.
                                for generated_week, new_file in generated_backing_files:
                                    if parse_calendar_image_filename(
                                        new_file, region_id, generated_week, generation_started_at
                                    ) is None or new_file in [
                                        region_org_record[2].settings.get(f"calendar_image_{label}")
                                        for label in WEEK_LABELS
                                    ]:
                                        continue
                                    try:
                                        storage.delete(storage.CALENDAR_IMAGES, new_file)
                                    except FileNotFoundError:
                                        pass
                                    except Exception as cleanup_error:
                                        log_error_event(
                                            logger,
                                            "slack.calendar_images.unposted_image_delete_failed",
                                            cleanup_error,
                                            region_id=region_id,
                                        )
                                raise

                        if slack_app_settings.get("q_image_pending_message_deletions"):
                            # Failed message deletion must not leave its images broken.
                            deferred = slack_app_settings.get("q_image_deferred_file_deletions") or []
                            slack_app_settings["q_image_deferred_file_deletions"] = list(
                                dict.fromkeys([*deferred, *pending_deletions])
                            )

                        # Settings hold the bot token and SMTP password; never print them.
                        print(f"Updating Slack app settings for region {region_name}")
                        session.query(SlackSpace).filter(SlackSpace.team_id == slack_app_settings["team_id"]).update(
                            {"settings": _calendar_settings_update(original_settings, slack_app_settings)}
                        )
                        session.commit()
                        # A failed ownership save must leave the only tracked post available.
                        pending_messages = list(slack_app_settings.get("q_image_pending_message_deletions") or [])
                        if retry_calendar_message_deletions(slack_app_settings, attempted=attempted_deletions):
                            deleted_messages = [
                                message
                                for message in pending_messages
                                if message not in slack_app_settings["q_image_pending_message_deletions"]
                            ]
                            # Another refresh can commit while Slack processes deletion.
                            session.connection(execution_options={"isolation_level": "READ COMMITTED"})
                            session.execute(select(func.pg_advisory_xact_lock(lock_key)))
                            session.refresh(region_org_record[2], attribute_names=["settings"])
                            original_settings = deepcopy(region_org_record[2].settings)
                            slack_app_settings = deepcopy(original_settings)
                            slack_app_settings["q_image_pending_message_deletions"] = [
                                message
                                for message in (slack_app_settings.get("q_image_pending_message_deletions") or [])
                                if message not in deleted_messages
                            ]
                            cleanup_updated = True
                            pending_deletions.extend(
                                slack_app_settings.get("q_image_deferred_file_deletions", []) or []
                            )
                            session.query(SlackSpace).filter(
                                SlackSpace.team_id == slack_app_settings["team_id"]
                            ).update({"settings": _calendar_settings_update(original_settings, slack_app_settings)})
                            session.commit()
                    cleanup_settings = slack_app_settings
                    cleanup_df = df_full
                    if (calendar_updated or cleanup_updated) and pending_deletions:
                        # Commit released the lock. Another run may have published
                        # in that gap, so reacquire and reread before any deletion.
                        session.connection(execution_options={"isolation_level": "READ COMMITTED"})
                        session.execute(select(func.pg_advisory_xact_lock(lock_key)))
                        session.refresh(region_org_record[2], attribute_names=["settings"])
                        cleanup_settings = region_org_record[2].settings
                        results = (
                            query.filter(RegionOrg.id == region_id)
                            .params(**{CALENDAR_REGION_BIND_PARAMETER: region_id})
                            .all()
                        )
                        cleanup_df = pd.DataFrame(
                            results, columns=[column.key for column in query.statement.selected_columns]
                        )
                    # With no settings change, the original lock still protects retries.
                    deleted_files = []
                    protected_files = set()
                    unresolved = cleanup_settings.get("q_image_delivery_attempt") or {}
                    protected_files.update(unresolved.get("images", {}).values())
                    protected_files.update(unresolved.get("previous_images") or [])
                    for message in cleanup_settings.get("q_image_pending_message_deletions") or []:
                        protected_files.update(message.get("images", pending_deletions))
                    for old_file in dict.fromkeys(pending_deletions):
                        if old_file in protected_files:
                            continue
                        if old_file in [cleanup_settings.get(f"calendar_image_{label}") for label in WEEK_LABELS]:
                            continue
                        stable_week = next(
                            (label for label in WEEK_LABELS if old_file == f"{region_id}-{label}.png"), None
                        )
                        if stable_week is not None:
                            week_index = WEEK_LABELS.index(stable_week)
                            week_start = current_week_start + timedelta(weeks=week_index)
                            week_end = week_start + timedelta(days=7)
                            if cleanup_settings.get(f"calendar_image_{stable_week}") or (
                                week_index < calendar_weeks_shown(cleanup_settings)
                                and not cleanup_df[
                                    (cleanup_df["start_date"] >= week_start) & (cleanup_df["start_date"] < week_end)
                                ].empty
                            ):
                                continue
                        try:
                            storage.delete(storage.CALENDAR_IMAGES, old_file)
                            deleted_files.append(old_file)
                        except FileNotFoundError:
                            deleted_files.append(old_file)
                        except Exception as e:
                            log_error_event(
                                logger, "slack.calendar_images.old_image_delete_failed", e, region_id=region_id
                            )

                    if set(deleted_files).intersection(cleanup_settings.get("q_image_deferred_file_deletions") or []):
                        updated_cleanup = deepcopy(cleanup_settings)
                        updated_cleanup["q_image_deferred_file_deletions"] = [
                            filename
                            for filename in (cleanup_settings.get("q_image_deferred_file_deletions") or [])
                            if filename not in deleted_files
                        ]
                        if not updated_cleanup["q_image_deferred_file_deletions"]:
                            updated_cleanup.pop("q_image_deferred_file_deletions")
                        session.query(SlackSpace).filter(SlackSpace.team_id == slack_app_settings["team_id"]).update(
                            {"settings": _calendar_settings_update(cleanup_settings, updated_cleanup)}
                        )
                        session.commit()

            except Exception as e:
                session.rollback()
                log_error_event(logger, "slack.calendar_images.region_failed", e, region_id=region_id)

    update_local_region_records()


def create_special_events_text(events: List[EventInstance], slack_settings_dict: dict, max_events: int = 10) -> str:
    text = ""
    special_days_out = slack_settings_dict.get("calendar_config_special_days_out")
    if special_days_out == 0:
        return ""
    if special_days_out is not None:
        events = [e for e in events if (e.start_date - current_date_cst()).days <= special_days_out]

    for i, event in enumerate(events[:max_events]):
        text += f"{i + 1}. *{listed_name(event.name)}* - {event.start_date.strftime('%A, %B %d')} - {event.start_time or 'TBD'} @ {listed_name(event.org.name)}\n"  # noqa

        if event.preblast_ts:
            # TODO: need to make this work for region-level events
            if slack_settings_dict.get("default_preblast_destination") == "specified_channel":
                channel_id = slack_settings_dict.get("preblast_destination_channel")
            else:
                channel_id = ((getattr(event.org, "meta", None) if event.org else None) or {}).get("slack_channel_id")

            if channel_id:
                text += f"<slack://channel?team={slack_settings_dict.get('team_id')}&id={channel_id}&ts={float(event.preblast_ts):.6f}|Click here to go to the preblast thread!>\n"  # noqa

    return text


def special_events_text(slack_settings_dict: dict, session=None) -> str:
    """The region's upcoming special events as listed on its calendar post, or "" when none are shown."""
    if slack_settings_dict.get("org_id") is None:
        # Without a region the filters below would match events of every org that has no parent.
        return ""
    filters = [
        or_(
            EventInstance.org_id == slack_settings_dict.get("org_id"),
            EventInstance.org.has(Org.parent_id == slack_settings_dict.get("org_id")),
        ),
        EventInstance.start_date >= current_date_cst(),
        EventInstance.is_active,
        EventInstance.highlight,
        or_(EventInstance.series_exception.is_(None), EventInstance.series_exception != Series_Exception.closed),
    ]
    if session is None:
        special_events: List[EventInstance] = DbManager.find_records(
            cls=EventInstance, filters=filters, joinedloads=[EventInstance.org]
        )
    else:
        special_events = session.query(EventInstance).options(joinedload(EventInstance.org)).filter(*filters).all()
    # limit to 10 upcoming events
    # An event with no start time goes after that day's timed events.
    special_events = sorted(special_events, key=lambda x: (x.start_date, not x.start_time, x.start_time or ""))[:10]
    return create_special_events_text(special_events, slack_settings_dict)


# Slack's limit on a section block's text.
SECTION_TEXT_LIMIT = 3000


def mrkdwn_sections(text: str) -> List[str]:
    """Split mrkdwn into pieces within Slack's section text limit, each ending on a whole line."""
    sections: List[str] = []
    current = ""
    for line in text.splitlines(keepends=True):
        if current and len(current) + len(line) > SECTION_TEXT_LIMIT:
            sections.append(current)
            current = ""
        current += line
    if current:
        sections.append(current)
    return sections


def create_special_events_blocks(slack_settings_dict: dict, session=None) -> blocks.Block:
    blocks_list = []
    msg = special_events_text(slack_settings_dict, session)
    if msg:
        blocks_list.append(blocks.HeaderBlock(text=":tada: Special Events:"))
        for section in mrkdwn_sections(msg):
            blocks_list.append(blocks.SectionBlock(text=blocks.MarkdownTextObject(text=section)))
    return blocks_list


if __name__ == "__main__":
    generate_calendar_images(force=True)
