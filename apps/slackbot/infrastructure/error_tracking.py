"""Send ERROR log records to PostHog error tracking.

Slackbot already logs its failures; this module forwards every record at ERROR
or above to PostHog through one root-logger handler, so no call site changes.
Cloud Logging output is untouched. The properties match what
`@acme/observability` sends for the JS apps (`environment` = `prod`/`staging`,
plus the app name), so PostHog alerts and filters work across apps.

It sends nothing unless `POSTHOG_KEY` is set and `SLACKBOT_ENV` is `staging` or
`production`. No person data is sent: one fixed distinct id per app, no person
profile, no code variables, and message text is scrubbed of emails, phone
numbers, Slack user ids, tokens and SQL parameters before it leaves.
"""

from __future__ import annotations

import atexit
import logging
import os
import re
import signal
import threading
from types import FrameType
from typing import Any, Callable

from posthog import Posthog

ENVIRONMENTS = {"production": "prod", "staging": "staging"}
FLUSH_TIMEOUT_SECONDS = 2.0
MAX_MESSAGE_LENGTH = 1000

# A message that starts with a dot-namespaced event name, e.g.
# "slack.modal.update_failed error=not_found".
_EVENT_NAME = re.compile(r"^([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)(?=$|[\s:])")

_SCRUBBERS: list[tuple[re.Pattern[str], str]] = [
    # SQLAlchemy appends bound parameters to the error text.
    (re.compile(r"\[parameters: [^\n]*"), "[parameters: <redacted>]"),
    # Postgres constraint details echo the row's values.
    (re.compile(r"(Key \([^)]*\))=\([^)]*\)"), r"\1=(<redacted>)"),
    # slack_sdk puts the whole response body in SlackApiError's text.
    (re.compile(r"The server responded with: \{.*\}", re.DOTALL), "The server responded with: <redacted>"),
    (re.compile(r"\bxox[a-z]-[A-Za-z0-9-]+"), "<slack_token>"),
    (re.compile(r"\bBearer\s+\S+", re.IGNORECASE), "Bearer <redacted>"),
    (re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+"), "<email>"),
    (re.compile(r"\+\d{10,15}\b|\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b"), "<phone>"),
    (re.compile(r"\b[UW](?=[A-Z0-9]*\d)[A-Z0-9]{8,}\b"), "<slack_user>"),
]

_logger = logging.getLogger(__name__)
_client: Posthog | None = None
_sending = threading.local()
_sigterm_handler: Callable[[int, FrameType | None], None] | None = None


class LoggedError(Exception):
    """Stands in for an ERROR record that carried no exception."""


def scrub(text: str) -> str:
    """Remove person data and credentials from text bound for PostHog."""
    for pattern, replacement in _SCRUBBERS:
        text = pattern.sub(replacement, text)
    return text


def _scrub_event(event: Any) -> Any:
    # before_send hook: the SDK builds each exception's value from str(exc),
    # which can carry SQL parameters or a Slack response body.
    properties = event.get("properties") or {}
    for entry in properties.get("$exception_list") or []:
        if isinstance(entry, dict) and isinstance(entry.get("value"), str):
            entry["value"] = scrub(entry["value"])
    return event


def event_name(record: logging.LogRecord) -> str | None:
    """The record's dot-namespaced event name, from `json_fields` or the start of the message."""
    json_fields = getattr(record, "json_fields", None)
    if isinstance(json_fields, dict):
        candidate = json_fields.get("event")
        if isinstance(candidate, str) and _EVENT_NAME.fullmatch(candidate):
            return candidate
    match = _EVENT_NAME.match(record.getMessage())
    return match.group(1) if match else None


class PostHogErrorHandler(logging.Handler):
    """Forwards ERROR records to PostHog as `$exception` events."""

    def __init__(self, client: Posthog, app: str, environment: str):
        super().__init__(level=logging.ERROR)
        self.client = client
        self.app = app
        self.environment = environment

    def emit(self, record: logging.LogRecord) -> None:
        # The SDK logs its own send failures to the "posthog" logger; reporting
        # those would loop. Our own warnings are skipped for the same reason.
        if record.name == "posthog" or record.name.startswith("posthog.") or record.name == __name__:
            return
        if getattr(_sending, "active", False):
            return
        _sending.active = True
        try:
            self._send(record)
        except Exception as exc:
            # Never raise into the caller, and stay below ERROR so this can't
            # report its own failure.
            _logger.warning("slackbot.error_tracking.send_failed error_type=%s", type(exc).__name__)
        finally:
            _sending.active = False

    def _send(self, record: logging.LogRecord) -> None:
        event = event_name(record)
        properties: dict[str, Any] = {
            "app": self.app,
            "service.name": self.app,
            "environment": self.environment,
            "logger": record.name,
            "$process_person_profile": False,
        }
        if event:
            properties["event"] = event
            properties["$exception_fingerprint"] = event

        exc_info = record.exc_info
        if exc_info and exc_info[1] is not None:
            exception: BaseException = exc_info[1]
        else:
            exception = LoggedError(scrub(record.getMessage())[:MAX_MESSAGE_LENGTH])
            if not event:
                # No stack to group on: group by the logging call site so ids
                # in the message don't split one error into many issues.
                properties["$exception_fingerprint"] = f"{record.name}:{record.funcName}:{record.lineno}"

        self.client.capture_exception(
            exception,
            level="fatal" if record.levelno >= logging.CRITICAL else "error",
            distinct_id=self.app,
            properties=properties,
        )


def _settings() -> tuple[str, str] | None:
    key = os.environ.get("POSTHOG_KEY", "").strip()
    environment = ENVIRONMENTS.get(os.environ.get("SLACKBOT_ENV", "local"))
    if not key or environment is None:
        return None
    return key, environment


def install_error_tracking(app: str) -> PostHogErrorHandler | None:
    """Attach the PostHog handler to the root logger; return None when reporting is off."""
    global _client
    settings = _settings()
    if settings is None:
        return None
    key, environment = settings
    root = logging.getLogger()
    for existing in root.handlers:
        if isinstance(existing, PostHogErrorHandler):
            return existing
    if _client is None:
        _client = Posthog(
            key,
            host=os.environ.get("POSTHOG_HOST") or None,
            disable_geoip=True,
            enable_exception_autocapture=False,
            capture_exception_code_variables=False,
            before_send=_scrub_event,
        )
    handler = PostHogErrorHandler(_client, app, environment)
    root.addHandler(handler)
    # Under gunicorn (the service) the worker re-installs its own SIGTERM
    # handler, so exit is the flush that counts there. atexit runs last-in
    # first-out, so this 2-second flush runs before the SDK's 1-second one.
    atexit.register(flush_error_tracking)
    # The scripts job runs as a plain process, where SIGTERM would otherwise
    # end it without running atexit.
    _install_sigterm_flush()
    return handler


def flush_error_tracking(timeout_seconds: float = FLUSH_TIMEOUT_SECONDS) -> None:
    """Send queued reports, waiting at most `timeout_seconds`. Never raises."""
    if _client is None:
        return
    try:
        _client.flush(timeout_seconds=timeout_seconds)
    except Exception as exc:
        _logger.warning("slackbot.error_tracking.flush_failed error_type=%s", type(exc).__name__)


def _install_sigterm_flush() -> None:
    """Flush on SIGTERM, then hand the signal to whatever handled it before (e.g. gunicorn)."""
    global _sigterm_handler
    try:
        previous = signal.getsignal(signal.SIGTERM)
    except ValueError:
        return
    if _sigterm_handler is not None and previous is _sigterm_handler:
        return

    def on_sigterm(signum: int, frame: FrameType | None) -> None:
        flush_error_tracking()
        if callable(previous):
            previous(signum, frame)
        elif previous != signal.SIG_IGN:
            signal.signal(signum, signal.SIG_DFL)
            os.kill(os.getpid(), signum)

    try:
        signal.signal(signal.SIGTERM, on_sigterm)
    except ValueError:
        # Not the main thread; the SDK's own atexit flush still runs.
        return
    _sigterm_handler = on_sigterm
