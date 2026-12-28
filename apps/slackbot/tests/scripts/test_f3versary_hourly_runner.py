import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from scripts import hourly_runner


def silence_other_jobs(monkeypatch):
    monkeypatch.setattr(
        hourly_runner.refresh_slack_tokens,
        "refresh_expiring_tokens",
        lambda *args, **kwargs: {"refreshed": 0, "failed": 0, "skipped": 0},
    )
    monkeypatch.setattr(hourly_runner.calendar_images, "generate_calendar_images", lambda *args, **kwargs: None)
    monkeypatch.setattr(hourly_runner.backblast_reminders, "send_backblast_reminders", lambda *args, **kwargs: None)
    monkeypatch.setattr(hourly_runner.preblast_reminders, "send_preblast_reminders", lambda *args, **kwargs: None)
    monkeypatch.setattr(hourly_runner.auto_preblast_send, "send_automated_preblasts", lambda *args, **kwargs: None)
    monkeypatch.setattr(hourly_runner.q_lineups, "send_lineups", lambda *args, **kwargs: None)
    monkeypatch.setattr(hourly_runner.update_slack_users, "update_slack_users", lambda *args, **kwargs: None)
    monkeypatch.setattr(hourly_runner.update_slack_users, "update_home_regions", lambda *args, **kwargs: None)
    monkeypatch.setattr(hourly_runner.fng_reminders, "send_fng_reminders", lambda *args, **kwargs: None)
    monkeypatch.setattr(hourly_runner.home_region_nudge, "send_home_region_nudges", lambda *args, **kwargs: None)
    monkeypatch.setattr(
        hourly_runner.f3versary_announcements, "send_f3versary_announcements", lambda *args, **kwargs: None
    )


def test_hourly_runner_calls_f3versary_job_with_force(monkeypatch):
    calls = []
    silence_other_jobs(monkeypatch)
    monkeypatch.setattr(
        hourly_runner.f3versary_announcements,
        "send_f3versary_announcements",
        lambda *args, **kwargs: calls.append(kwargs),
    )

    hourly_runner.run_all_hourly_scripts(force=True, run_reporting=False)

    assert calls == [{"force": True}]


def test_hourly_runner_continues_when_f3versary_job_fails(monkeypatch, caplog):
    later_jobs = []
    silence_other_jobs(monkeypatch)
    monkeypatch.setattr(
        hourly_runner.monthly_reporting, "cycle_all_orgs", lambda **kwargs: later_jobs.append("monthly")
    )
    monkeypatch.setattr(
        hourly_runner.kotter_reports, "send_kotter_reports", lambda **kwargs: later_jobs.append("kotter")
    )
    monkeypatch.setattr(
        hourly_runner.f3versary_announcements,
        "send_f3versary_announcements",
        lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("test failure")),
    )

    hourly_runner.run_all_hourly_scripts(run_reporting=True)

    assert later_jobs == ["monthly", "kotter"]
    assert "job=f3versary_announcements.send_f3versary_announcements error_type=RuntimeError" in caplog.text
    assert "test failure" not in caplog.text
