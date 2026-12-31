"""
Native Slack SDK modal views for the preblast feature.

Uses ``SdkBlockView`` (wrapping ``slack_sdk.models.blocks.*``) instead of the
legacy ``utilities.slack.orm`` module for all new preblast modals.
"""

from __future__ import annotations

import logging
from typing import Any, Iterable

from slack_sdk.models.blocks import ActionsBlock, ButtonElement, InputBlock, SectionBlock
from slack_sdk.models.blocks.basic_components import MarkdownTextObject, PlainTextObject
from slack_sdk.models.blocks.block_elements import (
    ChannelSelectElement,
    FileInputElement,
    PlainTextInputElement,
    RadioButtonsElement,
    RichTextInputElement,
    StaticMultiSelectElement,
    StaticSelectElement,
    TimePickerElement,
    UserMultiSelectElement,
)

from application.event_instance import EventInstanceData
from application.preblast import PreblastEventTypeData
from application.preblast.service import PreblastService
from utilities.constants import SLACK_SELECT_OPTION_LIMIT
from utilities.helper_functions import current_date_cst, escape_mrkdwn, hhmm_to_picker_time
from utilities.slack import actions
from utilities.slack.sdk_orm import SdkBlockView, as_selector_options

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Feature-local action IDs for SDK-only blocks
# ---------------------------------------------------------------------------
PREBLAST_CHANNEL_SELECTOR = "preblast_channel_selector"
PREBLAST_CHANNEL_SELECTOR_HINT = "preblast_channel_selector_hint"


# ---------------------------------------------------------------------------
# Blocks shared by both preblast forms
# ---------------------------------------------------------------------------


def _title_block() -> InputBlock:
    return InputBlock(
        label="Title",
        element=PlainTextInputElement(action_id=actions.EVENT_PREBLAST_TITLE, placeholder="Event Title"),
        hint="Studies show that fun titles generate 42% more HC's!",
        optional=False,
        block_id=actions.EVENT_PREBLAST_TITLE,
    )


def _remove_q_block(action_id: str, event: EventInstanceData) -> ActionsBlock:
    return ActionsBlock(
        elements=[ButtonElement(text=":no_entry_sign: Take myself off Q", action_id=action_id, value=str(event.id))]
    )


def _moleskin_block() -> InputBlock:
    return InputBlock(
        label="Preblast",
        element=RichTextInputElement(
            action_id=actions.EVENT_PREBLAST_MOLESKINE_EDIT,
            placeholder="Give us an event preview!",
        ),
        optional=False,
        block_id=actions.EVENT_PREBLAST_MOLESKINE_EDIT,
    )


def _image_block() -> InputBlock:
    return InputBlock(
        label="Preblast Image",
        element=FileInputElement(
            action_id=actions.EVENT_PREBLAST_IMAGE,
            filetypes=["jpg", "jpeg", "png", "gif"],
            max_files=1,
        ),
        optional=True,
        hint=(
            "Missing images from iOS? HEICs are a pain, write Tim Cook and tell him to stop using "
            "proprietary formats that break everything"
        ),
        block_id=actions.EVENT_PREBLAST_IMAGE,
    )


def _send_choice_block(event: EventInstanceData, is_posted: bool, can_schedule: bool = True) -> InputBlock:
    """Update or repost a posted preblast; otherwise send it now or, when ``can_schedule``, a day before, defaulting
    to a day before when the event is more than a day away."""
    if is_posted:
        return InputBlock(
            label="How would you like to update the preblast?",
            element=RadioButtonsElement(
                action_id=actions.EVENT_PREBLAST_UPDATE_MODE,
                options=as_selector_options(names=["Update preblast", "Repost preblast"]),
                initial_option=as_selector_options(names=["Update preblast"])[0],
            ),
            optional=False,
            block_id=actions.EVENT_PREBLAST_UPDATE_MODE,
        )
    schedule_default = "Send now"
    if can_schedule and event.start_date:
        today = current_date_cst()
        if event.start_date > today and (event.start_date - today).days > 1:
            schedule_default = "Send a day before the event"
    send_options = as_selector_options(
        names=["Send now", "Send a day before the event"] if can_schedule else ["Send now"]
    )
    initial_option = next((o for o in send_options if o.value == schedule_default), send_options[0])
    return InputBlock(
        label="When would you like to send the preblast?",
        element=RadioButtonsElement(
            action_id=actions.EVENT_PREBLAST_SEND_OPTIONS,
            options=send_options,
            initial_option=initial_option,
        ),
        optional=False,
        block_id=actions.EVENT_PREBLAST_SEND_OPTIONS,
    )


def _title_and_preblast_values(event: EventInstanceData, preblast_moleskin_template: Any | None) -> dict[str, Any]:
    """The title, and the written preblast (rich, or plain text saved without it) or else the region's template."""
    values: dict[str, Any] = {}
    if event.name:
        values[actions.EVENT_PREBLAST_TITLE] = event.name
    if event.preblast_rich:
        values[actions.EVENT_PREBLAST_MOLESKINE_EDIT] = event.preblast_rich
    elif event.preblast:
        values[actions.EVENT_PREBLAST_MOLESKINE_EDIT] = {
            "type": "rich_text",
            "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": event.preblast}]}],
        }
    elif preblast_moleskin_template:
        values[actions.EVENT_PREBLAST_MOLESKINE_EDIT] = preblast_moleskin_template
    return values


# ---------------------------------------------------------------------------
# Modal view builders
# ---------------------------------------------------------------------------


class PreblastViews:
    """Native Slack SDK modal builders for the preblast feature.

    All methods return ``SdkBlockView`` instances.  No Slack SDK calls are
    made inside this class — the caller is responsible for posting/updating
    the view via ``SdkBlockView.post_modal`` / ``update_modal``.
    """

    @staticmethod
    def build_preblast_form(
        event: EventInstanceData,
        locations: Iterable[dict[str, Any]],
        event_tags: Iterable[dict[str, Any]],
        event_types: Iterable[PreblastEventTypeData],
        preblast_service: PreblastService,
        *,
        default_channel_id: str | None = None,
        existing_preblast_ts: int | float | None = None,
        preblast_moleskin_template: Any | None = None,
        initial_coq_slack_ids: list[str] | None = None,
        user_is_q: bool = False,
    ) -> SdkBlockView:
        """Build the editable preblast form modal as an ``SdkBlockView``.

        Parameters
        ----------
        event:
            The event instance being pre-blasted.
        locations:
            Iterable of location dicts (must have ``id`` and ``name`` keys).
        event_tags:
            Iterable of event tag dicts (must have ``id`` and ``name`` keys).
        event_types:
            Iterable of ``PreblastEventTypeData`` used for channel-selector
            eligibility checks.
        preblast_service:
            Service for eligibility checks, channel resolution, etc.
        default_channel_id:
            The region/AO default channel.
        existing_preblast_ts:
            When set, the form is for an already-posted preblast (edit mode).
        """
        blocks: list = [_title_block()]

        # ── Location ─────────────────────────────────────────────────────
        locations = sorted(locations, key=lambda loc: str(loc.get("name", loc.get("id", ""))).casefold())
        loc_options = as_selector_options(
            names=[str(loc.get("name", loc.get("id", ""))) for loc in locations],
            values=[str(loc["id"]) for loc in locations if "id" in loc],
        )
        blocks.append(
            InputBlock(
                label="Location",
                element=StaticSelectElement(
                    action_id=actions.EVENT_PREBLAST_LOCATION,
                    placeholder="Select a location",
                    options=loc_options,
                ),
                optional=True,
                block_id=actions.EVENT_PREBLAST_LOCATION,
            )
        )

        # ── Start Time ───────────────────────────────────────────────────
        blocks.append(
            InputBlock(
                label="Start Time",
                element=TimePickerElement(action_id=actions.EVENT_PREBLAST_START_TIME, placeholder="Select start time"),
                optional=False,
                block_id=actions.EVENT_PREBLAST_START_TIME,
            )
        )

        # ── Co-Qs ────────────────────────────────────────────────────────
        blocks.append(
            InputBlock(
                label="Co-Qs",
                element=UserMultiSelectElement(
                    action_id=actions.EVENT_PREBLAST_COQS,
                    placeholder="Select Co-Qs",
                    initial_users=initial_coq_slack_ids or None,
                ),
                optional=True,
                block_id=actions.EVENT_PREBLAST_COQS,
            )
        )

        if user_is_q:
            blocks.append(_remove_q_block(actions.EVENT_PREBLAST_REMOVE_Q, event))

        # ── Event Tag ────────────────────────────────────────────────────
        visible_tags = [tag for tag in event_tags if tag.get("name") != "Open" and "id" in tag]
        if len(visible_tags) > SLACK_SELECT_OPTION_LIMIT:
            # Always keep the stored tag: with no option for it, saving would clear it.
            stored = [tag for tag in visible_tags if tag["id"] in event.event_tag_ids[:1]]
            others = [tag for tag in visible_tags if tag not in stored]
            visible_tags = others[: SLACK_SELECT_OPTION_LIMIT - len(stored)] + stored
        tag_options = as_selector_options(
            names=[str(tag.get("name", tag["id"])) for tag in visible_tags],
            values=[str(tag["id"]) for tag in visible_tags],
        )
        blocks.append(
            InputBlock(
                label="Event Tag",
                element=StaticMultiSelectElement(
                    action_id=actions.EVENT_PREBLAST_TAG,
                    placeholder="Select Event Tag",
                    options=tag_options,
                    max_selected_items=1,
                ),
                optional=True,
                block_id=actions.EVENT_PREBLAST_TAG,
            )
        )

        blocks += [_moleskin_block(), _image_block()]

        # ── Channel selector (conditionally shown) ──────────────────────
        show_channel_selector = False
        selected_channel: str | None = None
        if default_channel_id:
            if preblast_service.is_channel_selector_eligible(event, event_types):
                show_channel_selector = True
                selection = preblast_service.resolve_destination_channel(event, default_channel_id)
                selected_channel = selection.desired_channel_id or default_channel_id

        if show_channel_selector:
            channel_block = InputBlock(
                label="Preblast Destination Channel",
                element=ChannelSelectElement(action_id=PREBLAST_CHANNEL_SELECTOR, placeholder="Select a channel..."),
                optional=True,
                block_id=PREBLAST_CHANNEL_SELECTOR,
            )
            blocks.append(channel_block)
        elif default_channel_id:
            blocks.append(
                SectionBlock(
                    text=MarkdownTextObject(text=f"Preblast will be posted in <#{default_channel_id}>"),
                    block_id=PREBLAST_CHANNEL_SELECTOR_HINT,
                )
            )

        # ── Send options / update mode (dynamic) ───────────────────────
        # When the preblast has NOT been posted and a channel exists:
        #   show "Send now" / "Send a day before the event" radio.
        # When the preblast HAS been posted and a channel exists:
        #   show "Update preblast" / "Repost preblast" radio.
        # When no channel: show a notice that it won't be posted.
        is_posted = existing_preblast_ts is not None
        if not default_channel_id:
            blocks.append(
                SectionBlock(
                    text=MarkdownTextObject(
                        text=(
                            "A slack channel has not been set for this AO or region, so this will not be posted. "
                            "An admin can set the channel for the AO through Calendar Settings -> Manage AOs or "
                            "for the region through Backblast & Preblast Settings."
                        )
                    ),
                    block_id="preblast_no_channel_notice",
                )
            )
        else:
            blocks.append(_send_choice_block(event, is_posted))

        form = SdkBlockView(blocks=blocks)

        # ── Populate initial values ─────────────────────────────────────
        initial_values = _title_and_preblast_values(event, preblast_moleskin_template)
        # Slack rejects the whole form over a malformed time, so leave the required picker empty for the Q to fill in.
        start_time = hhmm_to_picker_time(event.start_time)
        if start_time:
            initial_values[actions.EVENT_PREBLAST_START_TIME] = start_time
        elif event.start_time:
            logger.warning("slack.preblast.start_time_invalid event_instance_id=%s", event.id)
        if event.location_id:
            initial_values[actions.EVENT_PREBLAST_LOCATION] = str(event.location_id)
        if event.event_tag_ids:
            initial_values[actions.EVENT_PREBLAST_TAG] = [str(tid) for tid in event.event_tag_ids[:1]]

        # Channel selector initial value
        if show_channel_selector and selected_channel:
            initial_values[PREBLAST_CHANNEL_SELECTOR] = selected_channel

        if initial_values:
            form.set_initial_values(initial_values)

        return form

    @staticmethod
    def build_other_region_preblast_form(
        event: EventInstanceData,
        *,
        region_name: str,
        can_post: bool,
        can_schedule: bool = True,
        preblast_moleskin_template: Any | None = None,
    ) -> SdkBlockView:
        """Build the preblast form for a Q editing another region's event from their own workspace.

        It leaves out every input whose options come from the event's workspace or the viewer's: the Co-Q and
        channel pickers list the viewer's workspace, and location, event tag and start time stay as that region set
        them. ``can_post`` is False when the event's region has no channel to post in, or isn't on Slack, and
        ``can_schedule`` is False when its day-before preblast job won't send this event's preblast.
        """
        blocks: list = [
            _title_block(),
            _remove_q_block(actions.OTHER_REGION_PREBLAST_REMOVE_Q, event),
            _moleskin_block(),
            _image_block(),
        ]
        if can_post:
            blocks.append(
                SectionBlock(
                    text=MarkdownTextObject(
                        text=f"This preblast is posted in {escape_mrkdwn(region_name)}'s Slack.",
                    ),
                    block_id=PREBLAST_CHANNEL_SELECTOR_HINT,
                )
            )
            blocks.append(_send_choice_block(event, event.preblast_ts is not None, can_schedule))
        else:
            blocks.append(
                SectionBlock(
                    text=MarkdownTextObject(
                        text=(
                            f"{escape_mrkdwn(region_name)} has no Slack channel for this preblast, so it will be "
                            "saved but will not be posted."
                        )
                    ),
                    block_id="preblast_no_channel_notice",
                )
            )
        form = SdkBlockView(blocks=blocks)
        initial_values = _title_and_preblast_values(event, preblast_moleskin_template)
        if initial_values:
            form.set_initial_values(initial_values)
        return form

    @staticmethod
    def build_select_form(
        upcoming_events: list[EventInstanceData],
        *,
        max_buttons: int = 4,
    ) -> SdkBlockView:
        """Build the event-selector modal showing the user's upcoming Qs."""
        blocks: list = []

        if upcoming_events:
            blocks.append(
                SectionBlock(
                    text=PlainTextObject(text=":point_up: *Select From Upcoming Qs:*"),
                    block_id="preblast_select_header",
                )
            )

            event_lines = "\n".join(f"• {r.start_date} {r.name or 'Untitled'}" for r in upcoming_events[:max_buttons])
            blocks.append(
                SectionBlock(
                    text=PlainTextObject(text=event_lines),
                    block_id="preblast_select_list",
                )
            )
        else:
            blocks.append(
                SectionBlock(
                    text=PlainTextObject(
                        text=(
                            "Looks like you are caught up! You have no upcoming Qs that have not already been "
                            "posted for."
                        )
                    ),
                    block_id="preblast_select_empty",
                )
            )

        return SdkBlockView(blocks=blocks)
