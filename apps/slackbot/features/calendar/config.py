import copy
from logging import Logger

from f3_data_models.models import SlackSpace
from f3_data_models.utils import DbManager
from slack_sdk.web import WebClient
from sqlalchemy import cast, func
from sqlalchemy.dialects.postgresql import JSONB

from features.calendar import event_instance, event_tag, event_type
from utilities.constants import EVENT_TAG_COLORS
from utilities.database.orm import SlackSettings
from utilities.database.settings import calendar_settings_lock
from utilities.helper_functions import safe_convert, safe_get
from utilities.slack import actions, orm

CALENDAR_CONFIG_REPOST_CALENDAR_IMAGE = "calendar_config_repost_calendar_image"
CALENDAR_CONFIG_POST_CALENDAR_IMAGE = "calendar_config_post_calendar_image"
CALENDAR_CONFIG_CALENDAR_IMAGE_CHANNEL = "calendar_config_calendar_image_channel"
CALENDAR_CONFIG_Q_LINEUP_METHOD = "calendar_config_q_lineup_method"
CALENDAR_CONFIG_Q_LINEUP_CHANNEL = "calendar_config_q_lineup_channel"
CALENDAR_CONFIG_Q_LINEUP_DAY = "calendar_config_q_lineup_day"
CALENDAR_CONFIG_Q_LINEUP_TIME = "calendar_config_q_lineup_time"
CALENDAR_CONFIG_Q_LINEUP_UNFILLED_ONLY = "calendar_config_q_lineup_unfilled_only"
CALENDAR_CONFIG_Q_LINEUP_WEEKS = "calendar_config_q_lineup_weeks"
CALENDAR_CONFIG_GROUP_BY_OPTION = "calendar_config_group_by_option"
CALENDAR_CONFIG_OPEN_EVENT_COLOR = "calendar_config_open_event_color"
CALENDAR_CONFIG_SPECIAL_DAYS_OUT = "calendar_config_special_days_out"
CALENDAR_CONFIG_WEEKS_SHOWN = "calendar_config_weeks_shown"


def build_calendar_config_form(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    form = copy.deepcopy(CALENDAR_CONFIG_FORM)
    form.update_modal(  # TODO: add a "back to main menu" button?
        client=client,
        view_id=safe_get(body, "view", "id"),
        title_text="Calendar Settings",
        callback_id=actions.CALENDAR_CONFIG_CALLBACK_ID,
        submit_button_text="None",
    )


def build_calendar_general_config_form(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    form = copy.deepcopy(CALENDAR_CONFIG_GENERAL_FORM)
    q_lineups_time = (
        f"{str(region_record.send_q_lineups_hour_cst).zfill(2)}:00"
        if region_record.send_q_lineups_hour_cst is not None
        else "17:00"
    )
    form.set_initial_values(
        {
            CALENDAR_CONFIG_GROUP_BY_OPTION: region_record.calendar_group_by_option or "ao",
            CALENDAR_CONFIG_OPEN_EVENT_COLOR: region_record.open_event_color or "Green",
            actions.CALENDAR_CONFIG_Q_LINEUP: "yes" if region_record.send_q_lineups else "no",
            CALENDAR_CONFIG_Q_LINEUP_METHOD: region_record.send_q_lineups_method or "yes_per_ao",
            CALENDAR_CONFIG_Q_LINEUP_CHANNEL: region_record.send_q_lineups_channel,
            CALENDAR_CONFIG_POST_CALENDAR_IMAGE: "yes" if region_record.q_image_posting_enabled else "no",
            CALENDAR_CONFIG_REPOST_CALENDAR_IMAGE: "yes" if region_record.q_image_repost_on_changes else "no",
            CALENDAR_CONFIG_CALENDAR_IMAGE_CHANNEL: region_record.q_image_posting_channel,
            CALENDAR_CONFIG_Q_LINEUP_DAY: safe_convert(region_record.send_q_lineups_day, str) or "6",
            CALENDAR_CONFIG_Q_LINEUP_TIME: q_lineups_time,
            CALENDAR_CONFIG_Q_LINEUP_UNFILLED_ONLY: "yes" if region_record.send_q_lineups_unfilled_only else "no",
            CALENDAR_CONFIG_Q_LINEUP_WEEKS: safe_convert(region_record.send_q_lineups_weeks, str) or "1",
            CALENDAR_CONFIG_SPECIAL_DAYS_OUT: region_record.calendar_config_special_days_out,
            CALENDAR_CONFIG_WEEKS_SHOWN: safe_convert(region_record.calendar_weeks_shown, str) or "2",
        }
    )
    form.post_modal(
        client=client,
        trigger_id=safe_get(body, "trigger_id"),
        title_text="Calendar Settings",
        callback_id=actions.CALENDAR_CONFIG_GENERAL_CALLBACK_ID,
        new_or_add="add",
    )


def handle_calendar_config_general(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    form = copy.deepcopy(CALENDAR_CONFIG_GENERAL_FORM)
    values = form.get_selected_values(body)
    region_record.calendar_group_by_option = safe_get(values, CALENDAR_CONFIG_GROUP_BY_OPTION)
    region_record.send_q_lineups = safe_get(values, actions.CALENDAR_CONFIG_Q_LINEUP) == "yes"
    region_record.send_q_lineups_method = safe_get(values, CALENDAR_CONFIG_Q_LINEUP_METHOD)
    region_record.send_q_lineups_channel = safe_get(values, CALENDAR_CONFIG_Q_LINEUP_CHANNEL)
    region_record.q_image_posting_enabled = safe_get(values, CALENDAR_CONFIG_POST_CALENDAR_IMAGE) == "yes"
    region_record.q_image_repost_on_changes = safe_get(values, CALENDAR_CONFIG_REPOST_CALENDAR_IMAGE) == "yes"
    region_record.q_image_posting_channel = safe_get(values, CALENDAR_CONFIG_CALENDAR_IMAGE_CHANNEL)
    region_record.open_event_color = safe_get(values, CALENDAR_CONFIG_OPEN_EVENT_COLOR)
    region_record.send_q_lineups_day = safe_convert(safe_get(values, CALENDAR_CONFIG_Q_LINEUP_DAY), int)
    send_q_lineups_time = safe_convert(safe_get(values, CALENDAR_CONFIG_Q_LINEUP_TIME), str)
    region_record.send_q_lineups_hour_cst = (
        safe_convert(send_q_lineups_time.split(":")[0], int) if send_q_lineups_time else 17
    )
    region_record.send_q_lineups_unfilled_only = safe_get(values, CALENDAR_CONFIG_Q_LINEUP_UNFILLED_ONLY) == "yes"
    region_record.send_q_lineups_weeks = safe_convert(safe_get(values, CALENDAR_CONFIG_Q_LINEUP_WEEKS), int) or 1
    region_record.calendar_config_special_days_out = safe_convert(
        safe_get(values, CALENDAR_CONFIG_SPECIAL_DAYS_OUT), int
    )
    region_record.calendar_weeks_shown = safe_convert(safe_get(values, CALENDAR_CONFIG_WEEKS_SHOWN), int)
    setting_keys = (
        "calendar_group_by_option",
        "send_q_lineups",
        "send_q_lineups_method",
        "send_q_lineups_channel",
        "q_image_posting_enabled",
        "q_image_repost_on_changes",
        "q_image_posting_channel",
        "open_event_color",
        "send_q_lineups_day",
        "send_q_lineups_hour_cst",
        "send_q_lineups_unfilled_only",
        "send_q_lineups_weeks",
        "calendar_config_special_days_out",
        "calendar_weeks_shown",
    )
    patch = {key: getattr(region_record, key) for key in setting_keys}
    if not region_record.q_image_repost_on_changes:
        patch["q_image_repost_pending"] = False
    with calendar_settings_lock(region_record.org_id):
        DbManager.update_records(
            cls=SlackSpace,
            filters=[SlackSpace.team_id == region_record.team_id],
            fields={
                SlackSpace.settings: func.coalesce(SlackSpace.settings, cast({}, JSONB))
                .op("||")(
                    func.jsonb_build_object(
                        "q_image_posted_channel",
                        func.coalesce(
                            SlackSpace.settings["q_image_posted_channel"].astext,
                            SlackSpace.settings["q_image_posting_channel"].astext,
                        ),
                    )
                )
                .op("||")(cast(patch, JSONB))
            },
        )


CALENDAR_CONFIG_GENERAL_FORM = orm.BlockView(
    blocks=[
        orm.InputBlock(
            label="Send Q Lineups",
            action=actions.CALENDAR_CONFIG_Q_LINEUP,
            element=orm.RadioButtonsElement(
                options=orm.as_selector_options(
                    names=["Yes", "No"],
                    values=["yes", "no"],
                ),
                initial_value="yes",
            ),
            optional=False,
        ),
        orm.InputBlock(
            label="How should they be sent?",
            action=CALENDAR_CONFIG_Q_LINEUP_METHOD,
            element=orm.RadioButtonsElement(
                options=orm.as_selector_options(
                    names=["One Per AO", "One For All AOs"],
                    values=["yes_per_ao", "yes_for_all"],
                ),
                initial_value="yes",
            ),
            optional=True,
            hint="This setting only applies if 'Send Q Lineups' is set to 'Yes'.",
        ),
        orm.InputBlock(
            label="Region Q Lineup Channel",
            action=CALENDAR_CONFIG_Q_LINEUP_CHANNEL,
            element=orm.ChannelsSelectElement(placeholder="Select a channel"),
            optional=True,
            hint="This setting only applies if 'Send Q Lineups' is set to 'Yes' and 'How should they be sent?' is set to 'One For All AOs'.",  # noqa
        ),
        orm.InputBlock(
            label="Region Q Lineup Day",
            action=CALENDAR_CONFIG_Q_LINEUP_DAY,
            element=orm.StaticSelectElement(
                options=orm.as_selector_options(
                    names=["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
                    values=["0", "1", "2", "3", "4", "5", "6"],
                ),
                initial_value="6",
            ),
            optional=False,
        ),
        orm.InputBlock(
            label="Region Q Lineup Time (CST)",
            action=CALENDAR_CONFIG_Q_LINEUP_TIME,
            element=orm.TimepickerElement(initial_value="17:00"),
            optional=False,
            hint="These settings only applies if 'Send Q Lineups' is set to 'Yes'.",
        ),
        orm.InputBlock(
            label="Only post AO lineups with an open Q slot",
            action=CALENDAR_CONFIG_Q_LINEUP_UNFILLED_ONLY,
            element=orm.RadioButtonsElement(
                options=orm.as_selector_options(
                    names=["Yes", "No"],
                    values=["yes", "no"],
                ),
                initial_value="no",
            ),
            optional=False,
            hint="Only for 'One Per AO': skips an AO's lineup when every event in it already has a Q or is closed. Each AO can change this in its own settings.",  # noqa
        ),
        orm.InputBlock(
            label="Weeks in each AO lineup",
            action=CALENDAR_CONFIG_Q_LINEUP_WEEKS,
            element=orm.RadioButtonsElement(
                options=orm.as_selector_options(
                    names=["1 Week", "2 Weeks"],
                    values=["1", "2"],
                ),
                initial_value="1",
            ),
            optional=False,
            hint="Only for 'One Per AO'. Each AO can change this in its own settings.",
        ),
        orm.DividerBlock(),
        orm.InputBlock(
            label="Post Calendar Image",
            action=CALENDAR_CONFIG_POST_CALENDAR_IMAGE,
            element=orm.RadioButtonsElement(
                options=orm.as_selector_options(
                    names=["Yes", "No"],
                    values=["yes", "no"],
                ),
                initial_value="no",
            ),
            optional=False,
        ),
        orm.InputBlock(
            label="Repost Calendar Image on Changes",
            action=CALENDAR_CONFIG_REPOST_CALENDAR_IMAGE,
            element=orm.RadioButtonsElement(
                options=orm.as_selector_options(names=["Yes", "No (default)"], values=["yes", "no"]),
                initial_value="no",
            ),
            optional=False,
            hint=(
                "Only applies when Post Calendar Image is set to Yes. "
                "Setting this to Yes creates a new post with the updated image, at most once an hour. "
                "Setting this to No updates the image in the original post."
            ),
        ),
        orm.InputBlock(
            label="Calendar Image Channel",
            action=CALENDAR_CONFIG_CALENDAR_IMAGE_CHANNEL,
            element=orm.ChannelsSelectElement(placeholder="Select a channel"),
            optional=True,
        ),
        orm.InputBlock(
            label="Weeks to Show",
            action=CALENDAR_CONFIG_WEEKS_SHOWN,
            element=orm.RadioButtonsElement(
                options=orm.as_selector_options(
                    names=["2 Weeks", "3 Weeks"],
                    values=["2", "3"],
                ),
                initial_value="2",
            ),
            optional=False,
            hint="Number of weeks displayed on the calendar image and posted to Slack.",
        ),
        orm.InputBlock(
            label="Special Days Out",
            action=CALENDAR_CONFIG_SPECIAL_DAYS_OUT,
            element=orm.NumberInputElement(
                placeholder="Enter a number",
                min_value=0,
                is_decimal_allowed=False,
                initial_value=180,
            ),
            optional=True,
            hint=(
                "This setting controls how many days in advance special days are displayed on the calendar image. "
                "Set to 0 to disable special days."
            ),
        ),
        orm.InputBlock(
            label="Group Calendar By Option",
            action=CALENDAR_CONFIG_GROUP_BY_OPTION,
            element=orm.RadioButtonsElement(
                options=orm.as_selector_options(
                    names=["AO", "Location"],
                    values=["ao", "location"],
                ),
                initial_value="ao",
            ),
            optional=False,
            hint="This setting controls how events are grouped on calendar images and on `/f3-calendar`.",
        ),
        orm.InputBlock(
            label="Open Event Color",
            action=CALENDAR_CONFIG_OPEN_EVENT_COLOR,
            element=orm.StaticSelectElement(
                options=orm.as_selector_options(
                    names=[c for c in EVENT_TAG_COLORS.keys() if c != "Closed"],
                    values=[c for c in EVENT_TAG_COLORS.keys() if c != "Closed"],
                ),
                initial_value="Green",
            ),
            optional=False,
            hint="Color used for open events on the calendar image.",
        ),
    ]
)

CALENDAR_CONFIG_FORM = orm.BlockView(
    blocks=[
        orm.ActionsBlock(
            elements=[
                orm.ButtonElement(
                    label=":gear: General Calendar Settings",
                    action=actions.CALENDAR_CONFIG_GENERAL,
                    value="edit",
                )
            ],
        ),
        orm.SectionBlock(
            label=":round_pushpin: Manage Locations",
            action=actions.CALENDAR_MANAGE_LOCATIONS,
            element=orm.OverflowElement(
                options=orm.as_selector_options(
                    names=["Add Location", "Edit or Deactivate Locations"],
                    values=["add", "edit"],
                ),
            ),
        ),
        orm.SectionBlock(
            label=":world_map: Manage AOs",
            action=actions.CALENDAR_MANAGE_AOS,
            element=orm.OverflowElement(
                options=orm.as_selector_options(
                    names=["Add AO", "Edit or Deactivate AOs"],
                    values=["add", "edit"],
                ),
            ),
        ),
        orm.SectionBlock(
            label=":spiral_calendar_pad: Manage Series",
            action=actions.CALENDAR_MANAGE_SERIES,
            element=orm.OverflowElement(
                options=orm.as_selector_options(
                    names=["Add Series", "Edit or Deactivate Series"],
                    values=["add", "edit"],
                ),
            ),
        ),
        orm.SectionBlock(
            label=":date: Manage Single Events",
            action=event_instance.CALENDAR_MANAGE_EVENT_INSTANCE,
            element=orm.OverflowElement(
                options=orm.as_selector_options(
                    names=["Add Single Event", "Edit or Deactivate Single Events"],
                    values=["add", "edit"],
                ),
            ),
        ),
        orm.SectionBlock(
            label=":runner: Manage Event Types",
            action=event_type.CALENDAR_MANAGE_EVENT_TYPES,
            element=orm.OverflowElement(
                options=orm.as_selector_options(
                    names=["Add Event Type", "Edit or Deactivate Event Types"],
                    values=["add", "edit"],
                ),
            ),
        ),
        orm.SectionBlock(
            label=":label: Manage Event Tags",
            action=event_tag.CALENDAR_MANAGE_EVENT_TAGS,
            element=orm.OverflowElement(
                options=orm.as_selector_options(
                    names=["Add Event Tag", "Edit or Delete Event Tags"],
                    values=["add", "edit"],
                ),
            ),
        ),
    ]
)
