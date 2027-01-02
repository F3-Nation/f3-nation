import copy
import json
import os
import re
import time
from collections import defaultdict
from datetime import datetime
from logging import Logger
from typing import Dict, List

import pytz
from cryptography.fernet import Fernet
from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    BackblastCrossPost,
    EventInstance,
    EventType,
    Location,
    Org,
    Org_Type,
    Org_x_SlackSpace,
    Series_Exception,
    SlackSpace,
    SlackUser,
    User,
)
from f3_data_models.utils import DbManager, session_scope
from slack_sdk.errors import SlackApiError
from slack_sdk.web import WebClient
from sqlalchemy import or_
from sqlalchemy.dialects.postgresql import insert
from sqlmodel import func

from features import connect
from infrastructure.api_client.client import get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiError
from utilities import constants, sendmail
from utilities.bot_logger import post_bot_log
from utilities.builders import send_error_response
from utilities.constants import LEADER_ATTENDANCE_TYPES
from utilities.database.orm import SlackSettings
from utilities.database.special_queries import (
    MissingBackblastQuery,
    backblast_dismissed,
    get_admin_users,
    get_aoq_users,
    get_event_region_id,
    missing_backblasts_query,
    past_qs_awaiting_backblast,
)
from utilities.helper_functions import (
    REGION_RECORDS,
    current_date_cst,
    defuse_mentions,
    escape_mrkdwn,
    fix_from_llm_tags,
    get_location_display_name,
    get_pax,
    get_stored_workspace_settings,
    get_user,
    inactive_user_names,
    log_error_event,
    parse_rich_block,
    parse_stored_settings,
    remove_keys_from_dict,
    replace_rich_text_user_channel,
    replace_user_channel_ids,
    safe_convert,
    safe_get,
    upload_files_to_storage,
)
from utilities.slack import actions, forms
from utilities.slack import orm as slack_orm
from utilities.slack_tokens.client import slack_client_for_team
from utilities.weather import weather_lines

META_EXCLUDE_FROM_PAX_VAULT = "exclude_from_pax_vault"
# The free-text names a backblast form takes, kept so a saved draft reopens with them.
META_FNGS = "backblast_fngs"
META_UNTAGGABLE_PAX = "backblast_untaggable_pax"
META_WEATHER = "weather"
META_GLOOM_MISERY_INDEX = "gloom_misery_index"
# Set by the API on every save; the edit form never shows them in a same-named custom field.
RESERVED_META_KEYS = (META_WEATHER, META_GLOOM_MISERY_INDEX)
SAVE_BACKBLAST_PATH = "/v1/event-instance/backblast"
# The API waits up to 8 seconds for the weather sources; this leaves room for the rest of the call.
WEATHER_TIMEOUT_SECONDS = 12.0
# Longer than the client's default: a save that times out leaves its outcome unknown.
SAVE_TIMEOUT_SECONDS = 20.0
# Slack's maximum length for a section block's text.
SLACK_SECTION_TEXT_LIMIT = 3000
SLACK_STATIC_SELECT_MAX_OPTIONS = 100
# Slack's errors for a message whose blocks it won't accept; the message can still be sent as text.
SLACK_BLOCK_REJECTION_ERRORS = {"invalid_blocks", "msg_blocks_too_long", "msg_too_long"}
SLACK_TEXT_FALLBACK_MAX_CHARS = 4000


def add_custom_field_blocks(
    form: slack_orm.BlockView, region_record: SlackSettings, logger: Logger, initial_values: dict = None
) -> slack_orm.BlockView:
    if initial_values is None:
        initial_values = {}
    output_form = copy.deepcopy(form)
    for custom_field in (region_record.custom_fields or {}).values():
        if safe_get(custom_field, "enabled"):
            dropdown_options = []
            if safe_get(custom_field, "type") == "Dropdown":
                dropdown_options = list(dict.fromkeys(o.strip() for o in custom_field["options"] if o.strip()))
                if not dropdown_options:
                    # StaticSelectElement replaces an empty list with a selectable "Default" option.
                    logger.warning(
                        f"Skipping backblast custom field {custom_field['name']!r} for org {region_record.org_id}: "
                        "dropdown has no usable options"
                    )
                    continue
            output_form.add_block(
                slack_orm.InputBlock(
                    element=copy.deepcopy(forms.CUSTOM_FIELD_TYPE_MAP[custom_field["type"]]),
                    action=actions.CUSTOM_FIELD_PREFIX + custom_field["name"],
                    label=custom_field["name"],
                    optional=True,
                )
            )
            if safe_get(custom_field, "type") == "Dropdown":
                output_form.set_options(
                    {
                        actions.CUSTOM_FIELD_PREFIX + custom_field["name"]: slack_orm.as_selector_options(
                            names=dropdown_options,
                            values=dropdown_options,
                        )
                    }
                )
            if initial_values and custom_field["name"] in initial_values:
                initial_value = safe_convert(safe_get(initial_values, custom_field["name"]), str) or ""
                if safe_get(custom_field, "type") == "Dropdown":
                    # Stored options and answers may carry surrounding spaces, and the select needs an exact match.
                    initial_value = initial_value.strip()
                output_form.set_initial_values({actions.CUSTOM_FIELD_PREFIX + custom_field["name"]: initial_value})
            else:
                output_form.set_initial_values({actions.CUSTOM_FIELD_PREFIX + custom_field["name"]: None})
    return output_form


def backblast_middleware(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
):
    action_id = safe_get(body, "actions", 0, "action_id") or ""
    if (
        region_record.org_id is None
        or (safe_convert(region_record.migration_date, datetime.strptime, args=["%Y-%m-%d"]) or datetime.now())
        > datetime.now()
    ):
        connect.build_connect_options_form(body, client, logger, context, region_record)
    elif action_id == actions.MSG_EVENT_BACKBLAST_BUTTON:
        event_instance_id = safe_convert(safe_get(body, "actions", 0, "value"), int)
        event_instance = DbManager.get(EventInstance, event_instance_id)
        if event_instance.backblast_ts:
            form = copy.deepcopy(forms.ALREADY_POSTED_FORM)
            form.post_modal(
                client=client,
                trigger_id=safe_get(body, "trigger_id"),
                title_text="Backblast",
                callback_id=actions.ALREADY_POSTED,
                submit_button_text="None",
            )
            return
        else:
            build_backblast_form(body, client, logger, context, region_record)
    elif (
        action_id == actions.PREBLAST_FILL_BACKBLAST_BUTTON
        or action_id[: len(actions.BACKBLAST_FILL_BUTTON)] == actions.BACKBLAST_FILL_BUTTON
    ):
        event_instance_id = safe_convert(safe_get(body, "actions", 0, "value"), int)
        event_instance = DbManager.get(EventInstance, event_instance_id)
        if event_instance.backblast_ts:
            form = copy.deepcopy(forms.ALREADY_POSTED_FORM)
            form.update_modal(
                client=client,
                view_id=safe_get(body, actions.LOADING_ID),
                title_text="Backblast",
                callback_id=actions.ALREADY_POSTED,
                submit_button_text="None",
            )
            try:
                blocks = safe_get(body, "message", "blocks")
                blocks[-1].get("elements").pop(-1)  # remove the fill backblast button
                client.chat_update(
                    channel=safe_get(body, "container", "channel_id"),
                    ts=safe_get(body, "container", "message_ts"),
                    text=safe_get(body, "message", "text"),
                    blocks=blocks,
                )
            except Exception as e:
                logger.error(f"Error updating message to remove fill backblast button: {e}")
            return
        else:
            user_id = get_user(
                safe_get(body, "user", "id") or safe_get(body, "user_id"), region_record, client, logger
            ).user_id
            attendance_records = DbManager.find_records(
                Attendance,
                filters=[
                    Attendance.event_instance_id == event_instance_id,
                    Attendance.user_id == user_id,
                    Attendance.attendance_type.in_(LEADER_ATTENDANCE_TYPES),
                    Attendance.is_planned,
                ],
            )
            admin_users = get_admin_users(region_record.org_id, region_record.team_id)
            if attendance_records or any(u[0].id == user_id for u in admin_users):
                build_backblast_form(body, client, logger, context, region_record, event_instance_id=event_instance_id)
    else:
        user = get_user(safe_get(body, "user", "id") or safe_get(body, "user_id"), region_record, client, logger)
        user_id = user.user_id
        # Other regions' events are listed too: their Q writes the backblast from here (see other_region_backblast).
        event_records = past_qs_awaiting_backblast(user_id, region_record.org_id, current_date_cst())

        if event_records:
            # sort by most recent date first
            event_records.sort(key=lambda r: r.start_date, reverse=True)
            select_blocks = [
                slack_orm.HeaderBlock(label=":point_up:Select From Recent Qs:"),
                slack_orm.ActionsBlock(
                    elements=[
                        slack_orm.ButtonElement(
                            label=f"{r.start_date.strftime('%m/%d')} {r.org.name} {' / '.join([t.name for t in r.event_types])}",  # noqa: E501
                            action=f"{actions.BACKBLAST_FILL_BUTTON}_{r.id}",
                            value=str(r.id),
                        )
                        for r in event_records[:4]
                    ],
                ),
            ]
            if len(event_records) > 4:
                # Slack rejects a static select with more options than this, which would stop the picker opening.
                menu_records = event_records[:SLACK_STATIC_SELECT_MAX_OPTIONS]
                select_blocks.append(
                    slack_orm.InputBlock(
                        label="All past Qs",
                        action=actions.BACKBLAST_FILL_SELECT,
                        dispatch_action=True,
                        optional=False,
                        element=slack_orm.StaticSelectElement(
                            placeholder="Select an event",
                            options=slack_orm.as_selector_options(
                                names=[
                                    f"{r.start_date} {r.org.name} {' / '.join([t.name for t in r.event_types])}"[:50]
                                    for r in menu_records
                                ],
                                values=[str(r.id) for r in menu_records],
                            ),
                        ),
                        hint="If not listed above",
                    )
                )
        else:
            select_blocks = [
                slack_orm.SectionBlock(label="No past events for you to send a backblast for!"),
            ]

        blocks = [
            *select_blocks,
            slack_orm.DividerBlock(),
        ]
        blocks += [
            slack_orm.SectionBlock(label="Or, create a backblast for an event *not on the calendar:*"),
            slack_orm.ActionsBlock(
                elements=[
                    slack_orm.ButtonElement(
                        label="New Unscheduled Event",
                        action=actions.BACKBLAST_NEW_BLANK_BUTTON,
                        confirm=slack_orm.ConfirmObject(
                            title="Are you sure?",
                            text="This option should ONLY BE USED FOR UNSCHEDULED EVENTS that are not listed on the calendar. If this is for a normal, scheduled event, please select it from the lists above.",  # noqa
                            confirm="Yes, I'm sure",
                            deny="Whups, never mind",
                            style="danger",
                        ),
                    ),
                ]
            ),
        ]

        blocks.append(slack_orm.DividerBlock())
        blocks.append(
            slack_orm.ActionsBlock(
                elements=[
                    slack_orm.ButtonElement(
                        label=":mag: Missing Backblasts",
                        action=actions.MISSING_BACKBLASTS_BUTTON,
                        value="missing",
                    )
                ]
            )
        )

        form = slack_orm.BlockView(blocks=blocks)
        form.update_modal(
            client=client,
            view_id=safe_get(body, actions.LOADING_ID),
            callback_id=actions.BACKBLAST_SELECT_CALLBACK_ID,
            title_text="Select Backblast",
            submit_button_text="None",
        )


def _is_region_admin_or_site_q(user_id: int, region_record: SlackSettings) -> bool:
    """Whether the user is an admin of the region or a Site Q of any AO in it."""
    admin_users = get_admin_users(region_record.org_id, region_record.team_id)
    aoq_users = get_aoq_users(region_record.org_id)
    return any(u[0].id == user_id for u in admin_users) or any(u.id == user_id for u in aoq_users)


def _missing_backblast_refusal(action: str, is_admin_or_site_q: bool, region_record: SlackSettings) -> str | None:
    """Why the user may not take this row action on the Missing Backblasts list, or None if they may."""
    if is_admin_or_site_q:
        return None
    if action == "Remove from List":
        # Removing hides the workout for the whole region, and Slack offers no way to bring it back.
        return "Only region admins and Site Qs can remove a workout from this list."
    if action == "Edit Backblast" and region_record.editing_locked == 1:
        return "Backblast editing is locked in this region, so only region admins and Site Qs can edit from this list."
    return None


def build_missing_backblasts_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    update_view_id: str = None,
    notice: str = None,
):
    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")
    user_id = get_user(slack_user_id, region_record, client, logger).user_id

    is_admin_or_site_q = _is_region_admin_or_site_q(user_id, region_record)

    from f3_data_models.models import Org_Type

    ao_records = DbManager.find_records(
        Org,
        filters=[Org.parent_id == region_record.org_id, Org.org_type == Org_Type.ao, Org.is_active.is_(True)],
    )

    # Build filter blocks first so we can parse existing selections
    filter_block = slack_orm.InputBlock(
        label="Filter by AO",
        action=actions.MISSING_BACKBLASTS_AO_FILTER,
        element=slack_orm.MultiStaticSelectElement(
            placeholder="All AOs",
            options=slack_orm.as_selector_options(
                names=[ao.name for ao in ao_records],
                values=[str(ao.id) for ao in ao_records],
            ),
        ),
        dispatch_action=True,
        optional=True,
    )

    existing_filter_data = {}
    if safe_get(body, "view"):
        existing_filter_data = slack_orm.BlockView(blocks=[filter_block]).get_selected_values(body)

    selected_ao_ids = [
        v
        for v in (
            safe_convert(x, int) for x in (safe_get(existing_filter_data, actions.MISSING_BACKBLASTS_AO_FILTER) or [])
        )
        if v is not None
    ]

    missing: List[MissingBackblastQuery] = missing_backblasts_query(
        region_org_id=region_record.org_id,
        slack_team_id=region_record.team_id,
        org_ids=selected_ao_ids or None,
    )

    blocks = [slack_orm.HeaderBlock(label=":mag: Missing Backblasts (Last 60 Days)")]
    if notice:
        blocks.append(slack_orm.SectionBlock(label=f":warning: {notice}"))
    blocks += [filter_block, slack_orm.DividerBlock()]

    if missing:
        for item in missing:
            event_type_str = " / ".join(t.name for t in item.event_types)
            q_tag = " / ".join(f"<@{sid}>" for sid in item.q_slack_ids) if item.q_slack_ids else "Open"
            site_q_tag = " / ".join(f"<@{sid}>" for sid in item.site_q_slack_ids) if item.site_q_slack_ids else "None"
            label = (
                f"*{item.event.start_date.strftime('%m/%d')}* @ {item.org.name} {event_type_str}"
                f" | Q: {q_tag} | Site Q: {site_q_tag}"
            )

            overflow_names = [
                name
                for name in ("Edit Backblast", "Remove from List")
                if _missing_backblast_refusal(name, is_admin_or_site_q, region_record) is None
            ]
            if item.site_q_slack_ids:
                overflow_names.append("Notify Site Q")
            if item.q_slack_ids:
                overflow_names.append("Notify Q")

            blocks.append(
                slack_orm.SectionBlock(
                    label=label,
                    # An OverflowElement with no options renders a "Default" option that does nothing.
                    element=slack_orm.OverflowElement(
                        action=f"{actions.MISSING_BACKBLASTS_EVENT}_{item.event.id}",
                        options=slack_orm.as_selector_options(overflow_names),
                    )
                    if overflow_names
                    else None,
                )
            )
    else:
        blocks.append(slack_orm.SectionBlock(label="No missing backblasts in the last 60 days! :tada:"))

    form = slack_orm.BlockView(blocks=blocks)
    form.set_initial_values(existing_filter_data)
    view_id = update_view_id or safe_get(body, actions.LOADING_ID) or safe_get(body, "view", "id")
    if view_id:
        form.update_modal(
            client=client,
            view_id=view_id,
            title_text="Missing Backblasts",
            callback_id=actions.MISSING_BACKBLASTS_CALLBACK_ID,
            submit_button_text="None",
        )
    else:
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text="Missing Backblasts",
            callback_id=actions.MISSING_BACKBLASTS_CALLBACK_ID,
            new_or_add="add",
            submit_button_text="None",
        )


def handle_missing_backblasts_overflow(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
):
    action_id = safe_get(body, "actions", 0, "action_id") or ""
    event_instance_id = safe_convert(action_id[len(actions.MISSING_BACKBLASTS_EVENT) + 1 :], int)
    action = safe_get(body, "actions", 0, "selected_option", "value")
    view_id = safe_get(body, "view", "id")
    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")

    if action in ("Edit Backblast", "Remove from List"):
        # The list may have been drawn before the viewer lost their role or an admin locked editing.
        user_id = get_user(slack_user_id, region_record, client, logger).user_id
        is_admin_or_site_q = _is_region_admin_or_site_q(user_id, region_record)
        # region_record is this process's cached copy, which misses a lock set through another process.
        current_settings = get_stored_workspace_settings(region_record.team_id) or region_record
        refusal = _missing_backblast_refusal(action, is_admin_or_site_q, current_settings)
        if refusal:
            build_missing_backblasts_form(
                body, client, logger, context, current_settings, update_view_id=view_id, notice=refusal
            )
            return

    if action == "Edit Backblast":
        # A listed workout has no backblast, so one found now was saved after the list was drawn. Saving this form would
        # replace it and, since the form doesn't know a posted one's message, post a second copy of that.
        build_backblast_form(
            body,
            client,
            logger,
            context,
            region_record,
            event_instance_id=event_instance_id,
            refuse_if_saved=not is_admin_or_site_q,
        )
        return

    if action == "Remove from List":
        # The list may have been drawn before the workout moved to another region. The API can't tell: the bot's key
        # reaches every region.
        event = DbManager.find_first_record(
            EventInstance, [EventInstance.id == event_instance_id], joinedloads=[EventInstance.org]
        )
        if not event or region_record.org_id not in (event.org_id, event.org.parent_id):
            build_missing_backblasts_form(
                body,
                client,
                logger,
                context,
                region_record,
                update_view_id=view_id,
                notice="That workout is no longer in this region, so nothing was removed.",
            )
            return
        dismiss_backblast(event_instance_id, "removed_from_list")

    elif action in ("Notify Q", "Notify Site Q"):
        event_record = DbManager.get(
            EventInstance, event_instance_id, joinedloads=[EventInstance.org, EventInstance.event_types]
        )
        if event_record.series_exception == Series_Exception.closed:
            # Closed after this list was drawn: there's no backblast to chase.
            # Tell whoever tapped and redraw without the row. A silent redraw looks like Notify Q did nothing.
            logger.warning(
                f"slack.missing_backblasts.notify_skipped_closed event_id={event_instance_id} "
                f"team_id={region_record.team_id} org_id={event_record.org_id}",
                extra={
                    "json_fields": {
                        "event": "slack.missing_backblasts.notify_skipped_closed",
                        "event_id": event_instance_id,
                        "team_id": region_record.team_id,
                        "org_id": event_record.org_id,
                    }
                },
            )
            closed_notice = "That event was closed, so no reminder was sent."
            # Shown in the modal only when the DM can't carry it.
            modal_notice = closed_notice
            if slack_user_id:
                try:
                    client.chat_postMessage(channel=slack_user_id, text=closed_notice)
                    modal_notice = None
                except Exception as notice_error:
                    log_error_event(
                        logger,
                        "slack.missing_backblasts.notify_skip_notice_failed",
                        notice_error,
                        event_id=event_instance_id,
                        team_id=region_record.team_id,
                        org_id=event_record.org_id,
                    )
            build_missing_backblasts_form(
                body, client, logger, context, region_record, update_view_id=view_id, notice=modal_notice
            )
            return
        # The other reasons a workout leaves the list, which may have been drawn before any of them.
        skip_reason = None
        if not event_record.is_active:
            skip_reason = "That workout was canceled, so no reminder was sent."
        elif event_record.pax_count is not None:
            skip_reason = "That backblast is already saved, so no reminder was sent."
        elif region_record.org_id not in (event_record.org_id, event_record.org.parent_id):
            skip_reason = "That workout is no longer in this region, so no reminder was sent."
        elif DbManager.find_first_record(
            EventInstance, [EventInstance.id == event_instance_id, backblast_dismissed("removed_from_list")]
        ):
            skip_reason = "That workout was removed from this list, so no reminder was sent."
        if skip_reason:
            build_missing_backblasts_form(
                body, client, logger, context, region_record, update_view_id=view_id, notice=skip_reason
            )
            return
        event_label = f"{event_record.org.name} on {event_record.start_date.strftime('%A, %B %d')}"
        event_type_str = " / ".join(t.name for t in event_record.event_types)

        notify_blocks = [
            slack_orm.SectionBlock(
                label=(
                    f"<@{slack_user_id}> is reminding you that the backblast for "
                    f"*{event_label}* ({event_type_str}) has not been submitted."
                )
            ),
            slack_orm.ActionsBlock(
                elements=[
                    slack_orm.ButtonElement(
                        label="Submit Backblast",
                        value=str(event_instance_id),
                        style="primary",
                        action=actions.MSG_EVENT_BACKBLAST_BUTTON,
                    )
                ]
            ),
        ]
        notify_blocks_rendered = [b.as_form_field() for b in notify_blocks]
        notify_text = f"Reminder: backblast for {event_label} has not been submitted."

        if action == "Notify Q":
            # Pull planned Q/CoQ Slack IDs for this event
            q_attendance = DbManager.find_records(
                Attendance,
                filters=[
                    Attendance.event_instance_id == event_instance_id,
                    Attendance.is_planned,
                    Attendance.attendance_type.in_(LEADER_ATTENDANCE_TYPES),
                ],
                joinedloads=[Attendance.slack_users],
            )
            target_slack_ids = [
                s.slack_id
                for r in q_attendance
                for s in (r.slack_users or [])
                if s.slack_team_id == region_record.team_id
            ]
        else:
            # Site Q — look up via Position
            from utilities.database.special_queries import get_site_q_slack_ids_by_ao

            site_q_map = get_site_q_slack_ids_by_ao([event_record.org_id], region_record.team_id)
            target_slack_ids = site_q_map.get(event_record.org_id, [])

        for target_id in target_slack_ids:
            try:
                client.chat_postMessage(
                    channel=target_id,
                    text=notify_text,
                    blocks=notify_blocks_rendered,
                )
            except Exception as e:
                logger.error(f"Error sending missing backblast notification to {target_id}: {e}")

    build_missing_backblasts_form(body, client, logger, context, region_record, update_view_id=view_id)


# A leader with no account in the event's workspace can't be in the Q or Co-Q picker, so their role is part of their
# option's value in "PAX not in this Slack space": "q:7" for F3 user 7. A person searched for there has a plain id.
_Q_ROLE = "q"
_CO_Q_ROLE = "co_q"


def _visitor_options(records: List[Attendance], has_q: bool) -> List[dict]:
    """The "PAX not in this Slack space" options for these attendees. With `has_q`, another Q is shown as a Co-Q."""
    options = []
    for record in records:
        name = record.user.f3_name or "a PAX"
        role, suffix = "", ""
        if record.attendance_type == Attendance_Type.q and not has_q:
            role, suffix = f"{_Q_ROLE}:", " (Q)"
            has_q = True
        elif record.attendance_type in (Attendance_Type.q, Attendance_Type.co_q):
            role, suffix = f"{_CO_Q_ROLE}:", " (Co-Q)"
        options.append({"text": slack_orm.shorten_option_text(name, suffix), "value": f"{role}{record.user.id}"})
    return options


def _parse_visitors(values: List[str] | None) -> tuple[int | None, List[int], List[int]]:
    """The Q's id, the Co-Qs' ids and everyone's ids from the "PAX not in this Slack space" values."""
    q_id = None
    co_q_ids = []
    user_ids = []
    for value in values or []:
        role, _, raw_id = value.rpartition(":")
        user_id = int(raw_id)
        user_ids.append(user_id)
        if role == _Q_ROLE:
            q_id = user_id
        elif role == _CO_Q_ROLE:
            co_q_ids.append(user_id)
    return q_id, co_q_ids, user_ids


def missing_q_errors(body: dict) -> dict[str, str]:
    """The error to show in the open form when it names no Q. A form that opened with a visiting Q leaves "The Q"
    optional, so Slack accepts it empty even after that Q is removed from the list."""
    values = body["view"]["state"]["values"]
    if actions.BACKBLAST_Q not in values:
        return {}
    data = forms.BACKBLAST_FORM.get_selected_values(body)
    if data[actions.BACKBLAST_Q] or _parse_visitors(data[actions.USER_OPTION_LOAD])[0]:
        return {}
    return {
        actions.BACKBLAST_Q: "Pick the Q. To keep the Q from outside this Slack space instead, close this form without "
        "submitting and open it again."
    }


def build_backblast_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    event_instance_id: int = None,
    refuse_if_saved: bool = False,
):
    """
    Args:
        body (dict): Slack request body
        client (WebClient): Slack WebClient object
        logger (Logger): Logger object
        context (dict): Slack request context
        region_record (Region): Region record for the requesting region
        refuse_if_saved (bool): Say that a backblast is already saved or posted instead of opening the form. The form
            then offers "Save and send later" only to the event's Q and Co-Qs.
    """

    user_id = safe_get(body, "user_id") or safe_get(body, "user", "id")
    trigger_id = safe_get(body, "trigger_id")
    backblast_metadata = safe_get(body, "message", "metadata", "event_payload") or {}
    view_metadata = safe_convert(safe_get(body, "view", "private_metadata") or "{}", json.loads)
    action_id = safe_get(body, "actions", 0, "action_id") or ""
    # Raises when the Slack user has no F3 user, so the dispatcher tells them before the form opens.
    get_user(user_id, region_record, client, logger)
    is_scheduled = True
    if event_instance_id:
        pass
    elif action_id == actions.BACKBLAST_FILL_SELECT:
        event_instance_id = safe_convert(safe_get(body, "actions", 0, "selected_option", "value"), int)
    elif action_id == actions.MSG_EVENT_BACKBLAST_BUTTON:
        event_instance_id = safe_convert(safe_get(body, "actions", 0, "value"), int)
    elif action_id[: len(actions.BACKBLAST_FILL_BUTTON)] == actions.BACKBLAST_FILL_BUTTON:
        event_instance_id = safe_convert(safe_get(body, "actions", 0, "value"), int)
    elif action_id == actions.BACKBLAST_NEW_BLANK_BUTTON or view_metadata.get("is_unscheduled") == "true":
        event_instance_id = None
        is_scheduled = False
        event_record = None
    else:
        event_instance_id = safe_get(backblast_metadata, "event_instance_id")
    update_view_id = safe_get(body, actions.LOADING_ID) or safe_get(body, "view", "id")
    if (
        event_instance_id
        and get_event_region_id(event_instance_id) not in (None, region_record.org_id)
        and (
            action_id != actions.BACKBLAST_EDIT_BUTTON
            or getattr(DbManager.get(EventInstance, event_instance_id), "backblast_ts", None) is None
        )
    ):
        # Another region's event: its Q gets the form that posts in that region's Slack, which checks they are its Q
        # and refuses a posted backblast. The Edit button on a posted one is pressed in the workspace it was posted
        # in, under the region its AO belonged to then, so that edit opens the regular form.
        from features.calendar.other_region_backblast import open_other_region_backblast_form

        open_other_region_backblast_form(
            body, client, logger, region_record, event_instance_id, update_view_id=update_view_id
        )
        return

    backblast_form = copy.deepcopy(forms.BACKBLAST_FORM)
    attendance_non_slack_users = []
    is_paxminer_backblast = False
    if event_instance_id:
        event_record: EventInstance = DbManager.get(
            EventInstance, event_instance_id, joinedloads=[EventInstance.org, EventInstance.event_types]
        )
        event_metadata = event_record.meta or {}
        already_posted = event_record.backblast_ts is not None
        already_saved = event_record.pax_count is not None
        if refuse_if_saved and (already_posted or already_saved):
            form = copy.deepcopy(forms.ALREADY_POSTED_FORM if already_posted else forms.ALREADY_SAVED_FORM)
            form.update_modal(
                client=client,
                view_id=update_view_id,
                title_text="Backblast",
                callback_id=actions.ALREADY_POSTED,
                submit_button_text="None",
            )
            return
        attendance_records: List[Attendance] = DbManager.find_records(
            Attendance,
            [Attendance.event_instance_id == event_instance_id, Attendance.is_planned != already_saved],
            # Only the relationships the form reads, so the query joins no other tables.
            joinedloads=[Attendance.slack_users, Attendance.user],
        )
        attendance_slack_dict = {
            r: next((s.slack_id for s in (r.slack_users or []) if s.slack_team_id == region_record.team_id), None)
            for r in attendance_records
        }
        # create a list of attendance records that are not in slack
        attendance_non_slack_users = [r for r in attendance_records if not attendance_slack_dict[r]]
        q_list = [
            attendance_slack_dict[r]
            for r in attendance_records
            if r.attendance_type == Attendance_Type.q and attendance_slack_dict[r]
        ]
        coq_list = [
            attendance_slack_dict[r]
            for r in attendance_records
            if r.attendance_type == Attendance_Type.co_q and attendance_slack_dict[r]
        ]
        if refuse_if_saved and (
            user_id not in [*q_list, *coq_list]
            or DbManager.find_first_record(
                EventInstance, [EventInstance.id == event_instance_id, backblast_dismissed("already_posted")]
            )
        ):
            # The Q and Co-Qs can reopen a saved draft from their past Qs, unless the workout was dismissed as already
            # posted. Anyone else here would have no way back to it.
            backblast_form.delete_block(actions.BACKBLAST_SEND_OPTIONS)
        slack_pax_list = [attendance_slack_dict[r] for r in attendance_records if attendance_slack_dict[r]]

        if already_posted or event_record.backblast_rich or event_record.backblast:
            if event_record.backblast_rich and len(event_record.backblast_rich) > 0:
                moleskin_block = [
                    block for block in event_record.backblast_rich if safe_get(block, "type") == "rich_text"
                ][0]
            elif event_record.backblast:
                # this will happen when trying to edit a backblast from the old paxminer system
                is_paxminer_backblast = True
                moleskin_block = {
                    "type": "rich_text",
                    "elements": [
                        {
                            "type": "rich_text_section",
                            "elements": [
                                {
                                    "type": "text",
                                    "text": event_record.backblast,
                                }
                            ],
                        }
                    ],
                }
                # find moleskin block number and add hint to edit form about legacy backblast
                for i, block in enumerate(backblast_form.blocks):
                    if block.action == actions.BACKBLAST_MOLESKIN:
                        backblast_form.blocks[
                            i
                        ].hint = ":warning: This backblast was created in paxminer. If resaving, we recommend deleting the header lines so they are not duplicated."  # noqa: E501
        else:
            moleskin_block = None
        initial_backblast_data = {
            actions.BACKBLAST_TITLE: event_record.name,
            actions.BACKBLAST_INFO: f"""
*AO:* {event_record.org.name}
*DATE:* {event_record.start_date.strftime("%Y-%m-%d")}
*EVENT TYPE:* {" / ".join([t.name for t in event_record.event_types])}
""",
            # actions.BACKBLAST_DATE: event_record.start_date.strftime("%Y-%m-%d"),
            # actions.BACKBLAST_AO: event_record.org.meta["slack_channel_id"],
            actions.BACKBLAST_Q: safe_get(q_list, 0),
            actions.BACKBLAST_COQ: coq_list,
            actions.BACKBLAST_PAX: slack_pax_list,
            actions.BACKBLAST_MOLESKIN: moleskin_block or region_record.backblast_moleskin_template,
            # A draft saved without posting has no message to carry these, so they come from the event's meta.
            actions.BACKBLAST_FNGS: safe_get(backblast_metadata, actions.BACKBLAST_FNGS)
            or safe_get(event_metadata, META_FNGS)
            or "",
            actions.BACKBLAST_NONSLACK_PAX: safe_get(backblast_metadata, actions.BACKBLAST_NONSLACK_PAX)
            or safe_get(event_metadata, META_UNTAGGABLE_PAX)
            or "",
            actions.BACKBLAST_COUNT: safe_get(backblast_metadata, actions.BACKBLAST_COUNT) or None,
            # actions.BACKBLAST_EVENT_TYPE: str(event_record.event_types[0].id),  # picking the first for now
            # TODO: non-slack pax
        }
        # Restore options checkbox state
        options = []
        if safe_get(event_metadata, META_EXCLUDE_FROM_PAX_VAULT):
            options.append("exclude_from_pax_vault")
        if options:
            initial_backblast_data[actions.BACKBLAST_OPTIONS] = options
        backblast_metadata["event_instance_id"] = event_instance_id
        # Tells the submit handler whether a saved backblast is the draft this form opened or a newer one.
        backblast_metadata["was_saved"] = already_saved
    elif safe_get(backblast_metadata, actions.BACKBLAST_TITLE):
        initial_backblast_data = backblast_metadata
        moleskin_block = safe_get(body, "message", "blocks", 1)
        moleskin_block = remove_keys_from_dict(moleskin_block, ["display_team_id", "display_url"])
        initial_backblast_data[actions.BACKBLAST_MOLESKIN] = moleskin_block
        event_metadata = {}
    else:
        # this is triggered for unscheduled backblasts
        for block in forms.UNSCHEDULED_BACKBLAST_BLOCKS:
            backblast_form.blocks.insert(2, block)
        backblast_form.delete_block(actions.BACKBLAST_INFO)
        aos: List[Org] = DbManager.find_records(
            Org, [Org.parent_id == region_record.org_id, Org.is_active, Org.org_type == Org_Type.ao]
        )
        aos = sorted(aos, key=lambda ao: (ao.name or "").casefold())
        ao_location_records = DbManager.find_join_records2(
            Location,
            Org,
            [
                Location.org_id == Org.id,
                or_(Org.parent_id == region_record.org_id, Org.id == region_record.org_id),
                Location.is_active,
            ],
        )
        location_records: List[Location] = [record[0] for record in ao_location_records]
        # De-duplicate in case a location appears in both sources.
        location_records = list({location.id: location for location in location_records}.values())
        location_records.sort(key=lambda location: (get_location_display_name(location) or "").lower())
        backblast_form.set_options(
            {
                actions.BACKBLAST_AO: slack_orm.as_selector_options(
                    names=[ao.name for ao in aos],
                    values=[str(ao.id) for ao in aos],
                ),
                actions.BACKBLAST_LOCATION: slack_orm.as_selector_options(
                    names=[get_location_display_name(location) for location in location_records],
                    values=[str(location.id) for location in location_records],
                ),
            }
        )
        initial_backblast_data = {
            actions.BACKBLAST_Q: user_id,
            actions.BACKBLAST_DATE: datetime.now(pytz.timezone("US/Central")).strftime("%Y-%m-%d"),
            actions.BACKBLAST_MOLESKIN: region_record.backblast_moleskin_template,
        }
        event_metadata = {}
        attendance_non_slack_users = []

    org_event_types: Org = DbManager.get(Org, region_record.org_id, joinedloads=[Org.event_types])
    active_event_types = [event_type for event_type in org_event_types.event_types if event_type.is_active]
    event_type_options = slack_orm.as_selector_options(
        [event_type.name for event_type in active_event_types],
        [str(event_type.id) for event_type in active_event_types],
    )

    if not event_instance_id and not active_event_types:
        unavailable_form = slack_orm.BlockView(
            blocks=[
                slack_orm.SectionBlock(
                    label="No active event types are available for this region. "
                    "Ask a region admin to activate an event type, then try again."
                )
            ]
        )
        if update_view_id:
            unavailable_form.update_modal(
                client=client,
                view_id=update_view_id,
                callback_id=actions.BACKBLAST_CALLBACK_ID,
                title_text="Backblast",
                submit_button_text="None",
            )
        else:
            unavailable_form.post_modal(
                client=client,
                trigger_id=trigger_id,
                callback_id=actions.BACKBLAST_CALLBACK_ID,
                title_text="Backblast",
                submit_button_text="None",
            )
        return

    if (current_date_cst() < (safe_get(event_record, "start_date") or current_date_cst())) or is_paxminer_backblast:
        initial_backblast_data[actions.BACKBLAST_SEND_OPTIONS] = "Save and send later"

    backblast_form.set_options({actions.BACKBLAST_EVENT_TYPE: event_type_options})
    backblast_form.set_initial_values(initial_backblast_data)
    # The weather keys share meta with custom fields; a field of the same name must not
    # show the stored record.
    custom_field_values = {key: value for key, value in event_metadata.items() if key not in RESERVED_META_KEYS}
    backblast_form = add_custom_field_blocks(backblast_form, region_record, logger, initial_values=custom_field_values)

    if safe_get(backblast_metadata, actions.BACKBLAST_FILE, 0):
        backblast_form.blocks.insert(
            1,
            slack_orm.image_or_link_block(
                image_url=backblast_metadata[actions.BACKBLAST_FILE][0],
                alt_text="Existing Boyband",
            ),
        )

    if attendance_non_slack_users:
        visitors = _visitor_options(attendance_non_slack_users, has_q=bool(q_list))
        backblast_form.set_initial_values({actions.USER_OPTION_LOAD: visitors})
        q_id = _parse_visitors([option["value"] for option in visitors])[0]
        visiting_q = next((r.user for r in attendance_non_slack_users if r.user.id == q_id), None)
        if visiting_q:
            for block in backblast_form.blocks:
                if block.action == actions.BACKBLAST_Q:
                    block.optional = True
                    block.hint = (
                        f"{visiting_q.f3_name or 'a PAX'} is the Q and isn't in this Slack space. Leave this empty to "
                        "keep them as the Q, or pick someone to replace them."
                    )
                elif block.action == actions.BACKBLAST_PAX:
                    # The visiting Q may have been the only one there.
                    block.optional = True

    if (region_record.email_enabled or 0) == 0 or (region_record.email_option_show or 0) == 0:
        backblast_form.delete_block(actions.BACKBLAST_EMAIL_SEND)
    # backblast_metadata = None
    if action_id == actions.BACKBLAST_EDIT_BUTTON or safe_get(event_record, "backblast_ts"):
        callback_id = actions.BACKBLAST_EDIT_CALLBACK_ID
        backblast_metadata["channel_id"] = safe_get(body, "container", "channel_id")
        backblast_metadata["message_ts"] = safe_get(body, "container", "message_ts")
        backblast_metadata["files"] = safe_get(backblast_metadata, actions.BACKBLAST_FILE) or []
        backblast_metadata["file_ids"] = safe_get(backblast_metadata, "file_ids") or []
    else:
        callback_id = actions.BACKBLAST_CALLBACK_ID

    backblast_metadata["is_scheduled"] = is_scheduled

    if update_view_id:
        backblast_form.update_modal(
            client=client,
            view_id=update_view_id,
            callback_id=callback_id,
            title_text="Backblast",
            parent_metadata=backblast_metadata,
        )
    else:
        backblast_form.post_modal(
            client=client,
            trigger_id=trigger_id,
            callback_id=callback_id,
            title_text="Backblast",
            parent_metadata=backblast_metadata,
        )


def capture_backblast_weather(event_instance_id: int, location_id: int | None, logger: Logger) -> dict | None:
    """The event's weather reading from the API: the one already stored, or one captured now.

    Returns None when there is nothing to show. Weather is best effort, so a failed call
    also returns None and the backblast posts without it.
    """
    try:
        response = get_f3_api_client().post(
            f"/v1/event-instance/id/{event_instance_id}/weather",
            json={"locationId": location_id} if location_id else {},
            timeout_seconds=WEATHER_TIMEOUT_SECONDS,
        )
    except F3ApiError as error:
        logger.warning(
            "slack.backblast.weather_capture_failed",
            extra={
                "json_fields": {
                    "event_instance_id": event_instance_id,
                    "status": error.status_code,
                    "cause": type(error.__cause__).__name__ if error.__cause__ else None,
                }
            },
        )
        return None
    return safe_get(response, "weather")


def find_cross_post(event_instance_id: int, slack_space_id: int) -> BackblastCrossPost | None:
    """The copy of the event's backblast posted in the workspace, if there is one."""
    return DbManager.find_first_record(
        BackblastCrossPost,
        [
            BackblastCrossPost.event_instance_id == event_instance_id,
            BackblastCrossPost.slack_space_id == slack_space_id,
        ],
    )


def record_cross_post(event_instance_id: int, slack_space_id: int, channel_id: str, slack_ts: str) -> None:
    """Save which message holds the workspace's copy of the event's backblast, replacing any earlier one."""
    message = {"channel_id": channel_id, "slack_ts": slack_ts}
    with session_scope() as session:
        session.execute(
            insert(BackblastCrossPost)
            .values(event_instance_id=event_instance_id, slack_space_id=slack_space_id, **message)
            .on_conflict_do_update(
                index_elements=[BackblastCrossPost.event_instance_id, BackblastCrossPost.slack_space_id],
                set_={**message, "updated_at": func.now()},
            )
        )


def dismiss_backblast(event_instance_id: int, kind: str) -> None:
    """Record one kind of missing-backblast dismissal through the API: `already_posted` stops the Q's scheduled
    reminders, `removed_from_list` takes the event off the region's Missing Backblasts list. Neither implies the other.
    Raises F3ApiError unless the API confirms the save. Repeating it is safe."""
    saved = get_f3_api_client().post(
        f"/v1/event-instance/id/{event_instance_id}/backblast-dismissal", json={"kind": kind}
    )
    if safe_get(saved, "eventInstanceId") != event_instance_id or safe_get(saved, "kind") != kind:
        raise F3ApiError(0, "Unexpected response from backblast dismissal")


def save_backblast(fields: dict) -> dict:
    """Save a backblast through the API in one transaction.

    Returns the API's `eventInstanceId` (created when `fields` has none) and the saved `meta`.
    """
    if fields.get("eventInstanceId"):
        fields = fields.copy()
        # The host determines Slack permissions and routing. A stale host must refuse the save, not move the workout.
        fields["expectedOrgId"] = fields.pop("orgId")
        fields.pop("eventTypeId", None)
        fields.pop("locationId", None)
        meta = fields["meta"]
        # A form without regional custom inputs can carry a copy of the host region's
        # metadata. Never treat that copy as edits to the host's fields.
        keys = fields.get("formMetaKeys")
        if keys is None:
            keys = [META_EXCLUDE_FROM_PAX_VAULT, "backblast_fngs", "backblast_untaggable_pax"]
            keys.extend(key for key in ("files", "file_ids") if key in meta)
        fields["formMetaKeys"] = keys
        fields["meta"] = {key: meta[key] for key in keys if key in meta}
    return get_f3_api_client().post(SAVE_BACKBLAST_PATH, json=fields, timeout_seconds=SAVE_TIMEOUT_SECONDS)


def _is_refusal(error: F3ApiError) -> bool:
    """The API answered and refused the save, so nothing was written.

    No answer (status 0) or a server error leaves the outcome unknown: the save may
    have committed.
    """
    return 400 <= error.status_code < 500


def _save_failed_message(error: F3ApiError, outcome: str) -> str:
    """What the user is told when a save didn't go through.

    `outcome` is `removed` (a new post was taken down), `edited` (the message was
    already updated), `unposted` (nothing was posted) or `left_posted` (a new post
    couldn't be taken down).
    """
    if not _is_refusal(error):
        return (
            "We couldn't confirm that your backblast was saved. "
            "Check the event before trying again, so it isn't saved twice."
        )
    reason = _refusal_reason(error)
    message = f"Your backblast could not be saved: {reason}." if reason else "Your backblast could not be saved."
    if outcome == "removed":
        message += " It has been removed from Slack."
    elif outcome == "edited":
        message += " The posted message shows your changes, but they were not saved."
    elif outcome == "left_posted":
        return message + (
            " Its post in that region's Slack couldn't be removed, so ask one of that region's admins to delete it"
            " before trying again."
        )
    return message + " Please try again."


def _refusal_reason(error: F3ApiError) -> str:
    """The message the API gave for refusing a save, or an empty string."""
    try:
        return str(json.loads(error.detail).get("message") or "").rstrip(".")
    except (ValueError, AttributeError):
        return ""


def _save_or_report(
    fields: dict, body: dict, client: WebClient, logger: Logger, posted: dict | None, edited: bool = False
) -> dict | None:
    """Save the backblast, or tell the user it wasn't saved and return None.

    `posted` is a message this submission just posted. When the API refuses the save,
    that post is deleted, so Slack doesn't show a new backblast that isn't stored. When
    the outcome is unknown (no answer, or a server error) the post stays, since the
    save may have committed. `edited` says an existing message was already updated.
    """
    try:
        return save_backblast(fields)
    except F3ApiError as error:
        refused = _is_refusal(error)
        log = logger.warning if refused else logger.error
        log(
            "slack.backblast.save_refused" if refused else "slack.backblast.save_outcome_unknown",
            extra={
                "json_fields": {
                    "event_instance_id": fields.get("eventInstanceId"),
                    # Only the API knows the current host of an existing workout.
                    "org_id": None if fields.get("eventInstanceId") else fields.get("orgId"),
                    "status": error.status_code,
                    "cause": type(error.__cause__).__name__ if error.__cause__ else None,
                    # The API's refusal messages carry ids, never personal data.
                    **({"reason": _refusal_reason(error)[:200]} if refused else {}),
                }
            },
        )
        outcome = "edited" if edited else "unposted"
        if refused and posted and posted.get("channel") and posted.get("ts"):
            try:
                client.chat_delete(channel=posted["channel"], ts=posted["ts"])
                outcome = "removed"
            except Exception:
                logger.warning(
                    "slack.backblast.unsaved_post_delete_failed",
                    extra={"json_fields": {"event_instance_id": fields.get("eventInstanceId")}},
                    exc_info=True,
                )
        send_error_response(body=body, client=client, error=_save_failed_message(error, outcome))
        return None


def _return_refused_text(body: dict, client: WebClient, logger: Logger, event_instance_id: int) -> None:
    """Send the submitter the moleskine of a backblast that was refused, since Slack closed the form on submit."""
    intro = "Here is what you wrote:"
    try:
        moleskin = fix_from_llm_tags(
            safe_get(forms.BACKBLAST_FORM.get_selected_values(body), actions.BACKBLAST_MOLESKIN)
        )
        written = parse_rich_block(moleskin, escape_text=True).strip() if moleskin else ""
        if not written:
            return
        _send_with_text_fallback(
            client.chat_postMessage,
            [slack_orm.SectionBlock(label=intro).as_form_field(), moleskin],
            f"{intro}\n\n{written}",
            logger,
            channel=safe_get(body, "user", "id") or safe_get(body, "user_id"),
            text=intro,
        )
    except Exception as error:
        log_error_event(logger, "slack.backblast.refused_text_not_returned", error, event_instance_id=event_instance_id)


def handle_backblast_post(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    create_or_edit = "create" if safe_get(body, "view", "callback_id") == actions.BACKBLAST_CALLBACK_ID else "edit"
    metadata = json.loads(safe_get(body, "view", "private_metadata") or "{}")
    event_instance_id = safe_get(metadata, "event_instance_id")
    backblast_form = copy.deepcopy(forms.BACKBLAST_FORM)
    backblast_form = add_custom_field_blocks(backblast_form, region_record, logger)
    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")

    if event_instance_id:
        event: EventInstance = DbManager.get(
            EventInstance, event_instance_id, joinedloads=[EventInstance.org, EventInstance.event_types]
        )
        # Someone else can post or save while this form is open. Saving would replace their backblast, and post a
        # second copy of a posted one.
        refusal = None
        if create_or_edit == "create" and event.backblast_ts:
            refusal = (
                "Your backblast was not posted: someone already posted one for this workout. "
                "To change it, use the edit button in the backblast post."
            )
        elif create_or_edit == "create" and metadata.get("was_saved") is False and event.pax_count is not None:
            refusal = "Your backblast was not saved: someone already saved one for this workout."
        if refusal:
            send_error_response(body=body, client=client, error=refusal)
            _return_refused_text(body, client, logger, event_instance_id)
            return
        date = event.start_date
        event_type = event.event_types[0].id if event.event_types else None
        event_org = event.org
        backblast_data: dict = backblast_form.get_selected_values(body)
    else:
        event = None
        date = None
        event_type = None
        for block in forms.UNSCHEDULED_BACKBLAST_BLOCKS:
            backblast_form.blocks.append(block)
        backblast_data: dict = backblast_form.get_selected_values(body)
        event_type = safe_convert(safe_get(backblast_data, actions.BACKBLAST_EVENT_TYPE), int)
        selected_event_type = (
            DbManager.find_first_record(EventType, [EventType.id == event_type])
            if event_type is not None and event_type > 0
            else None
        )
        if (
            selected_event_type is None
            or not selected_event_type.is_active
            or selected_event_type.specific_org_id not in (None, region_record.org_id)
        ):
            send_error_response(
                body=body,
                client=client,
                error="Select an active event type before submitting a new unscheduled backblast. "
                "Reopen the form and try again.",
            )
            return
        event_org = DbManager.get(Org, safe_convert(safe_get(backblast_data, actions.BACKBLAST_AO), int))

    logger.debug(f"Backblast data: {backblast_data}")

    title = safe_get(backblast_data, actions.BACKBLAST_TITLE)
    the_date = safe_get(backblast_data, actions.BACKBLAST_DATE) or date
    the_q = safe_get(backblast_data, actions.BACKBLAST_Q)
    the_coq = safe_get(backblast_data, actions.BACKBLAST_COQ)
    pax = safe_get(backblast_data, actions.BACKBLAST_PAX) or []
    visiting_q_id, visiting_co_q_ids, dr_pax = _parse_visitors(safe_get(backblast_data, actions.USER_OPTION_LOAD))
    non_slack_pax = safe_get(backblast_data, actions.BACKBLAST_NONSLACK_PAX)
    fngs = safe_get(backblast_data, actions.BACKBLAST_FNGS)
    count = safe_get(backblast_data, actions.BACKBLAST_COUNT)
    moleskin = fix_from_llm_tags(safe_get(backblast_data, actions.BACKBLAST_MOLESKIN))
    email_send = safe_get(backblast_data, actions.BACKBLAST_EMAIL_SEND)
    send_options = safe_get(backblast_data, actions.BACKBLAST_SEND_OPTIONS)
    # ao = safe_get(backblast_data, actions.BACKBLAST_AO)
    event_type = safe_convert(safe_get(backblast_data, actions.BACKBLAST_EVENT_TYPE), int) or event_type
    location_id = safe_convert(safe_get(backblast_data, actions.BACKBLAST_LOCATION), int) or safe_get(
        event, "location_id"
    )
    files = safe_get(backblast_data, actions.BACKBLAST_FILE) or []
    file_ids = safe_get(backblast_data, "file_ids") or []
    selected_options = safe_get(backblast_data, actions.BACKBLAST_OPTIONS) or []

    all_pax = list({*([the_q] if the_q else []), *(the_coq or []), *pax})
    db_users: List[SlackUser] = [get_user(p, region_record, client, logger) for p in all_pax]

    user_id = safe_get(body, "user_id") or safe_get(body, "user", "id")
    if files:
        file_list, file_send_list, file_ids, low_rez_file_list = upload_files_to_storage(
            files=files,
            logger=logger,
            client=client,
            bucket_name="event_instance_images",
            file_name=str(event_instance_id) if event_instance_id else None,
        )
    elif safe_get(metadata, actions.BACKBLAST_FILE, 0):
        file_list = safe_get(metadata, actions.BACKBLAST_FILE)
        file_send_list = []
        file_ids = safe_get(metadata, "file_ids")
        low_rez_file_list = safe_get(metadata, actions.BACKBLAST_FILE + "_low_rez")
    else:
        file_list = []
        file_send_list = []
        file_ids = []
        low_rez_file_list = []

    if (
        region_record.default_backblast_destination == constants.CONFIG_DESTINATION_SPECIFIED["value"]
        and region_record.backblast_destination_channel
    ):
        destination_channel = region_record.backblast_destination_channel
    else:
        destination_channel = safe_get(event_org.meta, "slack_channel_id")

    # Saved photos can still render in Slack, but a text edit must not restore
    # an attachment another editor replaced while the modal was open.
    uploaded_photo = bool(files and file_list)
    if create_or_edit == "edit":
        message_channel = safe_get(metadata, "channel_id")
        message_ts = safe_get(metadata, "message_ts")
        file_list = safe_get(metadata, "files") if not file_list else file_list
        file_ids = safe_get(metadata, "file_ids") if not file_ids else file_ids
    else:
        message_channel = None
        message_ts = None

    db_ids = []
    db_users_deduped = []
    for u in db_users:
        if u.user_id not in db_ids:
            db_users_deduped.append(u)
            db_ids.append(u.user_id)
    db_users = db_users_deduped
    auto_count = len(all_pax)
    pax_names_list = [user.user_name for user in db_users]

    pax_formatted = get_pax(pax)
    pax_full_list = [pax_formatted] if pax else []
    fngs_formatted = fngs
    fng_count = 0
    visitors: dict[int, SlackUser] = {}
    picked_here = set(db_ids)
    dr_pax_users = []
    if dr_pax:
        dr_pax_users = DbManager.find_records(
            User,
            [User.id.in_(dr_pax)],
            joinedloads=[User.home_region_org],
        )
        for u in dr_pax_users:
            visitors[u.id] = SlackUser(
                user_id=u.id, slack_id=u.id, user_name=u.f3_name or "a PAX", avatar_url=u.avatar_url
            )
            if u.id not in db_ids:
                db_users.append(visitors[u.id])
                db_ids.append(u.id)
        # A visitor can also have an account here. If it was picked too, they are already named and counted.
        dr_pax_users = [u for u in dr_pax_users if u.id not in picked_here]
    if dr_pax_users:
        dr_pax_names = [visitors[u.id].user_name for u in dr_pax_users]
        dr_pax_names = ", ".join(dr_pax_names)
        pax_full_list.append(dr_pax_names)
        pax_names_list.append(dr_pax_names)
        auto_count += len(dr_pax_names.split(","))
    if non_slack_pax:
        pax_full_list.append(non_slack_pax)
        pax_names_list.append(non_slack_pax)
        auto_count += non_slack_pax.count(",") + 1
    if fngs:
        pax_full_list.append(fngs)
        pax_names_list.append(fngs)
        fng_count = fngs.count(",") + 1
        fngs_formatted = str(fng_count) + " " + fngs
        auto_count += fngs.count(",") + 1
    pax_formatted = ", ".join(pax_full_list)
    pax_names = ", ".join(pax_names_list)

    q_user = get_user(the_q, region_record, client, logger) if the_q else visitors.get(visiting_q_id)
    if q_user is None:
        send_error_response(
            body=body,
            client=client,
            error="Your backblast was not saved because it has no Q. Open the form again and pick one.",
        )
        return

    def visitor_label(visitor: SlackUser) -> str:
        # Every @ gets the word joiner, also in a web address, where `defuse_mentions` would leave it.
        return escape_mrkdwn(visitor.user_name).replace("@", "@\u2060")

    co_q_users: dict[str, SlackUser] = {c: get_user(c, region_record, client, logger) for c in the_coq or []}
    # A visiting leader can also have an account here. If it was picked too, name them once, in the higher role.
    if not the_q:
        co_q_users = {c: user for c, user in co_q_users.items() if user.user_id != q_user.user_id}
    named_ids = {q_user.user_id, *(user.user_id for user in co_q_users.values())}
    visiting_co_qs = [visitors[i] for i in visiting_co_q_ids if i in visitors and i not in named_ids]
    the_coqs_users = [*co_q_users.values(), *visiting_co_qs]
    co_q_labels = [*([get_pax(co_q_users).strip()] if co_q_users else []), *(visitor_label(v) for v in visiting_co_qs)]
    the_coqs_formatted = "".join(f", {label}" for label in co_q_labels)
    the_coqs_names = "".join(f", {user.user_name}" for user in the_coqs_users)
    q_formatted = f"<@{the_q}>" if the_q else visitor_label(q_user)

    q_name = q_user.user_name
    q_url = q_user.avatar_url
    count = count or auto_count

    # Checked before anything is posted, so the Q learns by name who to remove.
    inactive_names = inactive_user_names([q_user, *the_coqs_users, *db_users])
    if inactive_names:
        send_error_response(
            body=body,
            client=client,
            error=(
                "Your backblast was not posted: these attendees' F3 accounts are inactive: "
                f"{', '.join(inactive_names)}. Remove them from the backblast, or have them "
                "reactivate their account, then try again."
            ),
        )
        return

    weather = capture_backblast_weather(event_instance_id, location_id, logger) if event_instance_id else None
    pax_count = safe_convert(count, int) or 0
    show_weather = region_record.backblast_weather_enabled is not False
    show_gloom_index = region_record.backblast_gloom_index_enabled is True
    weather_text = (
        "".join(f"\n{line}" for line in weather_lines(weather, pax_count, show_gloom_index=show_gloom_index))
        if show_weather
        else ""
    )
    weather_plain = (
        "".join(
            f"{line}\n" for line in weather_lines(weather, pax_count, show_gloom_index=show_gloom_index, bold=False)
        )
        if show_weather
        else ""
    )

    post_header = f"""*Backblast! {title}*
*DATE*: {the_date}
*AO*: {event_org.name}
*Q*: {q_formatted}{the_coqs_formatted}
*PAX*: {pax_formatted}
*FNGs*: {fngs_formatted}
*COUNT*: {count}"""

    custom_fields = {}
    custom_text = ""
    for field, value in backblast_data.items():
        if (field[: len(actions.CUSTOM_FIELD_PREFIX)] == actions.CUSTOM_FIELD_PREFIX) and value:
            custom_text += f"\n*{field[len(actions.CUSTOM_FIELD_PREFIX) :]}*: {str(value)}"
            custom_fields[field[len(actions.CUSTOM_FIELD_PREFIX) :]] = value
    for key, value in ((META_FNGS, fngs), (META_UNTAGGABLE_PAX, non_slack_pax)):
        if value:
            custom_fields[key] = value

    # Slack rejects a section longer than its text limit, which would stop the post and
    # the save. Weather is best effort, so its lines give way rather than push it over.
    if len(post_header + weather_text + custom_text) > SLACK_SECTION_TEXT_LIMIT:
        weather_text = ""
    post_msg = post_header + weather_text + custom_text

    if uploaded_photo or (not event_instance_id and file_list):
        custom_fields["files"] = file_list
        custom_fields["file_ids"] = file_ids

    if selected_options:
        for option in selected_options:
            custom_fields[option] = True

    msg_block = slack_orm.SectionBlock(label=post_msg)

    backblast_data.pop(actions.BACKBLAST_MOLESKIN, None)
    backblast_data.pop(actions.BACKBLAST_PAX, None)
    backblast_data[actions.BACKBLAST_FILE] = file_list
    backblast_data[actions.BACKBLAST_FILE + "_low_rez"] = low_rez_file_list
    backblast_data["file_ids"] = file_ids
    backblast_data[actions.BACKBLAST_OP] = user_id
    backblast_data["event_instance_id"] = event_instance_id

    def message_blocks(with_edit: bool = True) -> list:
        """The posted message's blocks; its Edit button carries `backblast_data` as it is now.

        Without `with_edit` the actions offer only a new backblast, for a message posted
        before its event exists.
        """
        edit_block = slack_orm.ActionsBlock(
            elements=[
                slack_orm.ButtonElement(
                    label=":pencil: Edit this backblast",
                    action=actions.BACKBLAST_EDIT_BUTTON,
                    value=json.dumps(backblast_data),
                ),
                slack_orm.ButtonElement(
                    label=":heavy_plus_sign: New backblast",
                    action=actions.BACKBLAST_NEW_BUTTON,
                    value="new",
                ),
            ]
        )
        if not with_edit:
            edit_block.elements.pop(0)

        if region_record.strava_enabled:
            edit_block.elements.append(
                slack_orm.ButtonElement(
                    label=":runner: Connect to Strava",
                    action=actions.BACKBLAST_STRAVA_BUTTON,
                    value="strava",
                )
            )

        blocks = [msg_block.as_form_field(), moleskin]
        for url in low_rez_file_list or []:
            blocks.append(
                slack_orm.image_or_link_block(
                    alt_text=title,
                    image_url=url,
                ).as_form_field()
            )
        blocks.append(edit_block.as_form_field())
        if "exclude_from_pax_vault" in selected_options:
            blocks.append(
                slack_orm.ContextBlock(
                    element=slack_orm.ContextElement(
                        initial_value="*Note: stats from this event will not be reflected in the PAX Vault.*"
                    )
                ).as_form_field()
            )
        return blocks

    # An unscheduled backblast's event exists only once it is saved, so its first post
    # gets the Edit button afterwards.
    blocks = message_blocks(with_edit=bool(event_instance_id))

    # The API works out each attendee's type: the Q, then Co-Qs, then everyone else.
    save_fields = {
        "orgId": event_org.id,
        "startDate": the_date.isoformat() if hasattr(the_date, "isoformat") else the_date,
        "name": title,
        "paxCount": safe_convert(count, int),
        "fngCount": fng_count,
        "meta": custom_fields,
        "qUserId": q_user.user_id,
        "coQUserIds": [user.user_id for user in the_coqs_users],
        "paxUserIds": [user.user_id for user in db_users],
    }
    if event_instance_id:
        save_fields["eventInstanceId"] = event_instance_id
        # The parser also returns empty values for controls missing from the submitted
        # modal. Only a control actually present can signal an intentional clear.
        submitted = {action for block in body["view"]["state"]["values"].values() for action in block}
        keys = set(custom_fields)
        if actions.BACKBLAST_OPTIONS in submitted:
            keys.add(META_EXCLUDE_FROM_PAX_VAULT)
        keys.update(
            action.removeprefix(actions.CUSTOM_FIELD_PREFIX)
            for action in submitted.intersection(backblast_data)
            if action.startswith(actions.CUSTOM_FIELD_PREFIX)
        )
        # Regional custom inputs can share names with metadata managed separately.
        keys.discard("downrange_posts")
        if not uploaded_photo:
            keys.difference_update(("files", "file_ids"))
        save_fields["formMetaKeys"] = sorted(keys)
    if event_type:
        save_fields["eventTypeId"] = event_type

    moleskin_text = parse_rich_block(moleskin)
    moleskin_text_w_names = replace_user_channel_ids(
        moleskin_text, region_record, client, logger
    )  # check this for efficiency
    moleskin_w_names = replace_rich_text_user_channel(moleskin, region_record, client, logger)

    # Handle "Save and send later" option - save to DB but don't post to Slack
    if create_or_edit == "create" and send_options == "Save and send later":
        backblast_parsed = f"""Backblast! {title}
Date: {the_date}
AO: {event_org.name}
Q: {q_name} {the_coqs_names}
PAX: {pax_names}
FNGs: {fngs_formatted}
COUNT: {count}
{weather_plain}{moleskin_text_w_names}
"""
        saved = _save_or_report(
            {
                **save_fields,
                "backblast": backblast_parsed,
                "backblastRich": [msg_block.as_form_field(), moleskin],
                "backblastTs": None,  # Not posted yet
                # A new event gets the chosen location; an existing one keeps its own.
                **({} if event_instance_id else {"locationId": location_id}),
            },
            body,
            client,
            logger,
            posted=None,
        )
        if saved is None:
            return

        # Notify user that backblast was saved but not posted
        client.chat_postMessage(
            channel=user_id,
            text=f"Your backblast for *{title}* has been saved but not posted yet. "
            f"To post it later, use the /backblast command and select the event from your recent Qs.",
        )
        return

    def send_email() -> None:
        if (email_send and email_send == "yes") or (email_send is None and region_record.email_enabled == 1):
            moleskin_msg = moleskin_text_w_names

            if region_record.postie_format:
                subject = f"[{event_org.name}] {title}"
                moleskin_msg += f"\n\nTags: {event_org.name}, {pax_names}"
            else:
                subject = title

            email_msg = f"""Date: {the_date}
AO: {event_org.name}
Q: {q_name} {the_coqs_names}
PAX: {pax_names}
FNGs: {fngs_formatted}
COUNT: {count}
{moleskin_msg}
            """
            try:
                # Decrypt password
                fernet = Fernet(os.environ[constants.PASSWORD_ENCRYPT_KEY].encode())
                email_password_decrypted = fernet.decrypt(region_record.email_password.encode()).decode()
                sendmail.send(
                    subject=subject,
                    body=email_msg,
                    email_server=region_record.email_server,
                    email_server_port=region_record.email_server_port,
                    email_user=region_record.email_user,
                    email_password=email_password_decrypted,
                    email_to=region_record.email_to,
                    attachments=file_send_list,
                )
                logger.debug("\nEmail Sent! \n{}".format(email_msg))
            except Exception as sendmail_err:
                logger.error("Error with sendmail: {}".format(sendmail_err))
                logger.debug("\nEmail Sent! \n{}".format(email_msg))

    posted_message: dict | None = None
    edited_in_place = False
    if create_or_edit == "create":
        text = (f"{moleskin_text_w_names}\n\nUse the 'New Backblast' button to create a new backblast")[:1500]
        if destination_channel:
            res = client.chat_postMessage(
                channel=destination_channel,
                text=text,
                username=f"{q_name} (via F3 Nation)",
                icon_url=q_url,
                blocks=blocks,
                metadata={"event_type": "backblast", "event_payload": backblast_data},
            )
            posted_message = res
            action_text = "posted"
        else:
            # Nothing is posted; the Q is told once the save succeeds.
            res = None
            action_text = "saved (no channel)"
    elif create_or_edit == "edit":
        text = (f"{moleskin_text_w_names}\n\nUse the 'New Backblast' button to create a new backblast")[:1500]
        try:
            edited_in_place = True
            res = client.chat_update(
                channel=message_channel,
                ts=message_ts,
                text=text,
                username=f"{q_name} (via F3 Nation)",
                icon_url=q_url,
                blocks=blocks,
                metadata={"event_type": "backblast", "event_payload": backblast_data},
            )
            logger.debug("\nBackblast updated in Slack! \n{}".format(post_msg))
        except Exception as e:
            logger.warning(f"Error updating backblast message in Slack, posting a new one: {e}")
            res = client.chat_postMessage(
                channel=destination_channel,
                text=text,
                username=f"{q_name} (via F3 Nation)",
                icon_url=q_url,
                blocks=blocks,
                metadata={"event_type": "backblast", "event_payload": backblast_data},
            )
            # A replacement is a new post: a refused save takes it down like one.
            edited_in_place = False
            posted_message = res
        action_text = "edited"
    backblast_parsed = f"""Backblast! {title}
Date: {the_date}
AO: {event_org.name}
Q: {q_name} {the_coqs_names}
PAX: {pax_names}
FNGs: {fngs_formatted}
COUNT: {count}
{weather_plain}{moleskin_text_w_names}
"""
    # Stored without the actions block (the Edit and New backblast buttons),
    # which only works in the posted message.
    rich_blocks: list = [
        block
        for block in (res["message"]["blocks"] if res else copy.deepcopy(blocks))
        if block.get("type") != "actions"
    ]

    saved = _save_or_report(
        {
            **save_fields,
            "backblast": backblast_parsed,
            "backblastRich": rich_blocks,
            "backblastTs": safe_convert(res["ts"], float) if res else None,
            "locationId": location_id,
        },
        body,
        client,
        logger,
        posted=posted_message,
        edited=create_or_edit == "edit" and edited_in_place,
    )
    if saved is None:
        return

    if res is None:
        client.chat_postMessage(
            channel=user_id,
            text="Your backblast has been saved to the database but a Slack channel has not been configured for your AO, so it cannot be posted to Slack. The Slack channel can be set by an admin in `/f3-nation-settings` -> Calendar Settings -> Manage AOs.",  # noqa: E501
        )
    event_instance_id = saved["eventInstanceId"]

    # A new event's id exists only once it's saved, and the Edit button needs it.
    if not backblast_data.get("event_instance_id") and destination_channel and create_or_edit == "create":
        backblast_data["event_instance_id"] = event_instance_id
        try:
            client.chat_update(
                channel=res["channel"],
                ts=res["ts"],
                text=text,
                blocks=message_blocks(),
                metadata={"event_type": "backblast", "event_payload": backblast_data},
            )
        except Exception:
            logger.error(
                "slack.backblast.edit_button_update_failed",
                extra={"json_fields": {"event_instance_id": event_instance_id}},
                exc_info=True,
            )
            send_error_response(
                body=body,
                client=client,
                error="Your backblast was saved and posted, but its Edit button could not be added, "
                "so it can't be edited from the posted message.",
            )

    if create_or_edit == "create":
        send_email()

    log_msg = f":page_facing_up: Backblast {action_text} for *{title}* on *{the_date}* by <@{slack_user_id or 'app'}>"
    if res and res.get("channel") and res.get("ts"):
        log_msg += f" <slack://channel?team={region_record.team_id}&id={res['channel']}&ts={res['ts']}|Link>\n"
    post_bot_log(
        client=client,
        region_record=region_record,
        text=log_msg,  # noqa: E501
        logger=logger,
    )

    # Imported here because that module's imports lead back to this one.
    from features.calendar.other_region_preblast import foreign_references_as_text

    def escaped(value) -> str:
        return escape_mrkdwn(str(value))

    # The copies go to other regions' channels, so a typed or mentioned @channel must not notify anyone there.
    copy_moleskin = foreign_references_as_text(
        [moleskin_w_names], region_record.team_id, None, "another region's Slack"
    )[0]
    cross_post_downrange(
        logger,
        event_instance_id=event_instance_id,
        event_region_id=region_record.org_id,
        region_name=None,
        user_ids=[u.user_id for u in db_users if u.user_id],
        update_existing=create_or_edit == "edit",
        title=escaped(title),
        image_alt_text=title,
        the_date=the_date,
        ao_name=escaped(event_org.name),
        q_name=escaped(q_name),
        poster_name=q_name,
        coqs_names=escaped(the_coqs_names),
        pax_names=escaped(pax_names),
        fngs_formatted=escaped(fngs_formatted),
        count=escaped(count),
        custom_fields={k: escaped(v) for k, v in custom_fields.items() if v},
        moleskin=copy_moleskin,
        image_urls=low_rez_file_list or [],
        icon_url=q_url,
        fallback_region_name=region_record.workspace_name,
    )


def _send_with_text_fallback(send, blocks: list, fallback_text: str, logger: Logger, **kwargs) -> dict:
    """Send a message with its blocks, or as ``fallback_text`` alone when Slack rejects the blocks."""
    try:
        return send(**kwargs, blocks=blocks)
    except SlackApiError as error:
        if error.response.get("error") not in SLACK_BLOCK_REJECTION_ERRORS:
            raise
        logger.warning(f"Slack rejected a message's blocks ({error.response.get('error')}); sending text")
        return send(**{**kwargs, "text": fallback_text})


def _mention_free_sections(text: str) -> List[str]:
    """Split escaped mrkdwn into pieces that each fit a section block, with their mentions defused.

    A piece ends at a line break or space if possible, and that whitespace is dropped. Each piece is defused after the
    cut, which can part an @ from the letter or URL that kept it from being a mention.
    """
    if len(text) <= SLACK_SECTION_TEXT_LIMIT:
        return [defuse_mentions(text)]
    # Defusing adds at most one character to every two.
    room = SLACK_SECTION_TEXT_LIMIT * 2 // 3
    pieces = []
    while len(text) > room:
        cut = text.rfind("\n", 1, room + 1)
        if cut == -1:
            cut = text.rfind(" ", room // 2, room + 1)
        if cut == -1:
            cut = room
            # Keep an escaped character such as `&amp;` whole.
            entity = text.rfind("&", cut - 4, cut)
            if entity != -1 and ";" not in text[entity:cut]:
                cut = entity
        pieces.append(text[:cut])
        text = text[cut:].lstrip()
    if text:
        pieces.append(text)
    return [defuse_mentions(piece) for piece in pieces]


def _shortened(text: str, limit: int) -> str:
    """Cut escaped, defused text to `limit` characters, dropping an @name or escaped character that the cut splits.

    A name cut short could notify a channel: `@hereford` in a URL would become `@here`.
    """
    return text if len(text) <= limit else re.sub(r"(?:@[\u2060\w]*|&[a-z]*)\Z", "", text[:limit])


def cross_post_downrange(
    logger: Logger,
    *,
    event_instance_id: int,
    event_region_id: int,
    region_name: str | None,
    user_ids: List[int],
    update_existing: bool,
    title: str,
    image_alt_text: str,
    the_date,
    ao_name: str,
    q_name: str,
    poster_name: str,
    coqs_names: str,
    pax_names: str,
    fngs_formatted: str,
    count,
    custom_fields: dict,
    moleskin: dict,
    image_urls: List[str],
    icon_url: str | None,
    fallback_region_name: str | None = None,
) -> None:
    """Post a copy of a backblast in the downrange channel of each attendee's home region other than the event's, for
    the regions that accept them, and save each one as a `BackblastCrossPost`.

    The names, `title`, `fngs_formatted`, `count` and `custom_fields` values go into mrkdwn, so a caller escapes them,
    except `fallback_region_name`, which is escaped here. `image_alt_text`, which describes each photo, and
    `poster_name`, the Q as the message's sender, are plain text, so they stay unescaped. `moleskin` must already be
    free of mentions, since it is posted in other workspaces. With `update_existing`, a region that already has a copy
    gets it updated instead of a new one. Each region's post or update is best effort: a failed one is logged and the
    rest still get theirs; a region whose settings or bot client can't be loaded is skipped.
    """
    if not user_ids:
        return
    pax_user_records = DbManager.find_records(
        User,
        [User.id.in_(user_ids), User.home_region_id.isnot(None)],
    )
    foreign_region_ids = {
        u.home_region_id for u in pax_user_records if u.home_region_id and u.home_region_id != event_region_id
    }
    foreign_user_names: Dict[int, List[str]] = defaultdict(list)  # region_id -> list of f3_names
    for u in pax_user_records:
        if u.home_region_id and u.home_region_id != event_region_id:
            foreign_user_names[u.home_region_id].append(escape_mrkdwn(u.f3_name or "Unnamed"))

    if region_name is None:
        region_org = DbManager.get(Org, event_region_id)
        region_name = escape_mrkdwn(str(region_org.name if region_org else fallback_region_name))

    for home_region_id in foreign_region_ids:
        try:
            ox = DbManager.find_first_record(Org_x_SlackSpace, [Org_x_SlackSpace.org_id == home_region_id])
            if not ox:
                continue
            dr_slack_space = DbManager.get(SlackSpace, ox.slack_space_id)
            if not dr_slack_space:
                continue

            # Saved settings first, so a region that turned copies off through another instance gets none.
            dr_settings = parse_stored_settings(dr_slack_space, dr_slack_space.team_id) or REGION_RECORDS.get(
                dr_slack_space.team_id
            )

            if not dr_settings:
                continue
            if dr_settings.downrange_channel_posting != "enabled" or not dr_settings.downrange_channel:
                continue

            cross_post_msg = f""":airplane: *Downrange! {title}*
*DATE*: {the_date}
*REGION*: {region_name}
*AO*: {ao_name}
*Q*: {q_name}{coqs_names}
*PAX*: {pax_names}
*FNGs*: {fngs_formatted}
*COUNT*: {count}"""
            for field, value in custom_fields.items():
                if (
                    field
                    not in (
                        "files",
                        "file_ids",
                        "downrange_posts",
                        META_WEATHER,
                        META_GLOOM_MISERY_INDEX,
                        META_FNGS,
                        META_UNTAGGABLE_PAX,
                    )
                    and not field.endswith("_low_rez")
                    and value
                ):
                    cross_post_msg += f"\n*{escape_mrkdwn(field)}*: {str(value)}"

            cross_post_msg = defuse_mentions(cross_post_msg)

            cross_blocks = [
                *(
                    slack_orm.SectionBlock(label=text).as_form_field()
                    for text in _mention_free_sections(cross_post_msg)
                ),
                moleskin,
            ]

            for url in image_urls:
                cross_blocks.append(
                    slack_orm.image_or_link_block(
                        alt_text=image_alt_text,
                        image_url=url,
                    ).as_form_field()
                )

            for_pax = ", ".join(foreign_user_names.get(home_region_id) or [])
            cross_blocks.append(
                slack_orm.ContextBlock(
                    element=slack_orm.ContextElement(
                        initial_value=defuse_mentions(f"Cross-posted from *{region_name}* for PAX: {for_pax}")
                    )
                ).as_form_field()
            )

            # Shown alone when Slack won't take the blocks, so it carries the moleskine too. A long header leaves the
            # moleskine up to half the space.
            moleskin_text = defuse_mentions(parse_rich_block(moleskin, escape_text=True))
            moleskin_room = min(len(moleskin_text), SLACK_TEXT_FALLBACK_MAX_CHARS // 2)
            header_text = _shortened(cross_post_msg, SLACK_TEXT_FALLBACK_MAX_CHARS - moleskin_room - len("\n\n"))
            fallback_text = _shortened(f"{header_text}\n\n{moleskin_text}", SLACK_TEXT_FALLBACK_MAX_CHARS)
            dr_client = slack_client_for_team(dr_slack_space.team_id)
            if dr_client is None:
                continue
            existing_post = find_cross_post(event_instance_id, dr_slack_space.id) if update_existing else None

            if existing_post:
                _send_with_text_fallback(
                    dr_client.chat_update,
                    cross_blocks,
                    fallback_text,
                    logger,
                    channel=existing_post.channel_id,
                    ts=existing_post.slack_ts,
                    text=_shortened(cross_post_msg, 1500),
                    username=f"{poster_name} (via F3 Nation)",
                    icon_url=icon_url,
                )
            else:
                dr_res = _send_with_text_fallback(
                    dr_client.chat_postMessage,
                    cross_blocks,
                    fallback_text,
                    logger,
                    channel=dr_settings.downrange_channel,
                    text=_shortened(cross_post_msg, 1500),
                    username=f"{poster_name} (via F3 Nation)",
                    icon_url=icon_url,
                )
                try:
                    record_cross_post(event_instance_id, dr_slack_space.id, dr_settings.downrange_channel, dr_res["ts"])
                except Exception as e:
                    # The copy is in the channel, but an edit can't find it and will post another.
                    log_error_event(
                        logger,
                        "slack.backblast.record_cross_post_failed",
                        e,
                        team_id=dr_slack_space.team_id,
                        event_id=event_instance_id,
                        channel_id=dr_settings.downrange_channel,
                        slack_ts=dr_res["ts"],
                    )
        except Exception as e:
            logger.warning(f"Downrange cross-post failed for region {home_region_id}: {e}")
            time.sleep(1)


def handle_backblast_edit_button(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    user_id = safe_get(body, "user_id") or safe_get(body, "user", "id")
    # channel_id = safe_get(body, "channel_id") or safe_get(body, "channel", "id")

    if constants.ALL_USERS_ARE_ADMINS:
        user_is_admin = True
    else:
        slack_user = get_user(user_id, region_record, client, logger)
        admin_users = get_admin_users(region_record.org_id, region_record.team_id)
        aoq_users = get_aoq_users(region_record.org_id)
        user_is_admin = any(u[0].id == slack_user.user_id for u in admin_users) or any(
            u.id == slack_user.user_id for u in aoq_users
        )

    backblast_data = safe_get(body, "message", "metadata", "event_payload") or json.loads(
        safe_get(body, "actions", 0, "value") or "{}"
    )
    if region_record.editing_locked == 1:
        allow_edit: bool = (
            user_is_admin
            or (user_id == safe_get(backblast_data, actions.BACKBLAST_Q))
            or (user_id in (safe_get(backblast_data, actions.BACKBLAST_COQ) or []))
            or (user_id in backblast_data[actions.BACKBLAST_OP])
        )
    else:
        allow_edit = True

    if allow_edit:
        build_backblast_form(
            body=body,
            client=client,
            logger=logger,
            context=context,
            region_record=region_record,
        )
    else:
        form = slack_orm.BlockView(
            blocks=[
                slack_orm.SectionBlock(
                    label="Editing this backblast is only allowed for the Q(s), the original poster, or your local region admins.",  # noqa
                )
            ]
        )
        form.update_modal(
            client=client,
            view_id=safe_get(body, actions.LOADING_ID),
            callback_id=actions.BACKBLAST_EDIT_CALLBACK_ID,
            title_text="Backblast Edit",
            submit_button_text="None",
        )


def handle_legacy_edit_button(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    form = slack_orm.BlockView(
        blocks=[
            slack_orm.SectionBlock(
                label="This backblast was created before migration to F3 Nation. To edit the backblast or attendance details, have an admin go to the calendar, use the start date filter to go back, and hit 'Edit Backblast' on the appropriate event.",  # noqa
            ),
            slack_orm.ActionsBlock(
                elements=[
                    slack_orm.ButtonElement(
                        label="Open Calendar",
                        action=actions.OPEN_CALENDAR_BUTTON,
                    ),
                ]
            ),
        ]
    )
    form.update_modal(
        client=client,
        view_id=safe_get(body, actions.LOADING_ID),
        callback_id=actions.BACKBLAST_EDIT_CALLBACK_ID,
        title_text="Legacy Backblast",
        submit_button_text="None",
    )
