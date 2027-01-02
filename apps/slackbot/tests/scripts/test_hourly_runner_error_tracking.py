import logging
import signal

import pytest

from infrastructure import error_tracking
from infrastructure.api_client.client import check_api_base_url
from scripts import hourly_runner


@pytest.fixture
def runner(monkeypatch):
    events = []
    monkeypatch.setattr(hourly_runner, "configure_logging", lambda: events.append("configure"))
    monkeypatch.setattr(hourly_runner, "check_encryption_key", lambda: None)
    monkeypatch.setattr(hourly_runner, "check_api_base_url", lambda: True)
    monkeypatch.setattr(hourly_runner, "flush_error_tracking", lambda: events.append("flush"))
    return events


@pytest.mark.parametrize("sweep_ok,code", [(True, 0), (False, 1)])
def test_hourly_runner_flushes_after_a_run(monkeypatch, runner, sweep_ok, code):
    monkeypatch.setattr(hourly_runner, "run_all_hourly_scripts", lambda **kwargs: runner.append("run") or sweep_ok)
    assert hourly_runner.main([]) == code
    assert runner == ["configure", "run", "flush"]


@pytest.mark.parametrize("base_url", [None, "", "   "])
def test_hourly_runner_stops_without_an_api_base_url_outside_production(monkeypatch, runner, caplog, base_url):
    monkeypatch.setattr(hourly_runner, "check_api_base_url", check_api_base_url)
    monkeypatch.setattr(hourly_runner, "run_all_hourly_scripts", lambda **kwargs: runner.append("run") or True)
    monkeypatch.setenv("SLACKBOT_ENV", "staging")
    if base_url is None:
        monkeypatch.delenv("F3_API_BASE_URL", raising=False)
    else:
        monkeypatch.setenv("F3_API_BASE_URL", base_url)
    with caplog.at_level(logging.ERROR):
        assert hourly_runner.main([]) == 1
    assert runner == ["configure", "flush"]
    assert [record.getMessage() for record in caplog.records] == ["slack.f3_api.base_url_missing"]


def test_hourly_runner_runs_without_an_api_base_url_in_production(monkeypatch, runner):
    monkeypatch.setattr(hourly_runner, "check_api_base_url", check_api_base_url)
    monkeypatch.setattr(hourly_runner, "run_all_hourly_scripts", lambda **kwargs: runner.append("run") or True)
    monkeypatch.setenv("SLACKBOT_ENV", "production")
    monkeypatch.delenv("F3_API_BASE_URL", raising=False)
    assert hourly_runner.main([]) == 0
    assert runner == ["configure", "run", "flush"]


def test_hourly_runner_lets_system_exit_through_without_logging(monkeypatch, runner, caplog):
    def stop(**kwargs):
        raise SystemExit(143)

    monkeypatch.setattr(hourly_runner, "run_all_hourly_scripts", stop)
    with caplog.at_level(logging.ERROR), pytest.raises(SystemExit):
        hourly_runner.main([])
    assert runner == ["configure", "flush"]
    assert not [record for record in caplog.records if record.getMessage() == "slack.hourly.runner_crashed"]


def test_hourly_runner_flushes_when_the_run_raises(monkeypatch, runner, caplog):
    def explode(**kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(hourly_runner, "run_all_hourly_scripts", explode)
    with caplog.at_level(logging.ERROR):
        assert hourly_runner.main([]) == 1
    assert runner == ["configure", "flush"]
    crashed = [record for record in caplog.records if record.getMessage() == "slack.hourly.runner_crashed"]
    assert len(crashed) == 1
    assert crashed[0].levelno == logging.ERROR
    assert crashed[0].exc_info is not None
    assert crashed[0].exc_info[0] is RuntimeError
    assert "boom" not in crashed[0].getMessage()


def test_hourly_runner_passes_arguments(monkeypatch, runner):
    seen = {}
    monkeypatch.setattr(hourly_runner, "run_all_hourly_scripts", lambda **kwargs: seen.update(kwargs) or True)
    hourly_runner.main(["--force", "--skip-reporting", "--reporting-org-id", "7"])
    assert seen == {"force": True, "run_reporting": False, "reporting_org_id": 7}


def test_configure_logging_calls_install_in_local_dev(monkeypatch):
    calls = []
    monkeypatch.setattr(hourly_runner, "LOCAL_DEVELOPMENT", True)
    monkeypatch.setattr(hourly_runner, "install_error_tracking", lambda app: calls.append(app))
    root = logging.getLogger()
    previous_handlers, previous_level = root.handlers[:], root.level
    try:
        hourly_runner.configure_logging()
    finally:
        for handler in root.handlers:
            if handler not in previous_handlers:
                handler.close()
        root.handlers[:] = previous_handlers
        root.setLevel(previous_level)
    assert calls == ["slackbot-scripts"]


class _RecordingClient:
    def __init__(self, *args, **kwargs):
        self.captures = []

    def capture_exception(self, exception, **kwargs):
        self.captures.append((exception, kwargs))

    def flush(self, timeout_seconds=None):
        return None


def test_configure_logging_keeps_the_posthog_handler_after_cloud_logging_setup(monkeypatch):
    root = logging.getLogger()
    gunicorn_error = logging.getLogger("gunicorn.error")
    previous_handlers, previous_level = root.handlers[:], root.level
    previous_gunicorn_handlers = gunicorn_error.handlers[:]
    previous_sigterm = signal.getsignal(signal.SIGTERM)
    monkeypatch.setattr(hourly_runner, "LOCAL_DEVELOPMENT", False)
    monkeypatch.setattr(error_tracking, "_client", None)
    monkeypatch.setattr(error_tracking, "_sigterm_handler", None)
    monkeypatch.setattr(error_tracking, "Posthog", _RecordingClient)
    monkeypatch.setenv("POSTHOG_KEY", "phc_synthetic")
    monkeypatch.setenv("SLACKBOT_ENV", "staging")
    try:
        hourly_runner.configure_logging()
        assert any(
            isinstance(handler, error_tracking.PostHogErrorHandler) and handler.app == "slackbot-scripts"
            for handler in root.handlers
        )
    finally:
        for handler in root.handlers:
            if handler not in previous_handlers:
                handler.close()
        root.handlers[:] = previous_handlers
        gunicorn_error.handlers[:] = previous_gunicorn_handlers
        root.setLevel(previous_level)
        signal.signal(signal.SIGTERM, previous_sigterm)


def test_runner_uses_the_shared_flush():
    # Guard against the job calling a no-op stand-in instead of the real flush.
    assert hourly_runner.flush_error_tracking is error_tracking.flush_error_tracking
