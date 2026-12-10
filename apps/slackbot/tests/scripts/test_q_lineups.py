import os
import sys
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import PLANNED_Q_INDEX
from sqlalchemy.exc import IntegrityError

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from scripts import q_lineups
from utilities.database.orm import SlackSettings

PLACEHOLDER = "https://www.publicdomainpictures.net/pictures/40000/t2/question-mark.jpg"


def _lineup_item(q_avatar_url, slack_avatar_url=None):
    return SimpleNamespace(
        event=SimpleNamespace(start_date=date(2026, 11, 2), start_time="0530", series_exception=None, id=1),
        event_type=SimpleNamespace(name="Bootcamp"),
        q_name="Synthetic Q",
        q_user_id=1,
        q_avatar_url=q_avatar_url,
        slack_avatar_url=slack_avatar_url,
    )


@pytest.mark.parametrize(
    "q_avatar_url,expected",
    [
        ("https://storage.googleapis.com/f3-public-images/user-avatars/42.png", None),
        ("http://localhost:9023/f3-public-images-staging/user-avatars/42.png", PLACEHOLDER),
        (None, PLACEHOLDER),
    ],
)
def test_lineup_accessory_uses_placeholder_when_slack_cannot_download_avatar(monkeypatch, q_avatar_url, expected):
    monkeypatch.setenv("GCS_EMULATOR_HOST", "localhost:9023")

    blocks = q_lineups.build_lineup_blocks([_lineup_item(q_avatar_url)], SimpleNamespace(name="Synthetic AO"))

    assert [block["accessory"]["image_url"] for block in blocks] == [expected or q_avatar_url]


def _integrity_error(constraint: str) -> IntegrityError:
    """The IntegrityError SQLAlchemy raises when Postgres refuses a write under `constraint`."""
    return IntegrityError(
        "INSERT", {}, SimpleNamespace(pgcode="23505", diag=SimpleNamespace(constraint_name=constraint))
    )


def _sign_up_with_write_failing(monkeypatch, error: IntegrityError) -> MagicMock:
    """Sign up for an event with no Q yet, where saving the user's Q raises `error`. Returns the Slack client."""
    monkeypatch.setattr(q_lineups, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))

    class OpenEvent:
        def __init__(self):
            self.items = []

        def pull_data(self, *_a, **_k):
            self.items = [SimpleNamespace(q_name=None, q_user_id=None, org=SimpleNamespace(id=2))]

    monkeypatch.setattr(q_lineups, "PreblastList", OpenEvent)
    database = MagicMock()
    database.find_records.return_value = []
    database.create_record.side_effect = error
    monkeypatch.setattr(q_lineups, "DbManager", database)
    client = MagicMock()
    body = {"actions": [{"value": "100"}], "user": {"id": "U42"}, "channel": {"id": "C1"}, "message": {"ts": "1.0"}}

    q_lineups.handle_lineup_signup(body, client, MagicMock(), {}, SimpleNamespace(team_id="T1"))
    return client


def test_lineup_signup_refused_by_the_one_planned_q_index_says_someone_else_signed_up(monkeypatch):
    client = _sign_up_with_write_failing(monkeypatch, _integrity_error(PLANNED_Q_INDEX))

    assert client.chat_postEphemeral.call_args.kwargs == {
        "user": "U42",
        "channel": "C1",
        "text": "Sorry, someone else already signed up for this event.",
    }


def test_lineup_signup_lets_any_other_integrity_error_through(monkeypatch):
    with pytest.raises(IntegrityError):
        _sign_up_with_write_failing(
            monkeypatch, _integrity_error("attendance_event_instance_id_user_id_is_planned_key")
        )


def test_signing_up_on_a_long_two_week_lineup_refreshes_it_within_slacks_block_limit(monkeypatch):
    monkeypatch.setattr(q_lineups, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))
    ao = SimpleNamespace(id=2, name="Synthetic AO", parent_id=1, meta={"slack_channel_id": "C1"})

    def item(event_id, start):
        return SimpleNamespace(
            event=SimpleNamespace(id=event_id, start_date=start, start_time="0530", series_exception=None),
            event_type=SimpleNamespace(name="Bootcamp"),
            org=ao,
            q_name=None,
            q_user_id=None,
            q_avatar_url=None,
            slack_avatar_url=None,
        )

    lineup = [item(event_id, date(2026, 11, 30) + timedelta(days=event_id % 14)) for event_id in range(1, 61)]

    class Events:
        def __init__(self):
            self.items = []

        def pull_data(self, filters):
            self.items = list(lineup) if len(filters) > 1 else [lineup[0]]

    monkeypatch.setattr(q_lineups, "PreblastList", Events)
    database = MagicMock()
    database.find_records.return_value = []
    monkeypatch.setattr(q_lineups, "DbManager", database)
    slack = MagicMock()
    monkeypatch.setattr(q_lineups, "slack_client_for_team", lambda _team_id, **_kwargs: slack)
    body = {
        "actions": [{"value": "1"}],
        "user": {"id": "U42"},
        "channel": {"id": "C1"},
        "message": {
            "ts": "1.0",
            "metadata": {
                "event_payload": {
                    "send_q_lineups_method": "yes_per_ao",
                    "week_start": "26-11-30",
                    "week_end": "26-12-13",
                }
            },
        },
    }

    q_lineups.handle_lineup_signup(
        body, MagicMock(), MagicMock(), {}, SlackSettings(team_id="T1", send_q_lineups_method="yes_per_ao")
    )

    blocks = slack.chat_update.call_args.kwargs["blocks"]
    assert len(blocks) == 50
    assert blocks[0]["text"]["text"] == "*Hello HIMs of Synthetic AO! Here is your Q lineup for the next two weeks*"


def test_ao_lineup_heading_shows_the_ao_name_literally():
    org = SimpleNamespace(id=2, name="<!channel> & <@U1>")

    blocks = q_lineups.ao_lineup_blocks([], org, weeks=1)

    assert blocks[0]["text"]["text"] == (
        "*Hello HIMs of &lt;!channel&gt; &amp; &lt;@U1&gt;! Here is your Q lineup for the week*"
    )


def test_lineup_shows_the_qs_name_literally():
    item = _lineup_item("https://storage.googleapis.com/f3-public-images/user-avatars/42.png")
    item.q_name = "<!channel>"

    (block,) = q_lineups.build_lineup_blocks([item], SimpleNamespace(name="Synthetic AO"))

    assert "@&lt;!channel&gt;" in block["text"]["text"]
    assert "<!channel>" not in block["text"]["text"]


def test_signing_up_on_a_combined_lineup_refreshes_it_with_ao_names_shown_literally(monkeypatch):
    monkeypatch.setattr(q_lineups, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))

    class Ao:  # hashable, as the refresh collects AOs in a set
        id = 2
        name = "<!channel> AO"
        parent_id = 1
        meta = {"slack_channel_id": "C1"}

    ao = Ao()
    open_event = SimpleNamespace(
        event=SimpleNamespace(id=1, start_date=date(2026, 11, 30), start_time="0530", series_exception=None),
        event_type=SimpleNamespace(name="Bootcamp"),
        org=ao,
        q_name=None,
        q_user_id=None,
        q_avatar_url=None,
        slack_avatar_url=None,
    )

    class Events:
        def __init__(self):
            self.items = []

        def pull_data(self, filters):
            self.items = [open_event]

    monkeypatch.setattr(q_lineups, "PreblastList", Events)
    database = MagicMock()
    database.find_records.return_value = []
    monkeypatch.setattr(q_lineups, "DbManager", database)
    sent = MagicMock()
    monkeypatch.setattr(q_lineups, "send_q_lineup_message", sent)
    body = {
        "actions": [{"value": "1"}],
        "user": {"id": "U42"},
        "channel": {"id": "C1"},
        "message": {
            "ts": "1.0",
            "metadata": {
                "event_payload": {
                    "send_q_lineups_method": "yes_for_all",
                    "week_start": "26-11-30",
                    "week_end": "26-12-06",
                }
            },
        },
    }

    q_lineups.handle_lineup_signup(body, MagicMock(), MagicMock(), {}, SlackSettings(team_id="T1"))

    blocks = sent.call_args.args[1]
    text = " ".join(block.get("text", {}).get("text", "") for block in blocks)
    assert "*&lt;!channel&gt; AO:*" in text
    assert "<!channel>" not in text
