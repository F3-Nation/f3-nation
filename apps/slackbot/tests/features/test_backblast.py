import copy
import datetime
import json
import logging
import os
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

import pytest
from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    EventInstance,
    EventType_x_EventInstance,
    Location,
    Org,
    Series_Exception,
)

from features.backblast import (
    backblast_middleware,
    build_backblast_form,
    build_missing_backblasts_form,
    handle_backblast_post,
    handle_missing_backblasts_overflow,
)
from utilities.slack import actions, forms
from utilities.slack import orm as slack_orm


@pytest.fixture(autouse=True)
def isolated_backblast_forms():
    with (
        patch.object(forms, "BACKBLAST_FORM", copy.deepcopy(forms.BACKBLAST_FORM)),
        patch.object(forms, "UNSCHEDULED_BACKBLAST_BLOCKS", copy.deepcopy(forms.UNSCHEDULED_BACKBLAST_BLOCKS)),
    ):
        yield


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
        patch(
            "features.backblast.get_user",
            return_value=SimpleNamespace(user_id=1, slack_id="U_TEST", user_name="Test PAX", avatar_url=None),
        ) as get_user,
        patch("features.backblast.upload_files_to_storage") as upload_files,
        patch("features.backblast.post_bot_log"),
    ):
        db_manager.get.return_value = ao_record
        db_manager.find_records.return_value = []
        db_manager.create_record.return_value = SimpleNamespace(id=42)
        yield SimpleNamespace(
            client=client,
            db_manager=db_manager,
            get_user=get_user,
            upload_files=upload_files,
            ao_record=ao_record,
        )


def _assert_ineligible_submission_rejected(posting_context):
    db_manager = posting_context.db_manager
    db_manager.get.assert_not_called()
    for operation in ("create_record", "create_records", "update_record", "update_records", "delete_records"):
        getattr(db_manager, operation).assert_not_called()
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
    for operation in ("create_record", "create_records", "update_record", "update_records", "delete_records"):
        getattr(posting_context.db_manager, operation).assert_not_called()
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
        patch("features.backblast.event_attendance_query", return_value=[event]),
        patch("features.backblast.get_admin_users", return_value=[]),
        patch("features.backblast.get_aoq_users", return_value=[]),
    ):
        backblast_middleware(body, client, MagicMock(), {}, region_record)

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

    associations = [
        call.args[0]
        for call in db_manager.create_record.call_args_list
        if isinstance(call.args[0], EventType_x_EventInstance)
    ]
    assert [(association.event_instance_id, association.event_type_id) for association in associations] == [(42, 12)]
    db_manager.update_record.assert_called_once()
    assert db_manager.update_record.call_args.args[:2] == (EventInstance, 42)
    assert db_manager.update_records.call_args.kwargs["fields"][EventType_x_EventInstance.event_type_id] == 12
    posting_context.client.chat_postMessage.assert_called_once()
    assert "saved but not posted yet" in posting_context.client.chat_postMessage.call_args.kwargs["text"]


def test_existing_backblast_saves_inactive_historical_event_type(region_record, submission_body, posting_context):
    historical_type = SimpleNamespace(id=12, name="Retired Regional Type", is_active=False, specific_org_id=10)
    event_record = SimpleNamespace(
        id=42,
        start_date=datetime.date(2026, 9, 30),
        org=posting_context.ao_record,
        event_types=[historical_type],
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
    db_manager.create_record.assert_not_called()
    db_manager.update_record.assert_called_once()
    assert db_manager.update_record.call_args.args[:2] == (EventInstance, 42)
    assert db_manager.update_records.call_args.kwargs["fields"][EventType_x_EventInstance.event_type_id] == 12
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


def _post_downrange_backblast(submission_body, posting_context, region_record, monkeypatch, client_for_team, meta):
    """Edit a backblast whose two PAX come from home regions (100, 200) that both accept cross-posts."""
    event_record = SimpleNamespace(
        id=42,
        start_date=datetime.date(2026, 9, 30),
        org=posting_context.ao_record,
        event_types=[SimpleNamespace(id=12, name="Bootcamp", is_active=True, specific_org_id=None)],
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
            return SimpleNamespace(id=10, name="Test Region")
        return spaces[record_id]

    def find_records(model, *args, **kwargs):
        if getattr(model, "__name__", "") == "User":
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
    monkeypatch.setattr("features.backblast.time.sleep", lambda seconds: None)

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

    assert downrange_client.chat_postMessage.call_count == 2
    for call in downrange_client.chat_postMessage.call_args_list:
        text = json.dumps(call.kwargs["blocks"])
        assert "weather" not in text.lower()
        assert "gloom_misery_index" not in text and "GMI" not in text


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
    location=None,
    start_time="0530",
    logger=None,
):
    """Submit a backblast for a scheduled event with one Slack PAX, and return the meta and text saved."""
    event_record = SimpleNamespace(
        id=42,
        start_date=datetime.date(2026, 10, 5),
        start_time=start_time,
        org=posting_context.ao_record,
        event_types=[SimpleNamespace(id=12, name="Bootcamp", is_active=True, specific_org_id=None)],
        location_id=7,
        meta=meta if meta is not None else {},
    )
    location = location or SimpleNamespace(id=7, latitude=35.2271, longitude=-80.8431)
    submission_body["view"]["callback_id"] = (
        actions.BACKBLAST_EDIT_CALLBACK_ID if edit else actions.BACKBLAST_CALLBACK_ID
    )
    submission_body["view"]["private_metadata"] = json.dumps(
        {"event_instance_id": 42, "channel_id": "C_TEST", "message_ts": "123.456"}
    )
    values = submission_body["view"]["state"]["values"]
    for action in (actions.BACKBLAST_EVENT_TYPE, actions.BACKBLAST_AO, actions.BACKBLAST_DATE):
        del values[action]
    values[actions.BACKBLAST_SEND_OPTIONS][actions.BACKBLAST_SEND_OPTIONS]["selected_option"] = {"value": send}

    def get_record(model, record_id, **kwargs):
        if model is EventInstance:
            return event_record
        if model is Location:
            assert record_id == 7
            if isinstance(location, Exception):
                raise location
            return location
        return SimpleNamespace(id=10, name="Test Region")

    posting_context.db_manager.get.side_effect = get_record
    posting_context.client.chat_postMessage.return_value = {
        "channel": "C_TEST",
        "ts": "999.000",
        "message": {"blocks": [{}, {}]},
    }
    handle_backblast_post(submission_body, posting_context.client, logger or MagicMock(), {}, region_record)

    fields = posting_context.db_manager.update_record.call_args.kwargs["fields"]
    return fields[EventInstance.meta], fields[EventInstance.backblast]


def _posted_text(posting_context):
    call = posting_context.client.chat_update.call_args or posting_context.client.chat_postMessage.call_args
    return call.kwargs["blocks"][0]["text"]["text"]


def test_first_backblast_captures_weather_into_meta_and_text(submission_body, posting_context, region_record):
    with patch("features.backblast.capture_weather", return_value=dict(CAPTURED_WEATHER)) as capture:
        meta, plain_text = _post_scheduled_backblast(submission_body, posting_context, region_record)

    capture.assert_called_once_with(
        35.2271,
        -80.8431,
        datetime.date(2026, 10, 5),
        "0530",
        log_context={"event_instance_id": 42, "location_id": 7},
    )
    assert meta["weather"] == CAPTURED_WEATHER
    assert meta["gloom_misery_index"] == 5
    posted = _posted_text(posting_context)
    assert (
        '*COUNT*: 1\n*WEATHER*: 🌨️ 28°F, Light Snow, 0.02" precip\n*GMI*: 🥶 5 (feels like 4° below freezing + 1 PAX)'
        in posted
    )
    assert (
        'COUNT: 1\nWEATHER: 🌨️ 28°F, Light Snow, 0.02" precip\nGMI: 🥶 5 (feels like 4° below freezing + 1 PAX)\n'
        in plain_text
    )


def test_save_and_send_later_captures_weather(submission_body, posting_context, region_record):
    with patch("features.backblast.capture_weather", return_value=dict(CAPTURED_WEATHER)):
        meta, plain_text = _post_scheduled_backblast(
            submission_body, posting_context, region_record, send="Save and send later"
        )

    assert meta["weather"] == CAPTURED_WEATHER
    assert meta["gloom_misery_index"] == 5
    assert "WEATHER: 🌨️ 28°F" in plain_text


def test_edit_keeps_stored_weather_without_fetching_again(submission_body, posting_context, region_record):
    stored = {"weather": dict(CAPTURED_WEATHER), "gloom_misery_index": 9, "Custom Removed": "old"}
    submission_body["view"]["state"]["values"][actions.BACKBLAST_COUNT] = {
        actions.BACKBLAST_COUNT: {"type": "number_input", "value": "6"}
    }
    with patch("features.backblast.capture_weather") as capture:
        meta, _ = _post_scheduled_backblast(submission_body, posting_context, region_record, meta=stored, edit=True)

    capture.assert_not_called()
    assert meta["weather"] == CAPTURED_WEATHER
    assert meta["gloom_misery_index"] == 10
    assert "Custom Removed" not in meta
    assert "*GMI*: 🥶 10 (feels like 4° below freezing + 6 PAX)" in _posted_text(posting_context)


def test_unavailable_weather_is_stored(submission_body, posting_context, region_record):
    with patch("features.backblast.capture_weather", return_value={"status": "unavailable"}):
        meta, plain_text = _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert meta["weather"] == {"status": "unavailable"}
    assert "gloom_misery_index" not in meta
    assert "WEATHER" not in plain_text
    assert "WEATHER" not in _posted_text(posting_context)


def test_edit_keeps_stored_unavailable_without_fetching_again(submission_body, posting_context, region_record):
    with patch("features.backblast.capture_weather") as capture:
        meta, plain_text = _post_scheduled_backblast(
            submission_body, posting_context, region_record, meta={"weather": {"status": "unavailable"}}, edit=True
        )

    capture.assert_not_called()
    assert meta["weather"] == {"status": "unavailable"}
    assert "WEATHER" not in plain_text


def test_backblast_before_start_stores_no_weather(submission_body, posting_context, region_record):
    with patch("features.backblast.capture_weather", return_value=None):
        meta, plain_text = _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert "weather" not in meta
    assert "WEATHER" not in plain_text


def test_weather_setting_off_captures_but_hides_lines(submission_body, posting_context, region_record):
    region_record.backblast_weather_enabled = False
    with patch("features.backblast.capture_weather", return_value=dict(CAPTURED_WEATHER)):
        meta, plain_text = _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert meta["weather"] == CAPTURED_WEATHER
    assert meta["gloom_misery_index"] == 5
    assert "WEATHER" not in plain_text and "GMI" not in plain_text
    posted = _posted_text(posting_context)
    assert "WEATHER" not in posted and "GMI" not in posted


@pytest.mark.parametrize(
    ("start_time", "location"),
    [
        (None, None),
        ("0530", SimpleNamespace(id=7, latitude=None, longitude=None)),
    ],
    ids=["no_start_time", "no_coordinates"],
)
def test_weather_is_skipped_without_start_time_or_coordinates(
    submission_body, posting_context, region_record, start_time, location
):
    with patch("features.backblast.capture_weather") as capture:
        meta, _ = _post_scheduled_backblast(
            submission_body, posting_context, region_record, start_time=start_time, location=location
        )

    capture.assert_not_called()
    assert "weather" not in meta


def test_a_failed_location_read_posts_without_weather(submission_body, posting_context, region_record):
    logger = MagicMock()
    with patch("features.backblast.capture_weather") as capture:
        meta, plain_text = _post_scheduled_backblast(
            submission_body, posting_context, region_record, location=TimeoutError("pool exhausted"), logger=logger
        )

    capture.assert_not_called()
    logger.warning.assert_called_once_with(
        "slack.backblast.weather_location_read_failed", extra={"json_fields": {"location_id": 7}}, exc_info=True
    )
    assert "weather" not in meta
    assert "COUNT: 1" in plain_text
    posting_context.client.chat_postMessage.assert_called_once()


def test_weather_lines_give_way_when_the_post_would_exceed_slacks_limit(
    submission_body, posting_context, region_record, monkeypatch
):
    # A limit the header alone fits under but the weather lines would push it past.
    monkeypatch.setattr("features.backblast.SLACK_SECTION_TEXT_LIMIT", 150)
    with patch("features.backblast.capture_weather", return_value=dict(CAPTURED_WEATHER)):
        meta, plain_text = _post_scheduled_backblast(submission_body, posting_context, region_record)

    posted = _posted_text(posting_context)
    assert "WEATHER" not in posted and "GMI" not in posted
    assert "*COUNT*: 1" in posted
    assert meta["weather"] == CAPTURED_WEATHER
    assert "WEATHER: 🌨️ 28°F" in plain_text


def _with_custom_field(name, value):
    """Make the backblast form also return a region custom field, as if the Q filled it in."""
    original = slack_orm.BlockView.get_selected_values

    def get_selected_values(self, body):
        return {**original(self, body), actions.CUSTOM_FIELD_PREFIX + name: value}

    return patch.object(slack_orm.BlockView, "get_selected_values", get_selected_values)


@pytest.mark.parametrize("field_name", ["weather", "gloom_misery_index"])
def test_custom_field_cannot_write_the_weather_keys(submission_body, posting_context, region_record, field_name):
    with patch("features.backblast.capture_weather", return_value=None), _with_custom_field(field_name, "Rainy"):
        meta, _ = _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert field_name not in meta


def test_a_non_record_in_meta_weather_is_not_treated_as_a_capture(submission_body, posting_context, region_record):
    with patch("features.backblast.capture_weather", return_value=dict(CAPTURED_WEATHER)) as capture:
        meta, _ = _post_scheduled_backblast(
            submission_body, posting_context, region_record, meta={"weather": "Rainy"}, edit=True
        )

    capture.assert_called_once()
    assert meta["weather"] == CAPTURED_WEATHER


def test_gmi_uses_the_feels_like_temperature(submission_body, posting_context, region_record):
    breezy = {**CAPTURED_WEATHER, "temperature_f": 34.0, "feels_like_f": 25.0}
    with patch("features.backblast.capture_weather", return_value=breezy):
        meta, plain_text = _post_scheduled_backblast(submission_body, posting_context, region_record)

    assert meta["gloom_misery_index"] == 8
    assert "GMI: 🥶 8 (feels like 7° below freezing + 1 PAX)" in plain_text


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


def _saved_attendance_types(posting_context):
    """{user_id: attendance_type} of the actual attendance the backblast saved."""
    [records] = [call.args[0] for call in posting_context.db_manager.create_records.call_args_list]
    assert all(record.is_planned is False for record in records)
    return {record.user_id: record.attendance_type for record in records}


@pytest.mark.parametrize("send", ["Send now", "Save and send later"])
def test_backblast_saves_each_attendee_with_their_type(submission_body, posting_context, region_record, send):
    _with_q_co_q_and_pax(submission_body, posting_context)

    with patch("features.backblast.backblast_weather", return_value=None):
        _post_scheduled_backblast(submission_body, posting_context, region_record, send=send)

    assert _saved_attendance_types(posting_context) == {
        1: Attendance_Type.q,
        2: Attendance_Type.co_q,
        3: Attendance_Type.pax,
    }


def test_new_unscheduled_backblast_signs_the_q_up_as_its_planned_q(region_record, submission_body, posting_context):
    _with_q_co_q_and_pax(submission_body, posting_context)
    posting_context.db_manager.find_first_record.return_value = SimpleNamespace(
        id=12, name="Active Type", is_active=True, specific_org_id=None
    )

    handle_backblast_post(submission_body, posting_context.client, MagicMock(), {}, region_record)

    [planned] = [
        call.args[0]
        for call in posting_context.db_manager.create_record.call_args_list
        if isinstance(call.args[0], Attendance)
    ]
    assert (planned.event_instance_id, planned.user_id, planned.is_planned) == (42, 1, True)
    assert planned.attendance_type == Attendance_Type.q
    assert _saved_attendance_types(posting_context) == {
        1: Attendance_Type.q,
        2: Attendance_Type.co_q,
        3: Attendance_Type.pax,
    }
