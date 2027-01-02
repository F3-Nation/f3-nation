import copy
import json
from logging import Logger

from slack_sdk.models.blocks import ContextBlock, InputBlock, SectionBlock
from slack_sdk.models.blocks.basic_components import MarkdownTextObject, PlainTextObject
from slack_sdk.models.blocks.block_elements import PlainTextInputElement, StaticSelectElement
from slack_sdk.web import WebClient

from application.event_type import EventTypeData
from application.event_type.service import EventTypeService
from infrastructure.api_client import get_api_event_type_repository
from utilities.bot_logger import post_bot_log
from utilities.builders import add_loading_form, send_error_response
from utilities.database.orm import SlackSettings
from utilities.helper_functions import plain_name, safe_convert, safe_get
from utilities.slack.sdk_orm import SdkBlockView, as_selector_options

# ---------------------------------------------------------------------------
# Action / callback ID constants (feature-local)
# ---------------------------------------------------------------------------
CALENDAR_MANAGE_EVENT_TYPES = "calendar-manage-event-types"
CALENDAR_ADD_EVENT_TYPE_NEW = "calendar-add-event-type-new"
CALENDAR_ADD_EVENT_TYPE_CATEGORY = "calendar-add-event-type-category"
CALENDAR_ADD_EVENT_TYPE_ACRONYM = "calendar-add-event-type-acronym"
CALENDAR_ADD_EVENT_TYPE_LIST = "calendar-add-event-type-list"
CALENDAR_ADD_EVENT_TYPE_CALLBACK_ID = "calendar-add-event-type-id"
EVENT_TYPE_EDIT_DELETE = "event-type-edit-delete"
EDIT_DELETE_EVENT_TYPE_CALLBACK_ID = "edit-delete-event-type-id"
_EVENT_TYPE_NOTE = "event-type-note"

# ---------------------------------------------------------------------------
# Static data
# ---------------------------------------------------------------------------
_CATEGORY_LABELS = ["First F", "Second F", "Third F"]
_CATEGORY_VALUES = ["first_f", "second_f", "third_f"]


# ---------------------------------------------------------------------------
# Composition root
# ---------------------------------------------------------------------------


def _build_event_type_service() -> EventTypeService:
    """Build the event-type service using the production API-backed repository."""
    return EventTypeService(repository=get_api_event_type_repository())


# ---------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------


class EventTypeViews:
    """Pure Slack UI construction for event types — no I/O."""

    @staticmethod
    def build_add_type_modal(all_org_types: list[EventTypeData]) -> SdkBlockView:
        """Modal for creating a new org-specific event type."""
        form = copy.deepcopy(EVENT_TYPE_FORM)
        EventTypeViews._update_type_list_block(form, all_org_types)
        return form

    @staticmethod
    def build_edit_type_modal(edit_event_type: EventTypeData, all_org_types: list[EventTypeData]) -> SdkBlockView:
        """Modal pre-filled with an existing event type's data for editing."""
        form = copy.deepcopy(EVENT_TYPE_FORM)
        form.set_initial_values(
            {
                CALENDAR_ADD_EVENT_TYPE_NEW: edit_event_type.name,
                CALENDAR_ADD_EVENT_TYPE_CATEGORY: edit_event_type.event_category or "",
                CALENDAR_ADD_EVENT_TYPE_ACRONYM: edit_event_type.acronym or "",
            }
        )
        form.delete_block(_EVENT_TYPE_NOTE)
        if name_block := form.get_block(CALENDAR_ADD_EVENT_TYPE_NEW):
            name_block.label.text = "Edit Event Type"
            name_block.element.placeholder.text = "Edit Event Type"
        EventTypeViews._update_type_list_block(form, all_org_types)
        return form

    @staticmethod
    def build_type_list_modal(org_types: list[EventTypeData]) -> SdkBlockView:
        """List modal showing org-specific event types with edit/delete controls."""
        blocks = [
            ContextBlock(
                elements=[PlainTextObject(text="Only region-specific event types can be edited or deleted.")],
            )
        ]
        blocks.extend(
            SectionBlock(
                text=MarkdownTextObject(text=f"*{t.name}*: {t.acronym or ''}"),
                block_id=f"{EVENT_TYPE_EDIT_DELETE}_{t.id}",
                accessory=StaticSelectElement(
                    placeholder="Edit or Delete",
                    options=as_selector_options(names=["Edit", "Delete"]),
                    action_id=f"{EVENT_TYPE_EDIT_DELETE}_{t.id}",
                ),
            )
            for t in org_types
        )
        return SdkBlockView(blocks=blocks)

    @staticmethod
    def _update_type_list_block(form: SdkBlockView, all_org_types: list[EventTypeData]) -> None:
        type_labels = [f" - {t.name}: {t.acronym or ''}" for t in all_org_types]
        if list_block := form.get_block(CALENDAR_ADD_EVENT_TYPE_LIST):
            list_block.text.text = "Event types in use:\n\n" + "\n".join(type_labels)


# ---------------------------------------------------------------------------
# Handler functions
# ---------------------------------------------------------------------------


def manage_event_types(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    action = safe_get(body, "actions", 0, "selected_option", "value")
    service = _build_event_type_service()
    views = EventTypeViews()

    if action == "add":
        update_view_id = add_loading_form(body, client, new_or_add="add")
        all_org_types = service.get_all_event_types_for_org(region_record.org_id)
        form = views.build_add_type_modal(all_org_types)
        form.update_modal(
            client=client,
            view_id=update_view_id,
            title_text="Add an Event Type",
            callback_id=CALENDAR_ADD_EVENT_TYPE_CALLBACK_ID,
        )
    elif action == "edit":
        org_types = service.get_org_specific_event_types(region_record.org_id)
        form = views.build_type_list_modal(org_types)
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text="Edit/Delete Event Types",
            callback_id=EDIT_DELETE_EVENT_TYPE_CALLBACK_ID,
            submit_button_text="None",
            new_or_add="add",
        )


def _acronym_conflict(
    all_org_types: list[EventTypeData], acronym: str, edit_event_type_id: int | None
) -> EventTypeData | None:
    """Return another event type that already shows ``acronym``, ignoring case, if any."""
    wanted = acronym.casefold()
    if edit_event_type_id:
        current = next((t for t in all_org_types if t.id == edit_event_type_id), None)
        if current and (current.acronym or "").casefold() == wanted:
            return None
    return next(
        (t for t in all_org_types if t.id != edit_event_type_id and (t.acronym or "").casefold() == wanted),
        None,
    )


def _default_acronym(name: str, all_org_types: list[EventTypeData], edit_event_type_id: int | None) -> str:
    """Pick the acronym for a blank field: the name's first two letters, or a free pair from the name.

    The acronym is optional, so a blank one never blocks a save. When another type already
    shows the first two letters, pair the first letter with each later letter or digit of the
    name until one is free; if none is, keep the first two letters.
    """
    first_two = name[:2]
    candidates = [first_two] + [name[0] + c for c in name[1:] if c.isalnum()]
    return next(
        (c for c in candidates if not _acronym_conflict(all_org_types, c, edit_event_type_id)),
        first_two,
    )


def handle_event_type_add(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    form_data = EVENT_TYPE_FORM.get_selected_values(body)
    event_type_name = (form_data.get(CALENDAR_ADD_EVENT_TYPE_NEW) or "").strip()
    event_category = form_data.get(CALENDAR_ADD_EVENT_TYPE_CATEGORY)
    event_type_acronym = (form_data.get(CALENDAR_ADD_EVENT_TYPE_ACRONYM) or "").strip()
    metadata = json.loads(safe_get(body, "view", "private_metadata") or "{}")
    edit_event_type_id = safe_convert(metadata.get("edit_event_type_id"), int)
    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")

    # The form marks name and category required, but a name of only spaces is empty once
    # trimmed above. Re-check before any API call and say what's missing rather than
    # sending a blank name or saving nothing without a word.
    missing = [label for label, value in (("name", event_type_name), ("category", event_category)) if not value]
    if missing:
        verb = "is" if len(missing) == 1 else "are"
        error = f"The event type wasn't saved: a {' and a '.join(missing)} {verb} required."
        send_error_response(body=body, client=client, error=error)
        return

    service = _build_event_type_service()
    all_org_types = service.get_all_event_types_for_org(region_record.org_id)

    # The form says acronyms must be unique, and calendar images tell types apart by them.
    # Nothing downstream checks, so refuse a typed acronym another event type in this region
    # already shows. On edit, keeping the type's own current acronym is always allowed, so
    # an older duplicate never blocks an unrelated change. The acronym is optional: a blank
    # one gets a default (see _default_acronym) and never blocks the save.
    if not event_type_acronym:
        display_acronym = _default_acronym(event_type_name, all_org_types, edit_event_type_id)
        conflict = None
    else:
        display_acronym = event_type_acronym
        conflict = _acronym_conflict(all_org_types, display_acronym, edit_event_type_id)
    if conflict:
        error = (
            f"The event type wasn't saved: the acronym {display_acronym} is already used by "
            f"{conflict.name}. Enter a different acronym."
        )
        send_error_response(body=body, client=client, error=error)
        return

    if edit_event_type_id:
        service.update_org_specific_type(edit_event_type_id, event_type_name, display_acronym, event_category)
        post_bot_log(
            client=client,
            region_record=region_record,
            text=f":pencil2: Event type edited: {plain_name(event_type_name)} by <@{slack_user_id or 'app'}>",
            logger=logger,
        )
    else:
        service.create_org_specific_type(event_type_name, display_acronym, event_category, region_record.org_id)
        post_bot_log(
            client=client,
            region_record=region_record,
            text=f":heavy_plus_sign: Event type created: {plain_name(event_type_name)} by <@{slack_user_id or 'app'}>",
            logger=logger,
        )


def handle_event_type_edit_delete(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    action_id = safe_get(body, "actions", 0, "action_id") or ""
    event_type_id = safe_convert(action_id.split("_")[-1] if "_" in action_id else None, int)
    action = safe_get(body, "actions", 0, "selected_option", "value")
    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")

    if action in ("Edit", "Delete") and event_type_id is None:
        return

    service = _build_event_type_service()
    views = EventTypeViews()

    if action == "Edit":
        all_org_types = service.get_all_event_types_for_org(region_record.org_id)
        event_type = next((t for t in all_org_types if t.id == event_type_id), None)
        if event_type is None:
            return
        form = views.build_edit_type_modal(event_type, all_org_types)
        update_view_id = add_loading_form(body, client, new_or_add="add")
        form.update_modal(
            client=client,
            view_id=update_view_id,
            title_text="Edit an Event Type",
            callback_id=CALENDAR_ADD_EVENT_TYPE_CALLBACK_ID,
            parent_metadata={"edit_event_type_id": event_type_id},
        )
    elif action == "Delete":
        event_type = next(
            (t for t in service.get_all_event_types_for_org(region_record.org_id) if t.id == event_type_id), None
        )
        service.delete_org_specific_type(event_type_id)
        post_bot_log(
            client=client,
            region_record=region_record,
            text=f":wastebasket: Event type deleted: {plain_name(event_type.name) if event_type else event_type_id} by <@{slack_user_id or 'app'}>",  # noqa: E501
            logger=logger,
        )


# ---------------------------------------------------------------------------
# Module-level form template (deepcopied before each use)
# ---------------------------------------------------------------------------

EVENT_TYPE_FORM = SdkBlockView(
    blocks=[
        SectionBlock(
            text=MarkdownTextObject(
                text="Note: Event Types are used to describe what you'll be doing at an event. "
                "They are different from Event Tags, which give context to an event without "
                "changing what you'll be doing (e.g. 'VQ', 'Convergence', etc.)."
            ),
            block_id=_EVENT_TYPE_NOTE,
        ),
        InputBlock(
            label=PlainTextObject(text="Create a new event type"),
            element=PlainTextInputElement(placeholder="New event type"),
            block_id=CALENDAR_ADD_EVENT_TYPE_NEW,
            optional=False,
        ),
        InputBlock(
            label=PlainTextObject(text="Select an event category"),
            element=StaticSelectElement(
                placeholder="Select an event category",
                options=as_selector_options(names=_CATEGORY_LABELS, values=_CATEGORY_VALUES),
            ),
            block_id=CALENDAR_ADD_EVENT_TYPE_CATEGORY,
            optional=False,
            hint=PlainTextObject(text="This is required for national aggregations (achievements, etc)."),
        ),
        InputBlock(
            label=PlainTextObject(text="Event type acronym"),
            element=PlainTextInputElement(placeholder="Two letter acronym", max_length=2),
            block_id=CALENDAR_ADD_EVENT_TYPE_ACRONYM,
            optional=True,
            hint=PlainTextObject(
                text="Used in the calendar view to save space. Must be unique! If blank, uses the name's first two letters, or another unused pair from the name."  # noqa: E501
            ),
        ),
        SectionBlock(
            text=MarkdownTextObject(text="Event types in use:\n\n"),
            block_id=CALENDAR_ADD_EVENT_TYPE_LIST,
        ),
    ]
)
