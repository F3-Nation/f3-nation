"""The preblast of another region's event, edited by its Q from their own workspace.

The form, its result and the Q's identity belong to the Q's workspace; the post, its channel and the bot log belong to
the event region's workspace, reached through that workspace's bot.
"""

from __future__ import annotations

import json
import re
from logging import Logger
from typing import Any

from f3_data_models.models import Org, SlackUser, User
from f3_data_models.utils import DbManager
from slack_sdk.web import WebClient

from features.calendar.event_instance import META_DO_NOT_SEND_AUTO_PREBLASTS
from features.calendar.event_preblast import (
    PREBLAST_IMAGE_UPLOAD_FAILED_TEXT,
    PreblastInfo,
    _build_event_instance_service,
    _build_preblast_service,
    _upload_preblast_image,
    _user_is_q,
    get_preblast_channel,
    send_preblast,
)
from features.calendar.nearby_events import get_target_settings
from features.calendar.preblast_views import PreblastViews
from utilities import constants
from utilities.builders import update_submission_wait_view
from utilities.database.orm import SlackSettings
from utilities.database.special_queries import get_event_region_id, is_event_open_to_other_regions
from utilities.helper_functions import (
    defuse_mention_codes,
    defuse_typed_text,
    escape_mrkdwn,
    extract_state_values,
    fix_from_llm_tags,
    get_user,
    parse_rich_block,
    safe_convert,
    safe_get,
)
from utilities.slack import actions
from utilities.slack_tokens.client import slack_client_for_team

NOT_FOUND_TEXT = "This event no longer exists."
NOT_OTHER_REGION_TEXT = "This event isn't in another region, so edit its preblast from the calendar."
NOT_OPEN_TEXT = "This event is no longer open to other regions, so its preblast can't be edited here."
NOT_Q_TEXT = "Only the event's Q or a Co-Q can edit its preblast from another region."


_CHANNEL_LINK = re.compile(r"<#[^|>]+(?:\|([^>]*))?>")


def user_label_in_workspace(user_id: int, team_id: str) -> str:
    """How to name a user in another workspace's messages: a mention of their account there if they have one,
    otherwise their F3 name, since their Slack ID in their own workspace doesn't resolve in that one."""
    slack_user = DbManager.find_first_record(
        SlackUser, [SlackUser.user_id == user_id, SlackUser.slack_team_id == team_id]
    )
    if slack_user:
        return f"<@{slack_user.slack_id}>"
    user = DbManager.get(User, user_id)
    return escape_mrkdwn(user.f3_name) if user and user.f3_name else "A PAX from another region"


def foreign_references_as_text(
    blocks: list[dict], team_id: str | None, ao_name: str | None, place: str = "that region's Slack"
) -> list[dict]:
    """A copy of preblast blocks written in one workspace, fit to show or post in another.

    IDs don't resolve outside the workspace they came from, so user mentions in ``team_id``'s workspace become F3
    names ("a PAX" without one), and channel links and group mentions plain text naming ``place``, the workspace they
    came from as the reader sees it. ``@here``, ``@channel`` and ``@everyone`` become plain text, so they notify no one
    in a channel of the other workspace. Every ``<`` in rich text, its link addresses and F3 names gets an invisible
    character after it, so that a code such as ``<!channel>`` stays plain where the text is also posted outside its
    blocks. Mrkdwn text keeps its mentions and codes; only its channel links change.
    """
    user_ids: set[str] = set()
    channel_text = f"a channel in {place}"

    def collect(node):
        if isinstance(node, dict):
            if node.get("type") == "user" and node.get("user_id"):
                user_ids.add(node["user_id"])
            for value in node.values():
                collect(value)
        elif isinstance(node, list):
            for value in node:
                collect(value)

    collect(blocks)
    names: dict[str, str] = {}
    if user_ids and team_id:
        for slack_user, user in DbManager.find_join_records2(
            SlackUser,
            User,
            [SlackUser.user_id == User.id, SlackUser.slack_id.in_(user_ids), SlackUser.slack_team_id == team_id],
        ):
            if user.f3_name:
                names[slack_user.slack_id] = defuse_mention_codes(user.f3_name)

    def convert(node):
        if isinstance(node, list):
            return [convert(value) for value in node]
        if not isinstance(node, dict):
            return node
        kind = node.get("type")
        if kind in ("text", "link"):
            return {k: defuse_mention_codes(v) if k in ("text", "url") and v else v for k, v in node.items()}
        if kind == "user":
            return {"type": "text", "text": names.get(node.get("user_id"), "a PAX")}
        if kind == "channel":
            return {"type": "text", "text": channel_text}
        if kind == "usergroup":
            return {"type": "text", "text": f"a group in {place}"}
        if kind == "broadcast":
            return {"type": "text", "text": f"@{node.get('range') or 'here'}"}
        if kind == "mrkdwn" and isinstance(node.get("text"), str):
            text = _CHANNEL_LINK.sub(lambda m: escape_mrkdwn(m.group(1) or ao_name or channel_text), node["text"])
            return {**node, "text": text}
        return {key: convert(value) for key, value in node.items()}

    return convert(blocks)


def _section(text: str) -> dict:
    return {"type": "section", "text": {"type": "mrkdwn", "text": text}}


def _notice_view(title: str, blocks: list[dict]) -> dict:
    return {
        "type": "modal",
        "title": {"type": "plain_text", "text": title},
        "close": {"type": "plain_text", "text": "Close"},
        "blocks": blocks,
    }


def _refusal(event_instance_id: int, user_id: int, viewer_region_id: int | None, logger: Logger) -> str | None:
    """Why the member may not edit this preblast from their workspace, or None if they may.

    Read from the database each time: the event's region, visibility and Qs may have changed since the member's
    calendar or form was drawn.
    """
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
        return None
    logger.warning(f"Refused another region's preblast edit on event instance {event_instance_id}")
    return reason


def _region_name(region_id: int | None) -> str:
    region = DbManager.get(Org, region_id) if region_id is not None else None
    return region.name if region and region.name else "That region"


def open_other_region_preblast_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    region_record: SlackSettings,
    event_instance_id: int,
    update_view_id: str | None = None,
) -> None:
    """Show the Q of another region's event a preblast form they can submit from their own workspace.

    The form replaces ``update_view_id`` when given; otherwise it is pushed onto the open modal, on a loading view
    first, since Slack's trigger expires before the event can be fetched.
    """
    view_id = update_view_id
    if view_id is None:
        loading = client.views_push(
            trigger_id=safe_get(body, "trigger_id"), view=_notice_view("Preblast", [_section("Loading...")])
        )
        view_id = safe_get(loading, "view", "id")
    try:
        slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")
        user_id = get_user(slack_user_id, region_record, client, logger).user_id
        refusal = _refusal(event_instance_id, user_id, region_record.org_id, logger)
        if refusal:
            client.views_update(view_id=view_id, view=_notice_view("Preblast", [_section(refusal)]))
            return
        event = _build_event_instance_service().get_by_id(event_instance_id)
        if event is None:
            raise ValueError("event not found")
        event_region_id = get_event_region_id(event_instance_id)
        target_settings = get_target_settings(event_region_id)
        can_post = target_settings is not None and bool(
            get_preblast_channel(target_settings, PreblastInfo(event, [], [], []))
        )
        # The stored preblast and the template were written in the event region's workspace, whose IDs don't resolve
        # in the member's: shown as text, they read as that region wrote them and survive a save from here.
        team_id = getattr(target_settings, "team_id", None)
        place = "the event region's Slack"
        template = getattr(target_settings, "preblast_moleskin_template", None)
        if event.preblast_rich:
            event = event.model_copy(
                update={
                    "preblast_rich": foreign_references_as_text([event.preblast_rich], team_id, event.org_name, place)[
                        0
                    ]
                }
            )
        if template:
            template = foreign_references_as_text([template], team_id, event.org_name, place)[0]
        # The region's day-before job sends a saved preblast only when its automated preblasts are on and the event
        # isn't opted out; the visiting Q can't see either setting, so the choice is left out when it wouldn't send.
        automated_option = getattr(target_settings, "automated_preblast_option", None) or "disable"
        can_schedule = automated_option != "disable" and not (event.meta or {}).get(META_DO_NOT_SEND_AUTO_PREBLASTS)
        form = PreblastViews.build_other_region_preblast_form(
            event,
            region_name=_region_name(event_region_id),
            can_post=can_post,
            can_schedule=can_schedule,
            preblast_moleskin_template=template,
        )
        # update_modal logs and swallows Slack's errors, returning None, so a rejected form is caught here.
        if (
            form.update_modal(
                client=client,
                view_id=view_id,
                title_text="Edit Event Preblast",
                submit_button_text="Update",
                parent_metadata={"event_instance_id": event_instance_id},
                callback_id=actions.OTHER_REGION_PREBLAST_CALLBACK_ID,
            )
            is None
        ):
            raise RuntimeError("Slack rejected the form")
    except Exception:
        logger.exception(f"Error loading the preblast form of event instance {event_instance_id} of another region")
        client.views_update(
            view_id=view_id, view=_notice_view("Preblast", [_section(":warning: This preblast couldn't load.")])
        )


def handle_other_region_preblast_edit(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
) -> None:
    """Save the preblast a Q wrote from their own workspace, and post or update it in the event region's Slack.

    Only the title, preblast text and photo are saved; everything else stays as the event's region set it.
    """
    view_id = safe_get(body, "submission_view_id") or safe_get(body, "view", "id")
    metadata = json.loads(safe_get(body, "view", "private_metadata") or "{}")
    event_instance_id = safe_convert(safe_get(metadata, "event_instance_id"), int)
    user_id = get_user(safe_get(body, "user", "id"), region_record, client, logger).user_id

    def result(title: str, text: str, level: constants.AlertLevel) -> None:
        update_submission_wait_view(client=client, title=title, text=text, level=level, logger=logger, view_id=view_id)

    try:
        refusal = _refusal(event_instance_id, user_id, region_record.org_id, logger)
        event = None if refusal else _build_event_instance_service().get_by_id(event_instance_id)
    except Exception:
        logger.exception(f"Error checking the preblast edit of event instance {event_instance_id} of another region")
        result("Preblast not saved", "We couldn't check this event. Please try again.", constants.AlertLevel.ERROR)
        return
    if refusal or event is None:
        result("Preblast not saved", refusal or NOT_FOUND_TEXT, constants.AlertLevel.ERROR)
        return
    form_data: dict[str, Any] = extract_state_values(body)

    preblast_rich = None
    preblast_plain = None
    rich_raw = form_data.get(actions.EVENT_PREBLAST_MOLESKINE_EDIT)
    if rich_raw:
        # Written in the submitter's workspace, so its mentions are of that workspace's members and channels.
        preblast_rich = foreign_references_as_text(
            [fix_from_llm_tags(rich_raw)], region_record.team_id, None, place="another region's Slack"
        )[0]
        preblast_plain = parse_rich_block(preblast_rich)

    image_upload_failed = False
    meta_updates = None
    image_data = form_data.get(actions.EVENT_PREBLAST_IMAGE)
    if image_data:
        file_obj = safe_get(image_data, 0) if isinstance(image_data, list) else image_data
        # The file is in the submitter's workspace, so their bot copies it; storage serves it to the other workspace.
        meta_updates = _upload_preblast_image(file_obj, event_instance_id, client, logger)
        image_upload_failed = meta_updates is None

    # Defused as saved, not only as posted, since the day-before job and that region's own edits post the title too.
    title = form_data.get(actions.EVENT_PREBLAST_TITLE)
    svc = _build_preblast_service()
    command = svc.build_update_command(
        event,
        name=defuse_typed_text(title) if title else None,
        preblast_rich=preblast_rich,
        preblast=preblast_plain,
        meta_updates=meta_updates,
    )
    try:
        svc.save_event_update(command, existing_event=event)
    except Exception:
        logger.exception(f"Error saving the preblast of event instance {event_instance_id} of another region")
        result("Preblast not saved", "We couldn't save this preblast. Please try again.", constants.AlertLevel.ERROR)
        return
    warning = PREBLAST_IMAGE_UPLOAD_FAILED_TEXT if image_upload_failed else None
    not_posted_text = "Preblast saved, but it couldn't be posted in that region's Slack. Please try again later."

    send_now = form_data.get(actions.EVENT_PREBLAST_SEND_OPTIONS) == "Send now" or event.preblast_ts is not None
    # The preblast is saved, so a failure from here on is reported as not posted, not as nothing saved.
    try:
        if not send_now:
            if warning:
                result("Photo not saved", f"Preblast saved. {warning}", constants.AlertLevel.ERROR)
            else:
                result("Complete!", "Preblast saved successfully!", constants.AlertLevel.SUCCESS)
            return
        event_region_id = get_event_region_id(event_instance_id)
        # The saved settings, not this instance's cache: the post goes to the channel the region saved.
        target_settings = get_target_settings(event_region_id, stored=True)
        if target_settings is None:
            result(
                "Not posted",
                "Preblast saved, but that region isn't on Slack, so it wasn't posted.",
                constants.AlertLevel.ERROR,
            )
            return
        target_client = slack_client_for_team(target_settings.team_id)
        if target_client is None:
            logger.error(f"No Slack client for the workspace of region {event_region_id}; its preblast was not posted")
            result("Not posted", not_posted_text, constants.AlertLevel.ERROR)
            return
        send_preblast(
            body,
            client,
            logger,
            context,
            region_record,
            event_instance_id,
            repost=form_data.get(actions.EVENT_PREBLAST_UPDATE_MODE) == "Repost preblast",
            warning=warning,
            post_client=target_client,
            post_settings=target_settings,
            poster_label=user_label_in_workspace(user_id, target_settings.team_id),
        )
    except Exception:
        logger.exception(f"Error posting the preblast of event instance {event_instance_id} of another region")
        result("Not posted", not_posted_text, constants.AlertLevel.ERROR)


def handle_other_region_preblast_remove_q(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
) -> None:
    """Take the Q of another region's event off its Q from their own workspace, and update its post there.

    The form gives way to a notice, since the member is no longer the Q who may edit the preblast.
    """
    # Imported here: home imports this module to open the form.
    from features.calendar import home

    view_id = safe_get(body, "view", "id")
    metadata = json.loads(safe_get(body, "view", "private_metadata") or "{}")
    event_instance_id = safe_convert(safe_get(metadata, "event_instance_id"), int)
    slack_user_id = safe_get(body, "user", "id")
    user_id = get_user(slack_user_id, region_record, client, logger).user_id

    def notice(text: str) -> None:
        client.views_update(view_id=view_id, view=_notice_view("Preblast", [_section(text)]))

    try:
        refusal = _refusal(event_instance_id, user_id, region_record.org_id, logger)
        # Read before the Q comes off, so the post can be updated once it has.
        event_region_id = get_event_region_id(event_instance_id)
    except Exception:
        logger.exception(f"Error checking the Q of event instance {event_instance_id} of another region")
        notice(":warning: We couldn't take you off the Q. Please try again.")
        return
    if refusal:
        notice(refusal)
        return
    try:
        _build_preblast_service().remove_q(event_instance_id, user_id)
    except Exception:
        logger.exception(f"Error taking the Q off event instance {event_instance_id} of another region")
        notice(":warning: We couldn't take you off the Q. Please try again.")
        return
    # The post is updated first: the Q is already removed, and a failed notice mustn't leave the post showing them.
    home.update_other_region_preblast_post(
        logger, context, event_instance_id, event_region_id, slack_user_id, user_id, None
    )
    try:
        notice("You're off the Q of this event.")
    except Exception as e:
        logger.error(f"Error confirming the Q came off event instance {event_instance_id} of another region: {e}")
