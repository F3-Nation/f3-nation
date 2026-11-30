from types import SimpleNamespace
from unittest.mock import MagicMock

from scripts import backblast_reminders
from utilities.database.orm import SlackSettings


def test_dismissing_a_reminder_records_it_and_shows_the_select_q_example(monkeypatch):
    db = backblast_reminders.DbManager
    monkeypatch.setattr(db, "get", lambda cls, event_id: SimpleNamespace(meta={"other": 1}))
    update = MagicMock()
    monkeypatch.setattr(db, "update_record", update)
    client = MagicMock()
    body = {"actions": [{"value": "55"}], "channel": {"id": "D123"}, "message": {"ts": "1700000000.000100"}}

    backblast_reminders.handle_backblast_reminder_dismiss(body, client, MagicMock(), {}, SlackSettings(team_id="T123"))

    assert update.call_args.args[1:] == (
        "55",
        {backblast_reminders.EventInstance.meta: {"other": 1, "backblast_reminder_dismissed": True}},
    )
    kwargs = client.chat_update.call_args.kwargs
    assert (kwargs["channel"], kwargs["ts"]) == ("D123", "1700000000.000100")
    (image,) = [block for block in kwargs["blocks"] if block["type"] == "image"]
    assert image["image_url"] == "https://storage.googleapis.com/f3-public-images/slackbot/BackblastSelectExample.png"
    assert image["alt_text"] == "Select Q Example"
