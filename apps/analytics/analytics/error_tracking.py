"""Forward analytics ERROR logs to PostHog error tracking.

A silent no-op unless ``POSTHOG_KEY`` is set and ``ANALYTICS_ENVIRONMENT`` is
``production`` or ``nonprod``. If the client fails to start, the ETL tries to log a warning
with the exception type and leaves reporting off. The payload is the log event name, the
exception type, the category ``JsonLogger`` already prints, and the product
when it is one of the published products. Exception messages, SQL, row data,
and stack frames are not sent to PostHog. For logs with an exception, Cloud
Logging records its type, module, and category, plus an origin frame when a
traceback is available, and the logged context fields, with secret-like keys
redacted. The exception message is not logged.
"""

from __future__ import annotations

import atexit
import os
import select
import signal
import sys
import threading
from types import FrameType
from typing import Any

from posthog import Posthog

from .materializations import PRODUCTS

# Cloud Run sets production / nonprod (see deploy-analytics.yml). Map those
# onto prod / staging so analytics issues use the same environment names as
# the other apps in the shared PostHog project.
_ENVIRONMENTS = {"production": "prod", "nonprod": "staging"}
_APP = "analytics"
_FLUSH_TIMEOUT_SECONDS = 2.0

_client: Posthog | None = None
_enabled = False
_PRODUCTS = set(PRODUCTS)


def _settings() -> tuple[str, str] | None:
    key = os.environ.get("POSTHOG_KEY", "").strip()
    environment = _ENVIRONMENTS.get(os.environ.get("ANALYTICS_ENVIRONMENT", ""))
    if not key or environment is None:
        return None
    return key, environment


def _warn_reporting_failure(event: str, error: BaseException, **context: Any) -> None:
    """Best-effort warning. A logging I/O error must not stop the ETL."""
    try:
        from .logging import JsonLogger

        JsonLogger().warning(event, error_type=type(error).__name__, **context)
    except Exception:
        return


def _stdout_accepts_a_write() -> bool:
    """True only when a stdout write can proceed without waiting on the log sink."""
    try:
        return bool(select.select([], [sys.stdout], [], 0)[1])
    except Exception:
        return False


def install_error_tracking() -> bool:
    """Create the client when reporting is on. Safe to call more than once."""
    global _client, _enabled
    settings = _settings()
    if settings is None:
        _enabled = False
        return False
    if _client is not None:
        _enabled = True
        return True
    key, _environment = settings
    try:
        _client = Posthog(
            key,
            host=os.environ.get("POSTHOG_HOST") or "https://us.i.posthog.com",
            disable_geoip=True,
            enable_exception_autocapture=False,
            capture_exception_code_variables=False,
            flush_at=1,
            flush_interval=1.0,
            timeout=3.0,
        )
    except Exception as error:  # Optional integration boundary: the ETL runs without reporting.
        _client = None
        _enabled = False
        _warn_reporting_failure("analytics.error_tracking.install_failed", error)
        return False
    atexit.register(flush_error_tracking)
    _install_sigterm_flush()
    _enabled = True
    return True


def report_logged_error(
    *,
    event: str,
    error: BaseException | None,
    detail: str,
    product: str | None = None,
) -> None:
    """Send one ERROR log. Failures here warn and return so the ETL still exits."""
    if not _enabled or _client is None:
        return
    environment = _ENVIRONMENTS.get(os.environ.get("ANALYTICS_ENVIRONMENT", ""))
    if environment is None:
        return
    type_name = type(error).__name__ if error is not None else "LoggedError"
    properties: dict[str, Any] = {
        "app": _APP,
        "service.name": _APP,
        "environment": environment,
        "event": event,
        "error_type": type_name,
        "error_detail": detail,
        "$process_person_profile": False,
    }
    fingerprint = f"{event}:{type_name}:{detail}:{environment}"
    if product in _PRODUCTS:
        properties["product"] = product
        fingerprint = f"{fingerprint}:{product}"
    properties["$exception_fingerprint"] = fingerprint
    # capture_exception walks the live stack and attaches source lines.
    # Build the exception event here so it has a type and a value, and no frames.
    properties["$exception_list"] = [
        {
            "type": type_name,
            "value": f"{type_name}: {event}",
            "mechanism": {"handled": True, "synthetic": True, "type": "generic"},
        }
    ]
    properties["$exception_level"] = "error"
    try:
        _client.capture(
            "$exception",
            distinct_id=_APP,
            properties=properties,
        )
    except Exception as error:
        _warn_reporting_failure("analytics.error_tracking.capture_failed", error, reported_event=event)
        return


def flush_error_tracking() -> None:
    if _client is None:
        return
    try:
        _client.flush(timeout_seconds=_FLUSH_TIMEOUT_SECONDS)
    except Exception as error:
        _warn_reporting_failure("analytics.error_tracking.flush_failed", error)
        return


def _drop_exit_flushes() -> None:
    """SIGTERM already spent the flush budget. A later exit flush can block forever.

    ``Posthog.flush`` reads the queue size before its timeout starts. If another
    thread holds that queue lock, the read never returns. ``SystemExit`` runs
    atexit, including this module's flush and the SDK's own exit hook, so those
    hooks have to come off before the process exits.
    """
    atexit.unregister(flush_error_tracking)
    client = _client
    if client is None:
        return
    for name in ("_atexit", "_atexit_metrics_autocapture", "_atexit_spans"):
        hook = getattr(client, name, None)
        if callable(hook):
            atexit.unregister(hook)


def _install_sigterm_flush() -> None:
    """Cloud Run stops a job with SIGTERM. Bound that shutdown, including atexit."""
    previous = signal.getsignal(signal.SIGTERM)

    def handler(signum: int, frame: FrameType | None) -> None:
        # SIGTERM runs on the main thread. If that thread already holds the
        # PostHog queue lock, a flush here waits on the same lock and never
        # reaches its timeout. A daemon thread can wait; this handler cannot.
        # A failed thread start must not skip the exit path: the CLI catches
        # Exception per product and would otherwise keep running.
        try:
            flusher = threading.Thread(target=flush_error_tracking, daemon=True)
            flusher.start()
            flusher.join(_FLUSH_TIMEOUT_SECONDS)
            if flusher.is_alive() and _stdout_accepts_a_write():
                # A blocked stdout write here would hold SIGTERM past the join.
                _warn_reporting_failure(
                    "analytics.error_tracking.flush_timeout",
                    TimeoutError(),
                    timeout_seconds=_FLUSH_TIMEOUT_SECONDS,
                )
        except Exception as error:
            if _stdout_accepts_a_write():
                _warn_reporting_failure("analytics.error_tracking.flush_thread_failed", error)
        if callable(previous):
            previous(signum, frame)
            return
        if previous is signal.SIG_IGN:
            return
        # Raising SystemExit runs atexit. A second flush on this thread can
        # wait on the same queue lock the daemon flush already gave up on.
        _drop_exit_flushes()
        # The ETL is PID 1 in its container, where the kernel drops a SIGTERM
        # that has the default action, so re-sending the signal would not stop it.
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, handler)
