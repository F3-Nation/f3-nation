import logging
import os
import sys
from unittest.mock import MagicMock, patch

import pytest
import requests
from slack_sdk.errors import SlackApiError

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from features import backblast, positions
from features.calendar import ao, event_instance, home, series
from infrastructure.api_client.exceptions import F3ApiError
from main import main_response
from tests import log_privacy
from utilities.routing import MAIN_MAPPER
from utilities.slack import actions


def test_missing_strava_connection_shows_reconnect_message_without_error_traceback():
    from infrastructure.strava_credentials import StravaNotConnectedError

    error = StravaNotConnectedError("Use the Strava button to reconnect.")
    handler = MagicMock(side_effect=error)
    body = {"type": "shortcut", "callback_id": "strava_shortcut", "team": {"id": "T_TEST"}}
    logger = MagicMock()
    with (
        patch("main.MAIN_MAPPER", {"shortcut": {"strava_shortcut": (handler, False, False)}}),
        patch("main.get_region_record", return_value=MagicMock()),
        patch("main.send_error_response") as response,
    ):
        main_response(body, logger, MagicMock(), MagicMock(), {})
    assert response.call_args.kwargs["error"] == str(error)
    logger.error.assert_not_called()
    logger.warning.assert_called_once()


def test_unlinked_identity_has_actionable_private_error_response():
    from utilities.helper_functions import UnlinkedSlackIdentityError

    error = UnlinkedSlackIdentityError()
    handler = MagicMock(side_effect=error)
    body = {"type": "shortcut", "callback_id": "calendar_shortcut", "team": {"id": "T_TEST"}}
    with (
        patch("main.MAIN_MAPPER", {"shortcut": {"calendar_shortcut": (handler, False, False)}}),
        patch("main.get_region_record", return_value=MagicMock()),
        patch("main.send_error_response") as response,
    ):
        main_response(body, MagicMock(), MagicMock(), MagicMock(), {})
    assert response.call_args.kwargs["error"] == str(error)


@pytest.mark.parametrize(
    ("action_prefix", "suffix", "expected_handler", "add_loading"),
    [
        (actions.BACKBLAST_NEW_BLANK_BUTTON, "", backblast.build_backblast_form, True),
        (actions.EVENT_PREBLAST_NEW_BUTTON, "", home.handle_event_preblast_select_button, False),
        (actions.AO_EDIT_DELETE, "_7", ao.handle_ao_edit_delete, False),
        (actions.EVENT_INSTANCE_EDIT_DELETE, "_7", event_instance.handle_event_instance_edit_delete, False),
        (actions.SERIES_EDIT_DELETE, "_7", series.handle_series_edit_delete, False),
        (actions.POSITION_EDIT_DELETE, "_7", positions.handle_position_edit_delete, False),
    ],
)
def test_restored_confirmation_actions_preserve_dispatch_contract(action_prefix, suffix, expected_handler, add_loading):
    assert MAIN_MAPPER["block_actions"][action_prefix] == (expected_handler, add_loading, False)
    events = []
    ack = MagicMock(side_effect=lambda: events.append("ack"))
    handler = MagicMock(side_effect=lambda **_: events.append("handler"))
    loading_form = MagicMock(side_effect=lambda **_: events.append("loading") or "V_LOADING")
    region = MagicMock()
    logger = MagicMock()
    client = MagicMock()
    context = {}
    action = {"action_id": action_prefix + suffix}
    if suffix:
        action["selected_option"] = {"value": "Delete"}
    else:
        action["value"] = "New Unscheduled Event"
    body = {
        "type": "block_actions",
        "team": {"id": "T_TEST"},
        "view": {"id": "V_PARENT"},
        "actions": [action],
    }

    with (
        patch.dict(MAIN_MAPPER["block_actions"], {action_prefix: (handler, add_loading, False)}),
        patch("main.add_loading_form", loading_form),
        patch("main.get_region_record", return_value=region),
    ):
        main_response(body, logger, client, ack, context)

    ack.assert_called_once_with()
    handler.assert_called_once_with(body=body, client=client, logger=logger, context=context, region_record=region)
    if add_loading:
        loading_form.assert_called_once_with(body=body, client=client)
        assert body[actions.LOADING_ID] == "V_LOADING"
        assert events == ["ack", "loading", "handler"]
    else:
        loading_form.assert_not_called()
        assert events == ["ack", "handler"]


@pytest.mark.parametrize(
    "action_id",
    [
        actions.CALENDAR_HOME_SHOW_MORE,
        actions.CALENDAR_HOME_SHOW_FIRST,
        actions.CALENDAR_HOME_FILTERS,
        actions.CALENDAR_HOME_SAVE_VIEW,
        actions.CALENDAR_HOME_RESET_VIEW,
    ],
)
def test_calendar_home_paging_and_filter_actions_redraw_in_place(action_id):
    assert MAIN_MAPPER["block_actions"][action_id] == (home.build_home_form, False, False)


def test_calendar_shortcut_acknowledges_before_loading_form_and_handler():
    events = []
    ack = MagicMock(side_effect=lambda: events.append("ack"))
    add_loading_form = MagicMock(side_effect=lambda **_: events.append("loading"))
    handler = MagicMock(side_effect=lambda **_: events.append("handler"))
    body = {"type": "shortcut", "callback_id": "calendar_shortcut", "team": {"id": "T123"}}

    with (
        patch("main.MAIN_MAPPER", {"shortcut": {"calendar_shortcut": (handler, True, False)}}),
        patch("main.add_loading_form", add_loading_form),
        patch("main.get_region_record", return_value=MagicMock()),
    ):
        main_response(body, MagicMock(), MagicMock(), ack, {})

    assert events == ["ack", "loading", "handler"]
    ack.assert_called_once_with()


def test_handler_failure_does_not_log_normal_completion():
    ack = MagicMock()
    handler = MagicMock(side_effect=RuntimeError("handler failed"))
    logger = MagicMock()
    body = {"type": "shortcut", "callback_id": "calendar_shortcut", "team": {"id": "T123"}}

    with (
        patch("main.MAIN_MAPPER", {"shortcut": {"calendar_shortcut": (handler, True, False)}}),
        patch("main.add_loading_form", return_value="V_LOADING"),
        patch("main.get_region_record", return_value=MagicMock()),
        patch("main.send_error_response") as send_error_response,
    ):
        main_response(body, logger, MagicMock(), ack, {})

    send_error_response.assert_called_once()
    assert not any(" took " in call.args[0] for call in logger.info.call_args_list)


def test_request_logging_does_not_record_slack_payload():
    ack = MagicMock()
    handler = MagicMock()
    logger = MagicMock()
    body = {
        "command": "/f3-calendar",
        "token": "SECRET_VERIFICATION_TOKEN",
        "response_url": "https://hooks.slack.com/SECRET_RESPONSE_URL",
        "user_id": "U_SECRET",
        "team_id": "T_SECRET",
    }

    with (
        patch("main.MAIN_MAPPER", {"command": {"/f3-calendar": (handler, False, False)}}),
        patch("main.get_region_record", return_value=MagicMock()),
    ):
        main_response(body, logger, MagicMock(), ack, {})

    assert logger.info.call_args_list[0].args == ("slack.request.received type=%s", "command")
    logged_values = " ".join(str(value) for call in logger.info.call_args_list for value in call.args)
    assert "SECRET" not in logged_values
    assert "hooks.slack.com" not in logged_values


def test_slack_handler_failure_logs_only_sanitized_error_code():
    slack_error = SlackApiError(
        "Slack rejected modal",
        {
            "error": "invalid_arguments",
            "response_metadata": {"messages": ["payload contained SECRET_EVENT_NAME"]},
            "url": "https://slack.com/api/views.update",
        },
    )
    handler = MagicMock(side_effect=slack_error)
    logger = MagicMock()
    body = {"type": "shortcut", "callback_id": "calendar_shortcut", "team": {"id": "T123"}}

    with (
        patch("main.MAIN_MAPPER", {"shortcut": {"calendar_shortcut": (handler, True, False)}}),
        patch("main.add_loading_form", return_value="V_LOADING"),
        patch("main.get_region_record", return_value=MagicMock()),
        patch("main.send_error_response"),
    ):
        main_response(body, logger, MagicMock(), MagicMock(), {})

    logger.error.assert_called_once_with(
        "slack.api.handler_failed type=%s handler=%s error=%s",
        "shortcut",
        "MagicMock",
        "invalid_arguments",
    )
    logged_values = " ".join(str(value) for call in logger.error.call_args_list for value in call.args)
    assert "SECRET_EVENT_NAME" not in logged_values
    assert "slack.com/api" not in logged_values


def _dispatch_failing_handler(error):
    handler = MagicMock(side_effect=error)
    handler.__name__ = "failing_handler"
    body = {"type": "shortcut", "callback_id": "calendar_shortcut", "team": {"id": "T123"}}
    region = MagicMock()
    with (
        patch("main.MAIN_MAPPER", {"shortcut": {"calendar_shortcut": (handler, False, False)}}),
        patch("main.get_region_record", region),
        patch("main.send_error_response") as send_error_response,
    ):
        main_response(body, logging.getLogger("test_main_response"), MagicMock(), MagicMock(), {})
    send_error_response.assert_called_once()
    return handler


@pytest.mark.parametrize("make_error", [log_privacy.database_error, lambda: RuntimeError(log_privacy.SENSITIVE_TEXT)])
def test_handler_failure_logs_where_it_failed_without_the_message(make_error, caplog, capsys):
    _dispatch_failing_handler(make_error())

    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.request.handler_failed")
    fields = record.json_fields
    assert (fields["request_type"], fields["handler"], fields["team_id"]) == ("shortcut", "failing_handler", "T123")
    assert fields["error_type"] in {"StatementError", "RuntimeError"}
    assert "main.py" in fields["error_stack"]
    assert "status_code" not in fields


def test_f3_api_failure_logs_its_status_code_not_its_detail(caplog, capsys):
    _dispatch_failing_handler(F3ApiError(409, log_privacy.SENSITIVE_TEXT))

    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.request.handler_failed")
    assert (record.json_fields["error_type"], record.json_fields["status_code"]) == ("F3ApiError", 409)


def test_f3_api_network_failure_logs_the_class_of_the_error_it_wraps(caplog, capsys):
    error = F3ApiError(0, log_privacy.SENSITIVE_TEXT)
    error.__cause__ = requests.ConnectTimeout(log_privacy.SENSITIVE_TEXT)
    _dispatch_failing_handler(error)

    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.request.handler_failed")
    assert (record.json_fields["status_code"], record.json_fields["cause_type"]) == (0, "ConnectTimeout")


def test_local_formatter_shows_failure_locations_without_the_message():
    from main import _LocalFormatter

    record = logging.LogRecord("t", logging.ERROR, __file__, 1, "%s", ("slack.request.handler_failed",), None)
    record.json_fields = {"error_stack": "main.py:1:f"}

    assert _LocalFormatter().format(record) == "slack.request.handler_failed error_stack=main.py:1:f"


def test_region_record_failure_logs_privately_and_still_runs_the_handler(caplog, capsys):
    handler = MagicMock()
    body = {"type": "shortcut", "callback_id": "calendar_shortcut", "team": {"id": "T123"}}
    with (
        patch("main.MAIN_MAPPER", {"shortcut": {"calendar_shortcut": (handler, False, False)}}),
        patch("main.get_region_record", side_effect=log_privacy.database_error()),
    ):
        main_response(body, logging.getLogger("test_main_response"), MagicMock(), MagicMock(), {})

    handler.assert_called_once()
    assert handler.call_args.kwargs["region_record"].team_id == "T123"
    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.request.region_record_failed", level=logging.WARNING)
    assert (record.json_fields["team_id"], record.json_fields["error_type"]) == ("T123", "StatementError")
