import importlib
import logging
from unittest.mock import MagicMock, patch

import main


def test_service_attaches_the_posthog_handler_as_slackbot():
    root = logging.getLogger()
    previous_handlers, previous_level = root.handlers[:], root.level
    # Patch both so the reload can't read a developer's .env or build a live client.
    try:
        with (
            patch("dotenv.load_dotenv"),
            patch("infrastructure.error_tracking.install_error_tracking") as install,
        ):
            importlib.reload(main)
    finally:
        for handler in root.handlers:
            if handler not in previous_handlers:
                handler.close()
        root.handlers[:] = previous_handlers
        root.setLevel(previous_level)
    install.assert_called_once_with(app="slackbot")


def test_failed_handler_is_logged_with_its_exception_and_an_event_name():
    error = RuntimeError("boom")

    def failing_handler(**kwargs):
        raise error

    body = {"type": "shortcut", "callback_id": "calendar_shortcut", "team": {"id": "T_TEST"}}
    logger = MagicMock()
    with (
        patch("main.MAIN_MAPPER", {"shortcut": {"calendar_shortcut": (failing_handler, False, False)}}),
        patch("main.get_region_record", return_value=MagicMock()),
        patch("main.send_error_response"),
    ):
        main.main_response(body, logger, MagicMock(), MagicMock(), {})

    logger.error.assert_called_once_with(
        "slack.handler.failed type=%s handler=%s", "shortcut", "failing_handler", exc_info=error
    )


def test_slack_api_error_is_logged_with_handler_code_and_stack():
    from slack_sdk.errors import SlackApiError

    slack_error = SlackApiError("request failed", {"error": "channel_not_found", "real_name": "Synthetic Name"})

    def failing_handler(**kwargs):
        raise slack_error

    body = {"type": "shortcut", "callback_id": "calendar_shortcut", "team": {"id": "T_TEST"}}
    logger = MagicMock()
    with (
        patch("main.MAIN_MAPPER", {"shortcut": {"calendar_shortcut": (failing_handler, False, False)}}),
        patch("main.get_region_record", return_value=MagicMock()),
        patch("main.send_error_response"),
    ):
        main.main_response(body, logger, MagicMock(), MagicMock(), {})

    logger.error.assert_called_once()
    args, kwargs = logger.error.call_args
    assert args == (
        "slack.api.handler_failed type=%s handler=%s error=%s",
        "shortcut",
        "failing_handler",
        "channel_not_found",
    )
    assert "exc_info" not in kwargs
    assert kwargs["extra"]["json_fields"] == {
        "event": "slack.api.handler_failed",
        "handler": "failing_handler",
        "error": "channel_not_found",
    }
    safe = kwargs["extra"]["posthog_exception"]
    assert safe is not slack_error
    assert type(safe).__name__ == "SlackApiError"
    assert safe.__traceback__ is slack_error.__traceback__
    assert "Synthetic Name" not in str(safe)
