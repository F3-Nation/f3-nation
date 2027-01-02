import copy
import json
from logging import Logger

import requests
from slack_sdk.models.blocks import ContextBlock, DividerBlock, InputBlock, SectionBlock
from slack_sdk.models.blocks.basic_components import ConfirmObject, MarkdownTextObject, PlainTextObject
from slack_sdk.models.blocks.block_elements import (
    ChannelSelectElement,
    CheckboxesElement,
    FileInputElement,
    PlainTextInputElement,
    RadioButtonsElement,
    StaticSelectElement,
    TimePickerElement,
)
from slack_sdk.web import WebClient

from application.ao import AoData
from application.ao.service import AoService
from application.location import LocationData
from application.location.service import LocationService
from infrastructure.api_client import get_api_ao_repository, get_api_location_repository
from utilities.bot_logger import post_bot_log
from utilities.builders import add_loading_form, send_error_response
from utilities.constants import AO_SKIP_MONTHLY_SUMMARY_META_KEY
from utilities.database.orm import SlackSettings
from utilities.helper_functions import (
    MapUpdateData,
    get_location_display_name,
    safe_convert,
    safe_get,
    sort_by_name,
    trigger_map_revalidation,
    upload_files_to_storage,
)
from utilities.q_lineup_settings import (
    AO_META_KEY,
    ao_own_settings,
    region_lineup_settings,
    region_posts_per_ao,
)
from utilities.slack import actions
from utilities.slack.sdk_orm import SdkBlockView, as_selector_options, image_or_link_block

# ---------------------------------------------------------------------------
# Composition root
# ---------------------------------------------------------------------------


def _build_ao_service() -> AoService:
    """Build the AO service using the production API-backed repository."""
    return AoService(repository=get_api_ao_repository())


def _build_location_service() -> LocationService:
    """Build the location service using the production API-backed repository."""
    return LocationService(repository=get_api_location_repository())


# ---------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------


class AoViews:
    """Pure Slack UI construction for AOs — no I/O."""

    @staticmethod
    def build_add_ao_modal(locations: list[LocationData]) -> SdkBlockView:
        """Return the add-AO form with dynamic location options populated."""
        form = copy.deepcopy(AO_FORM)
        location_options = as_selector_options(
            names=[get_location_display_name(loc) for loc in locations],
            values=[str(loc.id) for loc in locations],
        )
        if location_block := form.get_block(actions.CALENDAR_ADD_AO_LOCATION):
            location_block.element.options = location_options
        return form

    @staticmethod
    def build_edit_ao_modal(
        ao: AoData, locations: list[LocationData], region: SlackSettings | None = None
    ) -> SdkBlockView:
        """Return the add-AO form pre-filled with *ao*'s existing data, plus its Q lineup and report settings."""
        form = AoViews.build_add_ao_modal(locations)
        region = region or SlackSettings(team_id="")
        form.blocks.extend(_ao_settings_blocks(region))
        form.set_initial_values(_ao_settings_initial_values(ao.meta, region))

        slack_id = safe_get(ao.meta, "slack_channel_id") if ao.meta else None
        initial_values: dict = {actions.CALENDAR_ADD_AO_NAME: ao.name}
        if ao.description:
            initial_values[actions.CALENDAR_ADD_AO_DESCRIPTION] = ao.description
        if slack_id:
            initial_values[actions.CALENDAR_ADD_AO_CHANNEL] = slack_id
        form.set_initial_values(initial_values)

        if ao.default_location_id:
            form.set_initial_values({actions.CALENDAR_ADD_AO_LOCATION: str(ao.default_location_id)})

        return form

    @staticmethod
    def build_ao_list_modal(aos: list[AoData]) -> SdkBlockView:
        """Return the list modal showing all AOs with edit/delete controls."""
        if not aos:
            return SdkBlockView(
                blocks=[SectionBlock(text="No AOs found. Please add an AO first.", block_id="ao-notice")]
            )
        blocks = [
            SectionBlock(
                text=a.name,
                block_id=f"{actions.AO_EDIT_DELETE}_{a.id}",
                accessory=StaticSelectElement(
                    placeholder="Edit or Delete",
                    options=as_selector_options(names=["Edit", "Delete"]),
                    confirm=ConfirmObject(
                        title="Are you sure?",
                        text=(
                            "Are you sure you want to edit / delete this AO? "
                            "This cannot be undone. Deleting an AO will also "
                            "delete all associated series and events."
                        ),
                        confirm="Yes, I'm sure",
                        deny="Whups, never mind",
                    ),
                    action_id=f"{actions.AO_EDIT_DELETE}_{a.id}",
                ),
            )
            for a in aos
        ]
        return SdkBlockView(blocks=blocks)


REGION_SETTINGS = "region"
CUSTOM_SETTINGS = "custom"
SKIP = "skip"
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def _yes_no(action_id: str) -> RadioButtonsElement:
    return RadioButtonsElement(action_id=action_id, options=as_selector_options(["Yes", "No"], ["yes", "no"]))


def _ao_settings_blocks(region: SlackSettings) -> list:
    """The Edit AO form's Q lineup and monthly summary inputs."""
    blocks: list = [
        DividerBlock(),
        SectionBlock(text=MarkdownTextObject(text="*Q Lineups*"), block_id="ao-q-lineup-header"),
    ]
    if not region_posts_per_ao(region):
        blocks.append(
            ContextBlock(
                block_id="ao-q-lineup-not-per-ao",
                elements=[
                    MarkdownTextObject(
                        text=(
                            ":warning: These settings only take effect when the region's Calendar Settings "
                            "send Q Lineups One Per AO."
                        )
                    )
                ],
            )
        )
    custom_only = "Used only when this AO uses its own settings."
    blocks.extend(
        [
            InputBlock(
                label="Q Lineup settings for this AO",
                block_id=actions.CALENDAR_ADD_AO_Q_LINEUP_MODE,
                element=RadioButtonsElement(
                    action_id=actions.CALENDAR_ADD_AO_Q_LINEUP_MODE,
                    options=as_selector_options(
                        ["Use the region's settings", "Use this AO's own settings"],
                        [REGION_SETTINGS, CUSTOM_SETTINGS],
                    ),
                ),
                optional=False,
            ),
            InputBlock(
                label="Send Q Lineups for this AO",
                block_id=actions.CALENDAR_ADD_AO_Q_LINEUP_SEND,
                element=_yes_no(actions.CALENDAR_ADD_AO_Q_LINEUP_SEND),
                optional=True,
                hint=custom_only,
            ),
            InputBlock(
                label="Q Lineup Day",
                block_id=actions.CALENDAR_ADD_AO_Q_LINEUP_DAY,
                element=StaticSelectElement(
                    action_id=actions.CALENDAR_ADD_AO_Q_LINEUP_DAY,
                    options=as_selector_options(WEEKDAYS, [str(day) for day in range(7)]),
                ),
                optional=True,
                hint=custom_only,
            ),
            InputBlock(
                label="Q Lineup Time (CST)",
                block_id=actions.CALENDAR_ADD_AO_Q_LINEUP_TIME,
                element=TimePickerElement(action_id=actions.CALENDAR_ADD_AO_Q_LINEUP_TIME),
                optional=True,
                hint=f"{custom_only} Lineups post on the hour.",
            ),
            InputBlock(
                label="Only post when a Q slot is open",
                block_id=actions.CALENDAR_ADD_AO_Q_LINEUP_UNFILLED_ONLY,
                element=_yes_no(actions.CALENDAR_ADD_AO_Q_LINEUP_UNFILLED_ONLY),
                optional=True,
                hint=f"{custom_only} Skips the lineup when every event in it already has a Q or is closed.",
            ),
            InputBlock(
                label="Weeks to show",
                block_id=actions.CALENDAR_ADD_AO_Q_LINEUP_WEEKS,
                element=RadioButtonsElement(
                    action_id=actions.CALENDAR_ADD_AO_Q_LINEUP_WEEKS,
                    options=as_selector_options(["1 Week", "2 Weeks"], ["1", "2"]),
                ),
                optional=True,
                hint=custom_only,
            ),
            DividerBlock(),
            InputBlock(
                label="Monthly Summary",
                block_id=actions.CALENDAR_ADD_AO_MONTHLY_SUMMARY,
                element=CheckboxesElement(
                    action_id=actions.CALENDAR_ADD_AO_MONTHLY_SUMMARY,
                    options=as_selector_options(["Do not post the monthly summary to this AO's channel"], [SKIP]),
                ),
                optional=True,
            ),
        ]
    )
    return blocks


def _ao_settings_initial_values(ao_meta: dict | None, region: SlackSettings) -> dict:
    """The AO's own settings, with any it hasn't set taken from the region."""
    base = region_lineup_settings(region)
    own = ao_own_settings(ao_meta) or {}

    def own_or(key, default):
        return default if own.get(key) is None else own[key]

    return {
        actions.CALENDAR_ADD_AO_Q_LINEUP_MODE: CUSTOM_SETTINGS
        if ao_own_settings(ao_meta) is not None
        else REGION_SETTINGS,
        actions.CALENDAR_ADD_AO_Q_LINEUP_SEND: "yes" if own_or("send", True) else "no",
        actions.CALENDAR_ADD_AO_Q_LINEUP_DAY: str(own_or("day", base.day)),
        actions.CALENDAR_ADD_AO_Q_LINEUP_TIME: f"{own_or('hour_cst', base.hour_cst):02d}:00",
        actions.CALENDAR_ADD_AO_Q_LINEUP_UNFILLED_ONLY: "yes" if own_or("unfilled_only", base.unfilled_only) else "no",
        actions.CALENDAR_ADD_AO_Q_LINEUP_WEEKS: str(own_or("weeks", base.weeks)),
        actions.CALENDAR_ADD_AO_MONTHLY_SUMMARY: [SKIP] if safe_get(ao_meta, AO_SKIP_MONTHLY_SUMMARY_META_KEY) else [],
    }


INHERITED_METADATA_KEY = "q_lineup_inherited"


def _region_lineup_values(region: SlackSettings) -> dict:
    base = region_lineup_settings(region)
    return {
        "send": True,
        "day": base.day,
        "hour_cst": base.hour_cst,
        "unfilled_only": base.unfilled_only,
        "weeks": base.weeks,
    }


def ao_settings_inherited(ao_meta: dict | None, region: SlackSettings) -> dict:
    """The lineup fields the Edit AO form shows from the region, with the values it shows for them."""
    own = ao_own_settings(ao_meta) or {}
    return {key: value for key, value in _region_lineup_values(region).items() if own.get(key) is None}


def _ao_settings_meta_updates(form_data: dict, region: SlackSettings, inherited: dict | None) -> dict | None:
    """The ``meta`` changes the Edit AO form's settings ask for; None when the form didn't include them.

    A field is stored when the AO already had it as its own, or when the admin changed it from the region value
    the form showed (``inherited``, from when the form opened). The rest keep following the region, even if
    its settings change later. Without ``inherited``, a field is stored when it differs from the region now.
    """
    if actions.CALENDAR_ADD_AO_Q_LINEUP_MODE not in form_data:
        return None
    q_lineup = None
    if form_data[actions.CALENDAR_ADD_AO_Q_LINEUP_MODE] == CUSTOM_SETTINGS:
        time = form_data.get(actions.CALENDAR_ADD_AO_Q_LINEUP_TIME)
        send = form_data.get(actions.CALENDAR_ADD_AO_Q_LINEUP_SEND)
        unfilled_only = form_data.get(actions.CALENDAR_ADD_AO_Q_LINEUP_UNFILLED_ONLY)
        submitted = {
            "send": None if send is None else send == "yes",
            "day": safe_convert(form_data.get(actions.CALENDAR_ADD_AO_Q_LINEUP_DAY), int),
            "hour_cst": safe_convert(time.split(":")[0], int) if time else None,
            "unfilled_only": None if unfilled_only is None else unfilled_only == "yes",
            "weeks": safe_convert(form_data.get(actions.CALENDAR_ADD_AO_Q_LINEUP_WEEKS), int),
        }
        shown_from_region = _region_lineup_values(region) if inherited is None else inherited
        q_lineup = {
            key: value
            for key, value in submitted.items()
            if value is not None and not (key in shown_from_region and value == shown_from_region[key])
        }
    skip_summary = SKIP in (form_data.get(actions.CALENDAR_ADD_AO_MONTHLY_SUMMARY) or [])
    return {AO_META_KEY: q_lineup, AO_SKIP_MONTHLY_SUMMARY_META_KEY: True if skip_summary else None}


# ---------------------------------------------------------------------------
# Handler functions
# ---------------------------------------------------------------------------


def manage_aos(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    action = safe_get(body, "actions", 0, "selected_option", "value")

    if action == "add":
        update_view_id = add_loading_form(body, client, new_or_add="add")
        locations = _build_location_service().get_org_locations(region_record.org_id)
        locations.sort(key=sort_by_name(lambda x: x.name))
        form = AoViews.build_add_ao_modal(locations)
        form.update_modal(
            client=client,
            view_id=update_view_id,
            title_text="Add an AO",
            callback_id=actions.ADD_AO_CALLBACK_ID,
        )
    elif action == "edit":
        ao_service = _build_ao_service()
        aos = ao_service.get_region_aos(region_record.org_id)
        aos.sort(key=sort_by_name(lambda x: x.name))
        form = AoViews.build_ao_list_modal(aos)
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text="Edit or Delete an AO",
            callback_id=actions.EDIT_DELETE_AO_CALLBACK_ID,
            submit_button_text="None",
            new_or_add="add",
        )


def handle_ao_add(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    form_data = AO_FORM.get_selected_values(body)
    metadata = safe_convert(safe_get(body, "view", "private_metadata"), json.loads) or {}
    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")

    name = safe_get(form_data, actions.CALENDAR_ADD_AO_NAME)
    description = safe_get(form_data, actions.CALENDAR_ADD_AO_DESCRIPTION)
    clear_description = (
        bool(safe_get(metadata, "ao_id"))
        and actions.CALENDAR_ADD_AO_DESCRIPTION in form_data
        and description in (None, "")
    )
    slack_channel_id = safe_get(form_data, actions.CALENDAR_ADD_AO_CHANNEL)
    default_location_id = safe_get(form_data, actions.CALENDAR_ADD_AO_LOCATION)
    parent_id = region_record.org_id

    ao_service = _build_ao_service()

    if safe_get(metadata, "ao_id"):
        ao_id = metadata["ao_id"]
        ao_service.update_ao(
            ao_id=ao_id,
            clear_description=clear_description,
            parent_id=parent_id,
            name=name,
            description=description,
            slack_channel_id=slack_channel_id,
            default_location_id=default_location_id,
            meta_updates=_ao_settings_meta_updates(form_data, region_record, metadata.get(INHERITED_METADATA_KEY)),
        )
        map_action = "map.updated"
        org_id = ao_id
        action_text = "edited"
    else:
        ao_data = ao_service.create_ao(
            parent_id=parent_id,
            name=name,
            description=description,
            slack_channel_id=slack_channel_id,
            default_location_id=default_location_id,
        )
        map_action = "map.created"
        org_id = ao_data.id
        action_text = "created"

    file = safe_get(form_data, actions.CALENDAR_ADD_AO_LOGO, 0)
    logo_failed = False
    if file:
        file_list, _, _, _ = upload_files_to_storage(
            files=[file],
            logger=logger,
            client=client,
            enforce_square=True,
            max_height=512,
            bucket_name="org-logos",
            file_name=str(org_id),
            enforce_png=True,
        )
        logo_url = safe_get(file_list, 0)
        if logo_url:
            ao_service.update_ao(
                ao_id=org_id,
                parent_id=parent_id,
                name=name,
                description=description,
                slack_channel_id=slack_channel_id,
                default_location_id=default_location_id,
                logo_url=logo_url,
                clear_description=clear_description,
            )
        else:
            logo_failed = True

    trigger_map_revalidation(logger=logger, action=map_action, map_update_data=MapUpdateData(orgId=org_id))

    action_text = (
        f":pencil2: AO edited: {name} by <@{slack_user_id or 'app'}>"
        if safe_get(metadata, "ao_id")
        else f":heavy_plus_sign: AO {action_text}: {name} by <@{slack_user_id or 'app'}>"
    )
    post_bot_log(client=client, region_record=region_record, text=action_text, logger=logger)
    if logo_failed:
        send_error_response(
            body=body,
            client=client,
            error="The AO was saved, but the logo couldn't be uploaded. Please try again.",
        )


def build_ao_add_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    edit_ao: AoData = None,
    update_view_id: str = None,
    loading_form: bool = False,
):
    """Build and open/update the add-AO modal.

    Called by ``handle_ao_edit_delete`` when editing an existing AO.
    The ``loading_form`` path pushes a loading placeholder first, then
    replaces it with the real form.
    """
    if loading_form:
        update_view_id = add_loading_form(body, client, new_or_add="add")

    locations = _build_location_service().get_org_locations(region_record.org_id)
    locations.sort(key=sort_by_name(lambda x: x.name))

    if edit_ao:
        form = AoViews.build_edit_ao_modal(edit_ao, locations, region_record)
        if edit_ao.logo_url:
            try:
                if requests.head(edit_ao.logo_url).status_code == 200:
                    form.blocks.insert(5, image_or_link_block(image_url=edit_ao.logo_url, alt_text="AO Logo"))
            except requests.RequestException as e:
                logger.error(f"Error fetching AO logo: {e}")
        title_text = "Edit AO"
        parent_metadata = {
            "ao_id": edit_ao.id,
            INHERITED_METADATA_KEY: ao_settings_inherited(edit_ao.meta, region_record),
        }
    else:
        form = AoViews.build_add_ao_modal(locations)
        title_text = "Add an AO"
        parent_metadata = {}

    if update_view_id:
        form.update_modal(
            client=client,
            view_id=update_view_id,
            title_text=title_text,
            callback_id=actions.ADD_AO_CALLBACK_ID,
            parent_metadata=parent_metadata,
        )
    else:
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text=title_text,
            callback_id=actions.ADD_AO_CALLBACK_ID,
            new_or_add="add",
            parent_metadata=parent_metadata,
        )


def handle_ao_edit_delete(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    action_id: str = safe_get(body, "actions", 0, "action_id") or ""
    ao_id = safe_convert(action_id.split("_")[1] if "_" in action_id else None, int)
    action = safe_get(body, "actions", 0, "selected_option", "value")
    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")

    ao_service = _build_ao_service()

    if action == "Edit" and ao_id is not None:
        ao = ao_service.get_ao_by_id(ao_id)
        if ao:
            build_ao_add_form(body, client, logger, context, region_record, edit_ao=ao, loading_form=True)
    elif action == "Delete" and ao_id is not None:
        ao = ao_service.get_ao_by_id(ao_id)
        ao_service.delete_ao(ao_id)
        trigger_map_revalidation(logger=logger, action="map.deleted", map_update_data=MapUpdateData(orgId=ao_id))
        post_bot_log(
            client=client,
            region_record=region_record,
            text=f":wastebasket: AO deleted: {ao.name if ao else ao_id} by <@{slack_user_id}>",
            logger=logger,
        )


# ---------------------------------------------------------------------------
# Form template (module-level, deepcopied before use)
# ---------------------------------------------------------------------------

AO_FORM = SdkBlockView(
    blocks=[
        InputBlock(
            label=PlainTextObject(text="AO Title"),
            block_id=actions.CALENDAR_ADD_AO_NAME,
            element=PlainTextInputElement(
                action_id=actions.CALENDAR_ADD_AO_NAME,
                placeholder=PlainTextObject(text="Enter the AO name"),
            ),
            optional=False,
        ),
        InputBlock(
            label=PlainTextObject(text="Description"),
            block_id=actions.CALENDAR_ADD_AO_DESCRIPTION,
            element=PlainTextInputElement(
                action_id=actions.CALENDAR_ADD_AO_DESCRIPTION,
                placeholder=PlainTextObject(text="Enter a description for the AO"),
                multiline=True,
            ),
            optional=True,
        ),
        InputBlock(
            label=PlainTextObject(text="Channel associated with this AO:"),
            block_id=actions.CALENDAR_ADD_AO_CHANNEL,
            element=ChannelSelectElement(
                action_id=actions.CALENDAR_ADD_AO_CHANNEL,
                placeholder=PlainTextObject(text="Select a channel"),
            ),
            optional=False,
        ),
        InputBlock(
            label=PlainTextObject(text="Default Location"),
            block_id=actions.CALENDAR_ADD_AO_LOCATION,
            element=StaticSelectElement(
                action_id=actions.CALENDAR_ADD_AO_LOCATION,
                placeholder=PlainTextObject(text="Select a location"),
            ),
            optional=True,
        ),
        InputBlock(
            label=PlainTextObject(text="AO Logo"),
            block_id=actions.CALENDAR_ADD_AO_LOGO,
            element=FileInputElement(
                action_id=actions.CALENDAR_ADD_AO_LOGO,
                max_files=1,
                filetypes=["png", "jpg", "heic", "bmp"],
            ),
            optional=True,
        ),
    ]
)
