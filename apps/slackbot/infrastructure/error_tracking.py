"""Send ERROR log records to PostHog error tracking.

Slackbot already logs its failures; this module forwards records at ERROR or
above that reach the root logger, and the service's `gunicorn.error` logger
(worker and master), to PostHog, so no call site changes. Cloud Logging output
is untouched. The properties match what `@acme/observability` sends for the JS
apps (`environment` = `prod`/`staging`, plus the app name), so PostHog alerts
and filters work across apps.

It sends nothing unless `POSTHOG_KEY` is set and `SLACKBOT_ENV` is `staging` or
`production`. No person data is sent: one fixed distinct id per app, no person
profile, no code variables, and no free-form message or exception text.
PostHog gets the event name, the exception's, its causes', and its implicit
context's type names with their stack traces, and a few allowlisted identifier
fields. Scrubbing still runs on each `$exception_list` value the SDK builds,
as a backstop.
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
# Per-request timeout, as the JS exporter's posthog-node client uses.
SEND_TIMEOUT_SECONDS = 3.0

# A message that starts with a dot-namespaced event name, e.g.
# "slack.modal.update_failed error=not_found".
_EVENT_NAME = re.compile(r"^([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)(?=$|[\s:])")
# A trailing segment that makes the "name" a file or a host, e.g. "main.py failed" or "slack.com timed out".
_NOT_EVENT_SUFFIXES = frozenset(
    {
        "py",
        "pyc",
        "js",
        "ts",
        "json",
        "yml",
        "yaml",
        "toml",
        "txt",
        "csv",
        "html",
        "md",
        "sh",
        "com",
        "org",
        "net",
        "io",
    }
)

_SCRUBBERS: list[tuple[re.Pattern[str], str]] = [
    # SQLAlchemy appends bound parameters to the error text.
    (re.compile(r"\[parameters: [^\n]*"), "[parameters: <redacted>]"),
    # Postgres constraint details echo the row's values.
    (re.compile(r"(Key \([^)]*\))=\([^)]*\)"), r"\1=(<redacted>)"),
    # psycopg2's NOT NULL / CHECK violations echo the whole row.
    # The row can contain parentheses and newlines, so this runs to the last
    # closing parenthesis rather than the first.
    (re.compile(r"Failing row contains \(.*\)", re.DOTALL), "Failing row contains (<redacted>)"),
    # Credentials in a URL, e.g. postgresql://user:pass@host. Before the email
    # pattern, which would otherwise eat "pass@host".
    (re.compile(r"(://[^:/\s]+:)[^@\s]+@"), r"\1<redacted>@"),
    # slack_sdk puts the whole response body in SlackApiError's text.
    (re.compile(r"The server responded with: \{.*\}", re.DOTALL), "The server responded with: <redacted>"),
    (re.compile(r"\b(?:xox[a-z]|xapp)-[A-Za-z0-9-]+"), "<slack_token>"),
    (re.compile(r"\bBearer\s+\S+", re.IGNORECASE), "Bearer <redacted>"),
    (re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+"), "<email>"),
    (re.compile(r"\+\d{10,15}\b|\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b"), "<phone>"),
    (re.compile(r"\b[UW](?=[A-Z0-9]*\d)[A-Z0-9]{8,}\b"), "<slack_user>"),
]

# Structured fields already logged as identifiers. Free text and anything else
# in json_fields stays in Cloud Logging.
_FORWARDED_FIELDS = ("job", "error_type", "error_module", "handler", "error", "status")
_SAFE_VALUE = re.compile(r"[A-Za-z0-9_.:-]{1,128}")

# gunicorn logs its own failures through one wrapper, so the call site is the
# same line for every kind. Its message templates, with digits removed so pids
# and exit codes don't matter, map to fixed event names; only the name is sent.
_GUNICORN_LOGGER = "gunicorn.error"
_GUNICORN_EVENTS = {
    "WORKER TIMEOUT (pid:)": "gunicorn.worker.timeout",
    "Worker (pid:) was sent SIGKILL! Perhaps out of memory?": "gunicorn.worker.killed",
    "Worker (pid:) exited with code .": "gunicorn.worker.exited",
    "Exception in worker process": "gunicorn.worker.exception",
}
_GUNICORN_OTHER = "gunicorn.error.other"
_DIGITS = re.compile(r"\d+")

_logger = logging.getLogger(__name__)
_client: Posthog | None = None
_sending = threading.local()
_sigterm_handler: Callable[[int, FrameType | None], None] | None = None
# One stand-in class per original type, so a burst of errors doesn't allocate
# a new class each time. The name is what PostHog groups on.
_safe_types: dict[tuple[str, str], type[LoggedError]] = {}


class LoggedError(Exception):
    """Stands in for an ERROR record that carried no exception."""


def scrub(text: str) -> str:
    """Remove person data and credentials from text bound for PostHog."""
    for pattern, replacement in _SCRUBBERS:
        text = pattern.sub(replacement, text)
    return text


def _safe_type(cls: type[BaseException]) -> type[LoggedError]:
    """A LoggedError subclass with the original type's name and module.

    PostHog groups on the exception type in the payload. With one shared
    LoggedError class, a timeout and a connection failure on the same path
    would be one issue.
    Subclassing the original class would keep its ``__str__`` and attributes
    (a Slack response body, a SQL detail), so the stand-in is a LoggedError
    that only borrows the name.
    """
    # PostHog reads __qualname__. A nested class's qualname is the whole
    # function path, which is not the type an alert should show.
    key = (cls.__module__, cls.__name__)
    cached = _safe_types.get(key)
    if cached is None:
        cached = type(
            cls.__name__,
            (LoggedError,),
            {"__module__": cls.__module__, "__qualname__": cls.__name__},
        )
        _safe_types[key] = cached
    return cached


def _safe_copy(original: BaseException, label: str, seen: set[int]) -> BaseException:
    """Same type name and traceback, with a fixed label for the text.

    The copy keeps the explicit cause, or the implicit context when that is
    what Python would show. Each copy in the chain carries only a type name.
    """
    reported = _safe_type(type(original))(label)
    reported.__traceback__ = original.__traceback__
    # Each copy in the chain carries only a type name, so implicit context is
    # as safe to export as an explicit cause.
    reported.__suppress_context__ = original.__suppress_context__
    seen.add(id(original))
    cause = original.__cause__
    if isinstance(cause, BaseException) and id(cause) not in seen:
        reported.__cause__ = _safe_copy(cause, type(cause).__name__, seen)
    context = original.__context__
    if not original.__suppress_context__ and isinstance(context, BaseException) and id(context) not in seen:
        reported.__context__ = _safe_copy(context, type(context).__name__, seen)
    return reported


def safe_exception(original: BaseException, event: str | None = None) -> BaseException:
    """A copy with the original type and stack, and none of the message or response text.

    Cloud Logging formats whatever exception is attached to the record, so callers
    that share a record with it pass this copy to the PostHog handler instead of
    the original.
    """
    label = f"{type(original).__name__}: {event}" if event else type(original).__name__
    return _safe_copy(original, label, set())


def reportable_exception(record: logging.LogRecord, original: BaseException | None) -> BaseException:
    """An exception safe to export: event name and type, never the message text.

    The original traceback is kept, and so is the cause or the implicit
    context, under the original type names, so PostHog can tell two failures
    on the same path apart. The
    message itself is not: a regex cannot tell a member id or a response body
    from an error code, and those show up in API and Slack failures.
    """
    event = event_name(record)
    if original is None:
        return LoggedError(event or "logged error")
    return safe_exception(original, event or record.name)


def _scrub_event(event: Any) -> Any:
    # before_send hook: the SDK builds each exception's value from exc.message,
    # exc.detail or str(exc), any of which can carry SQL parameters or a Slack
    # response body.
    properties = event.get("properties") or {}
    for entry in properties.get("$exception_list") or []:
        if isinstance(entry, dict) and isinstance(entry.get("value"), str):
            entry["value"] = scrub(entry["value"])
    return event


def _gunicorn_event(record: logging.LogRecord) -> str:
    try:
        template = _DIGITS.sub("", record.getMessage())
    except Exception:
        return _GUNICORN_OTHER
    return _GUNICORN_EVENTS.get(template, _GUNICORN_OTHER)


def event_name(record: logging.LogRecord) -> str | None:
    """The record's dot-namespaced event name, from `json_fields` or the start of the message.

    A `gunicorn.error` record gets a fixed name for its kind of failure instead.
    """
    if record.name == _GUNICORN_LOGGER:
        return _gunicorn_event(record)
    json_fields = getattr(record, "json_fields", None)
    if isinstance(json_fields, dict):
        candidate = json_fields.get("event")
        if (
            isinstance(candidate, str)
            and _EVENT_NAME.fullmatch(candidate)
            and candidate.rsplit(".", 1)[1] not in _NOT_EVENT_SUFFIXES
        ):
            return candidate
    match = _EVENT_NAME.match(record.getMessage())
    if match is None or match.group(1).rsplit(".", 1)[1] in _NOT_EVENT_SUFFIXES:
        return None
    return match.group(1)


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
        json_fields = getattr(record, "json_fields", None)
        if isinstance(json_fields, dict):
            for key in _FORWARDED_FIELDS:
                value = json_fields.get(key)
                if isinstance(value, str) and _SAFE_VALUE.fullmatch(value) and scrub(value) == value:
                    properties[key] = value

        # A caller that shares this record with Cloud Logging leaves exc_info
        # empty and passes a sanitized exception here. Formatting exc_info would
        # write the original Slack response body into the log.
        supplied = getattr(record, "posthog_exception", None)
        original: BaseException | None
        if isinstance(supplied, BaseException):
            original = supplied
        else:
            exc_info = record.exc_info
            original = exc_info[1] if exc_info and exc_info[1] is not None else None
        # Never the record message or the original exception text. A real
        # exception keeps its traceback, so PostHog still groups by stack.
        exception = reportable_exception(record, original)
        if original is None:
            # No stack to group on: the event name, or else the logging call
            # site, so ids in the message don't split one error into many issues.
            properties["$exception_fingerprint"] = event or f"{record.name}:{record.funcName}:{record.lineno}"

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


def build_client(key: str, **overrides: Any) -> Posthog:
    """The PostHog client with this module's settings; `overrides` exist for tests."""
    options: dict[str, Any] = {
        "host": os.environ.get("POSTHOG_HOST") or None,
        "disable_geoip": True,
        "enable_exception_autocapture": False,
        "capture_exception_code_variables": False,
        # Feature flags are not used. In a forked gunicorn worker, local
        # evaluation starts a flag poller that logs a missing-secret_key
        # warning every 30 seconds.
        "enable_local_evaluation": False,
        "before_send": _scrub_event,
        # Send each report as soon as it's queued, during the request that
        # logged it, rather than batching: Cloud Run may throttle CPU between
        # requests, which would hold a batch until the next one.
        "flush_at": 1,
        "flush_interval": 1.0,
        "timeout": SEND_TIMEOUT_SECONDS,
    }
    options.update(overrides)
    return Posthog(key, **options)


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
            _attach_to_gunicorn_error(existing)
            return existing
    if _client is None:
        # The SDK starts its sender threads in the constructor. If that fails,
        # start without reporting rather than stop the service or job; _client
        # stays None so a later call can try again.
        try:
            _client = build_client(key)
        except Exception as exc:
            _logger.warning("slackbot.error_tracking.init_failed error_type=%s", type(exc).__name__)
            return None
    handler = PostHogErrorHandler(_client, app, environment)
    root.addHandler(handler)
    _attach_to_gunicorn_error(handler)
    # Under gunicorn (the service) the worker re-installs its own SIGTERM
    # handler, so exit is the flush that counts there. atexit runs last-in
    # first-out, so this 2-second flush runs before the SDK's 1-second one.
    atexit.register(flush_error_tracking)
    # The scripts job runs as a plain process, where SIGTERM would otherwise
    # end it without running its finally block or atexit.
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


def _attach_to_gunicorn_error(handler: PostHogErrorHandler) -> None:
    """Also listen on ``gunicorn.error``, which does not propagate to the root.

    ``Logger.setup`` only removes handlers it marked ``_gunicorn``, so a handler
    added when the app is imported stays on ``gunicorn.error``. functions-framework
    imports the app in the gunicorn master before it starts the arbiter, so the
    master's own errors (a worker timing out, exiting or being killed) are
    reported as well as the worker's.
    """
    gunicorn_error = logging.getLogger("gunicorn.error")
    if handler not in gunicorn_error.handlers:
        gunicorn_error.addHandler(handler)


def _install_sigterm_flush() -> None:
    """Turn SIGTERM into SystemExit so `finally` blocks and atexit (which flush) run.

    A handler installed earlier is called instead. Nothing
    flushes inside the signal handler itself: it may have interrupted code
    holding the SDK's locks.
    """
    global _sigterm_handler
    try:
        previous = signal.getsignal(signal.SIGTERM)
    except ValueError:
        return
    if _sigterm_handler is not None and previous is _sigterm_handler:
        return

    def on_sigterm(signum: int, frame: FrameType | None) -> None:
        if callable(previous):
            previous(signum, frame)
        elif previous != signal.SIG_IGN:
            raise SystemExit(128 + signum)

    try:
        signal.signal(signal.SIGTERM, on_sigterm)
    except ValueError:
        # Not the main thread; the SDK's own atexit flush still runs.
        return
    _sigterm_handler = on_sigterm
