import importlib
import logging
import os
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


def test_f3_api_error_is_reported_once_with_its_status_and_stack():
    from infrastructure.api_client.exceptions import F3ApiError

    api_error = F3ApiError(500, '{"message": "failed for synthetic@example.test"}')

    def failing_handler(**kwargs):
        raise api_error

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
        "slack.f3_api.handler_failed type=%s handler=%s status=%s",
        "shortcut",
        "failing_handler",
        "500",
    )
    assert kwargs["exc_info"] is api_error
    assert kwargs["extra"]["json_fields"] == {
        "event": "slack.f3_api.handler_failed",
        "handler": "failing_handler",
        "status": "500",
    }
    assert "synthetic@example.test" not in repr(args)
    # The API's message stays in Cloud Logging below ERROR, scrubbed.
    detail = [c for c in logger.warning.call_args_list if c.args[0].startswith("slack.f3_api.detail")]
    assert len(detail) == 1
    assert detail[0].args[1] == "500"
    assert "synthetic@example.test" not in detail[0].args[2]
    assert "<email>" in detail[0].args[2]


def test_tests_never_report_to_posthog_at_import():
    from infrastructure.error_tracking import PostHogErrorHandler

    assert os.environ["SLACKBOT_ENV"] == "test"
    assert not [h for h in logging.getLogger().handlers if isinstance(h, PostHogErrorHandler)]
