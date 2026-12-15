from __future__ import annotations

import io

import pytest

from analytics.error_tracking import install_error_tracking, report_logged_error
from analytics.logging import JsonLogger


class _Client:
    def __init__(self, *_args, **_kwargs) -> None:
        self.calls: list[tuple[BaseException, dict]] = []

    def capture_exception(self, exception, **kwargs) -> None:
        self.calls.append((exception, kwargs))

    def flush(self) -> None:
        return None


@pytest.fixture
def client(monkeypatch):
    created: list[_Client] = []

    def factory(*args, **kwargs):
        made = _Client(*args, **kwargs)
        created.append(made)
        return made

    monkeypatch.setattr("analytics.error_tracking.Posthog", factory)
    monkeypatch.setattr("analytics.error_tracking._client", None)
    monkeypatch.setattr("analytics.error_tracking._enabled", False)
    return created


def test_install_is_a_noop_without_a_key(monkeypatch, client):
    monkeypatch.delenv("POSTHOG_KEY", raising=False)
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    assert install_error_tracking() is False
    report_logged_error(event="analytics.etl.cli_failed", error=RuntimeError("secret row"), detail="runtime_error")
    assert client == []


def test_install_is_a_noop_outside_cloud_run(monkeypatch, client):
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "local")
    assert install_error_tracking() is False
    assert client == []


def test_report_sends_the_event_and_type_not_the_message(monkeypatch, client):
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    assert install_error_tracking() is True
    secret = "user=declan password=hunter2 SELECT * FROM people"
    report_logged_error(
        event="analytics.etl.cli_failed",
        error=RuntimeError(secret),
        detail="runtime_error",
        product="pax-vault",
    )
    exception, kwargs = client[0].calls[0]
    blob = f"{exception} {kwargs}"
    assert secret not in blob
    assert "hunter2" not in blob
    assert kwargs["distinct_id"] == "analytics"
    props = kwargs["properties"]
    assert props["environment"] == "prod"
    assert props["service.name"] == "analytics"
    assert props["event"] == "analytics.etl.cli_failed"
    assert props["error_type"] == "RuntimeError"
    assert props["error_detail"] == "runtime_error"
    assert props["product"] == "pax-vault"
    assert props["$process_person_profile"] is False
    assert "traceback" not in props


def test_logger_error_does_not_report_when_tracking_is_off(monkeypatch, client):
    monkeypatch.delenv("POSTHOG_KEY", raising=False)
    stream = io.StringIO()
    JsonLogger(stream=stream).error("analytics.etl.cli_failed", RuntimeError("token=abc"), product="pax-vault")
    written = stream.getvalue()
    assert "analytics.etl.cli_failed" in written
    assert "token=abc" not in written
    assert client == []


def test_logger_error_reports_after_install(monkeypatch, client):
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "nonprod")
    install_error_tracking()
    JsonLogger(stream=io.StringIO()).error("analytics.etl.cli_failed", TimeoutError("slow query id=9"))
    _exception, kwargs = client[0].calls[0]
    assert kwargs["properties"]["environment"] == "staging"
    assert kwargs["properties"]["error_detail"] == "timeout_error"
    assert "slow query" not in str(kwargs)
