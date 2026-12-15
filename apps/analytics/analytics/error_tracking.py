"""Forward analytics ERROR logs to PostHog error tracking.

A silent no-op unless ``POSTHOG_KEY`` is set and ``ANALYTICS_ENVIRONMENT`` is
``production`` or ``nonprod``. A client that fails to start logs one warning
with the exception type and leaves reporting off. The payload is the log event name, the
exception type, the category ``JsonLogger`` already prints, and the product
when it is one of the published products. The exception message, SQL, rows,
and other context stay in Cloud Logging.
"""

from __future__ import annotations

import atexit
import os
import signal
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
        from .logging import JsonLogger

        _client = None
        _enabled = False
        JsonLogger().warning("analytics.error_tracking.install_failed", error_type=type(error).__name__)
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
    """Send one ERROR log. Failures here are swallowed so the ETL still exits."""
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
    except Exception:
        return


def flush_error_tracking() -> None:
    if _client is None:
        return
    try:
        _client.flush(timeout_seconds=_FLUSH_TIMEOUT_SECONDS)
    except Exception:
        return


def _install_sigterm_flush() -> None:
    """Cloud Run stops a job with SIGTERM, which does not run atexit."""
    previous = signal.getsignal(signal.SIGTERM)

    def handler(signum: int, frame: FrameType | None) -> None:
        flush_error_tracking()
        if callable(previous):
            previous(signum, frame)
            return
        if previous is signal.SIG_IGN:
            return
        # The ETL is PID 1 in its container, where the kernel drops a SIGTERM
        # that has the default action, so re-sending the signal would not stop it.
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, handler)
