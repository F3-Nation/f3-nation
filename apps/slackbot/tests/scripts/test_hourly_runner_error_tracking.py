import logging

import pytest

from infrastructure import error_tracking
from scripts import hourly_runner


@pytest.fixture
def runner(monkeypatch):
    events = []
    monkeypatch.setattr(hourly_runner, "configure_logging", lambda: events.append("configure"))
    monkeypatch.setattr(hourly_runner, "check_encryption_key", lambda: None)
    monkeypatch.setattr(hourly_runner, "flush_error_tracking", lambda: events.append("flush"))
    return events


@pytest.mark.parametrize("sweep_ok,code", [(True, 0), (False, 1)])
def test_hourly_runner_flushes_after_a_run(monkeypatch, runner, sweep_ok, code):
    monkeypatch.setattr(hourly_runner, "run_all_hourly_scripts", lambda **kwargs: runner.append("run") or sweep_ok)
    assert hourly_runner.main([]) == code
    assert runner == ["configure", "run", "flush"]


def test_hourly_runner_flushes_when_the_run_raises(monkeypatch, runner):
    def explode(**kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(hourly_runner, "run_all_hourly_scripts", explode)
    with pytest.raises(RuntimeError):
        hourly_runner.main([])
    assert runner == ["configure", "flush"]


def test_hourly_runner_passes_arguments(monkeypatch, runner):
    seen = {}
    monkeypatch.setattr(hourly_runner, "run_all_hourly_scripts", lambda **kwargs: seen.update(kwargs) or True)
    hourly_runner.main(["--force", "--skip-reporting", "--reporting-org-id", "7"])
    assert seen == {"force": True, "run_reporting": False, "reporting_org_id": 7}


@pytest.mark.parametrize("local", [False, True])
def test_configure_logging_attaches_the_posthog_handler_as_scripts(monkeypatch, local):
    calls = []
    monkeypatch.setattr(hourly_runner, "LOCAL_DEVELOPMENT", local)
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


def test_runner_uses_the_shared_flush():
    # Guard against the job calling a no-op stand-in instead of the real flush.
    assert hourly_runner.flush_error_tracking is error_tracking.flush_error_tracking
