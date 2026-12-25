import json
import time
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import Base
from sqlalchemy import text
from sqlalchemy.orm import Session

from tests import postgres_fixture
from tests.utilities.slack_tokens.test_refresh_postgres import (
    STORED_TOKEN,
    TEAM_ID,
    _row,
    _seed,
    encryption_key,  # noqa: F401  (autouse fixture)
)
from utilities import bot_logger, helper_functions
from utilities.database.orm import SlackSettings

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres


@pytest.fixture
def postgres_schema():
    def create(engine):
        with engine.begin() as connection:
            connection.execute(text("CREATE EXTENSION IF NOT EXISTS citext"))
        Base.metadata.create_all(
            engine, tables=[Base.metadata.tables[n] for n in ("orgs", "slack_spaces", "orgs_x_slack_spaces")]
        )
        helper_functions.REGION_RECORDS.clear()

    yield create
    helper_functions.REGION_RECORDS.clear()


@pytest.fixture
def other_workspace_cached(monkeypatch):
    """A just-loaded cache without this workspace, so only this lookup reads and parses its row."""
    helper_functions.REGION_RECORDS["T_OTHER"] = SlackSettings(team_id="T_OTHER")
    monkeypatch.setattr(helper_functions, "_region_records_checked_at", time.monotonic())


def _slack_client():
    client = MagicMock()
    client.team_info.return_value = {"team": {"name": "Client Team Name"}}
    return client


def _space_rows(engine, team_id=TEAM_ID):
    with Session(engine) as session:
        return session.execute(
            text("SELECT workspace_name, bot_token, settings::text FROM slack_spaces WHERE team_id = :t"),
            {"t": team_id},
        ).all()


def test_get_region_record_updates_existing_row(isolated_postgres):
    # The installation store creates the row, with a token and no settings.
    _seed(isolated_postgres, expires_in=None, refresh_token=None)

    record = helper_functions.get_region_record(
        TEAM_ID, {}, {"bot_token": "xoxb-from-context"}, _slack_client(), MagicMock()
    )

    rows = _space_rows(isolated_postgres)
    assert len(rows) == 1
    workspace_name, bot_token, settings = rows[0]
    assert bot_token == STORED_TOKEN
    assert settings is not None and TEAM_ID in settings
    assert "xoxb" not in settings
    assert record.team_id == TEAM_ID
    assert _row(isolated_postgres)["bot_token"] == STORED_TOKEN


def test_get_region_record_creates_row_without_token_when_missing(isolated_postgres):
    helper_functions.get_region_record(TEAM_ID, {}, {"bot_token": "xoxb-from-context"}, _slack_client(), MagicMock())

    rows = _space_rows(isolated_postgres)
    assert len(rows) == 1
    workspace_name, bot_token, settings = rows[0]
    assert workspace_name == "Client Team Name"
    assert bot_token is None
    assert "xoxb" not in settings


def test_get_region_record_keeps_settings_configured_elsewhere(isolated_postgres, other_workspace_cached):
    # Another instance configured the workspace after this process cached the regions.
    _seed(isolated_postgres, expires_in=None, refresh_token=None)
    configured = SlackSettings(team_id=TEAM_ID, org_id=77, workspace_name="Configured", canvas_channel="C_CANVAS")
    with Session(isolated_postgres) as session:
        session.execute(
            text("UPDATE slack_spaces SET settings = CAST(:s AS json) WHERE team_id = :t"),
            {"s": json.dumps(configured.__dict__), "t": TEAM_ID},
        )
        session.commit()

    record = helper_functions.get_region_record(TEAM_ID, {}, {}, _slack_client(), MagicMock())

    assert record.org_id == 77
    assert record.canvas_channel == "C_CANVAS"
    assert helper_functions.REGION_RECORDS[TEAM_ID] is record
    stored = json.loads(_space_rows(isolated_postgres)[0][2])
    assert stored["org_id"] == 77 and stored["canvas_channel"] == "C_CANVAS"


def test_get_region_record_ignores_unknown_settings_keys(isolated_postgres):
    # A newer release saved a setting this build doesn't define.
    _seed(isolated_postgres, expires_in=None, refresh_token=None)
    stored = {"team_id": TEAM_ID, "org_id": 77, "unexpected_key": True}
    with Session(isolated_postgres) as session:
        session.execute(
            text("UPDATE slack_spaces SET settings = CAST(:s AS json) WHERE team_id = :t"),
            {"s": json.dumps(stored), "t": TEAM_ID},
        )
        session.commit()
    helper_functions.REGION_RECORDS["T_OTHER"] = SlackSettings(team_id="T_OTHER")

    record = helper_functions.get_region_record(TEAM_ID, {}, {}, _slack_client(), MagicMock())

    assert record.org_id == 77
    assert json.loads(_space_rows(isolated_postgres)[0][2]) == stored


@pytest.mark.parametrize(
    "stored, error_type",
    [
        ({"team_id": "T_OTHER", "org_id": 5}, "team_id_mismatch"),
        ([{"team_id": TEAM_ID}], "not_an_object"),
    ],
)
def test_get_region_record_leaves_unreadable_settings_for_repair(
    isolated_postgres, other_workspace_cached, caplog, stored, error_type
):
    _seed(isolated_postgres, expires_in=None, refresh_token=None)
    with Session(isolated_postgres) as session:
        session.execute(
            text("UPDATE slack_spaces SET settings = CAST(:s AS json) WHERE team_id = :t"),
            {"s": json.dumps(stored), "t": TEAM_ID},
        )
        session.commit()

    record = helper_functions.get_region_record(TEAM_ID, {}, {}, _slack_client(), MagicMock())

    assert record.org_id is None
    assert json.loads(_space_rows(isolated_postgres)[0][2]) == stored
    [event] = [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.settings.invalid"]
    assert event.json_fields == {"event": "slack.settings.invalid", "team_id": TEAM_ID, "error_type": error_type}


def _bot_log_client():
    client = MagicMock()
    client.conversations_create.return_value = {"channel": {"id": "C_LOGS"}}
    return client


def test_post_bot_log_keeps_other_saved_settings(isolated_postgres, monkeypatch):
    _seed(isolated_postgres, expires_in=None, refresh_token=None)
    stored = {"team_id": TEAM_ID, "editing_locked": 1, "org_id": 7}
    with Session(isolated_postgres) as session:
        session.execute(
            text("UPDATE slack_spaces SET settings = CAST(:s AS json) WHERE team_id = :t"),
            {"s": json.dumps(stored), "t": TEAM_ID},
        )
        session.commit()
    monkeypatch.setattr(helper_functions, "update_local_region_records", MagicMock())

    bot_logger.post_bot_log(_bot_log_client(), SlackSettings(team_id=TEAM_ID), "Event edited", MagicMock())

    assert json.loads(_space_rows(isolated_postgres)[0][2]) == {**stored, "bot_log_channel": "C_LOGS"}


def test_post_bot_log_saves_channel_when_settings_are_null(isolated_postgres, monkeypatch):
    _seed(isolated_postgres, expires_in=None, refresh_token=None)
    monkeypatch.setattr(helper_functions, "update_local_region_records", MagicMock())

    bot_logger.post_bot_log(_bot_log_client(), SlackSettings(team_id=TEAM_ID), "Event edited", MagicMock())

    assert json.loads(_space_rows(isolated_postgres)[0][2]) == {"bot_log_channel": "C_LOGS"}
