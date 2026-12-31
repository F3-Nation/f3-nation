"""Each posted Q lineup is saved in `slackbot.q_lineup_posts`, against a real Postgres."""

import logging
from datetime import date
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import Org
from f3_data_models.utils import DbManager
from sqlalchemy import text

from scripts import q_lineups
from tests import log_privacy, postgres_fixture
from tests.attendance_type_db import AO_ID, REGION_ID, TEAM_ID, create_schema, seed_event
from utilities.database.orm import SlackSettings

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

WEEK_START, WEEK_END = date(2026, 11, 23), date(2026, 11, 29)
TWO_WEEKS_END = date(2026, 12, 6)
TS = "1700000000.000100"
PER_AO = SlackSettings(team_id=TEAM_ID, send_q_lineups_method="yes_per_ao")
FOR_ALL = SlackSettings(team_id=TEAM_ID, send_q_lineups_method="yes_for_all", send_q_lineups_channel="C_REGION")


@pytest.fixture
def postgres_schema():
    return create_schema


@pytest.fixture
def slack(isolated_postgres, monkeypatch):
    """Slack's client, with a region and an AO whose channel is C_AO in the database."""
    seed_event(isolated_postgres, start_date=date(2026, 11, 24))
    with isolated_postgres.begin() as connection:
        connection.execute(
            text("""UPDATE orgs SET meta = '{"slack_channel_id": "C_AO"}'::jsonb WHERE id = :id"""), {"id": AO_ID}
        )
        # A second workspace, so saving a lineup has to pick the right one.
        connection.execute(text("INSERT INTO slack_spaces (id, team_id) VALUES (2, 'T_OTHER')"))
    client = MagicMock()
    client.chat_postMessage.return_value = {"ts": TS}
    monkeypatch.setattr(q_lineups, "slack_client_for_team", lambda _team_id, **_kwargs: client)
    return client


def _posts(engine):
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT org_id, slack_space_id, channel_id, slack_ts, start_date, end_date, send_method "
                "FROM slackbot.q_lineup_posts ORDER BY id"
            )
        )
        return [tuple(row) for row in rows]


@pytest.mark.parametrize(
    ("org_id", "settings", "week_end", "channel"),
    [(AO_ID, PER_AO, TWO_WEEKS_END, "C_AO"), (REGION_ID, FOR_ALL, WEEK_END, "C_REGION")],
    ids=["per_ao", "for_all_aos"],
)
def test_a_posted_lineup_is_saved(isolated_postgres, slack, org_id, settings, week_end, channel):
    org = DbManager.get(Org, org_id)

    assert q_lineups.send_q_lineup_message(org, [], settings, WEEK_START, week_end) is True

    assert slack.chat_postMessage.call_args.kwargs["channel"] == channel
    assert _posts(isolated_postgres) == [(org_id, 1, channel, TS, WEEK_START, week_end, settings.send_q_lineups_method)]
    # The org row belongs to the F3 API, so posting leaves it alone.
    assert DbManager.get(Org, org_id).meta == org.meta


def test_next_weeks_lineup_keeps_the_earlier_one(isolated_postgres, slack):
    org = DbManager.get(Org, AO_ID)
    q_lineups.send_q_lineup_message(org, [], PER_AO, WEEK_START, WEEK_END)
    slack.chat_postMessage.return_value = {"ts": "1700600000.000100"}

    q_lineups.send_q_lineup_message(org, [], PER_AO, date(2026, 11, 30), TWO_WEEKS_END)

    assert [(post[3], post[4]) for post in _posts(isolated_postgres)] == [
        (TS, WEEK_START),
        ("1700600000.000100", date(2026, 11, 30)),
    ]


def test_redrawing_a_posted_lineup_saves_nothing_new(isolated_postgres, slack):
    org = DbManager.get(Org, AO_ID)
    q_lineups.send_q_lineup_message(org, [], PER_AO, WEEK_START, WEEK_END)

    q_lineups.send_q_lineup_message(org, [], PER_AO, WEEK_START, WEEK_END, update_channel_id="C_AO", update_ts=TS)

    slack.chat_update.assert_called_once()
    assert len(_posts(isolated_postgres)) == 1


def test_a_lineup_that_cannot_be_saved_is_logged_and_not_posted_again(isolated_postgres, slack, caplog):
    org = DbManager.get(Org, AO_ID)
    with isolated_postgres.begin() as connection:
        connection.execute(text("DROP TABLE slackbot.q_lineup_posts"))

    assert q_lineups.send_q_lineup_message(org, [], PER_AO, WEEK_START, WEEK_END) is True

    slack.chat_postMessage.assert_called_once()
    (record,) = log_privacy.error_events(caplog, "slack.q_lineups.record_ts_failed", level=logging.ERROR)
    assert (record.json_fields["team_id"], record.json_fields["org_id"]) == (TEAM_ID, AO_ID)
    assert (record.json_fields["channel_id"], record.json_fields["slack_ts"]) == ("C_AO", TS)
