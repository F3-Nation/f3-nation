import logging
import os
import sys
import time
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

import pytest
from cryptography.fernet import Fernet
from f3_data_models.models import Base, SlackSpace
from slack_sdk.oauth.installation_store import Bot
from sqlalchemy import select
from sqlalchemy.orm import Session

from scripts import hourly_runner, refresh_slack_tokens
from tests import postgres_fixture
from tests.scripts.test_f3versary_hourly_runner import silence_other_jobs
from utilities.slack_tokens import refresh
from utilities.slack_tokens.crypto import encrypt_refresh_token

isolated_postgres = postgres_fixture.isolated_postgres


@pytest.fixture
def postgres_schema():
    def create(engine):
        Base.metadata.tables["slack_spaces"].create(engine)

    return create


def _seed(engine, team_id, expires_in):
    with Session(engine) as session:
        session.add(
            SlackSpace(
                team_id=team_id,
                workspace_name=team_id,
                bot_token="xoxb-old",
                bot_token_expires_at=None if expires_in is None else datetime.now(timezone.utc) + expires_in,
                bot_refresh_token_encrypted=None if expires_in is None else "ciphertext",
            )
        )
        session.commit()


def _bot(team_id, expires_at):
    return Bot(
        team_id=team_id,
        bot_token="xoxb-x",
        bot_id="B",
        bot_user_id="U",
        installed_at=1.0,
        bot_token_expires_at=expires_at,
    )


@postgres_fixture.requires_postgres
def test_sweep_refreshes_only_rows_in_window(isolated_postgres, monkeypatch):
    engine = isolated_postgres
    _seed(engine, "T_SOON", timedelta(hours=1))
    _seed(engine, "T_LATER", timedelta(hours=4))
    _seed(engine, "T_STATIC", None)
    calls = []

    def fake_refresh(team_id, *, minutes_before_expiration, path):
        calls.append((team_id, minutes_before_expiration, path))
        return _bot(team_id, int(time.time()) + 43200)

    monkeypatch.setattr(refresh_slack_tokens, "refresh_if_needed", fake_refresh)

    result = refresh_slack_tokens.refresh_expiring_tokens()

    assert calls == [("T_SOON", refresh_slack_tokens.SWEEP_WINDOW_MINUTES, "sweep")]
    assert result == {"refreshed": 1, "failed": 0, "skipped": 0, "blocked": 0}


@postgres_fixture.requires_postgres
def test_sweep_counts_unchanged_token_as_skipped(isolated_postgres, monkeypatch):
    _seed(isolated_postgres, "T_SOON", timedelta(hours=1))
    with Session(isolated_postgres) as session:
        stored = session.scalars(select(SlackSpace.bot_token_expires_at)).one()
    monkeypatch.setattr(
        refresh_slack_tokens,
        "refresh_if_needed",
        lambda team_id, **_: _bot(team_id, int(stored.timestamp())),
    )

    assert refresh_slack_tokens.refresh_expiring_tokens() == {"refreshed": 0, "failed": 0, "skipped": 1, "blocked": 0}


@postgres_fixture.requires_postgres
def test_sweep_counts_cleared_row_as_skipped(isolated_postgres, monkeypatch):
    _seed(isolated_postgres, "T_GONE", timedelta(hours=1))
    # The row lost its token between the selection and the refresh.
    monkeypatch.setattr(refresh_slack_tokens, "refresh_if_needed", lambda team_id, **_: None)

    assert refresh_slack_tokens.refresh_expiring_tokens() == {"refreshed": 0, "failed": 0, "skipped": 1, "blocked": 0}


@pytest.mark.parametrize("failed, exit_code", [(0, 0), (2, 1)])
def test_sweep_cli_exits_non_zero_when_any_workspace_failed(monkeypatch, failed, exit_code):
    counts = {"refreshed": 1, "failed": failed, "skipped": 0, "blocked": 0}
    monkeypatch.setattr(refresh_slack_tokens, "refresh_expiring_tokens", lambda: counts)

    assert refresh_slack_tokens.main() == exit_code


@postgres_fixture.requires_postgres
def test_sweep_continues_after_failure(isolated_postgres, monkeypatch, caplog):
    _seed(isolated_postgres, "T_A", timedelta(hours=1))
    _seed(isolated_postgres, "T_B", timedelta(hours=2))
    seen = []

    def fake_refresh(team_id, **_):
        seen.append(team_id)
        if len(seen) == 1:
            raise RuntimeError("secret-looking message")
        return _bot(team_id, int(time.time()) + 43200)

    monkeypatch.setattr(refresh_slack_tokens, "refresh_if_needed", fake_refresh)

    result = refresh_slack_tokens.refresh_expiring_tokens()

    assert len(seen) == 2
    assert result == {"refreshed": 1, "failed": 1, "skipped": 0, "blocked": 0}
    assert "secret-looking message" not in caplog.text
    failed = [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_failed"]
    assert [r.json_fields for r in failed] == [
        {"event": "slack.token.refresh_failed", "team_id": "T_A", "path": "sweep", "error_type": "RuntimeError"}
    ]
    assert failed[0].levelno == logging.ERROR
    [complete] = [r for r in caplog.records if r.getMessage() == "slack.token.sweep_complete"]
    assert complete.levelno == logging.WARNING
    assert complete.json_fields == {
        "event": "slack.token.sweep_complete",
        "refreshed": 1,
        "failed": 1,
        "skipped": 0,
        "blocked": 0,
    }


@postgres_fixture.requires_postgres
def test_sweep_does_not_log_failures_refresh_already_logged(isolated_postgres, monkeypatch, caplog):
    _seed(isolated_postgres, "T_A", timedelta(hours=1))

    def fake_refresh(team_id, **_):
        raise refresh.TokenSaveError("saving the bot token failed with OperationalError")

    monkeypatch.setattr(refresh_slack_tokens, "refresh_if_needed", fake_refresh)

    assert refresh_slack_tokens.refresh_expiring_tokens() == {"refreshed": 0, "failed": 1, "skipped": 0, "blocked": 0}
    assert not [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_failed"]


@postgres_fixture.requires_postgres
def test_sweep_complete_is_info_without_failures(isolated_postgres, monkeypatch, caplog):
    caplog.set_level(logging.INFO)
    _seed(isolated_postgres, "T_A", timedelta(hours=1))
    monkeypatch.setattr(
        refresh_slack_tokens, "refresh_if_needed", lambda team_id, **_: _bot(team_id, int(time.time()) + 43200)
    )

    refresh_slack_tokens.refresh_expiring_tokens()

    [complete] = [r for r in caplog.records if r.getMessage() == "slack.token.sweep_complete"]
    assert complete.levelno == logging.INFO


@postgres_fixture.requires_postgres
def test_sweep_without_key_leaves_rows(isolated_postgres, monkeypatch, caplog):
    monkeypatch.delenv("SLACK_TOKEN_ENCRYPTION_KEY", raising=False)
    _seed(isolated_postgres, "T_NOKEY", timedelta(hours=1))
    with Session(isolated_postgres) as session:
        before = session.execute(select(SlackSpace.bot_token, SlackSpace.bot_refresh_token_encrypted)).one()
    assert before.bot_refresh_token_encrypted is not None

    with caplog.at_level(logging.ERROR):
        result = refresh_slack_tokens.refresh_expiring_tokens()

    assert result == {"refreshed": 0, "failed": 1, "skipped": 0, "blocked": 0}
    with Session(isolated_postgres) as session:
        assert session.execute(select(SlackSpace.bot_token, SlackSpace.bot_refresh_token_encrypted)).one() == before
    assert [
        r.json_fields
        for r in caplog.records
        if getattr(r, "json_fields", {}).get("event") == "slack.token.decrypt_failed"
    ] == [{"event": "slack.token.decrypt_failed", "team_id": "T_NOKEY", "path": "sweep"}]
    assert not [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_failed"]


@postgres_fixture.requires_postgres
def test_sweep_logs_rotator_key_error_once(isolated_postgres, monkeypatch, caplog):
    monkeypatch.setenv("SLACK_TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())
    with Session(isolated_postgres) as session:
        session.add(
            SlackSpace(
                team_id="T_KEYERR",
                workspace_name="T_KEYERR",
                bot_token="xoxb-old",
                bot_token_expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
                bot_refresh_token_encrypted=encrypt_refresh_token("xoxe-1-refresh"),
            )
        )
        session.commit()
    monkeypatch.setattr(refresh, "_rotator", lambda: (_ for _ in ()).throw(KeyError("SLACK_CLIENT_ID")))

    with caplog.at_level(logging.ERROR):
        result = refresh_slack_tokens.refresh_expiring_tokens()

    assert result == {"refreshed": 0, "failed": 1, "skipped": 0, "blocked": 0}
    failed = [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_failed"]
    assert [r.json_fields for r in failed] == [
        {"event": "slack.token.refresh_failed", "team_id": "T_KEYERR", "path": "sweep", "error_type": "KeyError"}
    ]


def _sweep_returning(calls, failed):
    def sweep():
        calls.append("sweep")
        return {"refreshed": 0, "failed": failed, "skipped": 0, "blocked": 0}

    return sweep


def test_hourly_runner_runs_sweep_first(monkeypatch):
    calls = []
    silence_other_jobs(monkeypatch)
    monkeypatch.setattr(hourly_runner.refresh_slack_tokens, "refresh_expiring_tokens", _sweep_returning(calls, 0))
    monkeypatch.setattr(
        hourly_runner.calendar_images, "generate_calendar_images", lambda *a, **k: calls.append("calendar")
    )

    assert hourly_runner.run_all_hourly_scripts(run_reporting=False) is True

    assert calls[0] == "sweep"
    assert "calendar" in calls


def test_hourly_runner_reports_failed_refreshes_after_running_every_job(monkeypatch):
    calls = []
    silence_other_jobs(monkeypatch, completion_callback=lambda *args, **kwargs: calls.append("completion"))
    monkeypatch.setattr(hourly_runner.refresh_slack_tokens, "refresh_expiring_tokens", _sweep_returning(calls, 1))
    jobs = [
        (hourly_runner.calendar_images, "generate_calendar_images"),
        (hourly_runner.backblast_reminders, "send_backblast_reminders"),
        (hourly_runner.preblast_reminders, "send_preblast_reminders"),
        (hourly_runner.auto_preblast_send, "send_automated_preblasts"),
        (hourly_runner.q_lineups, "send_lineups"),
        (hourly_runner.update_slack_users, "update_slack_users"),
        (hourly_runner.update_slack_users, "update_home_regions"),
        (hourly_runner.fng_reminders, "send_fng_reminders"),
        (hourly_runner.home_region_nudge, "send_home_region_nudges"),
        (hourly_runner.f3versary_announcements, "send_f3versary_announcements"),
    ]
    for module, function in jobs:
        monkeypatch.setattr(module, function, lambda *a, _name=function, **k: calls.append(_name))

    assert hourly_runner.run_all_hourly_scripts(run_reporting=False) is False

    assert calls == ["sweep", *(function for _, function in jobs), "completion"]


def test_hourly_runner_continues_when_sweep_fails(monkeypatch):
    calls = []
    silence_other_jobs(monkeypatch)
    monkeypatch.setattr(
        hourly_runner.refresh_slack_tokens,
        "refresh_expiring_tokens",
        lambda: (_ for _ in ()).throw(RuntimeError("db down")),
    )
    monkeypatch.setattr(
        hourly_runner.calendar_images, "generate_calendar_images", lambda *a, **k: calls.append("calendar")
    )

    assert hourly_runner.run_all_hourly_scripts(run_reporting=False) is False

    assert calls == ["calendar"]


@postgres_fixture.requires_postgres
def test_hourly_rejection_skips_member_sync_until_reinstalled(isolated_postgres, monkeypatch, caplog):
    from slack_sdk import WebClient

    from tests.utilities.slack_tokens.test_refresh_postgres import _rejection
    from utilities import constants
    from utilities.slack_tokens.client import RotatingWebClient
    from utilities.slack_tokens.store import SlackSpaceInstallationStore

    monkeypatch.setenv("SLACK_TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())
    monkeypatch.setattr(constants, "LOCAL_DEVELOPMENT", False)
    sync = hourly_runner.update_slack_users
    sweep = hourly_runner.refresh_slack_tokens
    run_sync, run_sweep = sync.update_slack_users, sweep.refresh_expiring_tokens
    silence_other_jobs(monkeypatch)
    monkeypatch.setattr(sync, "update_slack_users", run_sync)
    monkeypatch.setattr(sweep, "refresh_expiring_tokens", run_sweep)
    monkeypatch.setattr(sync, "is_production_deployment", lambda: True)
    monkeypatch.setattr(sync.DbManager, "find_records", lambda **kwargs: [])
    teams = ["T_BLOCKED", "T_HEALTHY"]
    spaces = [(SlackSpace(team_id=team), None) for team in teams]
    monkeypatch.setattr(sync.DbManager, "find_join_records2", lambda *args, **kwargs: spaces)
    for team in teams:
        bot = _bot(team, int(time.time()) + 1800)
        bot.bot_refresh_token = f"refresh-{team}"
        assert refresh.save_bot_locked(bot, team_id=team)

    renewals, lookups = [], []

    def rotate(self, *, refresh_token, **kwargs):
        renewals.append(refresh_token)
        if refresh_token == "refresh-T_BLOCKED":
            raise _rejection("invalid_refresh_token")
        return {
            "ok": True,
            "token_type": "bot",
            "access_token": "renewed",
            "refresh_token": "renewed-refresh",
            "expires_in": 43200,
        }

    def members(self):
        lookups.append(self.team_id)
        return {"members": [], "response_metadata": {}}

    monkeypatch.setenv(constants.SLACK_CLIENT_ID, "test-client")
    monkeypatch.setenv(constants.SLACK_CLIENT_SECRET, "test-secret")
    monkeypatch.setattr(WebClient, "oauth_v2_access", rotate)
    monkeypatch.setattr(RotatingWebClient, "users_list", members)
    caplog.set_level(logging.INFO)
    assert hourly_runner.run_all_hourly_scripts(run_reporting=False) is False
    assert SlackSpaceInstallationStore().find_bot(enterprise_id=None, team_id="T_BLOCKED") is None
    assert hourly_runner.run_all_hourly_scripts(run_reporting=False) is True
    assert renewals == ["refresh-T_BLOCKED", "refresh-T_HEALTHY"]
    assert lookups == ["T_HEALTHY", "T_HEALTHY"]
    events = [getattr(record, "json_fields", {}) for record in caplog.records]
    assert sum(e.get("event") == "slack.token.refresh_failed" for e in events) == 1
    summaries = [e for e in events if e.get("event") == "slack.token.sweep_complete"]
    assert [(e["failed"], e["refreshed"], e["blocked"]) for e in summaries] == [(1, 1, 0), (0, 0, 1)]
    replacement = _bot("T_BLOCKED", int(time.time()) + 3600)
    replacement.bot_token = "synthetic-replacement"
    replacement.bot_refresh_token = "replacement-refresh"
    assert refresh.save_bot_locked(replacement, team_id="T_BLOCKED")
    assert hourly_runner.run_all_hourly_scripts(run_reporting=False) is True
    assert renewals == ["refresh-T_BLOCKED", "refresh-T_HEALTHY", "replacement-refresh"]
    assert lookups == ["T_HEALTHY", "T_HEALTHY", *teams]


@postgres_fixture.requires_postgres
def test_block_does_not_mask_decryption_failure(isolated_postgres, monkeypatch, caplog):
    monkeypatch.setenv("SLACK_TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())
    _seed(isolated_postgres, "T_RETRY", timedelta(minutes=30))
    _seed(isolated_postgres, "T_BLOCKED", timedelta(minutes=30))
    with Session(isolated_postgres) as session:
        row = session.scalars(select(SlackSpace).where(SlackSpace.team_id == "T_BLOCKED")).one()
        blocked_at = datetime.now(timezone.utc)
        row.bot_refresh_blocked_at = blocked_at
        row.bot_refresh_error = "tokens_revoked"
        session.commit()
    for _ in range(2):
        caplog.clear()
        assert refresh_slack_tokens.refresh_expiring_tokens() == {
            "refreshed": 0,
            "failed": 1,
            "skipped": 0,
            "blocked": 1,
        }
        [warning] = [r for r in caplog.records if r.getMessage() == "slack.token.still_blocked"]
        assert warning.levelno == logging.WARNING
        assert warning.json_fields == {
            "event": "slack.token.still_blocked",
            "team_id": "T_BLOCKED",
            "error_code": "tokens_revoked",
            "blocked_at": blocked_at.isoformat(),
        }
