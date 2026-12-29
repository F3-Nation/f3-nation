import json
import logging
import signal

import pytest
from slack_sdk.errors import SlackApiError
from sqlalchemy.exc import StatementError

from infrastructure import error_tracking
from infrastructure.error_tracking import LoggedError, PostHogErrorHandler

_FRAME_SOURCE_KEYS = ("pre_context", "context_line", "post_context")


def serialized_event_without_source(event: dict) -> str:
    """The captured event as JSON, without each frame's source lines.

    Those lines are the file around the raise. A marker that lives in this
    test would show up there even when the payload itself is clean.
    """
    copied = json.loads(json.dumps(event))
    for entry in (copied.get("properties") or {}).get("$exception_list") or []:
        if not isinstance(entry, dict):
            continue
        frames = ((entry.get("stacktrace") or {}).get("frames")) or []
        for frame in frames:
            if isinstance(frame, dict):
                for key in _FRAME_SOURCE_KEYS:
                    frame.pop(key, None)
    return json.dumps(copied)


ALLOWED_PROPERTIES = {
    "app",
    "service.name",
    "environment",
    "logger",
    "event",
    "job",
    "error_type",
    "error_module",
    "handler",
    "error",
    "$exception_fingerprint",
    "$process_person_profile",
}


class RecordingClient:
    def __init__(self, *args, **kwargs):
        self.init_args = args
        self.init_kwargs = kwargs
        self.captures = []
        self.flushes = []

    def capture_exception(self, exception, **kwargs):
        self.captures.append((exception, kwargs))

    def flush(self, timeout_seconds=None):
        self.flushes.append(timeout_seconds)


@pytest.fixture
def client():
    return RecordingClient()


@pytest.fixture
def test_logger(client):
    handler = PostHogErrorHandler(client, "slackbot", "staging")
    logger = logging.getLogger("tests.error_tracking")
    logger.addHandler(handler)
    logger.propagate = False
    logger.setLevel(logging.DEBUG)
    yield logger
    logger.removeHandler(handler)
    logger.propagate = True


@pytest.fixture
def enabled(monkeypatch):
    """A clean root logger and module state, with reporting configured for staging."""
    root = logging.getLogger()
    previous_handlers = root.handlers[:]
    gunicorn_error = logging.getLogger("gunicorn.error")
    previous_gunicorn_handlers = gunicorn_error.handlers[:]
    previous_sigterm = signal.getsignal(signal.SIGTERM)
    monkeypatch.setattr(error_tracking, "_client", None)
    monkeypatch.setattr(error_tracking, "Posthog", RecordingClient)
    monkeypatch.setenv("POSTHOG_KEY", "phc_synthetic")
    monkeypatch.setenv("SLACKBOT_ENV", "staging")
    monkeypatch.delenv("POSTHOG_HOST", raising=False)
    yield
    root.handlers[:] = previous_handlers
    gunicorn_error.handlers[:] = previous_gunicorn_handlers
    signal.signal(signal.SIGTERM, previous_sigterm)


def test_error_record_is_sent_and_warning_is_not(test_logger, client):
    test_logger.warning("slack.thing.slow")
    test_logger.info("slack.thing.ok")
    assert client.captures == []

    test_logger.error("slack.thing.failed")
    assert len(client.captures) == 1


def test_critical_record_is_sent_as_fatal(test_logger, client):
    test_logger.critical("slack.thing.down")
    _, kwargs = client.captures[0]
    assert kwargs["level"] == "fatal"


def test_record_with_exception_keeps_the_stack_and_drops_the_message(test_logger, client):
    try:
        raise ValueError("boom member 48291")
    except ValueError as exc:
        raised = exc
        test_logger.exception("slack.handler.failed type=%s", "view_submission")
    exception, kwargs = client.captures[0]
    assert exception is not raised
    assert exception.__traceback__ is raised.__traceback__
    assert str(exception) == "ValueError: slack.handler.failed"
    assert "48291" not in str(exception)
    assert "view_submission" not in str(exception)
    assert kwargs["level"] == "error"
    # The event name is kept for filtering, but a real exception is grouped by
    # PostHog on its stack, not collapsed into one issue per event name.
    assert kwargs["properties"]["event"] == "slack.handler.failed"
    assert "$exception_fingerprint" not in kwargs["properties"]


def test_record_without_exception_sends_a_synthetic_one_with_the_message(test_logger, client):
    test_logger.error("Error fetching region logo for org %s", 17)
    exception, kwargs = client.captures[0]
    assert isinstance(exception, LoggedError)
    assert str(exception) == "logged error"
    assert "17" not in str(exception)
    # No stack to group on, so the call site is the group.
    assert kwargs["properties"]["$exception_fingerprint"].startswith(
        "tests.error_tracking:test_record_without_exception_sends_a_synthetic_one_with_the_message:"
    )


@pytest.mark.parametrize(
    "message,expected",
    [
        ("slack.modal.update_failed error=not_found view=V123", "slack.modal.update_failed"),
        ("slack.hourly.job_failed", "slack.hourly.job_failed"),
        ("downrange.post_failed: Slack API error (not_in_channel)", "downrange.post_failed"),
    ],
)
def test_fingerprint_comes_from_the_event_name_prefix(test_logger, client, message, expected):
    test_logger.error(message)
    test_logger.error(message.replace("V123", "V999"))
    fingerprints = {kwargs["properties"]["$exception_fingerprint"] for _, kwargs in client.captures}
    assert fingerprints == {expected}
    assert client.captures[0][1]["properties"]["event"] == expected


def test_fingerprint_comes_from_json_fields_event(test_logger, client):
    test_logger.error("Token check failed", extra={"json_fields": {"event": "slack.token.check_failed"}})
    assert client.captures[0][1]["properties"]["$exception_fingerprint"] == "slack.token.check_failed"


def test_exception_without_event_name_is_grouped_by_posthog(test_logger, client):
    try:
        raise ValueError("boom")
    except ValueError:
        test_logger.exception("Error building preblast form")
    assert "$exception_fingerprint" not in client.captures[0][1]["properties"]
    assert str(client.captures[0][0]) == "ValueError: tests.error_tracking"


@pytest.mark.parametrize(
    "message",
    [
        "Error with sendmail",
        "SdkBlockView.update_modal failed",
        "slack.",
        "main.py failed to start",
        "app.py: boom",
        "slack.com timed out",
    ],
)
def test_ordinary_messages_have_no_event_name(test_logger, client, message):
    test_logger.error(message)
    assert "event" not in client.captures[0][1]["properties"]


def test_file_suffix_in_json_fields_event_falls_back_to_the_message(test_logger, client):
    test_logger.error("slack.thing.failed", extra={"json_fields": {"event": "main.py"}})
    assert client.captures[0][1]["properties"]["event"] == "slack.thing.failed"


def test_safe_json_fields_are_forwarded_and_free_text_is_not(test_logger, client):
    test_logger.error(
        "slack.hourly.job_failed",
        extra={
            "json_fields": {
                "event": "slack.hourly.job_failed",
                "job": "auto_preblast_send",
                "error_type": "ValueError",
                "user": "U012ABCDEF9",
            }
        },
    )
    properties = client.captures[0][1]["properties"]
    assert properties["job"] == "auto_preblast_send"
    assert properties["error_type"] == "ValueError"
    assert "user" not in properties
    assert "U012ABCDEF9" not in repr(client.captures[0][1])


def test_unsafe_forwarded_field_is_dropped(test_logger, client):
    test_logger.error(
        "slack.hourly.job_failed",
        extra={"json_fields": {"event": "slack.hourly.job_failed", "job": "a b@example.invalid"}},
    )
    assert "job" not in client.captures[0][1]["properties"]


def test_forwarded_field_that_scrub_would_change_is_dropped(test_logger, client):
    test_logger.error(
        "slack.thing.failed",
        extra={"json_fields": {"event": "slack.thing.failed", "error": "U0123ABCDE"}},
    )
    properties = client.captures[0][1]["properties"]
    assert "error" not in properties
    assert "U0123ABCDE" not in repr(properties)


def test_non_string_json_fields_are_not_forwarded(test_logger, client):
    test_logger.error(
        "slack.api.handler_failed",
        extra={
            "json_fields": {
                "event": "slack.api.handler_failed",
                "handler": "h",
                "error": None,
                "job": 7,
            }
        },
    )
    assert len(client.captures) == 1
    properties = client.captures[0][1]["properties"]
    assert properties["handler"] == "h"
    assert "error" not in properties
    assert "job" not in properties


def test_safe_exception_keeps_implicit_context_as_a_type_name():
    try:
        raise KeyError("secret")
    except KeyError:
        try:
            raise ValueError("other secret")
        except ValueError as exc:
            reported = error_tracking.safe_exception(exc)
    context = reported.__context__
    assert context is not None
    assert type(context).__name__ == "KeyError"
    assert reported.__suppress_context__ is False
    for copy in (reported, context):
        assert "secret" not in str(copy)
        assert "other secret" not in str(copy)


def test_posthog_exception_keeps_the_stack_when_exc_info_is_empty(client):
    try:
        raise SlackApiError("request failed", {"error": "channel_not_found", "real_name": "Synthetic Name"})
    except SlackApiError as exc:
        raised = exc
    safe = error_tracking.safe_exception(raised, "slack.api.handler_failed")
    record = logging.LogRecord(
        "tests.error_tracking",
        logging.ERROR,
        __file__,
        1,
        "slack.api.handler_failed type=%s handler=%s error=%s",
        ("shortcut", "failing_handler", "channel_not_found"),
        None,
    )
    record.json_fields = {
        "event": "slack.api.handler_failed",
        "handler": "failing_handler",
        "error": "channel_not_found",
    }
    record.posthog_exception = safe
    PostHogErrorHandler(client, "slackbot", "staging").handle(record)
    exception, kwargs = client.captures[0]
    assert type(exception).__name__ == "SlackApiError"
    assert exception.__traceback__ is raised.__traceback__
    assert "Synthetic Name" not in str(exception)
    assert kwargs["properties"]["handler"] == "failing_handler"
    assert kwargs["properties"]["error"] == "channel_not_found"
    assert "$exception_fingerprint" not in kwargs["properties"]


def test_properties_carry_app_and_environment_and_no_person_data(test_logger, client):
    test_logger.error(
        "slack.user.lookup_failed user=U012ABCDEF9 email=member@example.invalid",
        extra={"json_fields": {"event": "slack.user.lookup_failed", "user_id": "U012ABCDEF9"}},
    )
    exception, kwargs = client.captures[0]
    properties = kwargs["properties"]
    assert set(properties) <= ALLOWED_PROPERTIES
    assert properties["app"] == "slackbot"
    assert properties["service.name"] == "slackbot"
    assert properties["environment"] == "staging"
    assert properties["$process_person_profile"] is False
    assert kwargs["distinct_id"] == "slackbot"
    assert "U012ABCDEF9" not in repr(kwargs)
    assert "U012ABCDEF9" not in str(exception)
    assert "member@example.invalid" not in str(exception)


@pytest.mark.parametrize(
    "text,secret",
    [
        ("mail failed for member@example.invalid", "member@example.invalid"),
        ("call +15551234567 or (555) 123-4567", "5551234567"),
        ("call (555) 123-4567", "123-4567"),
        ("token xoxb-123-456-abcdef leaked", "xoxb-123-456-abcdef"),
        ("Authorization: Bearer abc.def.ghi", "abc.def.ghi"),
        ("user U012ABCDEF9 missing", "U012ABCDEF9"),
        ("Key (email)=(member@example.invalid) already exists. Key (name)=(Synthetic Name)", "Synthetic Name"),
        ("DETAIL:  Failing row contains (12, Synthetic Name, null, 2026-12-01).", "Synthetic Name"),
        (
            "Failing row contains (12, Runner (East), Synthetic First, Synthetic Last, null).",
            "Synthetic First",
        ),
        ("Failing row contains (12, Synthetic\nName, null).", "Synthetic"),
        ("socket token xapp-1-A012-345-abcdef rejected", "xapp-1-A012-345-abcdef"),
        ("could not connect to postgresql://f3user:p%40ss!word@db.internal:5432/f3", "p%40ss!"),
        ("could not connect to postgresql://f3user:p%40ss!word@db.internal:5432/f3", "word@"),
    ],
)
def test_scrub_removes_person_data_and_credentials(text, secret):
    assert secret not in error_tracking.scrub(text)


def test_scrub_keeps_ordinary_error_codes():
    text = "UNAVAILABLE: channel_not_found for event 1234 in team T01234567"
    assert error_tracking.scrub(text) == text


class ErrorWithMessage(Exception):
    def __init__(self, message):
        super().__init__("safe text")
        self.message = message


class ErrorWithDetail(Exception):
    def __init__(self, detail):
        super().__init__("safe text")
        self.detail = detail


@pytest.mark.parametrize(
    "error,secret,kept",
    [
        (
            StatementError("query failed", "SELECT 1", {"email": "member@example.invalid"}, None),
            "member@example.invalid",
            "query failed",
        ),
        (
            SlackApiError("request failed", {"ok": False, "error": "x", "real_name": "Synthetic Name"}),
            "Synthetic Name",
            "request failed",
        ),
        # The SDK reads exc.message, then exc.detail, before str(exc).
        (ErrorWithMessage("lookup failed for member@example.invalid"), "member@example.invalid", "lookup failed"),
        (
            ErrorWithDetail({"error": "rejected", "email": "member@example.invalid"}),
            "member@example.invalid",
            "rejected",
        ),
    ],
)
def test_real_sdk_events_carry_only_type_and_event_name(error, secret, kept):
    recorded = []

    def record_and_drop(event):
        # Run the module's hook, then drop the event: nothing is ever sent.
        recorded.append(error_tracking._scrub_event(event))
        return None

    client = error_tracking.build_client("phc_synthetic", send=False, sync_mode=True, before_send=record_and_drop)
    logger = logging.getLogger("tests.error_tracking.real_sdk")
    handler = PostHogErrorHandler(client, "slackbot", "staging")
    logger.addHandler(handler)
    logger.propagate = False
    try:
        try:
            raise error
        except Exception:
            logger.exception("slack.thing.failed")
    finally:
        logger.removeHandler(handler)
        logger.propagate = True

    assert len(recorded) == 1
    properties = recorded[0]["properties"]
    values = " ".join(entry["value"] for entry in properties["$exception_list"])
    assert secret not in values
    assert "slack.thing.failed" in values
    assert kept not in values
    payload = serialized_event_without_source(recorded[0])
    assert secret not in payload
    assert kept not in payload
    assert properties["$process_person_profile"] is False
    assert recorded[0]["distinct_id"] == "slackbot"


def test_before_send_scrubs_exception_list_values():
    event = {
        "properties": {
            "$exception_list": [
                {"type": "X", "value": "lookup failed for member@example.invalid"},
                {"type": "Y", "value": None},
                "not-a-dict",
            ]
        }
    }
    result = error_tracking._scrub_event(event)
    assert result is event
    assert result["properties"]["$exception_list"][0]["value"] == "lookup failed for <email>"


def test_real_sdk_keeps_distinct_types_and_drops_exception_text():
    class ApiTimeout(Exception):
        pass

    class ConnectionFailure(Exception):
        pass

    def wrapped(cause_type, text):
        try:
            raise cause_type(text)
        except cause_type as cause:
            raise RuntimeError("outer member 48291 secret@example.invalid") from cause

    recorded = []

    def record_and_drop(event):
        recorded.append(error_tracking._scrub_event(event))
        return None

    client = error_tracking.build_client("phc_synthetic", send=False, sync_mode=True, before_send=record_and_drop)
    logger = logging.getLogger("tests.error_tracking.distinct_types")
    handler = PostHogErrorHandler(client, "slackbot", "staging")
    logger.addHandler(handler)
    logger.propagate = False
    try:
        for cause_type, text in (
            (ApiTimeout, "timed out talking to member 48291"),
            (ConnectionFailure, "connection reset for secret@example.invalid"),
        ):
            try:
                wrapped(cause_type, text)
            except RuntimeError:
                logger.exception("slack.api.call_failed")
    finally:
        logger.removeHandler(handler)
        logger.propagate = True

    assert len(recorded) == 2
    first_types = [entry["type"] for entry in recorded[0]["properties"]["$exception_list"]]
    second_types = [entry["type"] for entry in recorded[1]["properties"]["$exception_list"]]
    assert "RuntimeError" in first_types
    assert "ApiTimeout" in first_types
    assert "ConnectionFailure" in second_types
    assert "ApiTimeout" not in second_types
    assert "LoggedError" not in first_types
    values = " ".join(entry["value"] for event in recorded for entry in event["properties"]["$exception_list"])
    assert "48291" not in values
    assert "secret@example.invalid" not in values
    assert "timed out talking" not in values
    assert "connection reset" not in values
    for event in recorded:
        payload = serialized_event_without_source(event)
        assert "48291" not in payload
        assert "secret@example.invalid" not in payload
        assert "timed out talking" not in payload
        assert "connection reset" not in payload
        for entry in event["properties"]["$exception_list"]:
            assert entry["stacktrace"]["frames"]


def test_real_sdk_event_hides_markers_outside_the_exception_value():
    """A bump that starts sending locals, notes, context or group members fails here.

    The markers are not emails or tokens, so the scrubber would not hide them
    if they reached the event. Source lines are stripped first: the markers
    are written in this file, and each frame quotes that source.
    """
    local_marker = "marker-local-7c1e"
    note_marker = "marker-note-7c1e"
    context_marker = "marker-context-7c1e"
    group_marker = "marker-group-7c1e"
    message_marker = "marker-message-7c1e"
    extra_marker = "marker-extra-7c1e"
    markers = (local_marker, note_marker, context_marker, group_marker, message_marker, extra_marker)

    def raise_planted():
        held = local_marker
        member = RuntimeError(group_marker)
        group = ExceptionGroup(message_marker, [member])
        group.add_note(note_marker)
        # Set directly so the raise is not inside an except (ruff B904) and
        # the context stays implicit: no __cause__.
        group.__context__ = RuntimeError(context_marker)
        if held != local_marker:
            raise RuntimeError(held)
        raise group

    recorded = []

    def record_and_drop(event):
        recorded.append(error_tracking._scrub_event(event))
        return None

    client = error_tracking.build_client("phc_synthetic", send=False, sync_mode=True, before_send=record_and_drop)
    logger = logging.getLogger("tests.error_tracking.planted_markers")
    handler = PostHogErrorHandler(client, "slackbot", "staging")
    logger.addHandler(handler)
    logger.propagate = False
    try:
        try:
            raise_planted()
        except ExceptionGroup:
            logger.exception("slack.thing.failed", extra={"leaked": extra_marker})
    finally:
        logger.removeHandler(handler)
        logger.propagate = True

    assert len(recorded) == 1
    payload = serialized_event_without_source(recorded[0])
    for marker in markers:
        assert marker not in payload
    assert "slack.thing.failed" in payload


def test_send_failure_does_not_raise_and_is_logged_below_error(caplog):
    class FailingClient(RecordingClient):
        def capture_exception(self, exception, **kwargs):
            raise RuntimeError("network down")

    logger = logging.getLogger("tests.error_tracking.failing")
    handler = PostHogErrorHandler(FailingClient(), "slackbot", "staging")
    logger.addHandler(handler)
    try:
        with caplog.at_level(logging.WARNING):
            logger.error("slack.thing.failed")
    finally:
        logger.removeHandler(handler)
    warnings = [r for r in caplog.records if r.name == error_tracking.__name__]
    assert [r.levelno for r in warnings] == [logging.WARNING]
    assert "send_failed" in warnings[0].getMessage()


def test_an_error_logged_while_sending_is_not_reported_again(test_logger):
    class LoggingClient(RecordingClient):
        def capture_exception(self, exception, **kwargs):
            super().capture_exception(exception, **kwargs)
            # e.g. a library the SDK calls logs an error on this thread.
            test_logger.error("nested.send.failed")

    handler = test_logger.handlers[0]
    handler.client = LoggingClient()
    test_logger.error("slack.thing.failed")
    assert [str(exception) for exception, _ in handler.client.captures] == ["slack.thing.failed"]
    # The guard resets, so the next record is sent.
    test_logger.error("slack.other.failed")
    assert [str(exception) for exception, _ in handler.client.captures] == [
        "slack.thing.failed",
        "slack.other.failed",
    ]


def test_sdk_logger_records_are_not_reported(test_logger, client):
    handler = test_logger.handlers[0]
    for name in ("posthog", "posthog.consumer"):
        handler.handle(logging.LogRecord(name, logging.ERROR, __file__, 1, "send failed", None, None))
    assert client.captures == []


@pytest.mark.parametrize(
    "slackbot_env,expected",
    [("production", "prod"), ("staging", "staging"), ("local", None), ("test", None)],
)
def test_environment_mapping_and_local_test_are_off(enabled, monkeypatch, slackbot_env, expected):
    monkeypatch.setenv("SLACKBOT_ENV", slackbot_env)
    handler = error_tracking.install_error_tracking(app="slackbot")
    if expected is None:
        assert handler is None
        assert error_tracking._client is None
    else:
        assert handler is not None
        assert handler.environment == expected
        assert handler in logging.getLogger().handlers


def test_nothing_is_sent_without_a_key(enabled, monkeypatch):
    monkeypatch.setenv("POSTHOG_KEY", " ")
    assert error_tracking.install_error_tracking(app="slackbot") is None
    assert error_tracking._client is None
    assert not [h for h in logging.getLogger().handlers if isinstance(h, PostHogErrorHandler)]


def test_install_keeps_startup_alive_when_the_client_cannot_be_built(enabled, monkeypatch, caplog):
    def no_threads(*args, **kwargs):
        raise RuntimeError("can't start new thread phc_synthetic")

    monkeypatch.setattr(error_tracking, "Posthog", no_threads)
    with caplog.at_level(logging.WARNING, logger=error_tracking.__name__):
        assert error_tracking.install_error_tracking(app="slackbot") is None
    assert error_tracking._client is None
    assert not [h for h in logging.getLogger().handlers if isinstance(h, PostHogErrorHandler)]
    assert not [h for h in logging.getLogger("gunicorn.error").handlers if isinstance(h, PostHogErrorHandler)]
    assert [r.getMessage() for r in caplog.records] == ["slackbot.error_tracking.init_failed error_type=RuntimeError"]

    # A later call builds the client and attaches the handler.
    monkeypatch.setattr(error_tracking, "Posthog", RecordingClient)
    handler = error_tracking.install_error_tracking(app="slackbot")
    assert handler is not None
    assert isinstance(error_tracking._client, RecordingClient)
    assert handler in logging.getLogger().handlers


def test_install_configures_client_without_person_or_variable_capture(enabled, monkeypatch):
    monkeypatch.setenv("POSTHOG_HOST", "https://eu.i.posthog.com")
    handler = error_tracking.install_error_tracking(app="slackbot-scripts")
    client = handler.client
    assert client.init_args == ("phc_synthetic",)
    assert client.init_kwargs["host"] == "https://eu.i.posthog.com"
    assert client.init_kwargs["capture_exception_code_variables"] is False
    assert client.init_kwargs["enable_exception_autocapture"] is False
    assert client.init_kwargs["enable_local_evaluation"] is False
    assert client.init_kwargs["disable_geoip"] is True
    assert client.init_kwargs["before_send"] is error_tracking._scrub_event
    # Each report is sent as soon as it's queued, during the request that logged it.
    assert client.init_kwargs["flush_at"] == 1
    assert client.init_kwargs["flush_interval"] == 1.0
    assert client.init_kwargs["timeout"] == 3.0
    assert handler.app == "slackbot-scripts"


def test_build_client_disables_local_evaluation_so_fork_starts_no_flag_poller():
    client = error_tracking.build_client("phc_synthetic", send=False, sync_mode=True)
    assert client.enable_local_evaluation is False
    # Gunicorn imports main.py in the master and forks workers; the SDK's
    # after-fork hook starts the feature-flag poller only when local evaluation
    # is on.
    client._reinit_after_fork()
    assert client.poller is None


def test_install_flushes_at_exit(enabled, monkeypatch):
    registered = []
    monkeypatch.setattr(error_tracking.atexit, "register", registered.append)
    error_tracking.install_error_tracking(app="slackbot")
    assert registered == [error_tracking.flush_error_tracking]


def test_install_is_idempotent(enabled):
    first = error_tracking.install_error_tracking(app="slackbot")
    second = error_tracking.install_error_tracking(app="slackbot")
    assert first is second
    assert [h for h in logging.getLogger().handlers if isinstance(h, PostHogErrorHandler)] == [first]


def test_flush_uses_a_timeout_and_never_raises(enabled, monkeypatch):
    error_tracking.install_error_tracking(app="slackbot")
    client = error_tracking._client
    error_tracking.flush_error_tracking()
    assert client.flushes == [error_tracking.FLUSH_TIMEOUT_SECONDS]

    def broken_flush(timeout_seconds=None):
        raise RuntimeError("flush failed")

    monkeypatch.setattr(client, "flush", broken_flush)
    error_tracking.flush_error_tracking()


def test_sigterm_that_was_ignored_stays_ignored(enabled):
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    error_tracking.install_error_tracking(app="slackbot")
    signal.getsignal(signal.SIGTERM)(signal.SIGTERM, None)


def test_gunicorn_error_logger_reaches_the_handler_when_it_does_not_propagate(enabled):
    gunicorn_error = logging.getLogger("gunicorn.error")
    previous_handlers = gunicorn_error.handlers[:]
    previous_propagate = gunicorn_error.propagate
    gunicorn_error.handlers[:] = []
    gunicorn_error.propagate = False
    try:
        handler = error_tracking.install_error_tracking(app="slackbot")
        gunicorn_error.error("Error handling request")
        assert handler in gunicorn_error.handlers
        assert len(handler.client.captures) == 1
    finally:
        gunicorn_error.handlers[:] = previous_handlers
        gunicorn_error.propagate = previous_propagate


def test_sigterm_calls_the_previous_handler_without_flushing_in_the_handler(enabled):
    calls = []
    signal.signal(signal.SIGTERM, lambda signum, frame: calls.append(("previous", signum)))
    error_tracking.install_error_tracking(app="slackbot")
    client = error_tracking._client

    signal.getsignal(signal.SIGTERM)(signal.SIGTERM, None)

    assert calls == [("previous", signal.SIGTERM)]
    assert client.flushes == []


def test_sigterm_with_default_handling_exits_so_finally_blocks_flush(enabled):
    signal.signal(signal.SIGTERM, signal.SIG_DFL)
    error_tracking.install_error_tracking(app="slackbot")
    client = error_tracking._client

    with pytest.raises(SystemExit) as exited:
        try:
            signal.getsignal(signal.SIGTERM)(signal.SIGTERM, None)
        finally:
            assert client.flushes == []
            error_tracking.flush_error_tracking()

    assert exited.value.code == 128 + signal.SIGTERM
    assert client.flushes == [error_tracking.FLUSH_TIMEOUT_SECONDS]


@pytest.fixture
def gunicorn_logger(client):
    handler = PostHogErrorHandler(client, "slackbot", "staging")
    logger = logging.getLogger("gunicorn.error")
    previous_handlers, previous_propagate, previous_level = logger.handlers[:], logger.propagate, logger.level
    logger.handlers[:] = [handler]
    logger.propagate = False
    logger.setLevel(logging.INFO)
    yield logger
    logger.handlers[:] = previous_handlers
    logger.propagate = previous_propagate
    logger.setLevel(previous_level)


def test_gunicorn_failures_get_their_own_event_names(gunicorn_logger, client):
    # The exact calls gunicorn's arbiter makes; the SIGKILL message is formatted before logging.
    gunicorn_logger.error("Worker (pid:%s) was sent SIGKILL! Perhaps out of memory?" % 4821)
    gunicorn_logger.error("Worker (pid:%s) exited with code %s.", 4822, 1)
    gunicorn_logger.error("Worker (pid:%s) exited with code %s.", 9137, 3)
    gunicorn_logger.critical("WORKER TIMEOUT (pid:%s)", 4823)
    gunicorn_logger.error("Unhandled signal: %s", "SIGUSR2")

    names = [kwargs["properties"]["$exception_fingerprint"] for _, kwargs in client.captures]
    assert names == [
        "gunicorn.worker.killed",
        "gunicorn.worker.exited",
        "gunicorn.worker.exited",
        "gunicorn.worker.timeout",
        "gunicorn.error.other",
    ]
    for exception, kwargs in client.captures:
        assert isinstance(exception, LoggedError)
        assert str(exception) == kwargs["properties"]["$exception_fingerprint"]
        assert kwargs["properties"]["event"] == str(exception)
    assert "SIGUSR2" not in str(client.captures[-1][0])


def test_gunicorn_worker_exception_keeps_the_stack_under_a_fixed_name(gunicorn_logger, client):
    try:
        raise ImportError("cannot import name secret_marker")
    except ImportError:
        gunicorn_logger.exception("Exception in worker process")
    exception, kwargs = client.captures[0]
    assert str(exception) == "ImportError: gunicorn.worker.exception"
    assert kwargs["properties"]["event"] == "gunicorn.worker.exception"
    assert "$exception_fingerprint" not in kwargs["properties"]


def test_f3_api_detail_is_reported_under_its_event_name(test_logger, client):
    test_logger.error(f"slack.f3_api.detail {'Region 48291 not found for member 7'}")
    exception, kwargs = client.captures[0]
    assert str(exception) == "slack.f3_api.detail"
    assert kwargs["properties"]["$exception_fingerprint"] == "slack.f3_api.detail"
