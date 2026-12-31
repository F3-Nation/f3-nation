import io
import json
import logging
import os
import sys
from unittest.mock import MagicMock, patch

import pytest
from slack_sdk.errors import SlackApiError

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from google.cloud.logging_v2.handlers import StructuredLogHandler

from features import backblast, positions
from features.calendar import ao, event_instance, home, series
from infrastructure.api_client.exceptions import F3ApiError
from main import main_response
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


def test_a_created_event_whose_creator_is_not_its_q_says_so_and_logs_the_api_failure():
    failure = F3ApiError(500, "down")
    handler = MagicMock(side_effect=event_instance.EventCreatorNotQError(failure))
    body = {"type": "shortcut", "callback_id": "calendar_shortcut", "team": {"id": "T_TEST"}}
    logger = MagicMock()
    with (
        patch("main.MAIN_MAPPER", {"shortcut": {"calendar_shortcut": (handler, False, False)}}),
        patch("main.get_region_record", return_value=MagicMock()),
        patch("main.send_error_response") as response,
    ):
        main_response(body, logger, MagicMock(), MagicMock(), {})
    assert "The event was created" in response.call_args.kwargs["error"]
    logger.error.assert_called_once()
    assert logger.error.call_args.kwargs["exc_info"] is failure
    assert logger.error.call_args.kwargs["extra"]["json_fields"]["status"] == "500"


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
    marker = "SECRET_EVENT_NAME"
    slack_error = SlackApiError(
        "Slack rejected modal",
        {
            "error": "invalid_arguments",
            "response_metadata": {"messages": [f"payload contained {marker}"]},
            "url": "https://slack.com/api/views.update",
        },
    )

    def failing_handler(**kwargs):
        raise slack_error

    stream = io.StringIO()
    structured = StructuredLogHandler(stream=stream)
    records: list[logging.LogRecord] = []

    class Capture(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            records.append(record)

    logger = logging.getLogger("tests.main_response.slack_privacy")
    previous_handlers, previous_level, previous_propagate = logger.handlers[:], logger.level, logger.propagate
    logger.setLevel(logging.ERROR)
    logger.propagate = False
    logger.handlers = [structured, Capture()]
    body = {"type": "shortcut", "callback_id": "calendar_shortcut", "team": {"id": "T123"}}
    try:
        with (
            patch("main.MAIN_MAPPER", {"shortcut": {"calendar_shortcut": (failing_handler, False, False)}}),
            patch("main.get_region_record", return_value=MagicMock()),
            patch("main.send_error_response"),
        ):
            main_response(body, logger, MagicMock(), MagicMock(), {})
    finally:
        logger.handlers = previous_handlers
        logger.setLevel(previous_level)
        logger.propagate = previous_propagate
        structured.close()

    output = stream.getvalue()
    assert marker not in output
    assert "slack.com/api" not in output
    assert "Slack rejected modal" not in output
    payload = next(entry for entry in map(json.loads, output.splitlines()) if entry.get("severity") == "ERROR")
    assert payload["message"] == (
        "slack.api.handler_failed type=shortcut handler=failing_handler error=invalid_arguments"
    )
    assert payload["error"] == "invalid_arguments"
    assert payload["handler"] == "failing_handler"
    assert len(records) == 1
    record = records[0]
    assert record.exc_info is None
    safe = record.posthog_exception
    assert type(safe).__name__ == "SlackApiError"
    assert safe.__traceback__ is slack_error.__traceback__
    assert marker not in str(safe)


def test_http_retry_does_not_reverse_a_preblast_toggle():
    toggle = actions.EVENT_PREBLAST_HC_UN_HC
    body = {"type": "block_actions", "team": {"id": "T_TEST"}, "actions": [{"action_id": toggle}]}
    handler, ack, req = MagicMock(), MagicMock(), MagicMock()
    with (
        patch("main.MAIN_MAPPER", {"block_actions": {toggle: (handler, False, False)}}),
        patch("main.get_region_record", return_value=MagicMock()),
    ):
        for headers in ({}, {"x-slack-retry-num": ["1"]}, {}):
            req.headers = headers
            main_response(body, MagicMock(), MagicMock(), ack, {}, req=req)
    assert ack.call_count == 3
    assert handler.call_count == 2
