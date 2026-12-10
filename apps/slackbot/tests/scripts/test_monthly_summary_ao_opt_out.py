"""An AO that turned off the monthly summary gets none; its region and the other AOs still do."""

from datetime import datetime
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from scripts import monthly_reporting
from utilities.database.orm import SlackSettings

REGION_ID = 1
SETTINGS = {
    "team_id": "T1",
    "org_id": REGION_ID,
    "reporting_region_monthly_summary_enabled": True,
    "reporting_region_channel": "C_REGION",
    "reporting_ao_monthly_summary_enabled": True,
    "reporting_ao_leaderboard_enabled": True,
}
AOS = [
    SimpleNamespace(id=10, name="Posting AO", meta={"slack_channel_id": "C10"}),
    SimpleNamespace(id=20, name="Opted-out AO", meta={"slack_channel_id": "C20", "skip_monthly_summary": True}),
]


@pytest.fixture
def uploads(monkeypatch):
    """The channels the monthly reports were uploaded to, with the AOs and summaries above."""
    channels = []
    monkeypatch.setattr(monthly_reporting.DbManager, "find_records", lambda *args, **kwargs: AOS)
    monkeypatch.setattr(monthly_reporting, "pull_org_summary_data", lambda: {REGION_ID: [], 10: [], 20: []})
    monkeypatch.setattr(monthly_reporting, "pull_org_leaderboard_data", lambda: {10: [], 20: []})
    monkeypatch.setattr(monthly_reporting, "create_org_monthly_summary", lambda data: "summary.png")
    monkeypatch.setattr(monthly_reporting, "create_post_leaders_plot", lambda data: "leaders.png")
    monkeypatch.setattr(
        monthly_reporting, "upload_files_to_slack", lambda files, settings, text, channel: channels.append(channel)
    )
    return channels


def test_the_scheduled_run_skips_an_ao_that_turned_off_the_monthly_summary(monkeypatch, uploads):
    class ReportDay:
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 11, 2, 20, tzinfo=tz)

    records = [(None, SimpleNamespace(id=REGION_ID, name="Region"), SimpleNamespace(settings=SETTINGS))]
    monkeypatch.setattr(monthly_reporting, "datetime", ReportDay)
    monkeypatch.setattr(monthly_reporting.DbManager, "find_join_records3", lambda *args, **kwargs: records)

    monthly_reporting.cycle_all_orgs()

    assert uploads == ["C_REGION", "C10"]


def test_running_reports_for_one_region_skips_an_ao_that_turned_off_the_monthly_summary(uploads):
    monthly_reporting.run_reporting_single_org({}, MagicMock(), MagicMock(), {}, SlackSettings(**SETTINGS))

    assert uploads == ["C_REGION", "C10"]
