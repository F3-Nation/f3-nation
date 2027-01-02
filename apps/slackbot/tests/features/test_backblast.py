import copy
import datetime
import json
import logging
import os
import re
import sys
from types import SimpleNamespace
from unittest.mock import ANY, MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

import pytest
from f3_data_models.models import (
    Attendance_Type,
    EventInstance,
    Org,
    Series_Exception,
    User,
)
from slack_sdk.errors import SlackApiError

from features import backblast
from features.backblast import (
    add_custom_field_blocks,
    backblast_middleware,
    build_backblast_form,
    build_missing_backblasts_form,
    handle_backblast_post,
    handle_missing_backblasts_overflow,
    save_backblast,
)
from infrastructure.api_client.exceptions import F3ApiError
from tests import log_privacy
from utilities import helper_functions
from utilities.helper_functions import UnlinkedSlackIdentityError
from utilities.slack import actions, forms
from utilities.slack.orm import BlockView


@pytest.fixture(autouse=True)
def isolated_backblast_forms():
    with (
        patch.object(forms, "BACKBLAST_FORM", copy.deepcopy(forms.BACKBLAST_FORM)),
        patch.object(forms, "UNSCHEDULED_BACKBLAST_BLOCKS", copy.deepcopy(forms.UNSCHEDULED_BACKBLAST_BLOCKS)),
    ):
        yield


@pytest.fixture(autouse=True)
def own_region_events():
    """Every event these tests open belongs to the workspace's own region (10)."""
    with patch("features.backblast.get_event_region_id", return_value=10) as lookup:
        yield lookup


@pytest.fixture
def region_record():
    return SimpleNamespace(
        org_id=10,
        team_id="T_TEST",
        backblast_moleskin_template={
            "type": "rich_text",
            "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": "Test workout."}]}],
        },
        custom_fields={},
        email_enabled=0,
        email_option_show=0,
        default_backblast_destination="",
        backblast_destination_channel=None,
        strava_enabled=False,
        backblast_weather_enabled=None,
        workspace_name="Test Workspace",
        backblast_gloom_index_enabled=None,
    )


@pytest.fixture
def submission_body(region_record):
    selected_values = {
        actions.BACKBLAST_TITLE: {"type": "plain_text_input", "value": "Test Workout"},
        actions.BACKBLAST_DATE: {"type": "datepicker", "selected_date": "2026-10-05"},
        actions.BACKBLAST_EVENT_TYPE: {"type": "static_select", "selected_option": {"value": "12"}},
        actions.BACKBLAST_AO: {"type": "static_select", "selected_option": {"value": "20"}},
        actions.BACKBLAST_Q: {"type": "users_select", "selected_user": "U_TEST"},
        actions.BACKBLAST_PAX: {"type": "multi_users_select", "selected_users": ["U_TEST"]},
        actions.BACKBLAST_MOLESKIN: {
            "type": "rich_text_input",
            "rich_text_value": copy.deepcopy(region_record.backblast_moleskin_template),
        },
        actions.BACKBLAST_SEND_OPTIONS: {
            "type": "radio_buttons",
            "selected_option": {"value": "Save and send later"},
        },
    }
    return {
        "user": {"id": "U_TEST"},
        "view": {
            "callback_id": actions.BACKBLAST_CALLBACK_ID,
            "private_metadata": "{}",
            "blocks": [],
            "state": {"values": {action: {action: value} for action, value in selected_values.items()}},
        },
    }


@pytest.fixture
def posting_context():
    client = MagicMock()
    client.chat_update.side_effect = lambda **kwargs: {
        "channel": kwargs["channel"],
        "ts": kwargs["ts"],
        "message": {"blocks": copy.deepcopy(kwargs["blocks"])},
    }
    ao_record = SimpleNamespace(id=20, name="Test AO", meta={"slack_channel_id": "C_TEST"})
    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("utilities.helper_functions.DbManager", db_manager),
        patch(
            "features.backblast.get_user",
            return_value=SimpleNamespace(user_id=1, slack_id="U_TEST", user_name="Test PAX", avatar_url=None),
        ) as get_user,
        patch("features.backblast.upload_files_to_storage") as upload_files,
        patch("features.backblast.post_bot_log"),
        patch("features.backblast.record_cross_post"),
        patch("features.backblast.save_backblast", return_value={"eventInstanceId": 42, "meta": {}}) as save,
        patch("features.backblast.capture_backblast_weather", return_value=None) as capture_weather,
    ):
        db_manager.get.return_value = ao_record
        db_manager.find_records.return_value = []
        yield SimpleNamespace(
            client=client,
            db_manager=db_manager,
            get_user=get_user,
            upload_files=upload_files,
            ao_record=ao_record,
            save=save,
            capture_weather=capture_weather,
        )


def _saved_fields(posting_context):
    """The fields the one save call sent to the API."""
    posting_context.save.assert_called_once()
    return posting_context.save.call_args.args[0]


def _assert_no_direct_writes(db_manager):
    for operation in ("create_record", "create_records", "update_record", "update_records", "delete_records"):
        getattr(db_manager, operation).assert_not_called()


def _assert_ineligible_submission_rejected(posting_context):
    db_manager = posting_context.db_manager
    db_manager.get.assert_not_called()
    _assert_no_direct_writes(db_manager)
    posting_context.save.assert_not_called()
    posting_context.get_user.assert_not_called()
    posting_context.upload_files.assert_not_called()
    posting_context.client.chat_postMessage.assert_called_once()
    response = posting_context.client.chat_postMessage.call_args.kwargs
    assert response["channel"] == "U_TEST"
    assert "event type" in response["text"].lower()
    assert "reopen" in response["text"].lower()


def test_backblast_does_not_write_or_post_with_unlinked_member(submission_body, region_record, posting_context):
    from utilities.helper_functions import UnlinkedSlackIdentityError

    posting_context.db_manager.find_first_record.return_value = SimpleNamespace(
        id=12, is_active=True, specific_org_id=None
    )
    submission_body["view"]["state"]["values"][actions.BACKBLAST_FILE] = {
        actions.BACKBLAST_FILE: {"type": "file_input", "files": [{"id": "F_TEST"}]}
    }
    posting_context.upload_files.return_value = ([], [], [], [])
    posting_context.get_user.side_effect = UnlinkedSlackIdentityError()
    with pytest.raises(UnlinkedSlackIdentityError):
        handle_backblast_post(submission_body, posting_context.client, MagicMock(), {}, region_record)
    _assert_no_direct_writes(posting_context.db_manager)
    posting_context.save.assert_not_called()
    posting_context.upload_files.assert_not_called()
    posting_context.client.chat_postMessage.assert_not_called()


def test_backblast_selector_emits_unscheduled_event_confirmation(region_record):
    region_record.migration_date = "2020-01-01"
    event = SimpleNamespace(
        id=42,
        start_date=datetime.date(2026, 10, 5),
        org=SimpleNamespace(name="Test AO"),
        event_types=[SimpleNamespace(name="Bootcamp")],
    )
    body = {"user": {"id": "U_TEST"}, actions.LOADING_ID: "V_BACKBLAST"}
    client = MagicMock()

    with (
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
        patch("features.backblast.past_qs_awaiting_backblast", return_value=[event]) as query,
        patch("features.backblast.current_date_cst", return_value=datetime.date(2026, 10, 6)),
        patch("features.backblast.get_admin_users", return_value=[]),
        patch("features.backblast.get_aoq_users", return_value=[]),
    ):
        backblast_middleware(body, client, MagicMock(), {}, region_record)

    # The member's past Qs up to today, in this region and other regions' open events.
    query.assert_called_once_with(1, region_record.org_id, datetime.date(2026, 10, 6))
    client.views_update.assert_called_once()
    client.views_open.assert_not_called()
    assert client.views_update.call_args.kwargs["view_id"] == "V_BACKBLAST"
    view = client.views_update.call_args.kwargs["view"]
    assert view["callback_id"] == actions.BACKBLAST_SELECT_CALLBACK_ID
    buttons = [element for block in view["blocks"] for element in block.get("elements", [])]
    scheduled = next(button for button in buttons if button["action_id"] == f"{actions.BACKBLAST_FILL_BUTTON}_42")
    assert scheduled["value"] == "42"
    assert "confirm" not in scheduled
    unscheduled = next(button for button in buttons if button["action_id"] == actions.BACKBLAST_NEW_BLANK_BUTTON)
    assert unscheduled["text"]["text"] == "New Unscheduled Event"
    assert unscheduled["value"] == "New Unscheduled Event"
    assert unscheduled["confirm"] == {
        "title": {"type": "plain_text", "text": "Are you sure?"},
        "text": {
            "type": "plain_text",
            "text": (
                "This option should ONLY BE USED FOR UNSCHEDULED EVENTS that are not listed on the calendar. "
                "If this is for a normal, scheduled event, please select it from the lists above."
            ),
        },
        "confirm": {"type": "plain_text", "text": "Yes, I'm sure"},
        "deny": {"type": "plain_text", "text": "Whups, never mind"},
        "style": "danger",
    }


def test_backblast_selector_shortens_a_long_event_button(region_record):
    region_record.migration_date = "2020-01-01"
    long_event = SimpleNamespace(
        id=42,
        start_date=datetime.date(2026, 10, 5),
        org=SimpleNamespace(name="A" * 61),
        event_types=[SimpleNamespace(name="Bootcamp")],
    )
    short_event = SimpleNamespace(
        id=43,
        start_date=datetime.date(2026, 10, 4),
        org=SimpleNamespace(name="Test AO"),
        event_types=[SimpleNamespace(name="Bootcamp"), SimpleNamespace(name="Ruck")],
    )
    client = MagicMock()

    with (
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
        patch("features.backblast.past_qs_awaiting_backblast", return_value=[long_event, short_event]),
        patch("features.backblast.current_date_cst", return_value=datetime.date(2026, 10, 6)),
        patch("features.backblast.get_admin_users", return_value=[]),
        patch("features.backblast.get_aoq_users", return_value=[]),
    ):
        backblast_middleware(
            {"user": {"id": "U_TEST"}, actions.LOADING_ID: "V_BACKBLAST"}, client, MagicMock(), {}, region_record
        )

    view = client.views_update.call_args.kwargs["view"]
    buttons = {
        element["action_id"]: element["text"]["text"]
        for block in view["blocks"]
        for element in block.get("elements", [])
    }
    assert buttons[f"{actions.BACKBLAST_FILL_BUTTON}_42"] == "10/05 " + "A" * 61 + " Bootca…"
    assert buttons[f"{actions.BACKBLAST_FILL_BUTTON}_43"] == "10/04 Test AO Bootcamp / Ruck"


@pytest.mark.parametrize("update_view_id", [None, "V_BACKBLAST"])
@pytest.mark.parametrize("regional_type_active", [True, False])
def test_new_unscheduled_backblast_offers_only_active_event_types(region_record, update_view_id, regional_type_active):
    event_types = [
        SimpleNamespace(id=11, name="Bootcamp", is_active=True, specific_org_id=None),
        SimpleNamespace(id=12, name="Retired Regional Type", is_active=False, specific_org_id=10),
        SimpleNamespace(id=13, name="Regional Type", is_active=regional_type_active, specific_org_id=10),
        SimpleNamespace(id=14, name="Retired National Type", is_active=False, specific_org_id=None),
    ]
    org_record = SimpleNamespace(id=10, event_types=event_types)
    original_event_types = copy.deepcopy(event_types)
    client = MagicMock()
    body = {
        "user": {"id": "U_TEST"},
        "trigger_id": "T_TRIGGER",
        "actions": [{"action_id": actions.BACKBLAST_NEW_BLANK_BUTTON}],
    }
    if update_view_id:
        body["view"] = {"id": update_view_id}

    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
    ):
        db_manager.get.return_value = org_record
        db_manager.find_records.return_value = [SimpleNamespace(id=20, name="Test AO")]
        db_manager.find_join_records2.return_value = []

        build_backblast_form(body, client, MagicMock(), {}, region_record)

    if update_view_id:
        client.views_update.assert_called_once()
        client.views_open.assert_not_called()
        assert client.views_update.call_args.kwargs["view_id"] == update_view_id
        view = client.views_update.call_args.kwargs["view"]
    else:
        client.views_open.assert_called_once()
        client.views_update.assert_not_called()
        view = client.views_open.call_args.kwargs["view"]

    event_type_block = next(block for block in view["blocks"] if block.get("block_id") == actions.BACKBLAST_EVENT_TYPE)
    expected_options = [("11", "Bootcamp")]
    if regional_type_active:
        expected_options.append(("13", "Regional Type"))
    assert [
        (option["value"], option["text"]["text"]) for option in event_type_block["element"]["options"]
    ] == expected_options
    assert org_record.event_types == original_event_types


def test_new_unscheduled_backblast_orders_ao_and_location_options(region_record):
    client = MagicMock()
    body = {
        "user": {"id": "U_TEST"},
        "trigger_id": "T_TRIGGER",
        "actions": [{"action_id": actions.BACKBLAST_NEW_BLANK_BUTTON}],
    }
    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
    ):
        db_manager.get.return_value = SimpleNamespace(
            id=10, event_types=[SimpleNamespace(id=12, name="Bootcamp", is_active=True)]
        )
        db_manager.find_records.return_value = [
            SimpleNamespace(id=1, name="Zulu"),
            SimpleNamespace(id=2, name="alpha"),
        ]
        db_manager.find_join_records2.return_value = [
            (SimpleNamespace(id=3, name="zebra park"),),
            (SimpleNamespace(id=4, name="Alpha Park"),),
            (SimpleNamespace(id=3, name="zebra park"),),
        ]
        build_backblast_form(body, client, MagicMock(), {}, region_record)

    view = client.views_open.call_args.kwargs["view"]
    for action, expected in (
        (actions.BACKBLAST_AO, [("2", "alpha"), ("1", "Zulu")]),
        (actions.BACKBLAST_LOCATION, [("4", "Alpha Park"), ("3", "zebra park")]),
    ):
        block = next(block for block in view["blocks"] if block.get("block_id") == action)
        assert [(option["value"], option["text"]["text"]) for option in block["element"]["options"]] == expected


@pytest.mark.parametrize("update_view_id", [None, "V_BACKBLAST"])
@pytest.mark.parametrize("has_inactive_types", [False, True], ids=["empty_catalog", "all_inactive"])
def test_new_unscheduled_backblast_without_active_types_cannot_be_submitted(
    region_record, update_view_id, has_inactive_types
):
    event_types = (
        [
            SimpleNamespace(id=12, name="Retired Regional Type", is_active=False, specific_org_id=10),
            SimpleNamespace(id=14, name="Retired National Type", is_active=False, specific_org_id=None),
        ]
        if has_inactive_types
        else []
    )
    client = MagicMock()
    body = {
        "user": {"id": "U_TEST"},
        "trigger_id": "T_TRIGGER",
        "actions": [{"action_id": actions.BACKBLAST_NEW_BLANK_BUTTON}],
    }
    if update_view_id:
        body["view"] = {"id": update_view_id}

    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
    ):
        db_manager.get.return_value = SimpleNamespace(id=10, event_types=event_types)
        db_manager.find_records.return_value = [SimpleNamespace(id=20, name="Test AO")]
        db_manager.find_join_records2.return_value = []

        build_backblast_form(body, client, MagicMock(), {}, region_record)

    if update_view_id:
        client.views_update.assert_called_once()
        client.views_open.assert_not_called()
        assert client.views_update.call_args.kwargs["view_id"] == update_view_id
        view = client.views_update.call_args.kwargs["view"]
    else:
        client.views_open.assert_called_once()
        client.views_update.assert_not_called()
        view = client.views_open.call_args.kwargs["view"]

    assert "submit" not in view
    assert not any(block["type"] == "input" for block in view["blocks"])
    assert any(
        block["type"] == "section" and "no active event types" in block["text"]["text"].lower()
        for block in view["blocks"]
    )


@pytest.mark.parametrize("event_type_value", [None, "", "Default", "0", "-1"])
def test_new_unscheduled_backblast_rejects_invalid_event_type_before_side_effects(region_record, event_type_value):
    selected_option = {"value": event_type_value} if event_type_value is not None else None
    body = {
        "user": {"id": "U_TEST"},
        "view": {
            "callback_id": actions.BACKBLAST_CALLBACK_ID,
            "private_metadata": "{}",
            "blocks": [],
            "state": {
                "values": {
                    actions.BACKBLAST_EVENT_TYPE: {
                        actions.BACKBLAST_EVENT_TYPE: {"type": "static_select", "selected_option": selected_option}
                    },
                    actions.BACKBLAST_AO: {
                        actions.BACKBLAST_AO: {"type": "static_select", "selected_option": {"value": "20"}}
                    },
                }
            },
        },
    }
    client = MagicMock()

    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user") as get_user,
        patch("features.backblast.upload_files_to_storage") as upload_files,
    ):
        db_manager.get.side_effect = AssertionError("Invalid event type reached the database")

        handle_backblast_post(body, client, MagicMock(), {}, region_record)

    assert not db_manager.mock_calls
    get_user.assert_not_called()
    upload_files.assert_not_called()
    client.chat_postMessage.assert_called_once()
    assert client.chat_postMessage.call_args.kwargs["channel"] == "U_TEST"
    assert "event type" in client.chat_postMessage.call_args.kwargs["text"].lower()


def test_event_type_deactivated_after_modal_open_is_rejected(region_record, submission_body, posting_context):
    selected_type = SimpleNamespace(id=12, name="Regional Type", is_active=True, specific_org_id=10)
    db_manager = posting_context.db_manager
    db_manager.get.return_value = SimpleNamespace(id=10, event_types=[selected_type])
    db_manager.find_records.return_value = [posting_context.ao_record]
    db_manager.find_join_records2.return_value = []

    build_backblast_form(
        body={
            "user": {"id": "U_TEST"},
            "trigger_id": "T_TRIGGER",
            "actions": [{"action_id": actions.BACKBLAST_NEW_BLANK_BUTTON}],
        },
        client=posting_context.client,
        logger=MagicMock(),
        context={},
        region_record=region_record,
    )
    view = posting_context.client.views_open.call_args.kwargs["view"]
    event_type_block = next(block for block in view["blocks"] if block.get("block_id") == actions.BACKBLAST_EVENT_TYPE)
    assert event_type_block["element"]["options"][0]["value"] == "12"

    selected_type.is_active = False
    db_manager.reset_mock()
    posting_context.get_user.reset_mock()
    posting_context.client.reset_mock()
    db_manager.find_first_record.return_value = selected_type
    db_manager.get.side_effect = AssertionError("Inactive event type reached AO lookup")

    handle_backblast_post(submission_body, posting_context.client, MagicMock(), {}, region_record)

    _assert_ineligible_submission_rejected(posting_context)


@pytest.mark.parametrize("type_exists", [False, True], ids=["missing_type", "active_other_region"])
def test_new_unscheduled_backblast_rejects_ineligible_positive_id(
    region_record, submission_body, posting_context, type_exists
):
    db_manager = posting_context.db_manager
    db_manager.find_first_record.return_value = (
        SimpleNamespace(id=12, name="Other Region Type", is_active=True, specific_org_id=99) if type_exists else None
    )
    db_manager.get.side_effect = AssertionError("Ineligible event type reached AO lookup")

    handle_backblast_post(submission_body, posting_context.client, MagicMock(), {}, region_record)

    _assert_ineligible_submission_rejected(posting_context)


@pytest.mark.parametrize("specific_org_id", [10, None], ids=["regional_type", "national_type"])
def test_new_unscheduled_backblast_saves_eligible_event_type(
    region_record, submission_body, posting_context, specific_org_id
):
    db_manager = posting_context.db_manager
    db_manager.find_first_record.return_value = SimpleNamespace(
        id=12, name="Active Type", is_active=True, specific_org_id=specific_org_id
    )

    handle_backblast_post(submission_body, posting_context.client, MagicMock(), {}, region_record)

    fields = _saved_fields(posting_context)
    assert "eventInstanceId" not in fields
    assert (fields["eventTypeId"], fields["orgId"], fields["startDate"]) == (12, 20, "2026-10-05")
    assert fields["backblastTs"] is None
    _assert_no_direct_writes(db_manager)
    posting_context.capture_weather.assert_not_called()
    posting_context.client.chat_postMessage.assert_called_once()
    assert "saved but not posted yet" in posting_context.client.chat_postMessage.call_args.kwargs["text"]


def test_existing_backblast_saves_inactive_historical_event_type(region_record, submission_body, posting_context):
    historical_type = SimpleNamespace(id=12, name="Retired Regional Type", is_active=False, specific_org_id=10)
    event_record = SimpleNamespace(
        id=42,
        start_date=datetime.date(2026, 9, 30),
        org=posting_context.ao_record,
        event_types=[historical_type],
        backblast_ts=1700000000.0001,
        location_id=None,
        meta={},
    )
    original_event_types = copy.deepcopy(event_record.event_types)
    submission_body["view"]["callback_id"] = actions.BACKBLAST_EDIT_CALLBACK_ID
    submission_body["view"]["private_metadata"] = json.dumps(
        {"event_instance_id": 42, "channel_id": "C_TEST", "message_ts": "123.456"}
    )
    for action in (actions.BACKBLAST_EVENT_TYPE, actions.BACKBLAST_AO, actions.BACKBLAST_DATE):
        del submission_body["view"]["state"]["values"][action]

    def get_record(model, record_id, **kwargs):
        if model is EventInstance:
            assert record_id == event_record.id
            return event_record
        assert model is Org
        assert record_id == region_record.org_id
        return SimpleNamespace(id=10, name="Test Region")

    db_manager = posting_context.db_manager
    db_manager.get.side_effect = get_record
    db_manager.find_first_record.side_effect = AssertionError("Historical event type was revalidated")

    handle_backblast_post(submission_body, posting_context.client, MagicMock(), {}, region_record)

    db_manager.find_first_record.assert_not_called()
    _assert_no_direct_writes(db_manager)
    fields = _saved_fields(posting_context)
    assert (fields["eventInstanceId"], fields["eventTypeId"], fields["startDate"]) == (42, 12, "2026-09-30")
    posting_context.client.chat_update.assert_called_once()
    posting_context.client.chat_postMessage.assert_not_called()
    assert event_record.event_types == original_event_types


def test_existing_backblast_preserves_inactive_historical_event_type(region_record):
    historical_type = SimpleNamespace(id=12, name="Retired Regional Type", is_active=False, specific_org_id=10)
    event_types = [historical_type]
    original_event_types = copy.deepcopy(event_types)
    event_record = SimpleNamespace(
        id=42,
        name="Historical Workout",
        org=SimpleNamespace(name="Test AO"),
        start_date=datetime.date(2026, 9, 30),
        event_types=event_types,
        meta={},
        backblast_ts="123.456",
        pax_count=0,
        backblast_rich=[region_record.backblast_moleskin_template],
        backblast=None,
    )
    org_record = SimpleNamespace(id=10, event_types=[historical_type])
    client = MagicMock()

    def get_record(model, record_id, **kwargs):
        if model is EventInstance:
            assert record_id == event_record.id
            return event_record
        assert model is Org
        assert record_id == region_record.org_id
        return org_record

    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
    ):
        db_manager.get.side_effect = get_record
        db_manager.find_records.return_value = []

        build_backblast_form(
            body={
                "user": {"id": "U_TEST"},
                "actions": [{"action_id": actions.BACKBLAST_EDIT_BUTTON}],
                "view": {"id": "V_EXISTING"},
            },
            client=client,
            logger=MagicMock(),
            context={},
            region_record=region_record,
            event_instance_id=event_record.id,
        )

    client.views_update.assert_called_once()
    view = client.views_update.call_args.kwargs["view"]
    info_block = next(block for block in view["blocks"] if block.get("block_id") == actions.BACKBLAST_INFO)
    assert "*EVENT TYPE:* Retired Regional Type" in info_block["text"]["text"]
    assert view["callback_id"] == actions.BACKBLAST_EDIT_CALLBACK_ID
    assert "submit" in view
    assert event_record.event_types == original_event_types


def _post_downrange_backblast(
    submission_body,
    posting_context,
    region_record,
    monkeypatch,
    client_for_team,
    meta,
    saved_meta=None,
    region_name="Test Region",
):
    """Edit a backblast whose two PAX come from home regions (100, 200) that both accept cross-posts."""
    event_record = SimpleNamespace(
        id=42,
        start_date=datetime.date(2026, 9, 30),
        org=posting_context.ao_record,
        event_types=[SimpleNamespace(id=12, name="Bootcamp", is_active=True, specific_org_id=None)],
        backblast_ts=1700000000.0001,
        location_id=None,
        meta=meta,
    )
    submission_body["view"]["callback_id"] = actions.BACKBLAST_EDIT_CALLBACK_ID
    submission_body["view"]["private_metadata"] = json.dumps(
        {"event_instance_id": 42, "channel_id": "C_TEST", "message_ts": "123.456"}
    )
    for action in (actions.BACKBLAST_EVENT_TYPE, actions.BACKBLAST_AO, actions.BACKBLAST_DATE):
        del submission_body["view"]["state"]["values"][action]

    spaces = {
        1: SimpleNamespace(
            id=1,
            team_id="T_FIRST",
            settings={"team_id": "T_FIRST", "downrange_channel_posting": "enabled", "downrange_channel": "C_DR1"},
        ),
        2: SimpleNamespace(
            id=2,
            team_id="T_SECOND",
            settings={"team_id": "T_SECOND", "downrange_channel_posting": "enabled", "downrange_channel": "C_DR2"},
        ),
    }
    links = iter([SimpleNamespace(slack_space_id=1), SimpleNamespace(slack_space_id=2)])

    def get_record(model, record_id, **kwargs):
        if model is EventInstance:
            return event_record
        if model is Org:
            return SimpleNamespace(id=10, name=region_name)
        return spaces[record_id]

    def find_records(model, *args, **kwargs):
        # The attendee status check finds no inactive user; the home region lookup
        # finds both PAX.
        filters = args[0] if args else kwargs.get("filters", [])
        if getattr(model, "__name__", "") == "User" and not any("users.status" in str(f) for f in filters):
            return [
                SimpleNamespace(id=1, home_region_id=100, f3_name="One"),
                SimpleNamespace(id=2, home_region_id=200, f3_name="Two"),
            ]
        return []

    db_manager = posting_context.db_manager
    db_manager.get.side_effect = get_record
    db_manager.find_records.side_effect = find_records
    db_manager.find_first_record.side_effect = lambda *args, **kwargs: next(links)

    monkeypatch.setattr("features.backblast.slack_client_for_team", client_for_team)
    monkeypatch.setattr("features.backblast.find_cross_post", lambda *_args: None)
    monkeypatch.setattr("features.backblast.time.sleep", lambda seconds: None)
    posting_context.save.return_value = {"eventInstanceId": 42, "meta": saved_meta or {}}

    handle_backblast_post(submission_body, posting_context.client, MagicMock(), {}, region_record)


def test_downrange_cross_post_continues_after_a_client_lookup_error(
    region_record, submission_body, posting_context, monkeypatch
):
    second_client = MagicMock()
    second_client.chat_postMessage.return_value = {"channel": "C_DR2", "ts": "999.000"}

    def client_for_team(team_id):
        if team_id == "T_FIRST":
            raise RuntimeError("lookup failed")
        return second_client

    _post_downrange_backblast(submission_body, posting_context, region_record, monkeypatch, client_for_team, meta={})

    second_client.chat_postMessage.assert_called_once()
    assert second_client.chat_postMessage.call_args.kwargs["channel"] == "C_DR2"


def test_downrange_cross_post_leaves_out_weather_and_gmi(region_record, submission_body, posting_context, monkeypatch):
    region_record.backblast_gloom_index_enabled = True
    posting_context.capture_weather.return_value = dict(CAPTURED_WEATHER)
    downrange_client = MagicMock()
    downrange_client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}

    _post_downrange_backblast(
        submission_body,
        posting_context,
        region_record,
        monkeypatch,
        lambda team_id: downrange_client,
        meta={"weather": dict(CAPTURED_WEATHER), "gloom_misery_index": 6},
    )

    # The home region's own post carries both lines, so the cross-posts below must drop them.
    posted = _posted_text(posting_context)
    assert "*WEATHER*" in posted and "*GLOOM MISERY INDEX*" in posted
    assert downrange_client.chat_postMessage.call_count == 2
    for call in downrange_client.chat_postMessage.call_args_list:
        text = json.dumps(call.kwargs["blocks"])
        assert "weather" not in text.lower()
        assert "gloom_misery_index" not in text and "GLOOM" not in text


def test_downrange_copies_notify_no_one_and_the_regions_own_post_keeps_its_mentions(
    region_record, submission_body, posting_context, monkeypatch
):
    values = submission_body["view"]["state"]["values"]

    def type_in(action, value):
        values[action] = {action: {"type": "plain_text_input", "value": value}}

    type_in(actions.BACKBLAST_TITLE, "T <!here> @channel")
    type_in(actions.BACKBLAST_FNGS, "F <!channel>")
    type_in(actions.BACKBLAST_NONSLACK_PAX, "N <!everyone>")
    type_in(actions.BACKBLAST_COUNT, "<!here>")
    values[actions.BACKBLAST_COQ] = {actions.BACKBLAST_COQ: {"type": "multi_users_select", "selected_users": ["U_COQ"]}}
    region_record.custom_fields = {"Coupons": {"name": "Coupons", "type": "Text", "enabled": True}}
    type_in(actions.CUSTOM_FIELD_PREFIX + "Coupons", "C <!here>")
    channel, user = {"type": "broadcast", "range": "channel"}, {"type": "user", "user_id": "U_LISTED"}
    values[actions.BACKBLAST_MOLESKIN][actions.BACKBLAST_MOLESKIN]["rich_text_value"] = {
        "type": "rich_text",
        "elements": [
            {"type": "rich_text_section", "elements": [channel]},
            {
                "type": "rich_text_list",
                "style": "bullet",
                "elements": [{"type": "rich_text_section", "elements": [channel, user]}],
            },
        ],
    }
    posting_context.ao_record.name = "AO <!here>"
    posting_context.get_user.return_value.user_name = "Q & <!here>"
    downrange_client = MagicMock()
    downrange_client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}

    monkeypatch.setitem(
        helper_functions.SLACK_USERS,
        (region_record.team_id, "U_LISTED"),
        SimpleNamespace(user_name="Listed", avatar_url=None),
    )
    names_db = MagicMock()
    monkeypatch.setattr("features.calendar.other_region_preblast.DbManager", names_db)
    _post_downrange_backblast(
        submission_body,
        posting_context,
        region_record,
        monkeypatch,
        lambda team_id: downrange_client,
        meta={},
        region_name="Region <!here>",
    )

    # The copies are built after the save, where a failed lookup would show the Q an error for a saved backblast.
    names_db.find_join_records2.assert_not_called()
    own = posting_context.client.chat_update.call_args.kwargs["blocks"]
    assert "T <!here> @channel" in own[0]["text"]["text"] and "F <!channel>" in own[0]["text"]["text"]
    assert own[1]["elements"][0]["elements"] == [channel]
    assert own[1]["elements"][1]["elements"][0]["elements"] == [channel, user]

    assert downrange_client.chat_postMessage.call_count == 2
    for call in downrange_client.chat_postMessage.call_args_list:
        header = call.kwargs["blocks"][0]["text"]["text"]
        assert header.split("\n") == [
            ":airplane: *Downrange! T &lt;!here&gt; @\u2060channel*",
            "*DATE*: 2026-09-30",
            "*REGION*: Region &lt;!here&gt;",
            "*AO*: AO &lt;!here&gt;",
            "*Q*: Q &amp; &lt;!here&gt;, Q &amp; &lt;!here&gt;",
            "*PAX*: Q &amp; &lt;!here&gt;, N &lt;!everyone&gt;, F &lt;!channel&gt;",
            "*FNGs*: 1 F &lt;!channel&gt;",
            "*COUNT*: &lt;!here&gt;",
            "*Coupons*: C &lt;!here&gt;",
        ]
        assert call.kwargs["text"] == header
        as_text = {"type": "text", "text": "@channel"}
        moleskin = call.kwargs["blocks"][1]["elements"]
        assert moleskin[0]["elements"] == [as_text]
        assert moleskin[1]["elements"][0]["elements"] == [as_text, {"type": "text", "text": "@Listed"}]
        assert "<!" not in json.dumps(call.kwargs["blocks"])
        # Slack shows the poster's name as typed, so it is not escaped.
        assert call.kwargs["username"] == "Q & <!here> (via F3 Nation)"


def test_each_downrange_copy_is_recorded_without_writing_the_event(
    region_record, submission_body, posting_context, monkeypatch
):
    downrange_client = MagicMock()
    downrange_client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}
    record = MagicMock()
    monkeypatch.setattr("features.backblast.record_cross_post", record)

    _post_downrange_backblast(
        submission_body,
        posting_context,
        region_record,
        monkeypatch,
        lambda team_id: downrange_client,
        meta={},
    )

    assert sorted(call.args for call in record.call_args_list) == [
        (42, 1, "C_DR1", "999.000"),
        (42, 2, "C_DR2", "999.000"),
    ]
    posting_context.db_manager.update_record.assert_not_called()


def test_backblast_form_prefills_q_and_co_q_from_attendance_type(region_record):
    event_record = SimpleNamespace(
        id=42,
        name="Workout",
        org=SimpleNamespace(name="Test AO"),
        start_date=datetime.date(2026, 9, 30),
        event_types=[SimpleNamespace(id=12, name="Bootcamp", is_active=True, specific_org_id=None)],
        meta={},
        backblast_ts=None,
        pax_count=None,
        backblast_rich=None,
        backblast=None,
    )

    def attendance(slack_id, attendance_type):
        return MagicMock(
            attendance_type=attendance_type,
            slack_users=[SimpleNamespace(slack_id=slack_id, slack_team_id=region_record.team_id)],
        )

    client = MagicMock()
    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
    ):
        db_manager.get.side_effect = lambda model, *_a, **_k: (
            event_record if model is EventInstance else SimpleNamespace(id=10, event_types=[])
        )
        db_manager.find_records.return_value = [
            attendance("U_PAX", Attendance_Type.pax),
            attendance("U_COQ", Attendance_Type.co_q),
            attendance("U_Q", Attendance_Type.q),
        ]

        build_backblast_form(
            body={"user": {"id": "U_PAX"}, "actions": [{"action_id": actions.BACKBLAST_EDIT_BUTTON}]},
            client=client,
            logger=MagicMock(),
            context={},
            region_record=region_record,
            event_instance_id=event_record.id,
        )

    view = (client.views_update.call_args or client.views_open.call_args).kwargs["view"]
    elements = {block["block_id"]: block.get("element", {}) for block in view["blocks"] if block.get("block_id")}
    assert elements[actions.BACKBLAST_Q].get("initial_user") == "U_Q"
    assert elements[actions.BACKBLAST_COQ].get("initial_users") == ["U_COQ"]


@pytest.mark.parametrize("action_id", [actions.BACKBLAST_FILL_SELECT, f"{actions.BACKBLAST_FILL_BUTTON}_42"])
def test_another_regions_event_from_the_picker_opens_the_form_that_posts_there(
    region_record, own_region_events, action_id
):
    own_region_events.return_value = 200
    client = MagicMock()
    body = {
        "user": {"id": "U_Q"},
        actions.LOADING_ID: "V_LOADING",
        "actions": [{"action_id": action_id, "value": "42", "selected_option": {"value": "42"}}],
    }
    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
        patch("features.calendar.other_region_backblast.open_other_region_backblast_form") as open_form,
    ):
        db_manager.get.return_value = SimpleNamespace(backblast_ts=None)
        build_backblast_form(body, client, MagicMock(), {}, region_record)

    open_form.assert_called_once_with(body, client, ANY, region_record, 42, update_view_id="V_LOADING")
    db_manager.find_records.assert_not_called()
    client.views_update.assert_not_called()


def test_a_posted_foreign_event_picked_from_the_picker_gets_the_already_posted_notice(region_record, own_region_events):
    own_region_events.return_value = 200
    body = {
        "user": {"id": "U_Q"},
        actions.LOADING_ID: "V_LOADING",
        "actions": [{"action_id": actions.BACKBLAST_FILL_SELECT, "selected_option": {"value": "42"}}],
    }
    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
        patch("features.calendar.other_region_backblast.open_other_region_backblast_form") as open_form,
    ):
        db_manager.get.return_value = SimpleNamespace(backblast_ts=1700000000.0001)
        build_backblast_form(body, MagicMock(), MagicMock(), {}, region_record)

    # The foreign form refuses a posted backblast with its notice.
    open_form.assert_called_once()


def test_a_posted_backblast_from_a_moved_ao_opens_the_regular_edit_form(region_record, own_region_events):
    # The AO now belongs to region 200, but its backblast was posted here, so this region edits it here.
    own_region_events.return_value = 200
    region_record.editing_locked = 0
    event_record = SimpleNamespace(
        id=42,
        name="Workout",
        org=SimpleNamespace(name="Test AO"),
        start_date=datetime.date(2026, 9, 30),
        event_types=[SimpleNamespace(id=12, name="Bootcamp", is_active=True, specific_org_id=None)],
        meta={},
        backblast_ts=1700000000.0001,
        pax_count=3,
        backblast_rich=[{"type": "rich_text", "elements": []}],
        backblast=None,
    )
    body = {
        "user": {"id": "U_ADMIN"},
        actions.LOADING_ID: "V_LOADING",
        "actions": [{"action_id": actions.BACKBLAST_EDIT_BUTTON, "value": "{}"}],
        "message": {"metadata": {"event_payload": {"event_instance_id": 42}}},
        "container": {"channel_id": "C_TEST", "message_ts": "123.456"},
    }
    client = MagicMock()
    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
        patch("features.backblast.get_admin_users", return_value=[]),
        patch("features.backblast.get_aoq_users", return_value=[]),
        patch("features.calendar.other_region_backblast.open_other_region_backblast_form") as open_form,
    ):
        db_manager.get.side_effect = lambda model, *_a, **_k: (
            event_record if model is EventInstance else SimpleNamespace(id=10, event_types=[])
        )
        db_manager.find_records.return_value = []
        backblast.handle_backblast_edit_button(body, client, MagicMock(), {}, region_record)

    open_form.assert_not_called()
    view = client.views_update.call_args.kwargs["view"]
    assert view["callback_id"] == actions.BACKBLAST_EDIT_CALLBACK_ID


def test_notify_q_on_an_event_closed_since_the_list_tells_the_admin_and_logs_the_skip(caplog):
    """Redrawing alone leaves Notify Q looking like it did nothing. Dropping the DM or the log fails this."""
    event = SimpleNamespace(
        id=100,
        org_id=11,
        series_exception=Series_Exception.closed,
        org=SimpleNamespace(name="AO"),
        start_date=datetime.date(2026, 12, 1),
        event_types=[],
    )
    client = MagicMock()
    logger = logging.getLogger("tests.missing_backblast_closed")
    body = {
        "user": {"id": "U_ADMIN"},
        "view": {"id": "V1"},
        "actions": [
            {
                "action_id": f"{actions.MISSING_BACKBLASTS_EVENT}_100",
                "selected_option": {"value": "Notify Q"},
            }
        ],
    }

    with (
        patch("features.backblast.DbManager.get", return_value=event),
        patch("features.backblast.build_missing_backblasts_form") as redraw,
        caplog.at_level(logging.WARNING, logger="tests.missing_backblast_closed"),
    ):
        handle_missing_backblasts_overflow(body, client, logger, {}, SimpleNamespace(team_id="T123", org_id=1))

    client.chat_postMessage.assert_called_once_with(
        channel="U_ADMIN",
        text="That event was closed, so no reminder was sent.",
    )
    redraw.assert_called_once()
    assert redraw.call_args.kwargs["notice"] is None
    (record,) = [r for r in caplog.records if "notify_skipped_closed" in r.getMessage()]
    assert record.json_fields["event"] == "slack.missing_backblasts.notify_skipped_closed"
    assert (record.json_fields["event_id"], record.json_fields["team_id"], record.json_fields["org_id"]) == (
        100,
        "T123",
        11,
    )


def test_notify_q_on_a_closed_event_shows_the_notice_in_the_modal_when_the_dm_fails():
    """A failed DM must not bring back the silent redraw. Dropping the modal notice fails this."""
    event = SimpleNamespace(
        id=100,
        org_id=11,
        series_exception=Series_Exception.closed,
        org=SimpleNamespace(name="AO"),
        start_date=datetime.date(2026, 12, 1),
        event_types=[],
    )
    client = MagicMock()
    client.chat_postMessage.side_effect = RuntimeError("channel_not_found")
    body = {
        "user": {"id": "U_ADMIN"},
        "view": {"id": "V1"},
        "actions": [
            {
                "action_id": f"{actions.MISSING_BACKBLASTS_EVENT}_100",
                "selected_option": {"value": "Notify Q"},
            }
        ],
    }

    with (
        patch("features.backblast.DbManager.get", return_value=event),
        patch("features.backblast.DbManager.find_records") as find_records,
        patch("features.backblast.build_missing_backblasts_form") as redraw,
    ):
        handle_missing_backblasts_overflow(
            body, client, logging.getLogger("tests.notice_failed"), {}, SimpleNamespace(team_id="T123", org_id=1)
        )

    assert redraw.call_args.kwargs["notice"] == "That event was closed, so no reminder was sent."
    assert redraw.call_args.kwargs["update_view_id"] == "V1"
    # The early return still keeps the Q from being reminded.
    find_records.assert_not_called()
    client.chat_postMessage.assert_called_once()


def _remove_from_list(api, *, admin_id=1, site_q_ids=()):
    """User 1 of region 1 taps Remove from List on event 100.

    Returns `(redraw, error)`: the patched redraw of the list, and the `F3ApiError` the handler raised, or `None`.
    """
    body = {
        "user": {"id": "U_ADMIN"},
        "view": {"id": "V1"},
        "actions": [
            {
                "action_id": f"{actions.MISSING_BACKBLASTS_EVENT}_100",
                "selected_option": {"value": "Remove from List"},
            }
        ],
    }
    redraw = MagicMock()
    event = SimpleNamespace(org_id=20, org=SimpleNamespace(parent_id=1))
    with (
        patch("features.backblast.get_f3_api_client", return_value=api),
        patch("features.backblast.build_missing_backblasts_form", redraw),
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
        patch("features.backblast.get_admin_users", return_value=[(SimpleNamespace(id=admin_id),)]),
        patch("features.backblast.get_aoq_users", return_value=[SimpleNamespace(id=i) for i in site_q_ids]),
        patch("features.backblast.DbManager.find_first_record", return_value=event),
    ):
        try:
            handle_missing_backblasts_overflow(
                body, MagicMock(), MagicMock(), {}, SimpleNamespace(team_id="T123", org_id=1)
            )
        except F3ApiError as error:
            return redraw, error
    return redraw, None


def test_remove_from_list_saves_the_dismissal_and_redraws_the_list():
    api = MagicMock()
    api.post.return_value = {"eventInstanceId": 100, "kind": "removed_from_list"}

    redraw, error = _remove_from_list(api)

    assert error is None
    api.post.assert_called_once_with(
        "/v1/event-instance/id/100/backblast-dismissal", json={"kind": "removed_from_list"}
    )
    assert redraw.call_args.kwargs["update_view_id"] == "V1"


def test_remove_from_list_raises_and_leaves_the_list_when_the_save_fails():
    """The error reaches the shared handler, which tells the admin."""
    api = MagicMock()
    api.post.side_effect = F3ApiError(500, "down")

    redraw, error = _remove_from_list(api)

    assert error.status_code == 500
    redraw.assert_not_called()


def test_remove_from_list_saves_for_a_site_q_who_is_not_an_admin():
    api = MagicMock()
    api.post.return_value = {"eventInstanceId": 100, "kind": "removed_from_list"}

    _, error = _remove_from_list(api, admin_id=2, site_q_ids=[1])

    assert error is None
    api.post.assert_called_once_with(
        "/v1/event-instance/id/100/backblast-dismissal", json={"kind": "removed_from_list"}
    )


def test_remove_from_list_refuses_someone_who_lost_their_role_since_the_list_was_drawn():
    api = MagicMock()

    redraw, error = _remove_from_list(api, admin_id=2)

    assert error is None
    api.post.assert_not_called()
    redraw.assert_called_once()
    assert redraw.call_args.kwargs == {
        "update_view_id": "V1",
        "notice": "Only region admins and Site Qs can remove a workout from this list.",
    }


def test_missing_backblasts_form_shows_a_notice_under_the_header():
    """The notice is the only explanation the admin gets when the DM failed. Dropping the block fails this."""
    client = MagicMock()
    with (
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
        patch("features.backblast.get_admin_users", return_value=[(SimpleNamespace(id=1),)]),
        patch("features.backblast.get_aoq_users", return_value=[]),
        patch("features.backblast.DbManager.find_records", return_value=[]),
        patch("features.backblast.missing_backblasts_query", return_value=[]),
    ):
        build_missing_backblasts_form(
            {"user": {"id": "U_ADMIN"}},
            client,
            MagicMock(),
            {},
            SimpleNamespace(team_id="T123", org_id=1),
            update_view_id="V1",
            notice="That event was closed, so no reminder was sent.",
        )

    blocks = client.views_update.call_args.kwargs["view"]["blocks"]
    assert blocks[0]["type"] == "header"
    assert blocks[1]["type"] == "section"
    assert blocks[1]["text"]["text"] == ":warning: That event was closed, so no reminder was sent."


def test_missing_backblasts_form_shortens_a_long_ao_name_in_the_filter():
    """Slack rejects the whole window when one AO name is over 75 characters, so no backblast could be managed."""
    client = MagicMock()
    aos = [SimpleNamespace(id=7, name="A" * 76), SimpleNamespace(id=8, name="Short AO")]
    with (
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
        patch("features.backblast.get_admin_users", return_value=[(SimpleNamespace(id=1),)]),
        patch("features.backblast.get_aoq_users", return_value=[]),
        patch("features.backblast.DbManager.find_records", return_value=aos),
        patch("features.backblast.missing_backblasts_query", return_value=[]),
    ):
        build_missing_backblasts_form(
            {"user": {"id": "U_ADMIN"}},
            client,
            MagicMock(),
            {},
            SimpleNamespace(team_id="T123", org_id=1),
            update_view_id="V1",
        )

    blocks = client.views_update.call_args.kwargs["view"]["blocks"]
    ao_filter = next(b for b in blocks if b.get("block_id") == actions.MISSING_BACKBLASTS_AO_FILTER)
    assert [(o["text"]["text"], o["value"]) for o in ao_filter["element"]["options"]] == [
        ("A" * 74 + "…", "7"),
        ("Short AO", "8"),
    ]


CAPTURED_WEATHER = {
    "status": "captured",
    "source": "nws",
    "station_id": "KCLT",
    "observed_at": "2026-10-05T10:51:00Z",
    "temperature_f": 28.0,
    "description": "Light Snow",
    "precipitation_last_hour_in": 0.02,
}


def _post_scheduled_backblast(
    submission_body,
    posting_context,
    region_record,
    *,
    meta=None,
    edit=False,
    send="Send now",
    logger=None,
    saves=True,
    attachments=None,
):
    """Submit a backblast for a scheduled event with one Slack PAX, and return the fields saved.

    With `saves` false the submission is expected to stop before saving, and None is returned.
    """
    event_record = SimpleNamespace(
        id=42,
        start_date=datetime.date(2026, 10, 5),
        start_time="0530",
        org=posting_context.ao_record,
        event_types=[SimpleNamespace(id=12, name="Bootcamp", is_active=True, specific_org_id=None)],
        backblast_ts=1700000000.0001 if edit else None,
        location_id=7,
        meta=meta if meta is not None else {},
    )
    submission_body["view"]["callback_id"] = (
        actions.BACKBLAST_EDIT_CALLBACK_ID if edit else actions.BACKBLAST_CALLBACK_ID
    )
    submission_body["view"]["private_metadata"] = json.dumps(
        {"event_instance_id": 42, "channel_id": "C_TEST", "message_ts": "123.456", **(attachments or {})}
    )
    values = submission_body["view"]["state"]["values"]
    for action in (actions.BACKBLAST_EVENT_TYPE, actions.BACKBLAST_AO, actions.BACKBLAST_DATE):
        del values[action]
    values[actions.BACKBLAST_SEND_OPTIONS][actions.BACKBLAST_SEND_OPTIONS]["selected_option"] = {"value": send}

    def get_record(model, record_id, **kwargs):
        if model is EventInstance:
            return event_record
        return SimpleNamespace(id=10, name="Test Region")

    posting_context.db_manager.get.side_effect = get_record
    posting_context.client.chat_postMessage.return_value = {
        "channel": "C_TEST",
        "ts": "999.000",
        "message": {"blocks": [{}, {}]},
    }
    handle_backblast_post(submission_body, posting_context.client, logger or MagicMock(), {}, region_record)

    _assert_no_direct_writes(posting_context.db_manager)
    if not saves:
        posting_context.save.assert_not_called()
        return None
    return _saved_fields(posting_context)


def _posted_text(posting_context):
    call = posting_context.client.chat_update.call_args or posting_context.client.chat_postMessage.call_args
    return call.kwargs["blocks"][0]["text"]["text"]


def test_first_backblast_shows_the_weather_the_api_captured(submission_body, posting_context, region_record):
    logger = MagicMock()
    region_record.backblast_gloom_index_enabled = True
    posting_context.capture_weather.return_value = dict(CAPTURED_WEATHER)

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record, logger=logger)

    posting_context.capture_weather.assert_called_once_with(42, 7, logger)
    posted = _posted_text(posting_context)
    assert '*COUNT*: 1\n*WEATHER*: 🌨️ 28°F, Light Snow, 0.02" precip\n*GLOOM MISERY INDEX*: 🥶 5' in posted
    assert 'COUNT: 1\nWEATHER: 🌨️ 28°F, Light Snow, 0.02" precip\nGLOOM MISERY INDEX: 🥶 5\n' in fields["backblast"]
    # The API keeps the reading and works out the GMI itself.
    assert "weather" not in fields["meta"] and "gloom_misery_index" not in fields["meta"]


@pytest.mark.parametrize("gloom_index_enabled", [None, False], ids=["unset", "off"])
def test_weather_without_the_gloom_index_by_default(
    submission_body, posting_context, region_record, gloom_index_enabled
):
    region_record.backblast_gloom_index_enabled = gloom_index_enabled
    posting_context.capture_weather.return_value = dict(CAPTURED_WEATHER)

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record)

    posted = _posted_text(posting_context)
    assert '*WEATHER*: 🌨️ 28°F, Light Snow, 0.02" precip' in posted
    assert "GLOOM" not in posted
    assert 'WEATHER: 🌨️ 28°F, Light Snow, 0.02" precip' in fields["backblast"]
    assert "GLOOM" not in fields["backblast"]


def test_save_and_send_later_shows_weather(submission_body, posting_context, region_record):
    posting_context.capture_weather.return_value = dict(CAPTURED_WEATHER)

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record, send="Save and send later")

    posting_context.capture_weather.assert_called_once()
    assert "WEATHER: 🌨️ 28°F" in fields["backblast"]


def test_edit_shows_the_gmi_for_the_new_count(submission_body, posting_context, region_record):
    submission_body["view"]["state"]["values"][actions.BACKBLAST_COUNT] = {
        actions.BACKBLAST_COUNT: {"type": "number_input", "value": "6"}
    }
    region_record.backblast_gloom_index_enabled = True
    posting_context.capture_weather.return_value = dict(CAPTURED_WEATHER)

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    assert fields["paxCount"] == 6
    assert "*GLOOM MISERY INDEX*: 🥶 10" in _posted_text(posting_context)


@pytest.mark.parametrize("reading", [None, {"status": "unavailable"}], ids=["none", "unavailable"])
def test_no_weather_lines_without_a_captured_reading(submission_body, posting_context, region_record, reading):
    posting_context.capture_weather.return_value = reading

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert "WEATHER" not in fields["backblast"]
    assert "WEATHER" not in _posted_text(posting_context)


def test_weather_setting_off_hides_lines(submission_body, posting_context, region_record):
    region_record.backblast_weather_enabled = False
    region_record.backblast_gloom_index_enabled = True
    posting_context.capture_weather.return_value = dict(CAPTURED_WEATHER)

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record)

    posting_context.capture_weather.assert_called_once()
    assert "WEATHER" not in fields["backblast"] and "GLOOM" not in fields["backblast"]
    posted = _posted_text(posting_context)
    assert "WEATHER" not in posted and "GLOOM" not in posted


def test_weather_lines_give_way_when_the_post_would_exceed_slacks_limit(
    submission_body, posting_context, region_record, monkeypatch
):
    # A limit the header alone fits under but the weather lines would push it past.
    monkeypatch.setattr("features.backblast.SLACK_SECTION_TEXT_LIMIT", 150)
    region_record.backblast_gloom_index_enabled = True
    posting_context.capture_weather.return_value = dict(CAPTURED_WEATHER)

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record)

    posted = _posted_text(posting_context)
    assert "WEATHER" not in posted and "GLOOM" not in posted
    assert "*COUNT*: 1" in posted
    assert "WEATHER: 🌨️ 28°F" in fields["backblast"]


def test_gmi_uses_the_air_temperature(submission_body, posting_context, region_record):
    region_record.backblast_gloom_index_enabled = True
    posting_context.capture_weather.return_value = {**CAPTURED_WEATHER, "temperature_f": 30.0, "feels_like_f": 19.0}

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert "GLOOM MISERY INDEX: 🥶 3\n" in fields["backblast"]


@pytest.mark.parametrize("send", ["Send now", "Save and send later"])
def test_scheduled_save_marks_submitted_custom_fields_including_clears(
    submission_body, posting_context, region_record, send
):
    region_record.custom_fields = {
        name: {"name": name, "type": "Text", "enabled": True} for name in ("Notes", "Route", "Not shown")
    }
    values = submission_body["view"]["state"]["values"]
    for name, value in (("Notes", "Hills"), ("Route", None)):
        action = actions.CUSTOM_FIELD_PREFIX + name
        values[action] = {action: {"type": "plain_text_input", "value": value}}
    values[actions.BACKBLAST_OPTIONS] = {actions.BACKBLAST_OPTIONS: {"type": "checkboxes", "selected_options": []}}

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record, send=send)

    assert fields["meta"] == {"Notes": "Hills"}
    assert set(fields["formMetaKeys"]) == {"Notes", "Route", "exclude_from_pax_vault"}


@pytest.mark.parametrize("stored", ["3", "3.5"])
def test_saving_an_untouched_number_field_keeps_its_stored_value(
    submission_body, posting_context, region_record, stored
):
    region_record.custom_fields = {"Miles": {"name": "Miles", "type": "Number", "enabled": True}}
    action = actions.CUSTOM_FIELD_PREFIX + "Miles"
    form = add_custom_field_blocks(BlockView(blocks=[]), region_record, MagicMock(), initial_values={"Miles": stored})
    prefilled = form.as_form_field()[0]["element"]["initial_value"]
    submission_body["view"]["state"]["values"][action] = {action: {"type": "number_input", "value": prefilled}}

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    assert fields["meta"] == {"Miles": stored}
    assert f"*Miles*: {stored}" in _posted_text(posting_context).splitlines()


def test_field_disabled_while_the_modal_is_open_keeps_its_stored_value(submission_body, posting_context, region_record):
    region_record.custom_fields = {"Route": {"name": "Route", "type": "Text", "enabled": False}}
    action = actions.CUSTOM_FIELD_PREFIX + "Route"
    submission_body["view"]["state"]["values"][action] = {action: {"type": "plain_text_input", "value": "River loop"}}

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    # Listing the key without a value would tell the API to clear it.
    assert "Route" not in fields["formMetaKeys"]


@pytest.mark.parametrize("upload", ["none", "failed", "saved"])
def test_edit_writes_only_newly_uploaded_photos(submission_body, posting_context, region_record, upload):
    if upload != "none":
        submission_body["view"]["state"]["values"][actions.BACKBLAST_FILE] = {
            actions.BACKBLAST_FILE: {"type": "file_input", "files": [{"id": "F_NEW"}]}
        }
        posting_context.upload_files.return_value = (
            (["new"], [], ["F_NEW"], []) if upload == "saved" else ([], [], [], [])
        )

    fields = _post_scheduled_backblast(
        submission_body,
        posting_context,
        region_record,
        edit=True,
        attachments={actions.BACKBLAST_FILE: ["old"], "files": ["old"], "file_ids": ["F_OLD"]},
    )

    expected = {"files": ["new"], "file_ids": ["F_NEW"]} if upload == "saved" else {}
    assert set(fields["formMetaKeys"]) == set(expected)
    assert fields["meta"] == expected


def test_custom_fields_cannot_edit_photos_or_cross_posts(submission_body, posting_context, region_record):
    for name, value in (("files", "text"), ("file_ids", None), ("downrange_posts", "text")):
        region_record.custom_fields[name] = {"name": name, "type": "Text", "enabled": True}
        action = actions.CUSTOM_FIELD_PREFIX + name
        submission_body["view"]["state"]["values"][action] = {action: {"type": "plain_text_input", "value": value}}

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    assert fields["formMetaKeys"] == []


@pytest.mark.parametrize("edit", [False, True])
def test_scheduled_save_omits_copied_schedule_ids(submission_body, posting_context, region_record, edit):
    posting_context.save.side_effect = save_backblast
    with patch("features.backblast.get_f3_api_client") as api:
        api.return_value.post.return_value = {"eventInstanceId": 42, "meta": {}}
        _post_scheduled_backblast(submission_body, posting_context, region_record, edit=edit)

    sent = api.return_value.post.call_args.kwargs["json"]
    assert sent["eventInstanceId"] == 42
    assert sent["expectedOrgId"] == 20
    assert not {"orgId", "eventTypeId", "locationId"} & sent.keys()


@pytest.mark.parametrize("edit, send", [(False, "Send now"), (True, "Send now"), (False, "Save and send later")])
def test_moved_workout_refusal_removes_only_a_new_post(submission_body, posting_context, region_record, edit, send):
    posting_context.save.side_effect = save_backblast
    with patch("features.backblast.get_f3_api_client") as api:
        api.return_value.post.side_effect = F3ApiError(409, json.dumps({"message": "Workout moved. Reload it."}))
        _post_scheduled_backblast(submission_body, posting_context, region_record, edit=edit, send=send)

    assert api.return_value.post.call_args.kwargs["json"]["expectedOrgId"] == 20
    assert "Workout moved. Reload it" in posting_context.client.chat_postMessage.call_args.kwargs["text"]
    if edit or send == "Save and send later":
        posting_context.client.chat_delete.assert_not_called()
    else:
        posting_context.client.chat_delete.assert_called_once_with(channel="C_TEST", ts="999.000")


def test_posted_backblast_saves_its_slack_message(submission_body, posting_context, region_record):
    fields = _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert fields["backblastTs"] == 999.0
    assert fields["locationId"] == 7
    assert (fields["eventInstanceId"], fields["eventTypeId"], fields["orgId"]) == (42, 12, 20)
    assert fields["name"] == "Test Workout"


def test_a_failed_save_takes_down_the_new_post_and_reports_the_reason(submission_body, posting_context, region_record):
    posting_context.save.side_effect = F3ApiError(400, json.dumps({"message": "Every attendee must be an active user"}))
    logger = MagicMock()

    _post_scheduled_backblast(submission_body, posting_context, region_record, logger=logger)

    logger.warning.assert_any_call(
        "slack.backblast.save_refused",
        extra={
            "json_fields": {
                "event_instance_id": 42,
                "org_id": None,
                "status": 400,
                "cause": None,
                "reason": "Every attendee must be an active user",
            }
        },
    )

    posting_context.client.chat_delete.assert_called_once_with(channel="C_TEST", ts="999.000")
    error = posting_context.client.chat_postMessage.call_args.kwargs
    assert error["channel"] == "U_TEST"
    assert error["text"] == (
        "Your backblast could not be saved: Every attendee must be an active user. "
        "It has been removed from Slack. Please try again."
    )


def test_refused_unscheduled_save_logs_the_selected_org(region_record, submission_body, posting_context):
    posting_context.db_manager.find_first_record.return_value = SimpleNamespace(
        id=12, name="Active Type", is_active=True, specific_org_id=None
    )
    posting_context.save.side_effect = F3ApiError(400, json.dumps({"message": "Refused"}))
    logger = MagicMock()

    handle_backblast_post(submission_body, posting_context.client, logger, {}, region_record)

    fields = logger.warning.call_args.kwargs["extra"]["json_fields"]
    assert fields["event_instance_id"] is None
    assert fields["org_id"] == 20


def test_an_inactive_attendee_is_named_and_nothing_is_posted(submission_body, posting_context, region_record):
    def find_records(model, filters=None, **kwargs):
        return [SimpleNamespace(id=1, f3_name="Old Name")] if model is User else []

    posting_context.db_manager.find_records.side_effect = find_records

    _post_scheduled_backblast(submission_body, posting_context, region_record, saves=False)

    posting_context.capture_weather.assert_not_called()
    posting_context.client.chat_update.assert_not_called()
    [error] = [
        call.kwargs
        for call in posting_context.client.chat_postMessage.call_args_list
        if call.kwargs["channel"] == "U_TEST"
    ]
    assert error["text"] == (
        "Your backblast was not posted: these attendees' F3 accounts are inactive: Test PAX. "
        "Remove them from the backblast, or have them reactivate their account, then try again."
    )
    assert all(
        call.kwargs.get("channel") != "C_TEST" for call in posting_context.client.chat_postMessage.call_args_list
    )


def test_a_refused_edit_says_the_message_shows_unsaved_changes(submission_body, posting_context, region_record):
    posting_context.save.side_effect = F3ApiError(400, json.dumps({"message": "Location is not active"}))

    _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    posting_context.client.chat_delete.assert_not_called()
    assert posting_context.client.chat_postMessage.call_args.kwargs["text"] == (
        "Your backblast could not be saved: Location is not active. "
        "The posted message shows your changes, but they were not saved. Please try again."
    )


@pytest.mark.parametrize("status", [0, 500, 502], ids=["no_answer", "server_error", "bad_gateway"])
@pytest.mark.parametrize("edit", [False, True], ids=["new_post", "edit"])
def test_an_unknown_save_outcome_keeps_the_post_and_warns_against_saving_twice(
    submission_body, posting_context, region_record, status, edit
):
    posting_context.save.side_effect = F3ApiError(status, "timed out")

    _post_scheduled_backblast(submission_body, posting_context, region_record, edit=edit)

    posting_context.client.chat_delete.assert_not_called()
    assert posting_context.client.chat_postMessage.call_args.kwargs["text"] == (
        "We couldn't confirm that your backblast was saved. "
        "Check the event before trying again, so it isn't saved twice."
    )


def test_a_failed_save_later_reports_an_error_and_sends_no_confirmation(
    submission_body, posting_context, region_record
):
    posting_context.save.side_effect = F3ApiError(400, json.dumps({"message": "Event instance not found"}))

    _post_scheduled_backblast(submission_body, posting_context, region_record, send="Save and send later")

    [message] = posting_context.client.chat_postMessage.call_args_list
    assert message.kwargs["text"] == "Your backblast could not be saved: Event instance not found. Please try again."


@pytest.mark.parametrize("saved", [True, False], ids=["saved", "save_failed"])
def test_email_goes_out_only_after_a_successful_save(submission_body, posting_context, region_record, saved):
    region_record.email_enabled = 1
    if not saved:
        posting_context.save.side_effect = F3ApiError(400, json.dumps({"message": "Refused"}))

    with (
        patch("features.backblast.sendmail") as sendmail,
        patch.dict(os.environ, {"PASSWORD_ENCRYPT_KEY": "unused"}),
        patch("features.backblast.Fernet"),
    ):
        region_record.email_password = "secret"
        region_record.postie_format = False
        region_record.email_server = region_record.email_user = region_record.email_to = "unused"
        region_record.email_server_port = 587
        _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert sendmail.send.call_count == (1 if saved else 0)


def test_an_edit_button_that_cannot_get_the_new_id_is_reported_and_the_post_is_logged(
    region_record, submission_body, posting_context
):
    posting_context.db_manager.find_first_record.return_value = SimpleNamespace(
        id=12, name="Active Type", is_active=True, specific_org_id=None
    )
    values = submission_body["view"]["state"]["values"]
    values[actions.BACKBLAST_SEND_OPTIONS][actions.BACKBLAST_SEND_OPTIONS]["selected_option"] = {"value": "Send now"}
    posting_context.client.chat_postMessage.return_value = {
        "channel": "C_TEST",
        "ts": "999.000",
        "message": {"blocks": [{}, {}]},
    }
    posting_context.client.chat_update.side_effect = RuntimeError("Slack is down")

    with patch("features.backblast.post_bot_log") as bot_log:
        handle_backblast_post(submission_body, posting_context.client, MagicMock(), {}, region_record)

    posting_context.save.assert_called_once()
    posting_context.client.chat_delete.assert_not_called()
    assert "its Edit button could not be added" in posting_context.client.chat_postMessage.call_args.kwargs["text"]
    bot_log.assert_called_once()


@pytest.mark.parametrize("saved", [True, False], ids=["saved", "refused"])
def test_without_a_channel_the_q_is_told_only_after_the_save(submission_body, posting_context, region_record, saved):
    posting_context.ao_record.meta = {}
    order = []
    posting_context.client.chat_postMessage.side_effect = lambda **kwargs: order.append(("dm", kwargs["text"]))

    def save(fields):
        order.append(("save", fields))
        if not saved:
            raise F3ApiError(400, json.dumps({"message": "Refused"}))
        return {"eventInstanceId": 42, "meta": {}}

    posting_context.save.side_effect = save

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert fields["backblastTs"] is None
    # The local blocks without the trailing Edit button: the section and the moleskin.
    assert [block["type"] for block in fields["backblastRich"]] == ["section", "rich_text"]
    assert order[0][0] == "save"
    dms = [text for kind, text in order if kind == "dm"]
    if saved:
        assert len(dms) == 1 and "saved to the database" in dms[0]
    else:
        assert dms == ["Your backblast could not be saved: Refused. Please try again."]
    posting_context.client.chat_delete.assert_not_called()


def test_a_replacement_posted_after_a_failed_edit_is_taken_down_when_the_save_is_refused(
    submission_body, posting_context, region_record
):
    posting_context.client.chat_update.side_effect = RuntimeError("message gone")
    posting_context.save.side_effect = F3ApiError(400, json.dumps({"message": "Refused"}))

    _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    posting_context.client.chat_delete.assert_called_once_with(channel="C_TEST", ts="999.000")
    assert posting_context.client.chat_postMessage.call_args.kwargs["text"] == (
        "Your backblast could not be saved: Refused. It has been removed from Slack. Please try again."
    )


def test_unscheduled_save_later_keeps_the_chosen_location(region_record, submission_body, posting_context):
    posting_context.db_manager.find_first_record.return_value = SimpleNamespace(
        id=12, name="Active Type", is_active=True, specific_org_id=None
    )
    submission_body["view"]["state"]["values"][actions.BACKBLAST_LOCATION] = {
        actions.BACKBLAST_LOCATION: {"type": "static_select", "selected_option": {"value": "8"}}
    }

    handle_backblast_post(submission_body, posting_context.client, MagicMock(), {}, region_record)

    fields = _saved_fields(posting_context)
    assert "eventInstanceId" not in fields
    assert fields["locationId"] == 8


def test_new_unscheduled_post_gets_its_saved_event_id_on_the_edit_button(
    region_record, submission_body, posting_context
):
    posting_context.db_manager.find_first_record.return_value = SimpleNamespace(
        id=12, name="Active Type", is_active=True, specific_org_id=None
    )
    values = submission_body["view"]["state"]["values"]
    values[actions.BACKBLAST_SEND_OPTIONS][actions.BACKBLAST_SEND_OPTIONS]["selected_option"] = {"value": "Send now"}
    posting_context.client.chat_postMessage.return_value = {
        "channel": "C_TEST",
        "ts": "999.000",
        "message": {"blocks": [{"type": "section"}, {"type": "actions", "elements": []}]},
    }

    handle_backblast_post(submission_body, posting_context.client, MagicMock(), {}, region_record)

    # The buttons work only in the posted message, so they aren't stored.
    assert _saved_fields(posting_context)["backblastRich"] == [{"type": "section"}]

    def edit_buttons(blocks):
        return [
            element
            for block in blocks
            if block.get("type") == "actions"
            for element in block["elements"]
            if element["action_id"] == actions.BACKBLAST_EDIT_BUTTON
        ]

    def edit_button_event_id(blocks):
        [button] = edit_buttons(blocks)
        return json.loads(button["value"])["event_instance_id"]

    # The first post can't be edited yet: its event doesn't exist until the save.
    assert edit_buttons(posting_context.client.chat_postMessage.call_args.kwargs["blocks"]) == []
    assert "eventInstanceId" not in _saved_fields(posting_context)
    update = posting_context.client.chat_update.call_args.kwargs
    assert (update["channel"], update["ts"]) == ("C_TEST", "999.000")
    assert update["metadata"]["event_payload"]["event_instance_id"] == 42
    assert edit_button_event_id(update["blocks"]) == 42


def test_capture_backblast_weather_asks_the_api_with_a_longer_timeout(monkeypatch):
    api = MagicMock()
    api.post.return_value = {"weather": dict(CAPTURED_WEATHER)}
    monkeypatch.setattr(backblast, "get_f3_api_client", lambda: api)

    assert backblast.capture_backblast_weather(42, 7, MagicMock()) == CAPTURED_WEATHER
    api.post.assert_called_once_with("/v1/event-instance/id/42/weather", json={"locationId": 7}, timeout_seconds=12.0)


def test_capture_backblast_weather_sends_no_location_when_there_is_none(monkeypatch):
    api = MagicMock()
    api.post.return_value = {"weather": None}
    monkeypatch.setattr(backblast, "get_f3_api_client", lambda: api)

    assert backblast.capture_backblast_weather(42, None, MagicMock()) is None
    assert api.post.call_args.kwargs["json"] == {}


def test_a_failed_weather_call_posts_without_weather(monkeypatch):
    api = MagicMock()
    api.post.side_effect = F3ApiError(0, "timed out")
    monkeypatch.setattr(backblast, "get_f3_api_client", lambda: api)
    logger = MagicMock()

    assert backblast.capture_backblast_weather(42, 7, logger) is None
    logger.warning.assert_called_once_with(
        "slack.backblast.weather_capture_failed",
        extra={"json_fields": {"event_instance_id": 42, "status": 0, "cause": None}},
    )


def test_regular_save_sends_only_the_selected_keys_even_when_empty(monkeypatch):
    api = MagicMock()
    monkeypatch.setattr(backblast, "get_f3_api_client", lambda: api)
    for keys in ([], ["Notes", "Route"]):
        backblast.save_backblast(
            {"eventInstanceId": 42, "orgId": 20, "formMetaKeys": keys, "meta": {"Notes": "Hills", "unrelated": "old"}}
        )
        sent = api.post.call_args.kwargs["json"]
        assert sent["formMetaKeys"] == keys
        assert sent["meta"] == ({"Notes": "Hills"} if keys else {})


def test_other_region_save_limits_a_copied_event_to_backblast_fields(monkeypatch):
    api = MagicMock()
    monkeypatch.setattr(backblast, "get_f3_api_client", lambda: api)
    fields = {
        "eventInstanceId": 42,
        "startDate": "2026-10-05",
        "locationId": 7,
        "orgId": 20,
        "meta": {
            "Region notes": "stale",
            "downrange_posts": [],
            "backblast_fngs": "New PAX",
            "files": ["photo"],
            "file_ids": ["F1"],
        },
    }

    backblast.save_backblast(fields)

    sent = api.post.call_args.kwargs["json"]
    assert "locationId" not in sent
    assert "orgId" not in sent
    assert sent["expectedOrgId"] == 20
    assert set(sent["formMetaKeys"]) == {
        "exclude_from_pax_vault",
        "backblast_fngs",
        "backblast_untaggable_pax",
        "files",
        "file_ids",
    }
    assert sent["meta"] == {"backblast_fngs": "New PAX", "files": ["photo"], "file_ids": ["F1"]}


def test_other_region_save_without_photos_does_not_list_them(monkeypatch):
    api = MagicMock()
    monkeypatch.setattr(backblast, "get_f3_api_client", lambda: api)

    backblast.save_backblast({"eventInstanceId": 42, "orgId": 20, "meta": {"backblast_fngs": "New PAX"}})

    # Listing a photo key without a value would tell the API to clear the stored photos.
    assert not {"files", "file_ids"} & set(api.post.call_args.kwargs["json"]["formMetaKeys"])


def test_save_backblast_posts_the_fields_to_the_api(monkeypatch):
    api = MagicMock()
    api.post.return_value = {"eventInstanceId": 42, "meta": {}}
    monkeypatch.setattr(backblast, "get_f3_api_client", lambda: api)

    assert backblast.save_backblast({"orgId": 20, "eventTypeId": 12}) == {"eventInstanceId": 42, "meta": {}}
    api.post.assert_called_once_with(
        "/v1/event-instance/backblast", json={"orgId": 20, "eventTypeId": 12}, timeout_seconds=20.0
    )


def test_edit_form_does_not_show_stored_weather_in_a_same_named_custom_field(region_record):
    region_record.custom_fields = {"weather": {"name": "weather", "type": "Text", "enabled": True}}
    event_record = SimpleNamespace(
        id=42,
        name="Workout",
        org=SimpleNamespace(name="Test AO"),
        start_date=datetime.date(2026, 9, 30),
        event_types=[SimpleNamespace(id=12, name="Bootcamp", is_active=True, specific_org_id=None)],
        meta={"weather": dict(CAPTURED_WEATHER), "gloom_misery_index": 5},
        backblast_ts="123.456",
        pax_count=1,
        backblast_rich=[region_record.backblast_moleskin_template],
        backblast=None,
    )
    client = MagicMock()

    def get_record(model, record_id, **kwargs):
        if model is EventInstance:
            return event_record
        return SimpleNamespace(id=10, event_types=event_record.event_types)

    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
    ):
        db_manager.get.side_effect = get_record
        db_manager.find_records.return_value = []
        build_backblast_form(
            body={
                "user": {"id": "U_TEST"},
                "actions": [{"action_id": actions.BACKBLAST_EDIT_BUTTON}],
                "view": {"id": "V_EXISTING"},
            },
            client=client,
            logger=MagicMock(),
            context={},
            region_record=region_record,
            event_instance_id=event_record.id,
        )

    view = client.views_update.call_args.kwargs["view"]
    fields = {
        block["block_id"]: block["element"].get("initial_value")
        for block in view["blocks"]
        if block.get("block_id", "").startswith(actions.CUSTOM_FIELD_PREFIX)
    }
    assert fields == {actions.CUSTOM_FIELD_PREFIX + "weather": ""}


def test_edit_form_keeps_custom_fields_of_the_same_type_separate(region_record):
    region_record.custom_fields = {
        "Route": {"name": "Route", "type": "Text", "enabled": True},
        "Theme": {"name": "Theme", "type": "Text", "enabled": True},
        "Unanswered": {"name": "Unanswered", "type": "Text", "enabled": True},
        "Miles": {"name": "Miles", "type": "Number", "enabled": True},
        "Burpees": {"name": "Burpees", "type": "Number", "enabled": True},
        "Surface": {"name": "Surface", "type": "Dropdown", "enabled": True, "options": ["Road", "Trail"]},
        "Coffee": {"name": "Coffee", "type": "Dropdown", "enabled": True, "options": ["Yes", "No"]},
    }
    event_record = SimpleNamespace(
        id=42,
        name="Workout",
        org=SimpleNamespace(name="Test AO"),
        start_date=datetime.date(2026, 9, 30),
        event_types=[SimpleNamespace(id=12, name="Bootcamp", is_active=True, specific_org_id=None)],
        meta={"Route": "River", "Theme": "Hills", "Miles": 3, "Burpees": 100, "Surface": "Trail", "Coffee": "Yes"},
        backblast_ts="123.456",
        pax_count=1,
        backblast_rich=[region_record.backblast_moleskin_template],
        backblast=None,
    )
    client = MagicMock()

    def get_record(model, record_id, **kwargs):
        if model is EventInstance:
            return event_record
        return SimpleNamespace(id=10, event_types=event_record.event_types)

    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
    ):
        db_manager.get.side_effect = get_record
        db_manager.find_records.return_value = []
        build_backblast_form(
            body={
                "user": {"id": "U_TEST"},
                "actions": [{"action_id": actions.BACKBLAST_EDIT_BUTTON}],
                "view": {"id": "V_EXISTING"},
            },
            client=client,
            logger=MagicMock(),
            context={},
            region_record=region_record,
            event_instance_id=event_record.id,
        )

    view = client.views_update.call_args.kwargs["view"]
    elements = {
        block["block_id"].removeprefix(actions.CUSTOM_FIELD_PREFIX): block["element"]
        for block in view["blocks"]
        if block.get("block_id", "").startswith(actions.CUSTOM_FIELD_PREFIX)
    }
    assert {name: elements[name].get("initial_value") for name in ("Route", "Theme", "Unanswered")} == {
        "Route": "River",
        "Theme": "Hills",
        "Unanswered": "",
    }
    assert {name: elements[name]["initial_value"] for name in ("Miles", "Burpees")} == {
        "Miles": "3",
        "Burpees": "100",
    }
    assert {name: [option["value"] for option in elements[name]["options"]] for name in ("Surface", "Coffee")} == {
        "Surface": ["Road", "Trail"],
        "Coffee": ["Yes", "No"],
    }
    assert {name: elements[name]["initial_option"]["value"] for name in ("Surface", "Coffee")} == {
        "Surface": "Trail",
        "Coffee": "Yes",
    }


@pytest.mark.parametrize("options", [["Road", "Trail"], ["Road", " Trail"]])
def test_form_keeps_dropdown_answer_that_differs_only_by_surrounding_spaces(region_record, options):
    region_record.custom_fields = {
        "Surface": {"name": "Surface", "type": "Dropdown", "enabled": True, "options": options}
    }

    form = add_custom_field_blocks(
        BlockView(blocks=[]), region_record, MagicMock(), initial_values={"Surface": " Trail"}
    )

    element = form.as_form_field()[0]["element"]
    assert element["initial_option"]["value"] == "Trail"


def test_form_lists_each_dropdown_option_once(region_record):
    region_record.custom_fields = {
        "Surface": {"name": "Surface", "type": "Dropdown", "enabled": True, "options": ["Trail", "Road", " Trail"]}
    }

    form = add_custom_field_blocks(BlockView(blocks=[]), region_record, MagicMock())

    element = form.as_form_field()[0]["element"]
    assert [option["value"] for option in element["options"]] == ["Trail", "Road"]


def test_edit_form_skips_blank_dropdown_options(region_record):
    region_record.custom_fields = {
        "Surface": {"name": "Surface", "type": "Dropdown", "enabled": True, "options": ["Road", "Trail", ""]},
        "Coffee": {"name": "Coffee", "type": "Dropdown", "enabled": True, "options": ["Yes", "No"]},
    }
    event_record = SimpleNamespace(
        id=42,
        name="Workout",
        org=SimpleNamespace(name="Test AO"),
        start_date=datetime.date(2026, 9, 30),
        event_types=[SimpleNamespace(id=12, name="Bootcamp", is_active=True, specific_org_id=None)],
        meta={"Surface": "Trail", "Coffee": "Yes"},
        backblast_ts="123.456",
        pax_count=1,
        backblast_rich=[region_record.backblast_moleskin_template],
        backblast=None,
    )
    client = MagicMock()

    def get_record(model, record_id, **kwargs):
        if model is EventInstance:
            return event_record
        return SimpleNamespace(id=10, event_types=event_record.event_types)

    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
    ):
        db_manager.get.side_effect = get_record
        db_manager.find_records.return_value = []
        build_backblast_form(
            body={
                "user": {"id": "U_TEST"},
                "actions": [{"action_id": actions.BACKBLAST_EDIT_BUTTON}],
                "view": {"id": "V_EXISTING"},
            },
            client=client,
            logger=MagicMock(),
            context={},
            region_record=region_record,
            event_instance_id=event_record.id,
        )

    view = client.views_update.call_args.kwargs["view"]
    surface = next(
        block["element"] for block in view["blocks"] if block.get("block_id") == actions.CUSTOM_FIELD_PREFIX + "Surface"
    )
    assert [option["value"] for option in surface["options"]] == ["Road", "Trail"]
    assert [option["text"]["text"] for option in surface["options"]] == ["Road", "Trail"]


@pytest.mark.parametrize("options", [[], ["", " "]])
def test_edit_form_omits_a_dropdown_without_usable_options(region_record, options):
    region_record.custom_fields = {
        "Surface": {"name": "Surface", "type": "Dropdown", "enabled": True, "options": options},
        "Coffee": {"name": "Coffee", "type": "Dropdown", "enabled": True, "options": ["Yes", "No"]},
    }
    event_record = SimpleNamespace(
        id=42,
        name="Workout",
        org=SimpleNamespace(name="Test AO"),
        start_date=datetime.date(2026, 9, 30),
        event_types=[SimpleNamespace(id=12, name="Bootcamp", is_active=True, specific_org_id=None)],
        meta={"Surface": "Trail", "Coffee": "Yes"},
        backblast_ts="123.456",
        pax_count=1,
        backblast_rich=[region_record.backblast_moleskin_template],
        backblast=None,
    )
    client = MagicMock()
    logger = MagicMock()

    def get_record(model, record_id, **kwargs):
        if model is EventInstance:
            return event_record
        return SimpleNamespace(id=10, event_types=event_record.event_types)

    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
    ):
        db_manager.get.side_effect = get_record
        db_manager.find_records.return_value = []
        build_backblast_form(
            body={
                "user": {"id": "U_TEST"},
                "actions": [{"action_id": actions.BACKBLAST_EDIT_BUTTON}],
                "view": {"id": "V_EXISTING"},
            },
            client=client,
            logger=logger,
            context={},
            region_record=region_record,
            event_instance_id=event_record.id,
        )

    view = client.views_update.call_args.kwargs["view"]
    custom_field_ids = [
        block["block_id"]
        for block in view["blocks"]
        if block.get("block_id", "").startswith(actions.CUSTOM_FIELD_PREFIX)
    ]
    assert custom_field_ids == [actions.CUSTOM_FIELD_PREFIX + "Coffee"]
    logger.warning.assert_called_once()
    assert "Surface" in logger.warning.call_args.args[0]


ATTENDEE_IDS = {"U_Q": 1, "U_COQ": 2, "U_PAX": 3}


def _with_q_co_q_and_pax(submission_body, posting_context):
    """Name a Q, a Co-Q and a PAX on the submission, each a distinct F3 user."""
    values = submission_body["view"]["state"]["values"]
    values[actions.BACKBLAST_Q][actions.BACKBLAST_Q]["selected_user"] = "U_Q"
    values[actions.BACKBLAST_COQ] = {actions.BACKBLAST_COQ: {"type": "multi_users_select", "selected_users": ["U_COQ"]}}
    values[actions.BACKBLAST_PAX][actions.BACKBLAST_PAX]["selected_users"] = ["U_Q", "U_COQ", "U_PAX"]
    posting_context.get_user.side_effect = lambda slack_id, *_a, **_k: SimpleNamespace(
        user_id=ATTENDEE_IDS[slack_id], slack_id=slack_id, user_name=slack_id, avatar_url=None
    )


@pytest.mark.parametrize("send", ["Send now", "Save and send later"])
def test_backblast_sends_the_q_co_qs_and_every_attendee(submission_body, posting_context, region_record, send):
    _with_q_co_q_and_pax(submission_body, posting_context)

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record, send=send)

    assert fields["qUserId"] == 1
    assert fields["coQUserIds"] == [2]
    assert sorted(fields["paxUserIds"]) == [1, 2, 3]


def test_backblast_form_does_not_open_for_an_unlinked_member(region_record):
    client = MagicMock()
    body = {
        "user": {"id": "U_TEST"},
        "trigger_id": "T_TRIGGER",
        "actions": [{"action_id": actions.BACKBLAST_NEW_BLANK_BUTTON}],
    }
    with (
        patch("features.backblast.DbManager"),
        patch("features.backblast.get_user", side_effect=UnlinkedSlackIdentityError()),
        pytest.raises(UnlinkedSlackIdentityError),
    ):
        build_backblast_form(body, client, MagicMock(), {}, region_record)

    client.views_open.assert_not_called()
    client.views_update.assert_not_called()


def _downrange(
    user_ids,
    *,
    existing_post=None,
    update_existing=False,
    record=None,
    clients=None,
    region_name="Home Region",
    org=None,
    title="Workout",
    image_alt_text="Workout",
    image_urls=(),
    moleskin_text="Great workout",
    custom_fields=None,
    logger=None,
):
    """Cross-post a backblast of event 42 in region 10 whose attendees' home regions are 10 (the event's) and 100.

    Both regions accept downrange copies: region 10's workspace is T_HOME and region 100's is T_DR.
    """
    homes = {1: 10, 2: 100, 3: 100}
    names = {1: "User 1", 2: "User 2", 3: None}
    users = [SimpleNamespace(id=i, home_region_id=homes[i], f3_name=names[i]) for i in user_ids]
    spaces = {
        team: SimpleNamespace(
            id=space_id,
            team_id=team,
            settings={"team_id": team, "downrange_channel_posting": "enabled", "downrange_channel": f"C_{team}"},
        )
        for space_id, team in ((1, "T_DR"), (2, "T_HOME"))
    }
    spaces["T_DR"].settings["downrange_channel"] = "C_DR"
    by_id = {s.id: s for s in spaces.values()}
    clients = {"T_HOME": MagicMock(), **(clients or {})}
    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.slack_client_for_team", side_effect=lambda team_id: clients[team_id]),
        patch("features.backblast.find_cross_post", return_value=existing_post),
        patch("features.backblast.record_cross_post", record),
    ):
        db_manager.find_records.return_value = users
        db_manager.find_first_record.side_effect = lambda _model, filters: SimpleNamespace(
            slack_space_id=1 if "100" in str(filters[0].compile(compile_kwargs={"literal_binds": True})) else 2
        )
        db_manager.get.side_effect = lambda model, record_id: org if model is Org else by_id[record_id]
        backblast.cross_post_downrange(
            logger or MagicMock(),
            event_instance_id=42,
            event_region_id=10,
            region_name=region_name,
            fallback_region_name="Test Workspace",
            user_ids=user_ids,
            update_existing=update_existing,
            title=title,
            image_alt_text=image_alt_text,
            the_date=datetime.date(2026, 10, 5),
            ao_name="The AO",
            q_name="Q",
            poster_name="Q",
            coqs_names="",
            pax_names="User 1, User 2",
            fngs_formatted="",
            count=2,
            custom_fields=custom_fields or {},
            moleskin={
                "type": "rich_text",
                "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": moleskin_text}]}],
            },
            image_urls=list(image_urls),
            icon_url=None,
        )
    return clients


def test_downrange_copies_go_only_to_attendees_home_regions_other_than_the_events():
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}
    record = MagicMock()

    clients = _downrange([1, 2], record=record, clients={"T_DR": client})

    # User 1's home is the event's own region, which gets no copy even though it accepts them.
    clients["T_HOME"].chat_postMessage.assert_not_called()
    client.chat_postMessage.assert_called_once()
    post = client.chat_postMessage.call_args.kwargs
    assert post["channel"] == "C_DR"
    assert "*REGION*: Home Region" in post["blocks"][0]["text"]["text"]
    assert "for PAX: User 2" in json.dumps(post["blocks"][-1])
    record.assert_called_once_with(42, 1, "C_DR", "999.000")


def test_every_line_of_a_downrange_copy_starts_at_the_left_edge():
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}

    _downrange([2], record=MagicMock(), clients={"T_DR": client})

    assert client.chat_postMessage.call_args.kwargs["blocks"][0]["text"]["text"].split("\n") == [
        ":airplane: *Downrange! Workout*",
        "*DATE*: 2026-10-05",
        "*REGION*: Home Region",
        "*AO*: The AO",
        "*Q*: Q",
        "*PAX*: User 1, User 2",
        "*FNGs*: ",
        "*COUNT*: 2",
    ]


def test_a_downrange_photo_is_described_by_the_unescaped_title():
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}

    _downrange(
        [2],
        record=MagicMock(),
        clients={"T_DR": client},
        title="Hill &amp; Valley",
        image_alt_text="Hill & Valley",
        image_urls=["https://example.com/photo.jpg"],
    )

    blocks = client.chat_postMessage.call_args.kwargs["blocks"]
    assert blocks[0]["text"]["text"].startswith(":airplane: *Downrange! Hill &amp; Valley*")
    assert [b["alt_text"] for b in blocks if b["type"] == "image"] == ["Hill & Valley"]


def test_a_downrange_copy_names_a_region_called_after_a_mention_without_notifying():
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}

    _downrange([2], record=MagicMock(), clients={"T_DR": client}, region_name="@here Region")

    blocks = client.chat_postMessage.call_args.kwargs["blocks"]
    assert "*REGION*: @\u2060here Region" in blocks[0]["text"]["text"]
    assert blocks[-1]["elements"][0]["text"] == "Cross-posted from *@\u2060here Region* for PAX: User 2"


def test_an_edit_updates_the_downrange_copy_already_posted():
    client = MagicMock()
    record = MagicMock()
    # The region now uses C_DR, but the message is still where it was posted.
    existing = SimpleNamespace(channel_id="C_OLD", slack_ts="555.000")

    _downrange([2], existing_post=existing, update_existing=True, record=record, clients={"T_DR": client})

    client.chat_postMessage.assert_not_called()
    update = client.chat_update.call_args.kwargs
    assert (update["channel"], update["ts"]) == ("C_OLD", "555.000")
    record.assert_not_called()


def test_a_copy_that_cannot_be_saved_is_logged(caplog):
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}
    record = MagicMock(side_effect=log_privacy.database_error())

    _downrange([2], record=record, clients={"T_DR": client}, logger=logging.getLogger("tests.downrange"))

    client.chat_postMessage.assert_called_once()
    (logged,) = log_privacy.error_events(caplog, "slack.backblast.record_cross_post_failed")
    assert (logged.json_fields["team_id"], logged.json_fields["event_id"]) == ("T_DR", 42)
    assert (logged.json_fields["channel_id"], logged.json_fields["slack_ts"]) == ("C_DR", "999.000")


def test_the_picker_lists_at_most_the_options_slack_allows(region_record):
    region_record.migration_date = "2020-01-01"
    events = [
        SimpleNamespace(
            id=i,
            start_date=datetime.date(2026, 1, 1) + datetime.timedelta(days=i),
            org=SimpleNamespace(name="AO"),
            event_types=[SimpleNamespace(name="Bootcamp")],
        )
        for i in range(1, 131)
    ]
    client = MagicMock()
    with (
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
        patch("features.backblast.past_qs_awaiting_backblast", return_value=events),
        patch("features.backblast.get_admin_users", return_value=[]),
        patch("features.backblast.get_aoq_users", return_value=[]),
    ):
        backblast_middleware(
            {"user": {"id": "U_TEST"}, actions.LOADING_ID: "V"}, client, MagicMock(), {}, region_record
        )

    view = client.views_update.call_args.kwargs["view"]
    select = next(b for b in view["blocks"] if b.get("block_id") == actions.BACKBLAST_FILL_SELECT)
    values = [o["value"] for o in select["element"]["options"]]
    # The most recent come first.
    assert len(values) == 100
    assert values[0] == "130" and values[-1] == "31"


def test_an_attendee_without_an_f3_name_does_not_stop_the_downrange_copy():
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}
    record = MagicMock()

    _downrange([2, 3], record=record, clients={"T_DR": client})

    assert "for PAX: User 2, Unnamed" in json.dumps(client.chat_postMessage.call_args.kwargs["blocks"][-1])
    record.assert_called_once()


def test_downrange_blocks_slack_rejects_are_sent_as_text():
    client = MagicMock()
    client.chat_postMessage.side_effect = [
        SlackApiError("refused", {"error": "msg_blocks_too_long"}),
        {"channel": "C_DR", "ts": "999.000"},
    ]
    record = MagicMock()

    _downrange([2], record=record, clients={"T_DR": client})

    retry = client.chat_postMessage.call_args.kwargs
    assert "blocks" not in retry and retry["text"].startswith(":airplane: *Downrange! Workout*")
    # Readers see only the text, so it carries the moleskine too.
    assert retry["text"].endswith("\n\nGreat workout")
    record.assert_called_once_with(42, 1, "C_DR", "999.000")


def test_a_downrange_copy_sent_as_text_has_no_mentions():
    client = MagicMock()
    client.chat_postMessage.side_effect = [
        SlackApiError("refused", {"error": "msg_blocks_too_long"}),
        {"channel": "C_DR", "ts": "999.000"},
    ]

    _downrange([2], record=MagicMock(), clients={"T_DR": client}, title="T @here", moleskin_text="M @channel")

    text = client.chat_postMessage.call_args.kwargs["text"]
    assert "T @\u2060here" in text and text.endswith("\n\nM @\u2060channel")


def test_a_long_downrange_header_is_split_into_sections_slack_accepts():
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}
    fields = {"Notes": "&amp;" * 800, "Song": "Eye of the Tiger"}

    _downrange(
        [2], record=MagicMock(), clients={"T_DR": client}, custom_fields=fields, image_urls=["https://x.test/a.png"]
    )

    blocks = client.chat_postMessage.call_args.kwargs["blocks"]
    sections = [block["text"]["text"] for block in blocks if block["type"] == "section"]
    assert [block["type"] for block in blocks] == ["section"] * len(sections) + ["rich_text", "image", "context"]
    assert all(0 < len(section) <= 3000 for section in sections)
    assert sections[0].endswith("*COUNT*: 2") and sections[1].startswith("*Notes*: &amp;")
    assert all(section.count("&") == section.count("&amp;") for section in sections)
    assert "".join(sections).count("&amp;") == 800 and sections[-1].endswith("\n*Song*: Eye of the Tiger")


@pytest.mark.parametrize(("start", "before"), [("", ""), ("", "_"), ("https://example.com/", "/")])
@pytest.mark.parametrize("typed", ["@here", "@dredd", "@channelX"])
def test_splitting_a_long_downrange_header_makes_no_mention(start, before, typed):
    """An @ after a letter or in a URL is no mention, until a cut parts it from them or shortens the word after it."""
    for length in range(1950, 2001):
        client = MagicMock()
        client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}
        text = (start + "x" * length)[:length] + before + typed + " " + "y" * 1500

        _downrange([2], record=MagicMock(), clients={"T_DR": client}, custom_fields={"Notes": text})

        blocks = client.chat_postMessage.call_args.kwargs["blocks"]
        sections = [block["text"]["text"] for block in blocks if block["type"] == "section"]
        assert len(sections) > 2 and all(len(section) <= 3000 for section in sections)
        assert not any(re.search(r"^[_/]?@\w|/@channel$", section) for section in sections)
        assert "".join(sections).replace("\u2060", "").replace(" ", "").endswith(text.replace(" ", ""))


def test_a_downrange_header_is_split_only_past_slacks_limit():
    def sections(title):
        client = MagicMock()
        client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}
        _downrange([2], record=MagicMock(), clients={"T_DR": client}, title=title)
        blocks = client.chat_postMessage.call_args.kwargs["blocks"]
        return [block["text"]["text"] for block in blocks if block["type"] == "section"]

    fits = "x" * (3000 - len(sections("")[0]))

    assert [len(section) for section in sections(fits)] == [3000]
    assert len(sections(fits + "x")) > 1


def test_an_edited_downrange_copy_gets_a_split_header_and_a_shortened_preview():
    client = MagicMock()
    post = SimpleNamespace(channel_id="C_DR", slack_ts="1.000")
    title = f"https://example.com/{'x' * 1454}/@hereford {'y' * 3000}"

    _downrange([2], record=MagicMock(), clients={"T_DR": client}, existing_post=post, update_existing=True, title=title)

    client.chat_postMessage.assert_not_called()
    sent = client.chat_update.call_args.kwargs
    assert [block["type"] for block in sent["blocks"]].count("section") > 1
    assert sent["text"].endswith("x/") and "\n\n" not in sent["text"]


def test_defusing_many_mentions_after_a_split_keeps_each_section_within_slacks_limit():
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}
    notes = "https://example.com/" + "x" * 2951 + "/@d" * 2000

    _downrange([2], record=MagicMock(), clients={"T_DR": client}, custom_fields={"Notes": notes})

    blocks = client.chat_postMessage.call_args.kwargs["blocks"]
    assert max(len(block["text"]["text"]) for block in blocks if block["type"] == "section") <= 3000


@pytest.mark.parametrize(
    ("in_title", "moleskin_text", "paddings"),
    [(True, "m" * 5000, range(1400, 2000)), (False, "https://example.com/{}/@hereford m", range(3750, 3900))],
)
def test_shortening_the_text_of_a_downrange_copy_makes_no_mention(in_title, moleskin_text, paddings):
    """`@hereford` in a URL is no mention, but cut to `@here` it would be."""
    for padding in paddings:
        client = MagicMock()
        client.chat_postMessage.side_effect = [
            SlackApiError("refused", {"error": "invalid_blocks"}),
            {"channel": "C_DR", "ts": "999.000"},
        ]
        title = f"https://example.com/{'x' * padding}/@hereford &amp;" if in_title else "Workout"

        _downrange(
            [2],
            record=MagicMock(),
            clients={"T_DR": client},
            title=title,
            moleskin_text=moleskin_text.format("x" * padding),
        )

        texts = [call.kwargs["text"] for call in client.chat_postMessage.call_args_list]
        assert len(texts[1]) <= 4000
        assert not any(re.search(r"@here(?!ford)|&(?!amp;)", text) for text in texts)


@pytest.mark.parametrize("moleskin_text", ["Great workout", "Long workout " * 400])
def test_a_long_downrange_header_leaves_room_for_the_moleskin_in_the_text_copy(moleskin_text):
    client = MagicMock()
    client.chat_postMessage.side_effect = [
        SlackApiError("refused", {"error": "invalid_blocks"}),
        {"channel": "C_DR", "ts": "999.000"},
    ]

    _downrange(
        [2],
        record=MagicMock(),
        clients={"T_DR": client},
        custom_fields={"Notes": "&amp;" * 800},
        moleskin_text=moleskin_text,
    )

    text = client.chat_postMessage.call_args.kwargs["text"]
    assert 3990 < len(text) <= 4000 and text.startswith(":airplane: *Downrange! Workout*")
    shown = text.split("\n\n")[1]
    assert moleskin_text.startswith(shown) and len(shown) >= min(len(moleskin_text), 2000)


@pytest.mark.parametrize(
    ("org", "expected"), [(SimpleNamespace(name="Region Org"), "Region Org"), (None, "Test Workspace")]
)
def test_a_downrange_copy_names_the_events_region_or_else_the_workspace(org, expected):
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}

    _downrange([2], record=MagicMock(), clients={"T_DR": client}, region_name=None, org=org)

    assert f"*REGION*: {expected}" in client.chat_postMessage.call_args.kwargs["blocks"][0]["text"]["text"]


@pytest.mark.parametrize(("edit", "update_existing"), [(True, True), (False, False)])
def test_the_regular_backblast_updates_downrange_copies_only_when_edited(
    submission_body, posting_context, region_record, monkeypatch, edit, update_existing
):
    cross_post = MagicMock()
    monkeypatch.setattr("features.backblast.cross_post_downrange", cross_post)

    _post_scheduled_backblast(submission_body, posting_context, region_record, edit=edit)

    kwargs = cross_post.call_args.kwargs
    assert kwargs["update_existing"] is update_existing
    # The region's name is looked up from its org, with the workspace's name as the fallback.
    assert kwargs["region_name"] is None
    assert kwargs["fallback_region_name"] == "Test Workspace"


def test_a_failed_destination_lookup_skips_only_that_region():
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_DR", "ts": "999.000"}
    record = MagicMock()
    users = [
        SimpleNamespace(id=2, home_region_id=100, f3_name="User 2"),
        SimpleNamespace(id=4, home_region_id=300, f3_name="User 4"),
    ]
    space = SimpleNamespace(
        id=1,
        team_id="T_DR",
        settings={"team_id": "T_DR", "downrange_channel_posting": "enabled", "downrange_channel": "C_DR"},
    )

    def find_first(_model, filters):
        if "300" in str(filters[0].compile(compile_kwargs={"literal_binds": True})):
            raise RuntimeError("lookup failed")
        return SimpleNamespace(slack_space_id=1)

    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.slack_client_for_team", return_value=client),
        patch("features.backblast.record_cross_post", record),
        patch("features.backblast.time.sleep"),
    ):
        db_manager.find_records.return_value = users
        db_manager.find_first_record.side_effect = find_first
        db_manager.get.return_value = space
        backblast.cross_post_downrange(
            MagicMock(),
            event_instance_id=42,
            event_region_id=10,
            region_name="Home Region",
            user_ids=[2, 4],
            update_existing=False,
            title="Workout",
            image_alt_text="Workout",
            the_date=datetime.date(2026, 10, 5),
            ao_name="The AO",
            q_name="Q",
            poster_name="Q",
            coqs_names="",
            pax_names="User 2, User 4",
            fngs_formatted="",
            count=2,
            custom_fields={"<!here>": "x"},
            moleskin={"type": "rich_text", "elements": []},
            image_urls=[],
            icon_url=None,
        )

    client.chat_postMessage.assert_called_once()
    assert "<!here>" not in client.chat_postMessage.call_args.kwargs["blocks"][0]["text"]["text"]
    record.assert_called_once_with(42, 1, "C_DR", "999.000")


def test_downrange_copies_follow_the_regions_saved_settings_over_the_cache(monkeypatch):
    client = MagicMock()
    record = MagicMock()
    # The saved row turned copies off; this process's cache still says on.
    monkeypatch.setitem(
        backblast.REGION_RECORDS,
        "T_DR",
        SimpleNamespace(downrange_channel_posting="enabled", downrange_channel="C_DR"),
    )
    monkeypatch.setattr(
        backblast,
        "parse_stored_settings",
        lambda space, team_id: SimpleNamespace(downrange_channel_posting="disabled", downrange_channel="C_DR"),
    )

    _downrange([2], record=record, clients={"T_DR": client})

    client.chat_postMessage.assert_not_called()


def test_a_draft_saved_without_posting_keeps_its_fngs_and_untaggable_pax(
    submission_body, posting_context, region_record
):
    values = submission_body["view"]["state"]["values"]
    values[actions.BACKBLAST_FNGS] = {actions.BACKBLAST_FNGS: {"type": "plain_text_input", "value": "Newbie"}}
    values[actions.BACKBLAST_NONSLACK_PAX] = {
        actions.BACKBLAST_NONSLACK_PAX: {"type": "plain_text_input", "value": "Guest"}
    }

    fields = _post_scheduled_backblast(submission_body, posting_context, region_record, send="Save and send later")

    assert fields["meta"]["backblast_fngs"] == "Newbie"
    assert fields["meta"]["backblast_untaggable_pax"] == "Guest"


# Attendees with no account in this workspace, by F3 user id.
VISITORS = {
    6: SimpleNamespace(id=6, f3_name=None, home_region_org=None, avatar_url=None),
    7: SimpleNamespace(id=7, f3_name="Mainframe", home_region_org=None, avatar_url="https://example.com/7.png"),
    8: SimpleNamespace(id=8, f3_name="Patch <!here> @here", home_region_org=None, avatar_url=None),
}


def _attendance(attendance_type, *, slack_id=None, visitor=None):
    slack_users = [SimpleNamespace(slack_id=slack_id, slack_team_id="T_TEST")] if slack_id else []
    return MagicMock(attendance_type=attendance_type, slack_users=slack_users, user=VISITORS.get(visitor))


def _opened_form_blocks(region_record, records, *, posted=True):
    """The backblast form's blocks by id, opened for a workout with these attendance records."""
    event_record = SimpleNamespace(
        id=42,
        name="Workout",
        org=SimpleNamespace(name="Test AO"),
        start_date=datetime.date(2026, 9, 30),
        event_types=[],
        meta={},
        backblast_ts=123.456 if posted else None,
        pax_count=2 if posted else None,
        backblast_rich=[region_record.backblast_moleskin_template] if posted else None,
        backblast=None,
    )
    client = MagicMock()
    with (
        patch("features.backblast.DbManager") as db_manager,
        patch("features.backblast.get_user", return_value=SimpleNamespace(user_id=1)),
    ):
        db_manager.get.side_effect = lambda model, *_a, **_k: (
            event_record if model is EventInstance else SimpleNamespace(id=10, event_types=[])
        )
        db_manager.find_records.return_value = records
        build_backblast_form(
            body={"user": {"id": "U_PAX"}, "trigger_id": "T"},
            client=client,
            logger=MagicMock(),
            context={},
            region_record=region_record,
            event_instance_id=42,
        )
    view = (client.views_update.call_args or client.views_open.call_args).kwargs["view"]
    return {block["block_id"]: block for block in view["blocks"] if block.get("block_id")}


def _visitor_options(blocks):
    options = blocks[actions.USER_OPTION_LOAD]["element"].get("initial_options", [])
    return [(option["text"]["text"], option["value"]) for option in options]


@pytest.mark.parametrize("posted", [True, False])
def test_the_form_shows_the_role_of_leaders_with_no_account_here(region_record, posted):
    blocks = _opened_form_blocks(
        region_record,
        [
            _attendance(Attendance_Type.pax, slack_id="U_PAX"),
            _attendance(Attendance_Type.q, visitor=7),
            _attendance(Attendance_Type.co_q, visitor=8),
        ],
        posted=posted,
    )

    assert _visitor_options(blocks) == [("Mainframe (Q)", "q:7"), ("Patch <!here> @here (Co-Q)", "co_q:8")]
    # Nobody else has to be named as the Q or as a PAX to save.
    assert blocks[actions.BACKBLAST_Q]["optional"] is True
    assert "Mainframe" in blocks[actions.BACKBLAST_Q]["hint"]["text"]
    assert blocks[actions.BACKBLAST_PAX]["optional"] is True


def test_the_q_stays_required_without_a_visiting_q(region_record):
    blocks = _opened_form_blocks(
        region_record,
        [_attendance(Attendance_Type.q, slack_id="U_Q"), _attendance(Attendance_Type.pax, visitor=7)],
    )

    assert _visitor_options(blocks) == [("Mainframe", "7")]
    assert blocks[actions.BACKBLAST_Q]["optional"] is False
    assert "hint" not in blocks[actions.BACKBLAST_Q]
    assert blocks[actions.BACKBLAST_PAX]["optional"] is False
    # The next form opened starts from the unchanged original.
    assert next(b for b in forms.BACKBLAST_FORM.blocks if b.action == actions.BACKBLAST_Q).optional is False


def test_a_second_q_with_no_account_here_is_shown_as_a_co_q(region_record):
    blocks = _opened_form_blocks(
        region_record,
        [_attendance(Attendance_Type.q, visitor=7), _attendance(Attendance_Type.q, slack_id="U_Q")],
    )

    assert blocks[actions.BACKBLAST_Q]["element"]["initial_user"] == "U_Q"
    assert _visitor_options(blocks) == [("Mainframe (Co-Q)", "co_q:7")]


def test_a_second_visiting_q_is_shown_as_a_co_q(region_record):
    blocks = _opened_form_blocks(
        region_record,
        [_attendance(Attendance_Type.q, visitor=7), _attendance(Attendance_Type.q, visitor=8)],
    )

    assert _visitor_options(blocks) == [("Mainframe (Q)", "q:7"), ("Patch <!here> @here (Co-Q)", "co_q:8")]


def _with_visitors(submission_body, posting_context, options, *, q=None, pax=("U_PAX",)):
    """Submit with these "PAX not in this Slack space" values, and `q` picked as the Q."""
    values = submission_body["view"]["state"]["values"]
    values[actions.BACKBLAST_Q][actions.BACKBLAST_Q]["selected_user"] = q
    values[actions.BACKBLAST_PAX][actions.BACKBLAST_PAX]["selected_users"] = list(pax)
    values[actions.USER_OPTION_LOAD] = {
        actions.USER_OPTION_LOAD: {
            "type": "multi_external_select",
            "selected_options": [{"value": value} for value in options],
        }
    }
    picked = {int(value.rpartition(":")[2]) for value in options}
    posting_context.db_manager.find_records.side_effect = lambda model, filters, **kwargs: (
        [user for user_id, user in VISITORS.items() if user_id in picked] if "joinedloads" in kwargs else []
    )
    posting_context.get_user.side_effect = lambda slack_id, *_a, **_k: SimpleNamespace(
        user_id=ATTENDEE_IDS[slack_id], slack_id=slack_id, user_name=slack_id, avatar_url=None
    )


@pytest.mark.parametrize("edit, send", [(True, "Send now"), (False, "Send now"), (False, "Save and send later")])
def test_leaders_with_no_account_here_keep_their_roles(submission_body, posting_context, region_record, edit, send):
    _with_visitors(submission_body, posting_context, ["q:7", "co_q:8"])

    saved = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=edit, send=send)

    assert saved["qUserId"] == 7
    assert saved["coQUserIds"] == [8]
    assert sorted(saved["paxUserIds"]) == [3, 7, 8]
    assert saved["paxCount"] == 3
    assert "\nQ: Mainframe , Patch <!here> @here\n" in saved["backblast"]


def test_visiting_leaders_are_named_on_the_q_line_without_a_live_mention(
    submission_body, posting_context, region_record
):
    _with_visitors(submission_body, posting_context, ["q:7", "co_q:8"])

    _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert "\n*Q*: Mainframe, Patch &lt;!here&gt; @\u2060here\n" in _posted_text(posting_context)
    post = posting_context.client.chat_postMessage.call_args.kwargs
    assert post["username"] == "Mainframe (via F3 Nation)"
    assert post["icon_url"] == "https://example.com/7.png"


def test_a_visiting_co_q_is_listed_after_the_local_ones(submission_body, posting_context, region_record):
    _with_visitors(submission_body, posting_context, ["co_q:7"], q="U_Q")
    submission_body["view"]["state"]["values"][actions.BACKBLAST_COQ] = {
        actions.BACKBLAST_COQ: {"type": "multi_users_select", "selected_users": ["U_COQ"]}
    }

    saved = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    assert (saved["qUserId"], saved["coQUserIds"]) == (1, [2, 7])
    assert "\n*Q*: <@U_Q>, <@U_COQ>, Mainframe\n" in _posted_text(posting_context)


@pytest.mark.parametrize(
    "listed, q, co_q, q_line, saved_q_line, q_id, co_q_ids, attendees",
    [
        ("co_q:7", "U_VISITOR", None, "*Q*: <@U_VISITOR>", "Q: U_VISITOR ", 7, [], [3, 7]),
        ("co_q:7", "U_Q", "U_VISITOR", "*Q*: <@U_Q>, <@U_VISITOR>", "Q: U_Q , U_VISITOR", 1, [7], [1, 3, 7]),
        ("q:7", None, "U_VISITOR", "*Q*: Mainframe", "Q: Mainframe ", 7, [], [3, 7]),
        ("q:7", None, "U_COQ", "*Q*: Mainframe, <@U_COQ>", "Q: Mainframe , U_COQ", 7, [2], [2, 3, 7]),
    ],
    ids=["as_q", "as_co_q", "visiting_q_as_co_q", "someone_else_as_co_q"],
)
def test_a_visiting_leader_also_picked_as_a_leader_here_is_named_and_counted_once(
    submission_body,
    posting_context,
    region_record,
    monkeypatch,
    listed,
    q,
    co_q,
    q_line,
    saved_q_line,
    q_id,
    co_q_ids,
    attendees,
):
    monkeypatch.setitem(ATTENDEE_IDS, "U_VISITOR", 7)
    _with_visitors(submission_body, posting_context, [listed], q=q)
    submission_body["view"]["state"]["values"][actions.BACKBLAST_COQ] = {
        actions.BACKBLAST_COQ: {"type": "multi_users_select", "selected_users": [co_q] if co_q else []}
    }

    saved = _post_scheduled_backblast(submission_body, posting_context, region_record)

    posted = _posted_text(posting_context).splitlines()
    assert q_line in posted
    assert f"*COUNT*: {len(attendees)}" in posted
    assert saved_q_line in saved["backblast"].splitlines()
    assert saved["qUserId"] == q_id
    assert saved["coQUserIds"] == co_q_ids
    assert sorted(saved["paxUserIds"]) == attendees
    assert saved["paxCount"] == len(attendees)


@pytest.mark.parametrize(
    "listed, q, q_line, q_id, co_q_ids, attendees",
    [
        ("q:7", None, "*Q*: Mainframe", 7, [], [7]),
        ("co_q:7", "U_Q", "*Q*: <@U_Q>, Mainframe", 1, [7], [1, 7]),
    ],
    ids=["visiting_q", "visiting_co_q"],
)
def test_a_visiting_leader_also_picked_as_a_pax_here_keeps_their_role_and_counts_once(
    submission_body, posting_context, region_record, monkeypatch, listed, q, q_line, q_id, co_q_ids, attendees
):
    monkeypatch.setitem(ATTENDEE_IDS, "U_VISITOR", 7)
    _with_visitors(submission_body, posting_context, [listed], q=q, pax=("U_VISITOR",))

    saved = _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert q_line in _posted_text(posting_context).splitlines()
    assert saved["qUserId"] == q_id
    assert saved["coQUserIds"] == co_q_ids
    assert sorted(saved["paxUserIds"]) == attendees
    assert saved["paxCount"] == len(attendees)


def test_a_visitor_also_picked_as_a_pax_by_their_account_here_is_named_and_counted_once(
    submission_body, posting_context, region_record, monkeypatch
):
    monkeypatch.setitem(ATTENDEE_IDS, "U_VISITOR", 7)
    _with_visitors(submission_body, posting_context, ["7", "8"], q="U_Q", pax=("U_VISITOR",))

    saved = _post_scheduled_backblast(submission_body, posting_context, region_record)

    [pax_line] = [line for line in _posted_text(posting_context).splitlines() if line.startswith("*PAX*")]
    [saved_pax_line] = [line for line in saved["backblast"].splitlines() if line.startswith("PAX:")]
    assert "<@U_VISITOR>" in pax_line and "Mainframe" not in pax_line and "Patch" in pax_line
    assert saved_pax_line.count("U_VISITOR") == 1 and "Mainframe" not in saved_pax_line and "Patch" in saved_pax_line
    assert sorted(saved["paxUserIds"]) == [1, 7, 8]
    assert saved["paxCount"] == 3


def test_picking_a_q_here_replaces_the_visiting_q_who_stays_a_pax(submission_body, posting_context, region_record):
    _with_visitors(submission_body, posting_context, ["q:7"], q="U_Q")

    saved = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    assert (saved["qUserId"], saved["coQUserIds"]) == (1, [])
    assert sorted(saved["paxUserIds"]) == [1, 3, 7]


def test_a_leader_removed_and_searched_for_again_is_a_pax(submission_body, posting_context, region_record):
    _with_visitors(submission_body, posting_context, ["7"], q="U_Q")

    saved = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    assert (saved["qUserId"], saved["coQUserIds"]) == (1, [])
    assert 7 in saved["paxUserIds"]


def test_a_visiting_q_can_be_the_only_attendee(submission_body, posting_context, region_record):
    _with_visitors(submission_body, posting_context, ["q:7"], pax=())

    saved = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    assert (saved["qUserId"], saved["paxUserIds"], saved["paxCount"]) == (7, [7], 1)
    assert "\n*PAX*: Mainframe\n" in _posted_text(posting_context)


def test_a_visiting_q_without_an_f3_name_can_be_saved(submission_body, posting_context, region_record):
    blocks = _opened_form_blocks(region_record, [_attendance(Attendance_Type.q, visitor=6)])
    assert _visitor_options(blocks) == [("a PAX (Q)", "q:6")]
    _with_visitors(submission_body, posting_context, ["q:6"])

    saved = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    assert saved["qUserId"] == 6
    assert "\n*Q*: a PAX\n*PAX*: <@U_PAX> , a PAX\n" in _posted_text(posting_context)


def test_a_visiting_q_listed_twice_counts_once(submission_body, posting_context, region_record):
    _with_visitors(submission_body, posting_context, ["q:7", "7"])

    saved = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    assert (saved["qUserId"], sorted(saved["paxUserIds"]), saved["paxCount"]) == (7, [3, 7], 2)


def test_a_visiting_co_q_whose_user_is_gone_is_left_out(submission_body, posting_context, region_record):
    _with_visitors(submission_body, posting_context, ["co_q:7", "co_q:9"], q="U_Q")

    saved = _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True)

    assert (saved["qUserId"], saved["coQUserIds"]) == (1, [7])


def test_a_notice_without_a_q_field_gets_no_error_for_one():
    assert backblast.missing_q_errors({"view": {"blocks": [], "state": {"values": {}}}}) == {}


def test_a_visiting_q_whose_user_is_gone_stops_the_save(submission_body, posting_context, region_record):
    _with_visitors(submission_body, posting_context, ["q:9"])

    _post_scheduled_backblast(submission_body, posting_context, region_record, edit=True, saves=False)

    posting_context.client.chat_update.assert_not_called()
    assert "no Q" in posting_context.client.chat_postMessage.call_args.kwargs["text"]


@pytest.mark.parametrize("callback_id", [actions.BACKBLAST_CALLBACK_ID, actions.BACKBLAST_EDIT_CALLBACK_ID])
@pytest.mark.parametrize("q, options, refused", [(None, ["7"], True), (None, ["q:7"], False), ("U_Q", ["7"], False)])
def test_a_backblast_left_with_no_q_is_refused_in_the_form(
    submission_body, posting_context, monkeypatch, callback_id, q, options, refused
):
    import main

    _with_visitors(submission_body, posting_context, options, q=q)
    submission_body["type"] = "view_submission"
    submission_body["view"]["callback_id"] = callback_id
    submission_body["team"] = {"id": "T_TEST"}
    handler = MagicMock(__name__="handle_backblast_post")
    monkeypatch.setitem(main.MAIN_MAPPER["view_submission"], callback_id, (handler, False, False))
    monkeypatch.setattr(main, "get_region_record", MagicMock())
    ack = MagicMock()

    main.main_response(submission_body, MagicMock(), MagicMock(), ack, {})

    if refused:
        ack.assert_called_once_with(response_action="errors", errors={actions.BACKBLAST_Q: ANY})
        handler.assert_not_called()
    else:
        ack.assert_called_once_with()
        handler.assert_called_once()


@pytest.mark.parametrize("user_id, opens", [("U_POSTER", True), ("U_OTHER", False)])
def test_a_locked_backblast_with_no_q_on_its_post_opens_only_for_its_leaders(
    monkeypatch, region_record, user_id, opens
):
    region_record.editing_locked = 1
    monkeypatch.setattr(backblast.constants, "ALL_USERS_ARE_ADMINS", False)
    monkeypatch.setattr(backblast, "get_user", MagicMock(return_value=SimpleNamespace(user_id=3)))
    monkeypatch.setattr(backblast, "get_admin_users", MagicMock(return_value=[]))
    monkeypatch.setattr(backblast, "get_aoq_users", MagicMock(return_value=[]))
    build_form = MagicMock()
    monkeypatch.setattr(backblast, "build_backblast_form", build_form)
    payload = {actions.BACKBLAST_OP: "U_POSTER", actions.BACKBLAST_COQ: []}
    body = {"user_id": user_id, "message": {"metadata": {"event_payload": payload}}, actions.LOADING_ID: "V1"}

    backblast.handle_backblast_edit_button(body, MagicMock(), MagicMock(), {}, region_record)

    assert build_form.called is opens
