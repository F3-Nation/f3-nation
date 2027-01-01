"""The backblast of another region's event, written by its Q from their own workspace.

The form, its result and the Q's identity belong to the Q's workspace; the post, its channel and the bot log belong to
the event region's workspace, reached through that workspace's bot. PAX are picked by F3 name, since the Q's workspace
can't list the event region's members.
"""

from __future__ import annotations

import copy
import json
import re
from logging import Logger
from typing import Any, List

from f3_data_models.models import Attendance, Attendance_Type, EventInstance, Org, SlackUser, User, User_Status
from f3_data_models.utils import DbManager
from slack_sdk.errors import SlackApiError, SlackObjectFormationError
from slack_sdk.models.blocks import ActionsBlock, ButtonElement, ContextBlock, ImageBlock, SectionBlock
from slack_sdk.models.blocks.basic_components import MarkdownTextObject
from slack_sdk.web import WebClient

from features.backblast import (
    META_EXCLUDE_FROM_PAX_VAULT,
    META_FNGS,
    META_UNTAGGABLE_PAX,
    RESERVED_META_KEYS,
    SLACK_SECTION_TEXT_LIMIT,
    _is_refusal,
    _refusal_reason,
    _save_failed_message,
    _shortened,
    capture_backblast_weather,
    cross_post_downrange,
    save_backblast,
)
from features.calendar.event_preblast import (
    SLACK_BLOCK_REJECTION_ERRORS,
    SLACK_TEXT_FALLBACK_MAX_CHARS,
    _user_is_q,
)
from features.calendar.nearby_events import get_target_settings
from features.calendar.other_region_preblast import foreign_references_as_text, user_label_in_workspace
from infrastructure.api_client.exceptions import F3ApiError
from utilities import constants, storage
from utilities.bot_logger import post_bot_log
from utilities.builders import update_submission_wait_view
from utilities.constants import LEADER_ATTENDANCE_TYPES
from utilities.database.orm import SlackSettings
from utilities.database.special_queries import get_event_region_id, is_event_open_to_other_regions
from utilities.helper_functions import (
    current_date_cst,
    defuse_mentions,
    defuse_typed_text,
    escape_mrkdwn,
    fix_from_llm_tags,
    get_user,
    parse_rich_block,
    safe_convert,
    safe_get,
    upload_files_to_storage,
)
from utilities.slack import actions, forms
from utilities.slack import orm as slack_orm
from utilities.slack_tokens.client import slack_client_for_team
from utilities.slack_tokens.refresh import BotLookupError, installed_bot_ids
from utilities.weather import weather_lines

NOT_FOUND_TEXT = "This event no longer exists."
NOT_OTHER_REGION_TEXT = "This event isn't in another region, so write its backblast with /backblast."
NOT_OPEN_TEXT = "This event is no longer open to other regions, so its backblast can't be written here."
NOT_Q_TEXT = "Only the event's Q or a Co-Q can write its backblast from another region."
NOT_YET_TEXT = "This event hasn't happened yet, so it has no backblast to write."
ALREADY_POSTED_TEXT = (
    "This backblast is already posted. To change it, use the Edit button on the post in that region's Slack, or ask "
    "one of its admins."
)
NOT_POSTED_TEXT = "Backblast saved, but it couldn't be posted in that region's Slack. Post it later from /backblast."

# The inputs the other region's backblast form leaves out: Slack user pickers list only the member's workspace, and
# the email choice is the event region's.
_LEFT_OUT = (actions.BACKBLAST_Q, actions.BACKBLAST_COQ, actions.BACKBLAST_PAX, actions.BACKBLAST_EMAIL_SEND)
_PLACE = "the event region's Slack"
SLACK_OPTION_LABEL_MAX_CHARS = 75
SLACK_IMAGE_ALT_TEXT_MAX_CHARS = 2000
# The largest count the save API takes (a Postgres integer).
MAX_PAX_COUNT = 2_147_483_647
_NAMES_KEPT_IN_META = {META_FNGS: actions.BACKBLAST_FNGS, META_UNTAGGABLE_PAX: actions.BACKBLAST_NONSLACK_PAX}


def _section(text: str) -> dict:
    return {"type": "section", "text": {"type": "mrkdwn", "text": text}}


def _notice_view(title: str, blocks: list[dict]) -> dict:
    return {
        "type": "modal",
        "title": {"type": "plain_text", "text": title},
        "close": {"type": "plain_text", "text": "Close"},
        "blocks": blocks,
    }


def _load_event(event_instance_id: int) -> EventInstance | None:
    return DbManager.get(EventInstance, event_instance_id, joinedloads=[EventInstance.org, EventInstance.event_types])


def _refusal(
    event_instance_id: int, user_id: int, viewer_region_id: int | None, logger: Logger
) -> tuple[str | None, EventInstance | None]:
    """Why the member may not write this backblast from their workspace, or None with the event if they may.

    Read from the database each time: the event's region, visibility, Qs and backblast may have changed since the
    member's calendar or form was drawn.
    """
    event = None
    event_region_id = get_event_region_id(event_instance_id)
    if event_region_id is None:
        reason = NOT_FOUND_TEXT
    elif event_region_id == viewer_region_id:
        reason = NOT_OTHER_REGION_TEXT
    elif not is_event_open_to_other_regions(event_instance_id):
        reason = NOT_OPEN_TEXT
    elif not _user_is_q(event_instance_id, user_id):
        reason = NOT_Q_TEXT
    else:
        event = _load_event(event_instance_id)
        if event is None:
            reason = NOT_FOUND_TEXT
        elif event.start_date > current_date_cst():
            reason = NOT_YET_TEXT
        elif event.backblast_ts is not None:
            reason = ALREADY_POSTED_TEXT
        else:
            return None, event
    logger.warning(f"Refused another region's backblast on event instance {event_instance_id}")
    return reason, None


def _attendance(event_instance_id: int, is_planned: bool) -> List[Attendance]:
    return DbManager.find_records(
        Attendance,
        [Attendance.event_instance_id == event_instance_id, Attendance.is_planned.is_(is_planned)],
        joinedloads=[Attendance.user],
    )


def _leaders(event_instance_id: int, submitter_id: int) -> tuple[int, list[int]]:
    """The event's planned Q and Co-Qs, the Q first. Without a planned Q, the submitter (a Co-Q) leads."""
    planned = [a for a in _attendance(event_instance_id, True) if a.attendance_type in LEADER_ATTENDANCE_TYPES]
    qs = [a.user_id for a in planned if a.attendance_type == Attendance_Type.q]
    q_id = qs[0] if qs else submitter_id
    co_qs = [a.user_id for a in planned if a.user_id != q_id]
    return q_id, list(dict.fromkeys(co_qs))


def _can_post(target_settings: SlackSettings | None, event: EventInstance) -> bool:
    return target_settings is not None and _destination_channel(target_settings, event) is not None


def _destination_channel(target_settings: SlackSettings, event: EventInstance) -> str | None:
    """The channel that region saved for backblasts, or else the event's AO channel."""
    if getattr(target_settings, "default_backblast_destination", None) == constants.CONFIG_DESTINATION_SPECIFIED[
        "value"
    ] and getattr(target_settings, "backblast_destination_channel", None):
        return target_settings.backblast_destination_channel
    return safe_get(event.org.meta or {}, "slack_channel_id")


def _form() -> slack_orm.BlockView:
    form = copy.deepcopy(forms.BACKBLAST_FORM)
    for action in _LEFT_OUT:
        form.delete_block(action)
    for block in form.blocks:
        if getattr(block, "action", None) == actions.USER_OPTION_LOAD:
            block.label = "The PAX"
            block.optional = True
            block.hint = "Type an F3 name to search. Your Q and Co-Qs are included already."
    return form


def _names(user_ids: list[int]) -> dict[int, str]:
    if not user_ids:
        return {}
    return {u.id: u.f3_name or "a PAX" for u in DbManager.find_records(User, [User.id.in_(user_ids)])}


def open_other_region_backblast_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    region_record: SlackSettings,
    event_instance_id: int,
    update_view_id: str | None = None,
) -> None:
    """Show the Q of another region's past event a backblast form they can submit from their own workspace.

    The form replaces ``update_view_id`` when given; otherwise it is pushed onto the open modal, on a loading view
    first, since Slack's trigger expires before the event can be fetched.
    """
    view_id = update_view_id
    if view_id is None:
        loading = client.views_push(
            trigger_id=safe_get(body, "trigger_id"), view=_notice_view("Backblast", [_section("Loading...")])
        )
        view_id = safe_get(loading, "view", "id")
    try:
        slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")
        user_id = get_user(slack_user_id, region_record, client, logger).user_id
        refusal, event = _refusal(event_instance_id, user_id, region_record.org_id, logger)
        if refusal:
            client.views_update(view_id=view_id, view=_notice_view("Backblast", [_section(refusal)]))
            return
        event_region_id = get_event_region_id(event_instance_id)
        target_settings = get_target_settings(event_region_id)
        team_id = getattr(target_settings, "team_id", None)
        already_saved = event.pax_count is not None
        q_id, co_q_ids = _leaders(event_instance_id, user_id)
        leader_ids = {q_id, *co_q_ids}
        _, bot_id = installed_bot_ids(team_id)
        # A saved backblast starts from its saved attendees; otherwise from the planned HCs.
        pax = [
            a.user
            for a in _attendance(event_instance_id, not already_saved)
            if a.user_id not in leader_ids and a.user_id != bot_id and a.user is not None
        ]
        names = _names([q_id, *co_q_ids])

        # The saved backblast and the template were written in the event region's workspace, whose IDs don't resolve
        # in the member's: shown as text, they read as that region wrote them and survive a save from here.
        saved_moleskin = next(
            (b for b in (event.backblast_rich or []) if safe_get(b, "type") == "rich_text"),
            None,
        )
        moleskin = saved_moleskin or getattr(target_settings, "backblast_moleskin_template", None)
        if moleskin:
            moleskin = foreign_references_as_text([moleskin], team_id, event.org.name, _PLACE)[0]

        region = DbManager.get(Org, event_region_id)
        form = _form()
        info = (
            f"*REGION:* {escape_mrkdwn(getattr(region, 'name', None) or 'Another region')}; "
            "this backblast posts in its Slack.\n"
            f"*AO:* {escape_mrkdwn(event.org.name)}\n"
            f"*DATE:* {event.start_date.strftime('%Y-%m-%d')}\n"
            f"*EVENT TYPE:* {' / '.join(escape_mrkdwn(t.name) for t in event.event_types)}\n"
            f"*Q:* {', '.join(escape_mrkdwn(names.get(i, 'a PAX')) for i in [q_id, *co_q_ids])}"
        )
        for block in form.blocks:
            if getattr(block, "action", None) == actions.BACKBLAST_INFO:
                block.label = info
        if not _can_post(target_settings, event):
            form.delete_block(actions.BACKBLAST_SEND_OPTIONS)
            form.add_block(
                slack_orm.ContextBlock(
                    element=slack_orm.ContextElement(
                        initial_value="That region has no Slack channel for this backblast, so it will be saved "
                        "but not posted."
                    )
                )
            )
        initial: dict[str, Any] = {actions.BACKBLAST_TITLE: event.name}
        if moleskin:
            initial[actions.BACKBLAST_MOLESKIN] = moleskin
        if already_saved:
            initial[actions.BACKBLAST_COUNT] = event.pax_count
            for key, action in _NAMES_KEPT_IN_META.items():
                if (event.meta or {}).get(key):
                    initial[action] = event.meta[key]
            if META_FNGS not in (event.meta or {}):
                # Saved before its names were kept in meta: its FNGs are read back from its text. Untaggable PAX
                # share the PAX line there with everyone else, so they can't be.
                saved_fngs = _fngs_from_text(event.backblast)
                if saved_fngs:
                    initial[actions.BACKBLAST_FNGS] = saved_fngs
        if safe_get(event.meta or {}, META_EXCLUDE_FROM_PAX_VAULT):
            initial[actions.BACKBLAST_OPTIONS] = [META_EXCLUDE_FROM_PAX_VAULT]
        form.set_initial_values(initial)
        if pax:
            form.set_initial_values(
                {
                    actions.USER_OPTION_LOAD: [
                        {"text": (u.f3_name or "a PAX")[:SLACK_OPTION_LABEL_MAX_CHARS], "value": str(u.id)} for u in pax
                    ]
                }
            )
        # update_modal logs and swallows Slack's errors, returning None, so a rejected form is caught here.
        if (
            form.update_modal(
                client=client,
                view_id=view_id,
                title_text="Backblast",
                callback_id=actions.OTHER_REGION_BACKBLAST_CALLBACK_ID,
                parent_metadata={"event_instance_id": event_instance_id},
            )
            is None
        ):
            raise RuntimeError("Slack rejected the form")
    except Exception:
        logger.exception(f"Error loading the backblast form of event instance {event_instance_id} of another region")
        client.views_update(
            view_id=view_id, view=_notice_view("Backblast", [_section(":warning: This backblast couldn't load.")])
        )


def _slack_ids_in_workspace(user_ids: list[int], team_id: str | None) -> dict[int, str]:
    """Each user's Slack ID in ``team_id``'s workspace, for those who have an account there."""
    if not team_id:
        return {}
    records = DbManager.find_records(SlackUser, [SlackUser.user_id.in_(user_ids), SlackUser.slack_team_id == team_id])
    return {r.user_id: r.slack_id for r in records}


def _inactive_names(user_ids: list[int]) -> list[str]:
    inactive = DbManager.find_records(User, [User.id.in_(user_ids), User.status != User_Status.active])
    return sorted(u.f3_name or "a PAX" for u in inactive)


def handle_other_region_backblast_post(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
) -> None:
    """Save the backblast a Q wrote from their own workspace, and post it in the event region's Slack.

    The event's AO, location and event type stay as its region set them, and so do the region's own `meta` keys.
    """
    view_id = safe_get(body, "submission_view_id") or safe_get(body, "view", "id")
    metadata = json.loads(safe_get(body, "view", "private_metadata") or "{}")
    event_instance_id = safe_convert(safe_get(metadata, "event_instance_id"), int)
    slack_user_id = safe_get(body, "user", "id")
    user_id = get_user(slack_user_id, region_record, client, logger).user_id

    def result(title: str, text: str, level: constants.AlertLevel) -> None:
        update_submission_wait_view(client=client, title=title, text=text, level=level, logger=logger, view_id=view_id)

    try:
        refusal, event = _refusal(event_instance_id, user_id, region_record.org_id, logger)
        event_region_id = None if refusal else get_event_region_id(event_instance_id)
        q_id, co_q_ids = (None, []) if refusal else _leaders(event_instance_id, user_id)
    except Exception:
        logger.exception(f"Error checking the backblast of event instance {event_instance_id} of another region")
        result("Backblast not saved", "We couldn't check this event. Please try again.", constants.AlertLevel.ERROR)
        return
    if refusal:
        result("Backblast not saved", refusal, constants.AlertLevel.ERROR)
        return

    form_data: dict[str, Any] = _form().get_selected_values(body)
    # Defused as saved, not only as posted, since that region's Edit button posts these again from its own form.
    title = defuse_typed_text(form_data.get(actions.BACKBLAST_TITLE) or "")
    target_settings = get_target_settings(event_region_id, stored=True)
    team_id = getattr(target_settings, "team_id", None)
    try:
        _, bot_id = installed_bot_ids(team_id)
    except BotLookupError as error:
        result("Backblast not saved", str(error), constants.AlertLevel.ERROR)
        return
    leader_ids = [q_id, *co_q_ids]
    picked = [i for i in (safe_convert(v, int) for v in form_data.get(actions.USER_OPTION_LOAD) or []) if i]
    pax_ids = [i for i in dict.fromkeys(picked) if i not in leader_ids and i != bot_id]
    attendee_ids = [i for i in leader_ids if i != bot_id] + pax_ids
    untaggable = defuse_typed_text(form_data.get(actions.BACKBLAST_NONSLACK_PAX) or "")
    fngs = defuse_typed_text(form_data.get(actions.BACKBLAST_FNGS) or "")
    fng_count = fngs.count(",") + 1 if fngs else 0
    auto_count = len(attendee_ids) + (untaggable.count(",") + 1 if untaggable else 0) + fng_count
    typed_count = safe_convert(form_data.get(actions.BACKBLAST_COUNT), int)
    # A typed 0 counts; only a blank count is worked out.
    count = typed_count if typed_count is not None else auto_count
    if not 0 <= count <= MAX_PAX_COUNT:
        result(
            "Backblast not saved",
            f"The PAX count must be between 0 and {MAX_PAX_COUNT:,}.",
            constants.AlertLevel.ERROR,
        )
        return
    selected_options = form_data.get(actions.BACKBLAST_OPTIONS) or []

    inactive_leaders = _inactive_names(leader_ids)
    if inactive_leaders:
        # The form can't change the event's Q or Co-Qs, so only their region can fix this.
        result(
            "Backblast not saved",
            f"The F3 account of this event's Q or a Co-Q is inactive: {', '.join(inactive_leaders)}. "
            "Ask that region to change its Q, then try again.",
            constants.AlertLevel.ERROR,
        )
        return
    inactive = _inactive_names(pax_ids)
    if inactive:
        result(
            "Backblast not saved",
            f"These attendees' F3 accounts are inactive: {', '.join(inactive)}. Remove them and try again.",
            constants.AlertLevel.ERROR,
        )
        return

    # Written in the submitter's workspace, so its mentions are of that workspace's members and channels.
    moleskin = foreign_references_as_text(
        [fix_from_llm_tags(form_data.get(actions.BACKBLAST_MOLESKIN))],
        region_record.team_id,
        None,
        "another region's Slack",
    )[0]

    # Start from the stored meta: the save replaces it, and the region's custom fields and other keys must survive.
    meta = {k: v for k, v in (event.meta or {}).items() if k not in RESERVED_META_KEYS}
    meta.pop(META_EXCLUDE_FROM_PAX_VAULT, None)
    for option in selected_options:
        meta[option] = True
    # The form's free-text names are kept so a saved draft reopens with them.
    for key, value in ((META_FNGS, fngs), (META_UNTAGGABLE_PAX, untaggable)):
        if value:
            meta[key] = value
        else:
            meta.pop(key, None)
    images = list(meta.get("files") or [])
    photo_failed = False
    files = form_data.get(actions.BACKBLAST_FILE) or []
    if files:
        # The file is in the submitter's workspace, so their bot copies it; storage serves it to the other workspace.
        file_list, _, file_ids, low_rez = upload_files_to_storage(
            files=files,
            logger=logger,
            client=client,
            bucket_name="event_instance_images",
            # Each copy gets its own name (the Slack file's ID), so a saved photo is never overwritten by one whose
            # copy or save then fails.
        )
        if file_list:
            meta["files"], meta["file_ids"] = file_list, file_ids
            images = low_rez or file_list
        else:
            # The saved photo, if any, stays: a failed copy must not wipe it.
            photo_failed = True

    names = _names([*leader_ids, *pax_ids])

    def label(i: int) -> str:
        return user_label_in_workspace(i, team_id) if team_id else escape_mrkdwn(names.get(i, "a PAX"))

    q_name = names.get(q_id, "a PAX")
    co_qs_names = "".join(f", {names.get(i, 'a PAX')}" for i in co_q_ids)
    pax_names = ", ".join([*(names.get(i, "a PAX") for i in pax_ids), *([untaggable] if untaggable else [])])
    fngs_formatted = f"{fng_count} {fngs}" if fngs else ""
    if fngs:
        pax_names = ", ".join(p for p in (pax_names, fngs) if p)

    weather = capture_backblast_weather(event_instance_id, event.location_id, logger)
    show_weather = getattr(target_settings, "backblast_weather_enabled", None) is not False
    # The event region's settings decide what its posts show, as they do for its own backblasts.
    show_gloom_index = getattr(target_settings, "backblast_gloom_index_enabled", None) is True
    lines = weather_lines(weather, count, show_gloom_index=show_gloom_index) if show_weather else []
    weather_text = "".join(f"\n{line}" for line in lines)
    plain_lines = weather_lines(weather, count, show_gloom_index=show_gloom_index, bold=False) if show_weather else []
    weather_plain = "".join(f"{line}\n" for line in plain_lines)
    # Values the event's region saved in its own custom fields, which this form doesn't offer, still show.
    field_names = {f.get("name") for f in (getattr(target_settings, "custom_fields", None) or {}).values()}
    custom_fields = {k: v for k, v in meta.items() if k in field_names and v}
    custom_text = "".join(f"\n*{escape_mrkdwn(k)}*: {escape_mrkdwn(str(v))}" for k, v in custom_fields.items())
    pax_labels = ", ".join([*(label(i) for i in pax_ids), *(escape_mrkdwn(p) for p in (untaggable, fngs) if p)])
    post_header = (
        f"*Backblast! {escape_mrkdwn(title)}*\n"
        f"*DATE*: {event.start_date}\n"
        f"*AO*: {escape_mrkdwn(event.org.name)}\n"
        f"*Q*: {label(q_id)}{''.join(f', {label(i)}' for i in co_q_ids)}\n"
        f"*PAX*: {pax_labels}\n"
        f"*FNGs*: {escape_mrkdwn(fngs_formatted)}\n"
        f"*COUNT*: {count}"
    )
    if len(post_header + weather_text + custom_text) > SLACK_SECTION_TEXT_LIMIT:
        weather_text = ""
    header_text = post_header + weather_text + custom_text
    if len(header_text) > SLACK_SECTION_TEXT_LIMIT:
        # A title or names long enough to pass Slack's section limit on their own are cut; the saved text keeps them.
        header_text = _shortened(header_text, SLACK_SECTION_TEXT_LIMIT - 1) + "…"
    msg_block = SectionBlock(text=MarkdownTextObject(text=header_text)).to_dict()
    moleskin_text = parse_rich_block(moleskin)
    # The message's own text is mrkdwn too, so what the Q typed is escaped there as well.
    post_text = parse_rich_block(moleskin, escape_text=True)
    backblast_plain = (
        f"Backblast! {title}\nDate: {event.start_date}\nAO: {event.org.name}\nQ: {q_name}{co_qs_names}\n"
        f"PAX: {pax_names}\nFNGs: {fngs_formatted}\nCOUNT: {count}\n{weather_plain}{moleskin_text}\n"
    )
    save_fields = {
        "eventInstanceId": event_instance_id,
        "orgId": event.org_id,
        "startDate": event.start_date.isoformat(),
        "name": title,
        "paxCount": count,
        "fngCount": fng_count,
        "meta": meta,
        "qUserId": q_id,
        "coQUserIds": co_q_ids,
        "paxUserIds": pax_ids,
        "backblast": backblast_plain,
        "backblastRich": [msg_block, moleskin],
        "backblastTs": None,
        "locationId": event.location_id,
    }

    def with_photo_note(text: str) -> str:
        return text + (" Its photo couldn't be saved either." if photo_failed else "")

    # Only an explicit choice posts: a form that said it would only save has no send choice, and must not post if
    # the region added a channel while it was open.
    send_now = form_data.get(actions.BACKBLAST_SEND_OPTIONS) == "Send now"
    if not send_now or not _can_post(target_settings, event):
        if _save(save_fields, logger, result, None, None):
            if send_now:
                result(
                    "Not posted",
                    with_photo_note("Backblast saved, but that region has no Slack channel for it."),
                    constants.AlertLevel.ERROR,
                )
            elif photo_failed:
                result(
                    "Photo not saved", "Backblast saved, but its photo couldn't be saved.", constants.AlertLevel.ERROR
                )
            else:
                result("Complete!", "Backblast saved. Use /backblast to post it later.", constants.AlertLevel.SUCCESS)
        return

    try:
        target_client = slack_client_for_team(team_id)
    except Exception:
        logger.exception(f"Could not load the Slack client for the workspace of region {event_region_id}")
        target_client = None
    if target_client is None:
        logger.error(f"No Slack client for the workspace of region {event_region_id}; its backblast was not posted")
        if _save(save_fields, logger, result, None, None):
            result("Not posted", with_photo_note(NOT_POSTED_TEXT), constants.AlertLevel.ERROR)
        return

    submitter = DbManager.get(User, user_id)
    poster = (submitter.f3_name if submitter and submitter.f3_name else "A PAX") + " (via F3 Nation)"
    poster_icon = getattr(submitter, "avatar_url", None)
    # The post's Edit button checks these Slack IDs when that region locks editing, so the Q, Co-Qs and poster who
    # have an account there can still edit it.
    slack_ids = _slack_ids_in_workspace([q_id, *co_q_ids, user_id], team_id)
    edit_payload = {
        actions.BACKBLAST_TITLE: title,
        actions.BACKBLAST_Q: slack_ids.get(q_id, ""),
        actions.BACKBLAST_COQ: [slack_ids[i] for i in co_q_ids if i in slack_ids],
        actions.BACKBLAST_OP: slack_ids.get(user_id, ""),
        actions.BACKBLAST_FNGS: fngs,
        actions.BACKBLAST_NONSLACK_PAX: untaggable,
        actions.BACKBLAST_COUNT: count,
        actions.BACKBLAST_FILE: meta.get("files") or [],
        # The edit form reposts these when no new photo is chosen; without them the photo drops from the post.
        actions.BACKBLAST_FILE + "_low_rez": images,
        "file_ids": meta.get("file_ids") or [],
        "event_instance_id": event_instance_id,
    }
    post = {
        "channel": _destination_channel(target_settings, event),
        "username": poster,
        "icon_url": poster_icon,
        "metadata": {"event_type": "backblast", "event_payload": edit_payload},
    }
    try:
        try:
            # slack_sdk checks Slack's size limits while building, so blocks too big for Slack fail here or at Slack.
            blocks = build_backblast_post_blocks(
                msg_block,
                moleskin,
                images,
                title,
                event_instance_id,
                exclude_from_pax_vault=META_EXCLUDE_FROM_PAX_VAULT in selected_options,
            )
            posted = target_client.chat_postMessage(**post, text=post_text[:1500], blocks=blocks)
            buttons_kept = True
            photo_left_off = False
        except (SlackApiError, SlackObjectFormationError) as error:
            if isinstance(error, SlackApiError) and error.response.get("error") not in SLACK_BLOCK_REJECTION_ERRORS:
                raise
            logger.warning(f"Slack rejected the backblast blocks of event instance {event_instance_id}; posting text")
            # The moleskine is mrkdwn here, where even its plain text could mention someone.
            plain_text = defuse_mentions(escape_mrkdwn(backblast_plain))
            posted, buttons_kept = _post_as_text(target_client, post, plain_text, event_instance_id)
            photo_left_off = bool(images)
    except Exception as error:
        slack_error = isinstance(error, SlackApiError)
        code = error.response.get("error") if slack_error else type(error).__name__
        # Slack's own errors are named by their code; anything else is a bug, which needs its traceback.
        logger.error(
            f"Error posting the backblast of event instance {event_instance_id} of another region: {code}",
            exc_info=not slack_error,
        )
        # What the Q wrote is kept, so it can be posted later from /backblast.
        if _save(save_fields, logger, result, None, None):
            result("Not posted", with_photo_note(NOT_POSTED_TEXT), constants.AlertLevel.ERROR)
        return

    save_fields["backblastTs"] = safe_convert(posted["ts"], float)
    if not _save(save_fields, logger, result, target_client, posted):
        return

    # The backblast is posted and saved, so a failure from here on is logged, never reported as a failed backblast.
    try:
        post_bot_log(
            client=target_client,
            region_record=target_settings,
            text=f":page_facing_up: Backblast posted for *{escape_mrkdwn(title)}* on *{event.start_date}* by "
            f"{user_label_in_workspace(user_id, team_id)} "
            f"<slack://channel?team={team_id}&id={posted['channel']}&ts={posted['ts']}|Link>",
            logger=logger,
        )
        region = DbManager.get(Org, event_region_id)
        # Typed in the form, so escaped: the copies are mrkdwn in other regions' channels.
        cross_post_downrange(
            logger,
            event_instance_id=event_instance_id,
            event_region_id=event_region_id,
            region_name=escape_mrkdwn(getattr(region, "name", None) or "Another region"),
            user_ids=attendee_ids,
            update_existing=False,
            title=escape_mrkdwn(title),
            # Slack shows alt text as typed, so it stays unescaped.
            image_alt_text=title[:SLACK_IMAGE_ALT_TEXT_MAX_CHARS],
            the_date=event.start_date,
            ao_name=escape_mrkdwn(event.org.name),
            q_name=escape_mrkdwn(q_name),
            poster_name=q_name,
            coqs_names=escape_mrkdwn(co_qs_names),
            pax_names=escape_mrkdwn(pax_names),
            fngs_formatted=escape_mrkdwn(fngs_formatted),
            count=count,
            custom_fields={k: escape_mrkdwn(str(v)) for k, v in custom_fields.items()},
            moleskin=moleskin,
            image_urls=images,
            icon_url=poster_icon,
        )
    except Exception:
        logger.exception(
            "slack.backblast.other_region_after_post_failed",
            extra={"json_fields": {"event_instance_id": event_instance_id}},
        )
    # Every problem with the post is named together, so none hides another.
    problems = [
        *(["its new photo couldn't be saved"] if photo_failed else []),
        *(["its saved photo isn't on the post"] if photo_left_off else []),
        *(["the post has no Edit button"] if not buttons_kept else []),
    ]
    if problems:
        result(
            "Photo not saved" if photo_failed else "Posted as text",
            f"Backblast posted in that region's Slack, but {' and '.join(problems)}.",
            constants.AlertLevel.ERROR if photo_failed else constants.AlertLevel.WARNING,
        )
    else:
        result("Complete!", "Backblast posted in that region's Slack.", constants.AlertLevel.SUCCESS)


def _fngs_from_text(backblast: str | None) -> str:
    """The FNG names in a backblast's saved text, whose FNGs line reads ``FNGs: <count> <names>``."""
    match = re.search(r"^FNGs: (?:\d+ )?(.*)$", backblast or "", re.MULTILINE)
    return match.group(1).strip() if match else ""


def _post_as_text(client: WebClient, post: dict, text: str, event_instance_id: int) -> tuple[dict, bool]:
    """Post the backblast as text, for when Slack won't take its blocks. Returns Slack's response, and whether the
    Edit and New backblast buttons came with it.

    A message with blocks shows only its blocks, so the text goes in a section beside the buttons; when Slack
    refuses even those, the text is posted alone.
    """
    blocks = [
        SectionBlock(text=MarkdownTextObject(text=_shortened(text, SLACK_SECTION_TEXT_LIMIT))).to_dict(),
        _buttons(event_instance_id),
    ]
    try:
        return client.chat_postMessage(
            **post, text=_shortened(text, SLACK_TEXT_FALLBACK_MAX_CHARS), blocks=blocks
        ), True
    except SlackApiError as error:
        if error.response.get("error") not in SLACK_BLOCK_REJECTION_ERRORS:
            raise
        return client.chat_postMessage(**post, text=_shortened(text, SLACK_TEXT_FALLBACK_MAX_CHARS)), False


def _buttons(event_instance_id: int) -> dict:
    """The post's Edit and New backblast buttons, which work in the event region's Slack.

    The Edit button carries only the event's id: its handler reads the rest from the message's metadata, and a
    button's value has a size limit the backblast's text could pass.
    """
    return ActionsBlock(
        elements=[
            ButtonElement(
                text=":pencil: Edit this backblast",
                action_id=actions.BACKBLAST_EDIT_BUTTON,
                value=json.dumps({"event_instance_id": event_instance_id}),
            ),
            ButtonElement(text=":heavy_plus_sign: New backblast", action_id=actions.BACKBLAST_NEW_BUTTON, value="new"),
        ]
    ).to_dict()


def build_backblast_post_blocks(
    header: dict,
    moleskin: dict,
    image_urls: List[str],
    title: str,
    event_instance_id: int,
    exclude_from_pax_vault: bool,
) -> list[dict]:
    """The posted backblast's blocks: its header, moleskine and photos, then the Edit and New backblast buttons that
    work in the event region's Slack, and a note when its stats stay out of the PAX Vault."""
    blocks: list[dict] = [header, moleskin]
    for url in image_urls:
        # Slack can't fetch an image its servers can't reach, such as a local emulator's, so that one is a link.
        if storage.is_publicly_reachable(url):
            blocks.append(ImageBlock(image_url=url, alt_text=title[:SLACK_IMAGE_ALT_TEXT_MAX_CHARS]).to_dict())
        else:
            blocks.append(SectionBlock(text=MarkdownTextObject(text=f"<{url}|{escape_mrkdwn(title)}>")).to_dict())
    blocks.append(_buttons(event_instance_id))
    if exclude_from_pax_vault:
        blocks.append(
            ContextBlock(
                elements=[
                    MarkdownTextObject(text="*Note: stats from this event will not be reflected in the PAX Vault.*")
                ]
            ).to_dict()
        )
    return blocks


def _save(fields: dict, logger: Logger, result, post_client: WebClient | None, posted: dict | None) -> bool:
    """Save the backblast through the API, or report why it wasn't and return False.

    A refused save takes down the post it would have recorded, in the event region's workspace; an unknown outcome
    leaves it, since the save may have committed.
    """
    try:
        save_backblast(fields)
        return True
    except F3ApiError as error:
        refused = _is_refusal(error)
        (logger.warning if refused else logger.error)(
            "slack.backblast.other_region_save_refused" if refused else "slack.backblast.other_region_save_unknown",
            extra={
                "json_fields": {
                    "event_instance_id": fields.get("eventInstanceId"),
                    "status": error.status_code,
                    **({"reason": _refusal_reason(error)[:200]} if refused else {}),
                }
            },
        )
        outcome = "unposted"
        if refused and post_client and posted and posted.get("channel") and posted.get("ts"):
            try:
                post_client.chat_delete(channel=posted["channel"], ts=posted["ts"])
                outcome = "removed"
            except Exception:
                # The Q may not be in that Slack to see or remove the post, so an operator needs to find it.
                outcome = "left_posted"
                logger.error(
                    "slack.backblast.unsaved_post_delete_failed",
                    extra={
                        "json_fields": {
                            "event_instance_id": fields.get("eventInstanceId"),
                            "channel": posted["channel"],
                            "ts": posted["ts"],
                        }
                    },
                    exc_info=True,
                )
        result("Backblast not saved", _save_failed_message(error, outcome), constants.AlertLevel.ERROR)
        return False
