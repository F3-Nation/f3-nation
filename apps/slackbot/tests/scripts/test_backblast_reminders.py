import logging
from datetime import timedelta
from unittest.mock import MagicMock

import pytest
from sqlalchemy import text

from features import backblast
from infrastructure.api_client.exceptions import F3ApiError
from scripts import backblast_reminders
from tests import postgres_fixture
from tests.attendance_type_db import Q_USER, SLACK_IDS, create_schema, dismiss, seed_event
from utilities.database.orm import SlackSettings

isolated_postgres = postgres_fixture.isolated_postgres

BODY = {"actions": [{"value": "55"}], "channel": {"id": "D123"}, "message": {"ts": "1700000000.000100"}}


@pytest.fixture
def postgres_schema():
    return create_schema


def _tap_already_posted(client):
    backblast_reminders.handle_backblast_reminder_dismiss(
        BODY, client, logging.getLogger("tests.dismiss"), {}, SlackSettings(team_id="T123")
    )


def test_dismissing_a_reminder_records_it_and_shows_the_select_q_example(monkeypatch):
    api = MagicMock()
    # A field the bot doesn't use must not make a saved dismissal look failed.
    api.post.return_value = {"eventInstanceId": 55, "kind": "already_posted", "created": "2026-01-01"}
    monkeypatch.setattr(backblast, "get_f3_api_client", lambda: api)
    client = MagicMock()

    _tap_already_posted(client)

    api.post.assert_called_once_with("/v1/event-instance/id/55/backblast-dismissal", json={"kind": "already_posted"})
    kwargs = client.chat_update.call_args.kwargs
    assert (kwargs["channel"], kwargs["ts"]) == ("D123", "1700000000.000100")
    (image,) = [block for block in kwargs["blocks"] if block["type"] == "image"]
    assert image["image_url"] == "https://storage.googleapis.com/f3-public-images/slackbot/BackblastSelectExample.png"
    assert image["alt_text"] == "Select Q Example"


@pytest.mark.parametrize(
    "outcome",
    [
        F3ApiError(500, "down"),
        "<html>",
        {"eventInstanceId": 55, "kind": "other"},
        {"eventInstanceId": 56, "kind": "already_posted"},
    ],
)
def test_a_dismissal_that_is_not_saved_raises_and_keeps_the_buttons(monkeypatch, outcome):
    api = MagicMock()
    api.post.side_effect = [outcome]
    monkeypatch.setattr(backblast, "get_f3_api_client", lambda: api)
    client = MagicMock()

    with pytest.raises(F3ApiError):
        _tap_already_posted(client)

    client.chat_update.assert_not_called()


@postgres_fixture.requires_postgres
def test_only_an_already_posted_dismissal_stops_the_reminder(isolated_postgres, monkeypatch):
    monkeypatch.setattr(backblast_reminders, "get_session", postgres_fixture.data_model_utils.get_session)
    yesterday = backblast_reminders.current_date_cst() - timedelta(days=1)
    for event_id in (100, 101, 102, 103):
        seed_event(isolated_postgres, start_date=yesterday, event_id=event_id)
    dismiss(isolated_postgres, 101, "already_posted")
    dismiss(isolated_postgres, 102, "removed_from_list")
    with isolated_postgres.begin() as connection:
        connection.execute(
            text("UPDATE event_instances SET meta = '{\"backblast_reminder_dismissed\": true}' WHERE id = 103")
        )
    client = MagicMock()
    monkeypatch.setattr(backblast_reminders, "slack_client_for_team", lambda team_id: client)

    backblast_reminders.send_backblast_reminders(force=True)

    sent = client.chat_postMessage.call_args_list
    assert {call.kwargs["channel"] for call in sent} == {SLACK_IDS[Q_USER]}
    reminded = [call.kwargs["blocks"][1]["elements"][1]["value"] for call in sent]
    # Only the table counts: 103 has just the old key in meta.
    assert sorted(reminded) == ["100", "102", "103"]
