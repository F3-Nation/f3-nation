"""Forward analytics ERROR logs to PostHog error tracking.

A silent no-op unless ``POSTHOG_KEY`` is set and ``ANALYTICS_ENVIRONMENT`` is
``production`` or ``nonprod``. The payload is the log event name, the
exception type, and the same category ``JsonLogger`` already prints. The
exception message, SQL, rows, and other context stay in Cloud Logging.
"""

from __future__ import annotations

import atexit
import os
from typing import Any

from posthog import Posthog

# Cloud Run sets production / nonprod (see deploy-analytics.yml). PostHog's
# other apps use prod / staging.
_ENVIRONMENTS = {"production": "prod", "nonprod": "staging"}
_APP = "analytics"

_client: Posthog | None = None
_enabled = False


class ReportedError(Exception):
    """Stand-in whose text is the event name, never the original message."""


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
    atexit.register(flush_error_tracking)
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
        "$exception_fingerprint": f"{event}:{type_name}:{detail}",
    }
    if product in {"pax-vault", "kotter"}:
        properties["product"] = product
    # No traceback: a frame's source line can be a SQL literal, and this
    # stand-in never copies the original exception text.
    reported = ReportedError(f"{type_name}: {event}")
    try:
        _client.capture_exception(
            reported,
            distinct_id=_APP,
            properties=properties,
        )
    except Exception:
        return


def flush_error_tracking() -> None:
    if _client is None:
        return
    try:
        _client.flush()
    except Exception:
        return
