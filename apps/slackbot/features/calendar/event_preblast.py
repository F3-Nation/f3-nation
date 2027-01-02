"""
Preblast feature — Slack handler and view-orchestration layer.

Phase 4 refactored this module to delegate all business logic to
``PreblastService`` (and subordinate services).  Direct ``DbManager`` usage
has been removed; data access flows through the application-layer services
whose repositories are backed by the F3 Nation REST API.

Exported function names are preserved for routing compatibility with
``routing.py``, ``home.py``, ``auto_preblast_send.py``, etc.
"""

from __future__ import annotations

import json
import logging
import random
import re
from dataclasses import dataclass
from logging import Logger
from typing import Any

from f3_data_models.models import Attendance_Type
from slack_sdk.errors import SlackApiError
from slack_sdk.web import WebClient

from application.attendance import AttendanceData
from application.attendance.service import AttendanceService
from application.event_instance import EventInstanceData
from application.event_instance.service import EventInstanceService
from application.event_type.service import EventTypeService
from application.preblast import PREBLAST_POST_CHANNEL_META_KEY, PreblastEventTypeData
from application.preblast.service import PostMode, PreblastService
from features import backblast, connect
from features.calendar import get_preblast_action_blocks
from features.calendar.preblast_views import PreblastViews
from infrastructure.api_client import (
    F3ApiNotFoundError,
    get_api_attendance_repository,
    get_api_event_instance_repository,
    get_api_event_type_repository,
)
from utilities import constants, storage
from utilities.bot_logger import post_bot_log
from utilities.builders import add_loading_form, update_submission_wait_view
from utilities.constants import LEADER_ATTENDANCE_TYPES
from utilities.database.orm import SlackSettings
from utilities.database.special_queries import (
    get_admin_users,
    get_aoq_users,
    get_event_region_id,
    upcoming_qs_awaiting_preblast,
)
from utilities.helper_functions import (
    current_date_cst,
    escape_mrkdwn,
    extract_state_values,
    fix_from_llm_tags,
    get_location_display_name,
    get_stored_workspace_settings,
    get_user,
    get_user_names,
    log_error_event,
    parse_rich_block,
    replace_user_channel_ids,
    safe_convert,
    safe_get,
    upload_files_to_storage,
)
from utilities.slack import actions, orm

DEFAULT_PREBLAST = {
    "type": "rich_text",
    "elements": [{"type": "rich_text_section", "elements": [{"text": "No preblast text entered", "type": "text"}]}],
}

# ---------------------------------------------------------------------------
# Composition roots
# ---------------------------------------------------------------------------

_evt_svc: EventInstanceService | None = None
_att_svc: AttendanceService | None = None
_et_svc: EventTypeService | None = None
_pb_svc: PreblastService | None = None


def _build_event_instance_service() -> EventInstanceService:
    global _evt_svc
    if _evt_svc is None:
        _evt_svc = EventInstanceService(repository=get_api_event_instance_repository())
    return _evt_svc


def _build_attendance_service() -> AttendanceService:
    global _att_svc
    if _att_svc is None:
        _att_svc = AttendanceService(repository=get_api_attendance_repository())
    return _att_svc


def _build_event_type_service() -> EventTypeService:
    global _et_svc
    if _et_svc is None:
        _et_svc = EventTypeService(repository=get_api_event_type_repository())
    return _et_svc


def _build_preblast_service() -> PreblastService:
    global _pb_svc
    if _pb_svc is None:
        _pb_svc = PreblastService(
            event_instance_service=_build_event_instance_service(),
            attendance_service=_build_attendance_service(),
        )
    return _pb_svc


# ---------------------------------------------------------------------------
# Data types
# ---------------------------------------------------------------------------


@dataclass
class PreblastInfo:
    """Structured preblast info returned by ``build_preblast_info``.

    .. note::
       ``preblast_blocks`` and ``action_blocks`` contain plain dicts (Slack
       block payloads) rather than ORM objects for Phase 4 compatibility.
    """

    event_record: EventInstanceData
    attendance_records: list[dict[str, Any]]
    preblast_blocks: list[dict[str, Any]]
    action_blocks: list[dict[str, Any]]
    user_is_q: bool = False
    attendance_slack_dict: dict[int, str] | None = None


# ---------------------------------------------------------------------------
# Legacy helpers (SlackSettings DB compatibility exception)
# ---------------------------------------------------------------------------


def get_preblast_channel(region_record: SlackSettings, preblast_info: PreblastInfo) -> str | None:
    """Return the Slack channel where the preblast should be posted.

    Fallback order is:
    1. Persisted event meta ``preblast_channel_id``
    2. Event meta ``slack_channel_id``
    3. Region default preblast destination channel
    4. AO Slack channel from org meta
    5. None
    """
    event = preblast_info.event_record
    if event.meta and event.meta.get("preblast_channel_id"):
        return str(event.meta["preblast_channel_id"])
    if event.meta and event.meta.get("slack_channel_id"):
        return str(event.meta["slack_channel_id"])
    if (
        region_record.default_preblast_destination == constants.CONFIG_DESTINATION_SPECIFIED["value"]
        and region_record.preblast_destination_channel
    ):
        return region_record.preblast_destination_channel
    # Fallback to the AO's Slack channel from org meta
    org_meta = event.org_meta or {}
    if org_meta.get("slack_channel_id"):
        return str(org_meta["slack_channel_id"])
    return None


# ---------------------------------------------------------------------------
# HC thread reply
# ---------------------------------------------------------------------------


def post_hc_thread_reply(
    client: WebClient,
    logger: Logger,
    region_record: SlackSettings,
    preblast_channel: str | None,
    preblast_ts: str | None,
    slack_user_id: str,
    is_hc: bool,
    event_instance_id: int | None = None,
    user_label: str | None = None,
) -> None:
    """Post an optional announcement in the preblast thread when a user HCs or Un-HCs.

    Uses ``PreblastService`` deduplication helpers to avoid duplicate replies. The user is named by an ``@`` mention of
    ``slack_user_id`` unless ``user_label`` (mrkdwn, already escaped) is given, as it must be when ``slack_user_id``
    belongs to another workspace.
    """
    option = region_record.hc_announce_option
    if not option or option == "off" or not preblast_channel or not preblast_ts:
        return
    targets = region_record.hc_announce_targets or "both"
    if is_hc and targets == "unhc_only":
        return
    if not is_hc and targets == "hc_only":
        return

    if event_instance_id is not None:
        try:
            svc = _build_preblast_service()
            if not svc.check_and_mark_hc_announcement(event_instance_id, slack_user_id, is_hc=is_hc):
                return
        except Exception as e:
            logger.warning(f"HC dedupe check failed for event {event_instance_id}: {e}")

    user_mention = user_label or f"<@{slack_user_id}>"
    if option == "snarky":
        responses = constants.HC_SNARKY_RESPONSES if is_hc else constants.UNHC_SNARKY_RESPONSES
        text = random.choice(responses).format(user=user_mention)
    else:
        template = constants.HC_STANDARD_RESPONSE if is_hc else constants.UNHC_STANDARD_RESPONSE
        text = template.format(user=user_mention)
    try:
        client.chat_postMessage(channel=preblast_channel, thread_ts=preblast_ts, text=text)
    except Exception as e:
        logger.error(f"Error posting HC thread reply for event in channel {preblast_channel}: {e}")


# Two routes, because each misses someone: the Home tab offers an admin Edit Backblast instead on the event's
# day, and this post's ⋯ menu lets in only admins, AOQs and the Qs saved on the post, which Assign Q doesn't update.
Q_UN_HC_TEXT = (
    "You're leading this event, so you stay on its HC list. "
    "To step down, choose *Edit Preblast* for this event on the bot's Home tab or in this post's ⋯ menu, "
    "then tap *Take myself off Q*."
)


def post_hc_ephemeral(
    body: dict,
    client: WebClient,
    logger: Logger,
    metadata: dict,
    slack_user_id: str,
    text: str,
) -> None:
    """Send the acting user a private note about their HC tap, such as why it failed, when a channel is available."""
    channel_id = (
        safe_get(body, "channel", "id")
        or safe_get(body, "container", "channel_id")
        or safe_get(body, "message", "channel")
        or safe_get(metadata, "preblast_channel_id")
    )
    if channel_id:
        try:
            client.chat_postEphemeral(channel=channel_id, user=slack_user_id, text=text)
            return
        except Exception as error:
            log_error_event(logger, "slack.preblast.ephemeral_failed", error)
    try:
        client.chat_postMessage(channel=slack_user_id, text=text)
    except Exception as error:
        log_error_event(logger, "slack.preblast.notification_failed", error)


# ---------------------------------------------------------------------------
# Middleware / routing
# ---------------------------------------------------------------------------


def preblast_middleware(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
):
    if region_record.org_id is None:
        connect.build_connect_options_form(body, client, logger, context, region_record)
    else:
        build_event_preblast_select_form(body, client, logger, context, region_record)


# ---------------------------------------------------------------------------
# Select form
# ---------------------------------------------------------------------------


def build_event_preblast_select_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
):
    """Open or update the preblast event-selector modal.

    Three sections:
      1. The user's upcoming Qs (events where they are Q/Co-Q, no preblast yet), in this region and, when open to
         other regions, in others.
         Up to four are shown as buttons; the rest go in a dropdown select.
      2. A link to the calendar so the user can sign up to Q for an event.
      3. A button to create a preblast for an unscheduled event.
    """
    user_id = get_user(
        safe_get(body, "user", "id") or safe_get(body, "user_id"), region_record, client, logger, require_link=False
    ).user_id

    event_records = upcoming_qs_awaiting_preblast(user_id, region_record.org_id, current_date_cst())

    # Section 1: User's upcoming Qs
    if event_records:
        # Sort by soonest date first
        event_records.sort(key=lambda r: r.start_date)
        select_blocks = [
            orm.HeaderBlock(label=":point_up: Select From Upcoming Qs:"),
            orm.ActionsBlock(
                elements=[
                    orm.ButtonElement(
                        label=(
                            f"{r.start_date.strftime('%m/%d')} {r.org.name} "
                            f"{' / '.join([t.name for t in r.event_types])}"
                        ),
                        action=f"{actions.EVENT_PREBLAST_FILL_BUTTON}_{r.id}",
                        value=str(r.id),
                    )
                    for r in event_records[:4]
                ],
            ),
        ]
        if len(event_records) > 4:
            # Slack allows 100 options in a select; the soonest 100 are offered.
            menu_records = event_records[:100]
            select_blocks.append(
                orm.InputBlock(
                    label="All upcoming Qs",
                    action=actions.EVENT_PREBLAST_SELECT,
                    dispatch_action=True,
                    optional=False,
                    element=orm.StaticSelectElement(
                        placeholder="Select an event",
                        options=orm.as_selector_options(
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
            orm.SectionBlock(
                label="Looks like you are caught up! You have no upcoming Qs that have not already been posted for.",
            ),
        ]

    blocks = [
        *select_blocks,
        orm.DividerBlock(),
    ]

    # Section 2: Events without a Q
    blocks += [
        orm.SectionBlock(label="Sign up to Q for an upcoming event from the calendar:"),
        orm.ActionsBlock(
            elements=[
                orm.ButtonElement(label=":calendar: Open Calendar", action=actions.OPEN_CALENDAR_BUTTON),
            ]
        ),
        orm.DividerBlock(),
    ]

    # Section 3: Unscheduled event
    blocks += [
        orm.SectionBlock(label="Or, create a preblast for an event *not on the calendar:*"),
        orm.ActionsBlock(
            elements=[
                orm.ButtonElement(
                    label="New Unscheduled Event",
                    action=actions.EVENT_PREBLAST_NEW_BUTTON,
                    confirm=orm.ConfirmObject(
                        title="Are you sure?",
                        text=(
                            "This option should ONLY BE USED FOR UNSCHEDULED EVENTS that are not listed on "
                            "the calendar. If this is for a normal, scheduled event, please select it from "
                            "the lists above."
                        ),
                        confirm="Yes, I'm sure",
                        deny="Whups, never mind",
                        style="danger",
                    ),
                ),
            ]
        ),
    ]

    form = orm.BlockView(blocks=blocks)
    update_view_id = safe_get(body, "view", "id") or safe_get(body, actions.LOADING_ID)
    if update_view_id:
        form.update_modal(
            client=client,
            view_id=update_view_id,
            callback_id=actions.EVENT_PREBLAST_SELECT_CALLBACK_ID,
            title_text="Select Preblast",
            submit_button_text="None",
        )
    else:
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            callback_id=actions.EVENT_PREBLAST_SELECT_CALLBACK_ID,
            title_text="Select Preblast",
            submit_button_text="None",
        )


def handle_event_preblast_select(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
):
    action_id = safe_get(body, "actions", 0, "action_id") or ""
    view_id = safe_get(body, "view", "id")

    # comes from hitting the button on the preblast select modal
    if action_id[: len(actions.EVENT_PREBLAST_FILL_BUTTON)] == actions.EVENT_PREBLAST_FILL_BUTTON:
        event_instance_id = safe_convert(safe_get(body, "actions", 0, "value"), int)
    else:
        event_instance_id = safe_convert(safe_get(body, "actions", 0, "selected_option", "value"), int)

    if get_event_region_id(event_instance_id) not in (None, region_record.org_id):
        # Imported here: other_region_preblast builds on this module.
        from features.calendar import other_region_preblast

        other_region_preblast.open_other_region_preblast_form(
            body, client, logger, region_record, event_instance_id, update_view_id=view_id
        )
        return
    build_event_preblast_form(
        body, client, logger, context, region_record, event_instance_id=event_instance_id, update_view_id=view_id
    )


# ---------------------------------------------------------------------------
# Preblast form build
# ---------------------------------------------------------------------------


def build_event_preblast_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    event_instance_id: int = None,
    update_view_id: str = None,
    refresh_in_place: bool = False,
):
    """Build and show the preblast edit/view form."""
    if not update_view_id:
        loading_view_id = add_loading_form(body, client, new_or_add="add" if safe_get(body, "view", "id") else "new")
    else:
        loading_view_id = update_view_id

    try:
        _build_and_show_preblast_form(
            body,
            client,
            logger,
            context,
            region_record,
            event_instance_id,
            loading_view_id,
            update_view_id,
        )
    except Exception as e:
        if (
            isinstance(e, SlackApiError)
            and e.response.get("error") == "not_found"
            and (getattr(e.response, "api_url", None) or "").endswith("/views.update")
        ):
            log_error_event(
                logger, "slack.preblast.view_gone", e, level=logging.WARNING, event_instance_id=event_instance_id
            )
            return
        log_error_event(logger, "slack.preblast.form_build_failed", e, event_instance_id=event_instance_id)
        from slack_sdk.models.blocks import SectionBlock
        from slack_sdk.models.blocks.basic_components import PlainTextObject

        from utilities.slack.sdk_orm import SdkBlockView

        message = (
            "Unable to refresh the preblast form. Your draft remains in the editor. "
            "Try again; if the problem continues, contact your regional admin."
            if refresh_in_place
            else "Unable to load the preblast form. Close this window and try again. "
            "If the problem continues, contact your regional admin."
        )
        if not refresh_in_place:
            error_view = SdkBlockView(blocks=[SectionBlock(text=PlainTextObject(text=":warning: " + message))])
            try:
                error_view.update_modal(
                    client=client,
                    view_id=loading_view_id,
                    title_text="Error",
                    callback_id=actions.EVENT_PREBLAST_CALLBACK_ID,
                    submit_button_text="None",
                    raise_on_error=True,
                )
                return
            except Exception as recovery_error:
                log_error_event(
                    logger, "slack.preblast.recovery_failed", recovery_error, event_instance_id=event_instance_id
                )
        user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")
        if user_id:
            try:
                client.chat_postMessage(channel=user_id, text=message)
            except Exception as notification_error:
                log_error_event(
                    logger,
                    "slack.preblast.notification_failed",
                    notification_error,
                    event_instance_id=event_instance_id,
                )


def _build_and_show_preblast_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    event_instance_id: int,
    loading_view_id: str,
    update_view_id: str | None,
):
    """Internal: build preblast info and form, then update the modal."""
    preblast_info = build_preblast_info(body, client, logger, context, region_record, event_instance_id)
    record = preblast_info.event_record

    # Resolve default channel for the form
    preblast_channel = get_preblast_channel(region_record, preblast_info)
    org_id: int = region_record.org_id or 0

    # Load supporting data for both edit and read-only views
    svc = _build_preblast_service()
    event_type_svc = _build_event_type_service()

    raw_types = event_type_svc.get_all_event_types_for_org(org_id)
    event_types = [PreblastEventTypeData(id=t.id, event_category=t.event_category) for t in raw_types]

    from application.location.service import LocationService
    from infrastructure.api_client import get_api_location_repository

    loc_svc = LocationService(repository=get_api_location_repository())
    location_data = loc_svc.get_org_locations(org_id)
    locations = [{"id": loc.id, "name": get_location_display_name(loc)} for loc in location_data]

    from application.event_tag.service import EventTagService
    from infrastructure.api_client import get_api_event_tag_repository

    tag_svc = EventTagService(repository=get_api_event_tag_repository())
    # Besides nation-wide tags, the API accepts a new tag only from the event's own org or its parent.
    # The reader's region can be neither.
    tag_names = {
        tag.id: tag.name
        for tag_org_id in (record.org_id, record.org_parent_id)
        if tag_org_id is not None
        for tag in tag_svc.get_all_tags_for_org(tag_org_id)
    }
    event_tags_list = [{"id": tag_id, "name": name} for tag_id, name in tag_names.items()]
    # Pass a stored tag that is retired or from another region too: with no option for it, saving would clear it.
    event_tags_list += [
        {"id": tag_id, "name": name}
        for tag_id, name in zip(record.event_tag_ids, record.event_tag_names, strict=False)
        if tag_id not in tag_names
    ]

    title_text = "Edit Event Preblast"
    submit_button_text = "Update"
    initial_coq_slack_ids = [
        preblast_info.attendance_slack_dict[attendance["user_id"]]
        for attendance in preblast_info.attendance_records
        if attendance.get("attendance_type") == Attendance_Type.co_q
        and preblast_info.attendance_slack_dict
        and attendance["user_id"] in preblast_info.attendance_slack_dict
    ]
    form = PreblastViews.build_preblast_form(
        event=record,
        locations=locations,
        event_tags=event_tags_list,
        event_types=event_types,
        preblast_service=svc,
        default_channel_id=preblast_channel,
        existing_preblast_ts=record.preblast_ts,
        preblast_moleskin_template=region_record.preblast_moleskin_template,
        initial_coq_slack_ids=initial_coq_slack_ids,
        user_is_q=preblast_info.user_is_q,
    )

    metadata = {
        "event_instance_id": event_instance_id,
        "preblast_ts": str(preblast_info.event_record.preblast_ts),
        "preblast_channel_id": preblast_channel,
        "initial_coqs": {
            preblast_info.attendance_slack_dict[attendance["user_id"]]: attendance["user_id"]
            for attendance in preblast_info.attendance_records
            if attendance.get("attendance_type") == Attendance_Type.co_q
            and preblast_info.attendance_slack_dict
            and attendance["user_id"] in preblast_info.attendance_slack_dict
        },
    }
    prior_metadata = json.loads(safe_get(body, "view", "private_metadata") or "{}")
    if prior_metadata.get("event_instance_id") == event_instance_id and "initial_coqs" in prior_metadata:
        # Slack preserves edited picker state across updates with matching block/action IDs.
        metadata["initial_coqs"] = prior_metadata["initial_coqs"]

    form.update_modal(
        client=client,
        view_id=loading_view_id,
        title_text=title_text,
        submit_button_text=submit_button_text,
        parent_metadata=metadata,
        callback_id=actions.EVENT_PREBLAST_CALLBACK_ID,
        raise_on_error=True,
    )


# ---------------------------------------------------------------------------
# View submission handler
# ---------------------------------------------------------------------------


def handle_event_preblast_edit(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    """Handle preblast form submission — assemble command and save through ``PreblastService``."""
    submission_view_id = safe_get(body, "submission_view_id") or safe_get(body, "view", "id")
    metadata = json.loads(safe_get(body, "view", "private_metadata") or "{}")
    event_instance_id = safe_get(metadata, "event_instance_id")
    existing_ts = safe_get(metadata, "preblast_ts")

    form_data: dict[str, Any] = extract_state_values(body)

    svc = _build_preblast_service()
    event_svc = _build_event_instance_service()
    event = event_svc.get_by_id(event_instance_id)

    if event is None:
        logger.error(f"Event instance {event_instance_id} not found for preblast edit")
        update_submission_wait_view(
            client=client,
            title="Error",
            text="Event instance not found and may have been deleted.",
            level=constants.AlertLevel.ERROR,
            logger=logger,
            view_id=submission_view_id,
        )
        return

    # Slack-only transforms
    rich_raw = form_data.get(actions.EVENT_PREBLAST_MOLESKINE_EDIT)
    if rich_raw:
        preblast_rich = fix_from_llm_tags(rich_raw)
        preblast_plain = replace_user_channel_ids(
            parse_rich_block(preblast_rich),
            region_record,
            client,
            logger,
        )
    else:
        preblast_rich = None
        preblast_plain = None

    # Handle image upload
    meta_updates: dict[str, Any] = {}
    image_upload_failed = False
    image_data = form_data.get(actions.EVENT_PREBLAST_IMAGE)
    if image_data:
        file_obj = safe_get(image_data, 0) if isinstance(image_data, list) else image_data
        image_meta = _upload_preblast_image(file_obj, event_instance_id, client, logger)
        if image_meta:
            meta_updates.update(image_meta)
        else:
            image_upload_failed = True

    # Resolve channel from form selector or existing meta
    desired_channel = form_data.get("preblast_channel_selector") or None

    # Build command via service
    start_time_raw = form_data.get(actions.EVENT_PREBLAST_START_TIME)
    start_time = start_time_raw.replace(":", "") if start_time_raw else None

    tag_raw = form_data.get(actions.EVENT_PREBLAST_TAG)
    event_tag_ids = [int(t) for t in tag_raw] if tag_raw is not None else None

    location_raw = form_data.get(actions.EVENT_PREBLAST_LOCATION)
    location_id = int(location_raw) if location_raw else None

    command = svc.build_update_command(
        event,
        name=form_data.get(actions.EVENT_PREBLAST_TITLE),
        preblast_rich=preblast_rich,
        preblast=preblast_plain,
        location_id=location_id,
        clear_location_id=location_id is None and event.location_id is not None,
        start_time=start_time,
        event_tag_ids=event_tag_ids,
        desired_channel_id=desired_channel,
        meta_updates=meta_updates if meta_updates else None,
    )

    # Save via service
    svc.save_event_update(command, existing_event=event)

    # Apply picker edits relative to its opening state so stale selections cannot undo live attendance changes.
    initial_coqs = metadata.get("initial_coqs")
    selected_coqs = form_data.get(actions.EVENT_PREBLAST_COQS) or []
    coqs_changed = initial_coqs is None or set(selected_coqs) != set(initial_coqs)
    if actions.EVENT_PREBLAST_COQS in form_data and coqs_changed:
        # Leads the message: update_submission_wait_view cuts text at 200 characters,
        # and the Co-Q mentions that follow can run past that.
        photo_note = "The photo was not saved. " if image_upload_failed else ""
        coq_slack_ids = form_data.get(actions.EVENT_PREBLAST_COQS) or []
        coq_user_ids: list[int | str] = []
        added_slack_ids: list[str] = []
        removed_slack_ids: list[str] = []
        unresolved_coq_slack_ids: list[str] = []
        for slack_id in coq_slack_ids:
            if initial_coqs is not None and slack_id in initial_coqs:
                continue
            try:
                user = get_user(slack_id, region_record, client, logger)
                coq_user_ids.append(user.user_id)
                added_slack_ids.append(slack_id)
            except Exception as e:
                unresolved_coq_slack_ids.append(str(slack_id))
                logger.error(f"Error resolving Co-Q {slack_id} for event {event_instance_id}: {e}")

        if unresolved_coq_slack_ids:
            failed_coqs = ", ".join(f"<@{slack_id}>" for slack_id in unresolved_coq_slack_ids)
            update_submission_wait_view(
                client=client,
                title="Co-Qs not saved",
                text=(
                    f"{photo_note}Preblast details were saved, but Co-Qs were not updated. "
                    "Check app email access and account links before retrying: "
                    f"{failed_coqs}."
                ),
                level=constants.AlertLevel.ERROR,
                logger=logger,
                view_id=submission_view_id,
            )
            return

        try:
            if initial_coqs is not None:
                baseline_user_ids = set(initial_coqs.values())
                selected_user_ids = set(coq_user_ids) | {
                    uid for sid, uid in initial_coqs.items() if sid in coq_slack_ids
                }
                removed_ids = [uid for uid in initial_coqs.values() if uid not in selected_user_ids]
                added_slack_ids = [
                    sid for sid, uid in zip(added_slack_ids, coq_user_ids, strict=True) if uid not in baseline_user_ids
                ]
                coq_user_ids = [uid for uid in coq_user_ids if uid not in baseline_user_ids]
                removed_slack_ids = [sid for sid, uid in initial_coqs.items() if uid in removed_ids]
                if coq_user_ids or removed_ids:
                    svc.adjust_coqs(event_instance_id, coq_user_ids, removed_ids)
            else:
                planned_attendance = _build_attendance_service().get_planned_for_event_instance(event_instance_id)
                q_user_id = next(
                    (
                        attendance.user_id
                        for attendance in planned_attendance
                        if attendance.attendance_type == Attendance_Type.q
                    ),
                    None,
                )
                svc.assign_qs(event_instance_id, q_user_id, coq_user_ids)

        except Exception as e:
            logger.error(f"Error assigning Co-Qs for event {event_instance_id}: {e}")
            detail_sections = []
            if initial_coqs is not None:
                for label, slack_ids in (("Not added:", added_slack_ids), ("Not removed:", removed_slack_ids)):
                    section = label
                    for sid in slack_ids:
                        mention = f" <@{sid}>"
                        if len(section) + len(mention) > 3000:
                            detail_sections.append(section)
                            section = label
                        section += mention
                    if slack_ids:
                        detail_sections.append(section)
                coq_failure_detail = ""
            else:
                coq_failure_detail = (
                    "These Co-Qs were not assigned: " + ", ".join(f"<@{slack_id}>" for slack_id in coq_slack_ids)
                    if coq_slack_ids
                    else "Existing Co-Qs were not cleared."
                )
            retry_guidance = (
                "A selected Co-Q account is missing or inactive; remove it from the picker before saving."
                if initial_coqs is not None
                and isinstance(e, F3ApiNotFoundError)
                and "An added user is missing or inactive" in e.detail
                else "Please reopen the form and try again."
            )
            failure_detail = retry_guidance if initial_coqs is not None else f"{coq_failure_detail} {retry_guidance}"
            update_submission_wait_view(
                client=client,
                title="Co-Qs not saved",
                text=(f"{photo_note}Preblast details were saved, but Co-Qs were not updated. {failure_detail}"),
                detail_sections=detail_sections,
                level=constants.AlertLevel.ERROR,
                logger=logger,
                view_id=submission_view_id,
            )
            return

    # Determine if we should post/send the preblast now
    preblast_send = (
        form_data.get(actions.EVENT_PREBLAST_SEND_OPTIONS) == "Send now" or (existing_ts or "None") != "None"
    )

    if preblast_send:
        # Get update mode if we're editing an existing post
        update_mode = safe_get(
            body,
            "view",
            "state",
            "values",
            actions.EVENT_PREBLAST_UPDATE_MODE,
            actions.EVENT_PREBLAST_UPDATE_MODE,
            "selected_option",
            "value",
        )
        repost = update_mode == "Repost preblast" if update_mode else False

        send_preblast(
            body,
            client,
            logger,
            context,
            region_record,
            event_instance_id,
            repost=repost,
            warning=PREBLAST_IMAGE_UPLOAD_FAILED_TEXT if image_upload_failed else None,
        )

    elif image_upload_failed:
        update_submission_wait_view(
            client=client,
            title="Photo not saved",
            text=f"Preblast saved. {PREBLAST_IMAGE_UPLOAD_FAILED_TEXT}",
            level=constants.AlertLevel.ERROR,
            logger=logger,
            view_id=submission_view_id,
        )
    else:
        update_submission_wait_view(
            client=client,
            title="Complete!",
            text="Preblast saved successfully!",
            level=constants.AlertLevel.SUCCESS,
            logger=logger,
            view_id=submission_view_id,
        )


# ---------------------------------------------------------------------------
# Slack post helpers
# ---------------------------------------------------------------------------


PREBLAST_IMAGE_UPLOAD_FAILED_TEXT = "The photo could not be uploaded; reopen the preblast and try adding it again."
PREBLAST_IMAGE_NOT_SHOWN_TEXT = "Slack couldn't display the photo, so the preblast message doesn't include it."


def _upload_preblast_image(
    file_obj: dict[str, Any], event_instance_id: int, client: WebClient, logger: Logger
) -> dict[str, str] | None:
    """Copy a preblast photo from Slack into the event_instance_images bucket.

    The object name starts with the event instance id, so it sorts next to the backblast
    photo (named by event instance id alone), and ends with the source file id and a
    ``_preblast`` suffix, so it never collides with the backblast photo and a replacement
    photo gets a new URL instead of one Slack or a CDN has cached.

    A GIF uses its full-size URL as the low-res URL: Slack's thumbnails are still images,
    so the thumbnail would stop the GIF from animating.

    Returns the ``EventInstance.meta`` updates for the photo, or None if the upload failed.
    """
    source_file_id = safe_get(file_obj, "id")
    try:
        file_list, _, _, low_rez_file_list = upload_files_to_storage(
            files=[file_obj],
            client=client,
            logger=logger,
            bucket_name="event_instance_images",
            file_name=f"{event_instance_id}_{source_file_id}_preblast",
        )
    except Exception:
        logger.exception("Error uploading preblast image for event %s", event_instance_id)
        return None
    if not file_list:
        logger.error(f"Preblast image upload for event {event_instance_id} produced no file")
        return None
    is_gif = safe_get(file_obj, "filetype") == "gif"
    return {
        constants.PREBLAST_IMAGE_URL: file_list[0],
        constants.PREBLAST_IMAGE_LOW_REZ_URL: (
            file_list[0] if is_gif or not low_rez_file_list else low_rez_file_list[0]
        ),
        constants.PREBLAST_IMAGE_SOURCE_FILE_ID: source_file_id,
    }


def _preblast_image_block(meta: dict[str, Any] | None) -> dict[str, Any] | None:
    """Return the block for a preblast's stored photo, or None if it has none.

    A photo Slack's servers can't download (a local emulator URL) is linked instead
    of embedded, since Slack rejects the whole message over an unfetchable image.
    """
    meta = meta or {}
    image_url = meta.get(constants.PREBLAST_IMAGE_LOW_REZ_URL) or meta.get(constants.PREBLAST_IMAGE_URL)
    if image_url:
        if not storage.is_publicly_reachable(image_url):
            return {"type": "section", "text": {"type": "mrkdwn", "text": f"<{image_url}|Preblast Image>"}}
        return {"type": "image", "image_url": image_url, "alt_text": "Preblast Image"}
    legacy_file_id = meta.get(constants.PREBLAST_IMAGE_SLACK_FILE_ID_LEGACY)
    if legacy_file_id:
        return {"type": "image", "slack_file": {"id": legacy_file_id}, "alt_text": "Preblast Image"}
    return None


def _insert_preblast_image(blocks: list[dict[str, Any]], meta: dict[str, Any] | None) -> None:
    """Insert the preblast photo, if it has one, just above the trailing action block."""
    image_block = _preblast_image_block(meta)
    if image_block:
        blocks.insert(-1, image_block)


SLACK_BLOCK_REJECTION_ERRORS = backblast.SLACK_BLOCK_REJECTION_ERRORS
SLACK_TEXT_FALLBACK_MAX_CHARS = backblast.SLACK_TEXT_FALLBACK_MAX_CHARS


def _preblast_plain_text(blocks: list[dict[str, Any]]) -> str:
    """Return the readable text of a preblast's blocks, capped at Slack's recommended text length.

    Collects each section's mrkdwn (the event summary) and each rich text block (the
    preblast body); images and buttons carry no text and are skipped. The body's literal
    text is escaped, so a typed ``<!channel>`` or ``<@U…>`` doesn't become a mention.
    """
    parts = []
    for block in blocks:
        if block.get("type") == "section":
            parts.append(safe_get(block, "text", "text") or "")
        elif block.get("type") == "rich_text":
            parts.append(parse_rich_block(block, escape_text=True))
    text = "\n\n".join(p.strip() for p in parts if p and p.strip())
    if len(text) > SLACK_TEXT_FALLBACK_MAX_CHARS:
        text = text[: SLACK_TEXT_FALLBACK_MAX_CHARS - 1] + "…"
    return text


# Local byte budget. Slack documents metadata_too_large without specifying a threshold.
_PREBLAST_METADATA_BUDGET = 2000


def _send_preblast_blocks(api_call, blocks: list[dict[str, Any]], logger: Logger, **kwargs) -> tuple[Any, bool]:
    """Keep the event ID on every post and refresh, even when the roster outgrows message metadata."""
    metadata = kwargs.get("metadata")
    if not metadata:
        return _send_with_block_fallback(api_call, blocks, logger, **kwargs)

    payload = metadata["event_payload"]
    minimal = {
        "event_type": "preblast",
        "event_payload": {"event_instance_id": payload["event_instance_id"], "live_qs": True},
    }
    if len(json.dumps(metadata).encode()) > _PREBLAST_METADATA_BUDGET:
        # HC checks already read live attendance. Never send a partial list of authorized leaders.
        metadata = {**metadata, "event_payload": {k: v for k, v in payload.items() if k != "attendees"}}
        kwargs["metadata"] = metadata if len(json.dumps(metadata).encode()) <= _PREBLAST_METADATA_BUDGET else minimal
    try:
        return _send_with_block_fallback(api_call, blocks, logger, **kwargs)
    except SlackApiError as exc:
        if exc.response.get("error") != "metadata_too_large" or kwargs["metadata"] == minimal:
            raise
        kwargs["metadata"] = minimal
        return _send_with_block_fallback(api_call, blocks, logger, **kwargs)


def _send_with_block_fallback(api_call, blocks: list[dict[str, Any]], logger: Logger, **kwargs) -> tuple[Any, bool]:
    """Post or update a preblast message, degrading when Slack rejects its blocks.

    On a block rejection this retries once without the photo, which keeps the message's
    content and buttons when Slack can't fetch the image, then sends the preblast as plain
    ``text`` (see ``_preblast_plain_text``), keeping the caller's ``text`` only when the
    blocks hold none. An update (``ts`` in ``kwargs``) sends that plain text with an empty
    ``blocks`` list, because ``chat.update`` keeps the message's previous blocks when
    ``blocks`` is left out. Any other error is re-raised.

    Returns the Slack response and whether the message went out without the photo its
    blocks held.
    """
    try:
        return api_call(blocks=blocks, **kwargs), False
    except SlackApiError as exc:
        if exc.response.get("error") not in SLACK_BLOCK_REJECTION_ERRORS:
            raise
        logger.warning(f"Slack rejected preblast blocks: {exc.response.get('error')}")
    without_image = [b for b in blocks if b.get("alt_text") != "Preblast Image"]
    had_photo = len(without_image) < len(blocks)
    if had_photo:
        try:
            return api_call(blocks=without_image, **kwargs), True
        except SlackApiError as exc:
            if exc.response.get("error") not in SLACK_BLOCK_REJECTION_ERRORS:
                raise
            logger.warning(f"Slack rejected preblast blocks without the photo: {exc.response.get('error')}")
    text_kwargs = {**kwargs, "text": _preblast_plain_text(blocks) or kwargs.get("text")}
    if "ts" in kwargs:
        text_kwargs["blocks"] = []
    return api_call(**text_kwargs), had_photo


def _format_attendance_user(attendance: AttendanceData, attendance_slack_dict: dict[int, str]) -> str:
    slack_id = attendance_slack_dict.get(attendance.user_id)
    if slack_id:
        return f"<@{slack_id}>"
    # The F3 name is member-supplied, so it is escaped before going into mrkdwn.
    return f"@{escape_mrkdwn(attendance.f3_name or 'Unknown')}"


# ---------------------------------------------------------------------------
# send_preblast
# ---------------------------------------------------------------------------


def _valid_channel(channel: object) -> bool:
    return isinstance(channel, str) and re.fullmatch(r"[CGD][A-Z0-9_]+", channel) is not None


def _configured_channel(settings: SlackSettings, channel: str) -> bool:
    return channel == getattr(settings, "preblast_destination_channel", None)


def _ao_posting(settings: SlackSettings) -> bool:
    mode = getattr(settings, "default_preblast_destination", None)
    implicit_ao = mode is None and not getattr(settings, "preblast_destination_channel", None)
    return mode == constants.CONFIG_DESTINATION_AO["value"] or implicit_ao


def _confirmed_ao_channel(settings, event, requested, response):
    if (
        _ao_posting(settings)
        and safe_get(getattr(event, "org_meta", None), "slack_channel_id") == requested
        and safe_get(response, "channel") == requested
    ):
        return requested
    return None


def _confirmed_ao_edit(settings, event, channel, ts, response):
    if (event.meta or {}).get(PREBLAST_POST_CHANNEL_META_KEY) != channel or safe_get(response, "ts") != ts:
        return None
    return _confirmed_ao_channel(settings, event, channel, response)


def retire_preblast(
    client: WebClient,
    logger: Logger,
    event_id: int,
    channel: str,
    ts: str,
    team: str,
    new_channel: str,
    new_ts: str,
    *,
    known_channel: bool = True,
    configured_channel: bool = False,
    same_ao: bool = False,
) -> bool:
    """Event editors can change the stored destination. Verify it against Slack before clearing controls."""
    if not _valid_channel(channel) or not _valid_channel(new_channel):
        return False
    try:

        def lookup():
            return client.conversations_history(
                channel=channel, oldest=ts, latest=ts, inclusive=True, limit=1, include_all_metadata=True
            )

        joined = False
        try:
            history = lookup()
        except SlackApiError as error:
            if not (configured_channel or same_ao) or error.response.get("error") != "not_in_channel":
                raise
            info = client.conversations_info(channel=channel)["channel"]
            if (
                info.get("id") != channel
                or info.get("is_channel") is not True
                or info.get("is_archived") is not False
                or info.get("is_private") is not False
                or info.get("is_shared") is not False
                or info.get("is_ext_shared") is not False
                or info.get("is_pending_ext_shared")
            ):
                logger.warning("slack.preblast.join_refused event_instance_id=%s channel=%s", event_id, channel)
                return False
            if not configured_channel:
                # AO mappings can change while Slack posts the replacement.
                current = _build_event_instance_service().get_by_id(event_id)
                if not current or current.id != event_id or safe_get(current.org_meta, "slack_channel_id") != channel:
                    logger.warning("slack.preblast.join_refused event_instance_id=%s channel=%s", event_id, channel)
                    return False
            stored = get_stored_workspace_settings(team)
            if not stored or not (_configured_channel(stored, channel) if configured_channel else _ao_posting(stored)):
                logger.warning("slack.preblast.join_refused event_instance_id=%s channel=%s", event_id, channel)
                return False
            client.conversations_join(channel=channel)
            joined = True
            history = lookup()
        messages = history["messages"]
        if not messages:
            return known_channel and messages == []
        message = messages[0]
        if (
            message.get("ts") != ts
            or safe_get(message, "metadata", "event_type") != "preblast"
            or safe_get(message, "metadata", "event_payload", "event_instance_id") != event_id
        ):
            if joined:
                logger.warning(
                    "slack.preblast.retirement_unverified event_instance_id=%s channel=%s", event_id, channel
                )
            return False
        link = f"slack://channel?team={team}&id={new_channel}&ts={new_ts}"

        def replace_post():
            client.chat_update(
                channel=channel,
                ts=ts,
                blocks=[],
                text=f"This preblast was reposted. Existing HCs carry over. <{link}|View the repost>",
            )

        try:
            replace_post()
        except (SlackApiError, TimeoutError, ConnectionError) as error:
            if isinstance(error, SlackApiError) and error.response.get("error") not in (
                "internal_error",
                "service_unavailable",
                "request_timeout",
            ):
                raise
            replace_post()
        return True
    except Exception as error:
        log_error_event(logger, "slack.preblast.retirement_failed", error, event_instance_id=event_id)
        return False


def retire_previous_post(
    client, logger, settings, saved, fallback_channel, new_channel, new_ts, *, event, post_response
):
    if not saved.previous_preblast_ts:
        return True
    channel = saved.previous_preblast_channel or fallback_channel
    ts = f"{saved.previous_preblast_ts:.6f}"
    if (channel, ts) == (new_channel, new_ts):
        return True
    # An editable destination or a guessed previous channel alone cannot authorize membership.
    same_ao = (
        saved.previous_preblast_channel == new_channel
        and _confirmed_ao_channel(settings, event, new_channel, post_response) == new_channel
    )
    return retire_preblast(
        client,
        logger,
        saved.id,
        channel,
        ts,
        settings.team_id,
        new_channel,
        new_ts,
        known_channel=bool(saved.previous_preblast_channel),
        configured_channel=_configured_channel(settings, channel),
        same_ao=same_ao,
    )


def _editor_content(preblast_info: PreblastInfo, event_instance_id: int):
    q_list = [r for r in preblast_info.attendance_records if r.get("attendance_type") in LEADER_ATTENDANCE_TYPES]

    blocks = list(preblast_info.preblast_blocks)
    blocks.extend(
        b.as_form_field()
        for b in get_preblast_action_blocks(has_q=len(q_list) > 0, event_instance_id=event_instance_id)
    )

    _insert_preblast_image(blocks, preblast_info.event_record.meta)

    metadata_dict = {
        "event_instance_id": event_instance_id,
        "attendees": [r.get("user_id") for r in preblast_info.attendance_records],
        "qs": [r.get("user_id") for r in q_list],
    }

    return blocks, metadata_dict


def send_preblast(
    body: dict = None,
    client: WebClient = None,
    logger: Logger = None,
    context: dict = None,
    region_record: SlackSettings = None,
    event_instance_id: int = None,
    repost: bool = False,
    warning: str | None = None,
    post_client: WebClient | None = None,
    post_settings: SlackSettings | None = None,
    poster_label: str | None = None,
):
    """Post or update a preblast message in Slack.

    ``client`` and ``region_record`` are the submitter's workspace, where the result shows. The preblast posts in
    ``post_client`` and ``post_settings``'s workspace, which is also where the bot log goes, and which defaults to the
    submitter's. When the two differ, ``poster_label`` (mrkdwn, already escaped) names the submitter in that bot log,
    since their Slack ID doesn't resolve there, and the result leaves out the link to the post.

    Uses ``PreblastService.decide_post_mode()`` and ``persist_posted_preblast()``
    to handle all post-mode scenarios. A ``warning`` (a failed photo upload earlier in
    the submission) is appended to the submitter's result and the bot log, and shows the
    result at error level, titled "Photo not saved" when the post itself succeeded. A
    message Slack only accepted without its photo adds a note the same way, titled
    "Photo not shown" when there is no ``warning``.
    """
    logger = logger or logging.getLogger(__name__)
    outcome = "success"  # used for logging and user feedback
    photo_omitted = False  # Slack accepted the message only without its photo
    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")
    post_client = post_client or client
    post_settings = post_settings or region_record
    # By workspace, not object: a cache miss hands back a second copy of the same workspace's settings.
    same_workspace = post_settings.team_id == region_record.team_id
    # Attendance mentions resolve in the posting workspace; the submitter is looked up only in their own.
    preblast_info = build_preblast_info(
        body if same_workspace else None, post_client, logger, context, post_settings, event_instance_id
    )
    q_attendance = next(
        (r for r in preblast_info.attendance_records if r.get("attendance_type") == Attendance_Type.q),
        None,
    )
    q_slack_id = None
    if q_attendance and preblast_info.attendance_slack_dict:
        q_slack_id = preblast_info.attendance_slack_dict.get(q_attendance["user_id"])
    blocks, metadata_dict = _editor_content(preblast_info, event_instance_id)

    # Username / icon
    if body:
        if q_slack_id:
            slack_id, name_client, name_team_id = q_slack_id, post_client, post_settings.team_id
        else:
            slack_id, name_client, name_team_id = slack_user_id, client, region_record.team_id
        q_name, q_url = get_user_names([slack_id], logger, name_client, return_urls=True, team_id=name_team_id)
        q_name = (q_name or [""])[0]
        q_url = q_url[0] if q_url else None
        username = f"{q_name} (via F3 Nation)"
        icon_url = q_url
    else:
        username = None
        icon_url = None

    preblast_channel = get_preblast_channel(post_settings, preblast_info)

    # Use service to decide post mode
    svc = _build_preblast_service()
    event = preblast_info.event_record
    default_channel = preblast_channel or ""

    # Desired channel: prefer form override saved in meta, else default
    desired_channel = str((event.meta or {}).get("preblast_channel_id") or default_channel)

    if desired_channel:
        decision = svc.decide_post_mode(
            event,
            desired_channel,
            posted_channel_fallback_id=default_channel,
            force_repost=repost,
        )
        mode = decision.mode
    else:
        decision = None
        mode = None
        action_text = "saved (no channel)"

    retirement_failed = False
    if mode == PostMode.SAVE:
        action_text = "saved"
    if mode in (PostMode.POST_NEW, PostMode.POST_NEW_CHANNEL):
        action_text = "posted" if mode == PostMode.POST_NEW else "posted in new channel"
        res = None
        try:
            res, photo_omitted = _send_preblast_blocks(
                post_client.chat_postMessage,
                blocks,
                logger,
                channel=desired_channel,
                text="Event Preblast",
                metadata={"event_type": "preblast", "event_payload": metadata_dict},
                unfurl_links=False,
                username=username,
                icon_url=icon_url,
            )
        except Exception as error:
            log_error_event(logger, "slack.preblast.post_failed", error, event_instance_id=event_instance_id)
            action_text = "post failed on posting"
            outcome = "error"

        # Persist the posted preblast ts and channel id if the post was successful
        if res:
            try:
                ts = float(res["ts"])
                saved = svc.persist_posted_preblast(
                    instance_id=event_instance_id,
                    preblast_ts=ts,
                    channel_id=desired_channel,
                    existing_event=event,
                )
                event.preblast_ts = ts
            except Exception as error:
                log_error_event(logger, "slack.preblast.persistence_failed", error, event_instance_id=event_instance_id)
                action_text = "was posted but was not fully saved; its buttons cannot be used. Use the calendar."
                outcome = "error"
            else:
                retirement_failed = not retire_previous_post(
                    post_client,
                    logger,
                    post_settings,
                    saved,
                    decision.posted_channel_id or desired_channel,
                    desired_channel,
                    res["ts"],
                    event=event,
                    post_response=res,
                )
    elif mode == PostMode.UPDATE_EXISTING:
        posted_channel = decision.posted_channel_id or desired_channel
        try:
            posted_ts = f"{decision.existing_preblast_ts:.6f}"
            service = _build_event_instance_service()
            for attempt in range(2):
                response, photo_omitted = _send_preblast_blocks(
                    post_client.chat_update,
                    blocks,
                    logger,
                    channel=posted_channel,
                    ts=posted_ts,
                    text="Event Preblast",
                    metadata={"event_type": "preblast", "event_payload": metadata_dict},
                    username=username,
                    icon_url=icon_url,
                )
                latest = service.get_by_id(event_instance_id)
                if not latest or not latest.preblast_ts:
                    logger.warning("slack.preblast.destination_missing event_instance_id=%s", event_instance_id)
                    action_text = "could not be verified. Check the calendar."
                    outcome = "error"
                    break
                current_channel = (latest.meta or {}).get(PREBLAST_POST_CHANNEL_META_KEY) or posted_channel
                if (current_channel, f"{latest.preblast_ts:.6f}") == (posted_channel, posted_ts):
                    action_text = "updated"
                    event = latest
                    desired_channel = current_channel
                    break
                if not reconcile_post(
                    post_client,
                    logger,
                    post_settings,
                    event_instance_id,
                    posted_channel,
                    posted_ts,
                    latest,
                    confirmed_ao_channel=_confirmed_ao_edit(post_settings, event, posted_channel, posted_ts, response),
                ):
                    retirement_failed = True
                if attempt:
                    logger.warning("slack.preblast.retry_limit event_instance_id=%s", event_instance_id)
                    action_text = "moved again during the edit. Check the calendar."
                    outcome = "error"
                    break
                fresh = build_preblast_info(
                    body if same_workspace else None, post_client, logger, context, post_settings, event_instance_id
                )
                if not fresh.event_record.preblast_ts:
                    action_text = "could not be verified. Check the calendar."
                    outcome = "error"
                    break
                event = fresh.event_record
                posted_channel = (event.meta or {}).get(PREBLAST_POST_CHANNEL_META_KEY) or current_channel
                posted_ts = f"{event.preblast_ts:.6f}"
                blocks, metadata_dict = _editor_content(fresh, event_instance_id)
        except Exception as e:
            log_error_event(logger, "slack.preblast.update_failed", e, event_instance_id=event_instance_id)
            action_text = "update failed"
            outcome = "error"

    photo_not_shown = outcome == "success" and photo_omitted
    notes = [note for note in (warning, PREBLAST_IMAGE_NOT_SHOWN_TEXT if photo_not_shown else None) if note]

    if retirement_failed:
        notes.append("The previous preblast could not be updated. Use the new post.")

    poster = poster_label or f"<@{slack_user_id or 'app'}>"
    log_msg = (
        f":mega: Preblast {action_text} for *{escape_mrkdwn(event.name or '')}* on *{event.start_date}* by {poster}"
    )
    user_msg = f"Preblast {action_text}"
    posted = mode in (PostMode.POST_NEW, PostMode.POST_NEW_CHANNEL, PostMode.UPDATE_EXISTING)
    if not same_workspace and posted and outcome == "success":
        user_msg += " in that region's Slack"
    if outcome == "success" and not notes:
        user_msg += " successfully!"
    if _valid_channel(desired_channel) and event.preblast_ts and outcome == "success":
        link = f"slack://channel?team={post_settings.team_id}&id={desired_channel}&ts={event.preblast_ts:.6f}"
        log_msg += f" <{link}|Link>\n"
        # The submitter may not belong to the workspace the post is in.
        if same_workspace:
            user_msg += f" <{link}| Link>"
    for note in notes:
        log_msg = f"{log_msg.rstrip()}\n:warning: {note}"
        user_msg += f"\n{note}"
    post_bot_log(
        client=post_client,
        region_record=post_settings,
        text=log_msg,
        logger=logger,
    )

    if outcome != "success":
        title = "Error"
    elif retirement_failed:
        title = "Old post not updated"
    elif warning:
        title = "Photo not saved"
    elif photo_not_shown:
        title = "Photo not shown"
    else:
        title = "Complete!"
    submission_view_id = safe_get(body, "submission_view_id") or safe_get(body, "view", "id")
    if submission_view_id:
        update_submission_wait_view(
            client=client,
            title=title,
            text=user_msg,
            level=constants.AlertLevel.SUCCESS if title == "Complete!" else constants.AlertLevel.ERROR,
            logger=logger,
            view_id=submission_view_id,
        )


# ---------------------------------------------------------------------------
# build_preblast_info
# ---------------------------------------------------------------------------


def _attendance_list(mentions: list[str], limit: int) -> str:
    full = " ".join(mentions)
    if len(full) <= limit:
        return full

    shown = ""
    omitted = len(mentions)
    for mention in mentions:
        candidate = f"{shown} {mention}" if shown else mention
        if len(candidate) + len(f" and {omitted - 1} more") <= limit:
            shown = candidate
            omitted -= 1
    return f"{shown} and {omitted} more" if shown else f"{omitted} more"


def _preblast_details(event: EventInstanceData, channel_links: bool, limit: int | None = None) -> str:
    def field(value: str) -> str:
        if limit and len(value) > limit:
            value = value[: limit - 1] + "…"
        return escape_mrkdwn(value)

    org_meta = event.org_meta or (event.meta or {}).get("org_meta") or {}
    channel = org_meta.get("slack_channel_id")
    if _valid_channel(channel) and len(channel) <= 90:
        location_display = (
            f"<#{channel}>" if channel_links else field(event.org_name or "a channel in that region's Slack")
        )
    else:
        location_display = field(event.org_name or "Unknown AO")
    if event.location_name:
        loc_name = field(event.location_name)
        if event.location_latitude and event.location_longitude:
            location_display += (
                f" - <https://www.google.com/maps/search/?api=1&"
                f"query={event.location_latitude},{event.location_longitude}|{loc_name}>"
            )
        elif location_display:
            location_display += f" - {loc_name}"

    event_type_display = " / ".join(event.event_type_names) if event.event_type_names else "TBD"
    event_tag_display = ", ".join(event.event_tag_names) if event.event_tag_names else None

    return (
        f"*Preblast: {field(event.name or '')}*"
        f"\n*Date:* {event.start_date.strftime('%A, %B %d') if event.start_date else 'TBD'}"
        f"\n*Time:* {field(event.start_time or 'TBD')}"
        f"\n*Where:* {location_display}"
        f"\n*Event Type:* {field(event_type_display)}"
        + (f"\n*Event Tag:* {field(event_tag_display)}" if event_tag_display else "")
    )


def build_preblast_info(
    body: dict = None,
    client: WebClient = None,
    logger: Logger = None,
    context: dict = None,
    region_record: SlackSettings = None,
    event_instance_id: int = None,
    channel_links: bool = True,
) -> PreblastInfo:
    """Build preblast info using API services instead of DbManager."""
    logger = logger or logging.getLogger(__name__)
    event_svc = _build_event_instance_service()
    att_svc = _build_attendance_service()

    event = event_svc.get_by_id(event_instance_id)
    if event is None:
        raise ValueError(f"Event instance {event_instance_id} not found")

    attendance_data = att_svc.get_planned_for_event_instance(event_instance_id)

    # Resolve Slack IDs for attendance users (SlackUser DB compatibility exception)
    attendance_slack_dict: dict[int, str] = {}
    if region_record and attendance_data:
        try:
            from f3_data_models.models import SlackUser
            from f3_data_models.utils import DbManager

            user_ids = [att.user_id for att in attendance_data]
            slack_users = DbManager.find_records(
                SlackUser,
                [
                    SlackUser.user_id.in_(user_ids),
                    SlackUser.slack_team_id == region_record.team_id,
                ],
            )
            for su in slack_users:
                attendance_slack_dict[su.user_id] = su.slack_id
        except Exception as e:
            message = f"Failed to resolve Slack user IDs for attendance on event {event_instance_id}: {e}"
            if logger:
                logger.exception(message)
            raise RuntimeError(message) from e

    # Build action blocks as plain dicts
    action_blocks: list[dict[str, Any]] = []

    user_id = None
    user_is_q = False
    if body:
        user_obj = get_user(
            safe_get(body, "user", "id") or safe_get(body, "user_id"), region_record, client, logger, require_link=False
        )
        user_id = user_obj.user_id
        user_is_q = any(
            att.user_id == user_id for att in attendance_data if att.attendance_type in LEADER_ATTENDANCE_TYPES
        )

    # Build Q list with Slack mentions
    q_attendance = [att for att in attendance_data if att.attendance_type in LEADER_ATTENDANCE_TYPES]
    q_mentions = [_format_attendance_user(att, attendance_slack_dict) for att in q_attendance]
    if not q_attendance:
        action_blocks.append(
            {
                "type": "button",
                "text": {"type": "plain_text", "text": "Take Q"},
                "action_id": actions.EVENT_PREBLAST_TAKE_Q,
                "value": str(event.id),
            }
        )
    elif user_is_q:
        action_blocks.append(
            {
                "type": "button",
                "text": {"type": "plain_text", "text": "Take myself off Q"},
                "action_id": actions.EVENT_PREBLAST_REMOVE_Q,
                "value": str(event.id),
            }
        )

    user_hc = any(att.user_id == user_id for att in attendance_data) if user_id else False
    if user_hc:
        if not user_is_q:
            action_blocks.append(
                {
                    "type": "button",
                    "text": {"type": "plain_text", "text": "Un-HC"},
                    "action_id": actions.EVENT_PREBLAST_UN_HC,
                    "value": str(event.id),
                }
            )
    else:
        action_blocks.append(
            {
                "type": "button",
                "text": {"type": "plain_text", "text": "HC"},
                "action_id": actions.EVENT_PREBLAST_HC,
                "value": str(event.id),
            }
        )

    # Build HC list with Slack mentions
    hc_mentions = [_format_attendance_user(att, attendance_slack_dict) for att in attendance_data]
    hc_count = len({att.user_id for att in attendance_data})

    q_header = "\n*Q:* "
    hc_header = f"\n*HC Count:* {hc_count}\n*HCs:* "
    q_min = min(len(" ".join(q_mentions)), len(f"{len(q_mentions)} more")) if q_mentions else len("Open!")
    hc_min = min(len(" ".join(hc_mentions)), len(f"{len(hc_mentions)} more")) if hc_mentions else len("None")
    available = 3000 - len(q_header) - len(hc_header)
    details_limit = available - q_min - hc_min
    event_details = _preblast_details(event, channel_links)
    if len(event_details) > details_limit:
        event_details = _preblast_details(event, channel_links, limit=200)
        # An ampersand expands to five characters in mrkdwn.
        if len(event_details) > details_limit:
            event_details = _preblast_details(event, channel_links, limit=90)
    available -= len(event_details)
    q_list = _attendance_list(q_mentions, available - hc_min) if q_mentions else "Open!"
    hc_list = _attendance_list(hc_mentions, available - len(q_list)) if hc_mentions else "None"
    event_details += q_header + q_list + hc_header + hc_list

    # Fallback sequence for preblast: rich text, plaintext, region default, global default
    if event.preblast_rich and isinstance(event.preblast_rich, dict):
        preblast_rich = event.preblast_rich
    elif event.preblast and isinstance(event.preblast, str):
        preblast_rich = {
            "type": "rich_text",
            "elements": [{"type": "rich_text_section", "elements": [{"text": event.preblast, "type": "text"}]}],
        }
    elif region_record.preblast_moleskin_template:
        preblast_rich = region_record.preblast_moleskin_template
    else:
        preblast_rich = DEFAULT_PREBLAST

    preblast_blocks: list[dict[str, Any]] = [
        {
            "type": "section",
            "text": {"type": "mrkdwn", "text": event_details},
        },
        preblast_rich,
    ]

    return PreblastInfo(
        event_record=event,
        attendance_records=[att.model_dump() for att in attendance_data],
        preblast_blocks=preblast_blocks,
        action_blocks=action_blocks,
        user_is_q=user_is_q,
        attendance_slack_dict=attendance_slack_dict,
    )


# ---------------------------------------------------------------------------
# Overflow / action routing
# ---------------------------------------------------------------------------


def _current_preblast_message(
    body: dict, client: WebClient, logger: Logger, region_record: SlackSettings, event_instance_id: int
) -> bool:
    """Slack may deliver a button click even after the message has been replaced."""
    channel = (
        safe_get(body, "channel", "id")
        or safe_get(body, "container", "channel_id")
        or safe_get(body, "message", "channel")
    )
    message_ts = safe_get(body, "message", "ts") or safe_get(body, "container", "message_ts")
    notice = "Could not verify this preblast. Please try again from the calendar."
    try:
        event = _build_event_instance_service().get_by_id(event_instance_id)
        if event and event.preblast_ts:
            posted_channel = (event.meta or {}).get(PREBLAST_POST_CHANNEL_META_KEY)
            current_ts = f"{event.preblast_ts:.6f}"
            if current_ts == message_ts and (not posted_channel or posted_channel == channel):
                return True
            logger.warning("slack.preblast.superseded event_instance_id=%s", event_instance_id)
            notice = "This preblast is out of date. Open the current preblast from the calendar."
            if _valid_channel(posted_channel):
                link = f"slack://channel?team={region_record.team_id}&id={posted_channel}&ts={current_ts}"
                notice = f"This preblast is out of date. <{link}|View the current preblast>"
        else:
            logger.warning(
                "slack.preblast.unverified event_instance_id=%s reason=%s",
                event_instance_id,
                "unposted" if event else "missing",
            )
    except Exception as error:
        log_error_event(logger, "slack.preblast.lookup_failed", error, event_instance_id=event_instance_id)
    user = safe_get(body, "user", "id") or safe_get(body, "user_id")
    if body.get(actions.LOADING_ID):
        update_submission_wait_view(
            client, logger, "Preblast unavailable", constants.AlertLevel.ERROR, notice, view_id=body[actions.LOADING_ID]
        )
    else:
        post_hc_ephemeral(body, client, logger, {}, user, notice)
    return False


def route_preblast_overflow_action(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    action_value: str = body["actions"][0]["selected_option"]["value"]
    metadata = safe_get(body, "message", "metadata", "event_payload")

    if action_value.startswith((actions.EVENT_PREBLAST_EDIT, actions.PREBLAST_FILL_BACKBLAST_BUTTON)):
        body[actions.LOADING_ID] = add_loading_form(body, client)
        if not _current_preblast_message(body, client, logger, region_record, int(action_value.split("_")[-1])):
            return
    if action_value.startswith(actions.EVENT_PREBLAST_EDIT):
        user_id = get_user(
            safe_get(body, "user", "id") or safe_get(body, "user_id"), region_record, client, logger
        ).user_id
        if constants.ALL_USERS_ARE_ADMINS or (user_id in (safe_get(metadata, "qs") or [])):
            user_can_edit = True
        else:
            admin_users = get_admin_users(region_record.org_id, slack_team_id=region_record.team_id)
            aoq_users = get_aoq_users(region_record.org_id)
            user_can_edit = any(u[0].id == user_id for u in admin_users) or any(u.id == user_id for u in aoq_users)
            if not user_can_edit and safe_get(metadata, "live_qs") is True:
                user_can_edit = _user_is_q(int(action_value.split("_")[-1]), user_id)
        if user_can_edit:
            body["actions"][0]["action_id"] = "Edit Preblast"
            body["actions"][0]["value"] = "Edit Preblast"
            build_event_preblast_form(
                body,
                client,
                logger,
                context,
                region_record,
                event_instance_id=int(action_value.split("_")[-1]),
                update_view_id=body[actions.LOADING_ID],
            )
        else:
            update_submission_wait_view(
                client,
                logger,
                "Cannot edit preblast",
                constants.AlertLevel.ERROR,
                "You do not have permission to edit this preblast.",
                view_id=body[actions.LOADING_ID],
            )
    elif action_value.startswith(actions.PREBLAST_FILL_BACKBLAST_BUTTON):
        body["actions"][0]["action_id"] = action_value.split("_")[0]
        backblast.build_backblast_form(
            body, client, logger, context, region_record, event_instance_id=int(action_value.split("_")[-1])
        )
    elif action_value == actions.NEW_PREBLAST_BUTTON:
        body["actions"][0]["action_id"] = action_value
        preblast_middleware(body, client, logger, context, region_record)


# ---------------------------------------------------------------------------
# Action handler (HC / Un-HC / Take-Q / Remove-Q)
# ---------------------------------------------------------------------------


def _user_is_q(event_instance_id: int, user_id: int) -> bool:
    """Return True if the user is the Q or a Co-Q of the event.

    Reads live attendance rather than the message's ``qs`` metadata, which is
    only refreshed when the preblast message is rewritten.
    """
    attendance = _build_attendance_service().get_planned_for_event_instance(event_instance_id)
    return any(att.user_id == user_id and att.attendance_type in LEADER_ATTENDANCE_TYPES for att in attendance)


def _destination(event):
    return (
        (event.preblast_ts, (event.meta or {}).get(PREBLAST_POST_CHANNEL_META_KEY))
        if event and event.preblast_ts
        else None
    )


def reconcile_post(client, logger, settings, event_id, channel, ts, latest, *, confirmed_ao_channel=None):
    """Repair a delayed Slack write that restored a superseded message's controls."""
    recorded = (latest.meta or {}).get(PREBLAST_POST_CHANNEL_META_KEY)
    new_channel = recorded or channel
    if (new_channel, f"{latest.preblast_ts:.6f}") == (channel, ts):
        return True
    return retire_preblast(
        client,
        logger,
        event_id,
        channel,
        ts,
        settings.team_id,
        new_channel,
        f"{latest.preblast_ts:.6f}",
        configured_channel=_configured_channel(settings, channel),
        same_ao=(
            confirmed_ao_channel == channel == recorded and safe_get(latest.org_meta, "slack_channel_id") == channel
        ),
    )


def _refresh_posted_preblast(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    event_instance_id: int,
    slack_user_id: str,
    is_hc: bool | None,
) -> None:
    """Refresh the saved post, not the one that was current when the editor opened."""
    metadata_context = json.loads(safe_get(body, "view", "private_metadata") or "{}")
    action = "HC" if is_hc else "Un-HC" if is_hc is False else "leadership change"

    def warn(message):
        post_hc_ephemeral(body, client, logger, metadata_context, slack_user_id, message)

    try:
        service = _build_event_instance_service()
        if body.get("view") and metadata_context.get("preblast_ts") in (None, "None", ""):
            current = service.get_by_id(event_instance_id)
            if current and not current.preblast_ts:
                return
        names, urls = get_user_names([slack_user_id], logger, client, return_urls=True, team_id=region_record.team_id)
        q_name = (names or [""])[0]
        q_url = urls[0] if urls else None
        for _ in range(2):
            preblast_info = build_preblast_info(body, client, logger, context, region_record, event_instance_id)
            event = preblast_info.event_record
            latest = service.get_by_id(event_instance_id)
            if not latest or not latest.preblast_ts:
                logger.warning("slack.preblast.destination_missing event_instance_id=%s", event_instance_id)
                break
            if _destination(latest) != _destination(event):
                continue
            preblast_channel = (latest.meta or {}).get(PREBLAST_POST_CHANNEL_META_KEY) or get_preblast_channel(
                region_record, preblast_info
            )
            current_ts = f"{latest.preblast_ts:.6f}"
            q_id_list = [
                r.get("user_id")
                for r in preblast_info.attendance_records
                if r.get("attendance_type") in LEADER_ATTENDANCE_TYPES
            ]
            metadata = {
                "event_instance_id": event_instance_id,
                "attendees": [r.get("user_id") for r in preblast_info.attendance_records],
                "qs": q_id_list,
            }
            button_blocks = get_preblast_action_blocks(has_q=len(q_id_list) > 0, event_instance_id=event_instance_id)
            blocks = list(preblast_info.preblast_blocks) + [b.as_form_field() for b in button_blocks]
            _insert_preblast_image(blocks, preblast_info.event_record.meta)

            metadata["preblast_channel_id"] = preblast_channel

            response = None
            try:
                response, _ = _send_preblast_blocks(
                    client.chat_update,
                    blocks,
                    logger,
                    channel=preblast_channel,
                    ts=current_ts,
                    text="Preblast",
                    metadata={"event_type": "preblast", "event_payload": metadata},
                    username=f"{q_name} (via F3 Nation)",
                    icon_url=q_url,
                )
            except Exception as error:
                log_error_event(logger, "slack.preblast.refresh_failed", error, event_instance_id=event_instance_id)
                warn(f"Could not refresh the preblast. Your {action} was saved. Check the calendar.")
            after = service.get_by_id(event_instance_id)
            if not after or not after.preblast_ts:
                logger.warning("slack.preblast.destination_missing event_instance_id=%s", event_instance_id)
                break
            if _destination(after) != _destination(latest):
                if not reconcile_post(
                    client,
                    logger,
                    region_record,
                    event_instance_id,
                    preblast_channel,
                    current_ts,
                    after,
                    confirmed_ao_channel=_confirmed_ao_edit(
                        region_record, latest, preblast_channel, current_ts, response
                    ),
                ):
                    warn("The previous preblast could not be updated. Use the new post.")
                continue
            if is_hc is not None:
                post_hc_thread_reply(
                    client,
                    logger,
                    region_record,
                    preblast_channel,
                    current_ts,
                    slack_user_id,
                    is_hc=is_hc,
                    event_instance_id=event_instance_id,
                )
            return
        else:
            logger.warning("slack.preblast.retry_limit event_instance_id=%s", event_instance_id)
    except Exception as error:
        log_error_event(logger, "slack.preblast.destination_failed", error, event_instance_id=event_instance_id)
    warn(f"Your {action} was saved but not announced. Check the calendar.")


def handle_event_preblast_action(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    action_id = safe_get(body, "actions", 0, "action_id")
    metadata = json.loads(safe_get(body, "view", "private_metadata") or "{}") or safe_get(
        body, "message", "metadata", "event_payload"
    )
    event_instance_id = safe_get(metadata, "event_instance_id")
    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")
    view_id = safe_get(body, "view", "id")
    if not view_id and action_id in (
        actions.EVENT_PREBLAST_HC_UN_HC,
        actions.EVENT_PREBLAST_TAKE_Q,
        actions.EVENT_PREBLAST_EDIT,
    ):
        if action_id != actions.EVENT_PREBLAST_HC_UN_HC:
            body[actions.LOADING_ID] = add_loading_form(body, client)
        if action_id == actions.EVENT_PREBLAST_TAKE_Q:
            event_instance_id = int(body["actions"][0]["value"])
        if not _current_preblast_message(body, client, logger, region_record, event_instance_id):
            return
    # The F3 user linked to the Slack user Slack authenticated on this request,
    # so it may name them as the acting user when they HC themself.
    user_id = get_user(slack_user_id, region_record, client, logger).user_id

    svc = _build_preblast_service()

    if view_id:
        # In-modal actions
        is_hc = {actions.EVENT_PREBLAST_HC: True, actions.EVENT_PREBLAST_UN_HC: False}.get(action_id)
        if action_id == actions.EVENT_PREBLAST_HC:
            try:
                saved = svc.add_hc(event_instance_id, user_id, acting_user_id=user_id)
            except Exception as e:
                # The API's error body says why, e.g. ACTING_USER_NOT_ALLOWED.
                logger.warning(f"Error HC for event {event_instance_id}: {e} {getattr(e, 'detail', '')}")
                post_hc_ephemeral(
                    body,
                    client,
                    logger,
                    metadata,
                    slack_user_id,
                    "Sorry, we couldn't record your HC — please try again.",
                )
                return
            if saved.attendance_type in LEADER_ATTENDANCE_TYPES:
                is_hc = None  # They were made a leader meanwhile and keep that role, so there is no HC to announce.
        elif action_id == actions.EVENT_PREBLAST_UN_HC:
            try:
                kept = svc.remove_hc(event_instance_id, user_id)
            except Exception as e:
                logger.warning(f"Error Un-HC for event {event_instance_id}: {e}")
                post_hc_ephemeral(
                    body,
                    client,
                    logger,
                    metadata,
                    slack_user_id,
                    "Sorry, we couldn't update your HC — please try again.",
                )
                return
            if kept is not None:
                # A Q or Co-Q keeps their record, so there is no Un-HC to post or announce.
                build_event_preblast_form(
                    body,
                    client,
                    logger,
                    context,
                    region_record,
                    event_instance_id=event_instance_id,
                    update_view_id=view_id,
                    refresh_in_place=True,
                )
                return
        elif action_id == actions.EVENT_PREBLAST_TAKE_Q:
            try:
                svc.take_q(event_instance_id, user_id)
            except Exception as e:
                logger.error(f"Error taking Q for event {event_instance_id}: {e}")
        elif action_id == actions.EVENT_PREBLAST_REMOVE_Q:
            try:
                svc.remove_q(event_instance_id, user_id)
            except Exception as e:
                logger.error(f"Error removing Q for event {event_instance_id}: {e}")

        _refresh_posted_preblast(
            body,
            client,
            logger,
            context,
            region_record,
            event_instance_id,
            slack_user_id,
            is_hc,
        )
        build_event_preblast_form(
            body,
            client,
            logger,
            context,
            region_record,
            event_instance_id=event_instance_id,
            update_view_id=view_id,
            refresh_in_place=True,
        )

    else:
        # Message-embedded actions (outside modal)
        if action_id == actions.EVENT_PREBLAST_HC_UN_HC:
            # A Q or Co-Q can't Un-HC their own event, so a click from one changes
            # nothing and tells them how to step down instead.
            try:
                attendance = _build_attendance_service().get_planned_for_event_instance(event_instance_id)
                roles = {att.attendance_type for att in attendance if att.user_id == user_id}
                if roles.intersection(LEADER_ATTENDANCE_TYPES):
                    post_hc_ephemeral(body, client, logger, metadata, slack_user_id, Q_UN_HC_TEXT)
                    return
            except Exception as error:
                log_error_event(
                    logger, "slack.preblast.attendance_lookup_failed", error, event_instance_id=event_instance_id
                )
                post_hc_ephemeral(
                    body,
                    client,
                    logger,
                    metadata,
                    slack_user_id,
                    "Sorry, we couldn't update your HC — please try again.",
                )
                return
            already_hcd = bool(roles)
            is_hc: bool | None = not already_hcd
            if already_hcd:
                try:
                    kept = svc.remove_hc(event_instance_id, user_id)
                except Exception as e:
                    logger.warning(f"Error Un-HC for event {event_instance_id}: {e}")
                    post_hc_ephemeral(
                        body,
                        client,
                        logger,
                        metadata,
                        slack_user_id,
                        "Sorry, we couldn't update your HC — please try again.",
                    )
                    return
                if kept is not None:
                    text = (
                        Q_UN_HC_TEXT
                        if kept.attendance_type in LEADER_ATTENDANCE_TYPES
                        else "Your HC changed. Please try again."
                    )
                    post_hc_ephemeral(body, client, logger, metadata, slack_user_id, text)
                    return
            else:
                try:
                    saved = svc.add_hc(event_instance_id, user_id, acting_user_id=user_id)
                except Exception as e:
                    logger.warning(f"Error HC for event {event_instance_id}: {e} {getattr(e, 'detail', '')}")
                    post_hc_ephemeral(
                        body,
                        client,
                        logger,
                        metadata,
                        slack_user_id,
                        "Sorry, we couldn't record your HC — please try again.",
                    )
                    return
                if saved.attendance_type in LEADER_ATTENDANCE_TYPES:
                    is_hc = None  # They were made a leader meanwhile and keep that role; there is no HC to announce.

            _refresh_posted_preblast(
                body, client, logger, context, region_record, event_instance_id, slack_user_id, is_hc
            )

        elif action_id == actions.EVENT_PREBLAST_EDIT:
            if constants.ALL_USERS_ARE_ADMINS:
                user_is_admin = True
            else:
                admin_users = get_admin_users(region_record.org_id, slack_team_id=region_record.team_id)
                user_is_admin = any(u[0].id == user_id for u in admin_users)
            if (
                user_is_admin
                or user_id in (safe_get(metadata, "qs") or [])
                or (safe_get(metadata, "live_qs") is True and _user_is_q(event_instance_id, user_id))
            ):
                build_event_preblast_form(
                    body,
                    client,
                    logger,
                    context,
                    region_record,
                    event_instance_id=event_instance_id,
                    update_view_id=body[actions.LOADING_ID],
                )
            else:
                update_submission_wait_view(
                    client,
                    logger,
                    "Cannot edit preblast",
                    constants.AlertLevel.ERROR,
                    "Only Qs can edit the preblast!",
                    view_id=body[actions.LOADING_ID],
                )

        elif action_id == actions.MSG_EVENT_PREBLAST_BUTTON:
            event_instance_id = safe_convert(body["actions"][0]["value"], int)
            build_event_preblast_form(body, client, logger, context, region_record, event_instance_id=event_instance_id)

        elif action_id == actions.EVENT_PREBLAST_TAKE_Q:
            try:
                svc.take_q(event_instance_id, user_id)
            except Exception as e:
                logger.error(f"Error taking Q for event {event_instance_id}: {e}")
            build_event_preblast_form(
                body,
                client,
                logger,
                context,
                region_record,
                event_instance_id=event_instance_id,
                update_view_id=body[actions.LOADING_ID],
            )
