"""The Q lineup job's writes to `orgs.meta`, against a real Postgres."""

from datetime import date
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import Org
from f3_data_models.utils import DbManager
from sqlalchemy import text

from scripts import q_lineups
from tests import postgres_fixture
from tests.attendance_type_db import AO_ID, TEAM_ID, create_schema, seed_event
from utilities.database.orm import SlackSettings

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres


@pytest.fixture
def postgres_schema():
    return create_schema


def _org_meta(engine, org_id: int) -> dict:
    with engine.connect() as connection:
        return connection.execute(text("SELECT meta FROM orgs WHERE id = :id"), {"id": org_id}).scalar_one()


def test_posting_a_lineup_keeps_meta_changes_made_after_the_job_read_the_org(isolated_postgres, monkeypatch):
    seed_event(isolated_postgres, start_date=date(2026, 11, 24))
    with isolated_postgres.begin() as connection:
        connection.execute(
            text("UPDATE orgs SET meta = CAST(:meta AS jsonb) WHERE id = :id"),
            {"meta": '{"slack_channel_id": "C_AO", "password_vault_enabled": true}', "id": AO_ID},
        )
    stale_org = DbManager.get(Org, AO_ID)
    # An admin turns the vault off after the job loaded the AO.
    with isolated_postgres.begin() as connection:
        connection.execute(
            text("UPDATE orgs SET meta = meta || '{\"password_vault_enabled\": false}'::jsonb WHERE id = :id"),
            {"id": AO_ID},
        )
    slack = MagicMock()
    slack.chat_postMessage.return_value = {"ts": "1700000000.000100"}
    monkeypatch.setattr(q_lineups, "slack_client_for_team", lambda _team_id, **_kwargs: slack)

    q_lineups.send_q_lineup_message(stale_org, [], SlackSettings(team_id=TEAM_ID, send_q_lineups_method="yes_per_ao"))

    assert slack.chat_postMessage.call_args.kwargs["channel"] == "C_AO"
    assert _org_meta(isolated_postgres, AO_ID) == {
        "slack_channel_id": "C_AO",
        "password_vault_enabled": False,
        "q_lineup_ts": "1700000000.000100",
    }
