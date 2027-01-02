import os
import sys
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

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
    repository = MagicMock()
    monkeypatch.setattr(q_lineups, "get_api_attendance_repository", lambda: repository)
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

    repository.take_q.assert_called_once_with(1, 42)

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

    assert "@\u2060&lt;!channel&gt;" in block["text"]["text"]
    assert "<!channel>" not in block["text"]["text"]


@pytest.mark.parametrize(
    "name",
    ["channel", "everyone", "here comes trouble", "slack_handle", "Pickle @here", "www.example.com/@slack_handle"],
)
def test_a_qs_name_that_reads_as_a_mention_notifies_no_one(name):
    item = _lineup_item("https://storage.googleapis.com/f3-public-images/user-avatars/42.png")
    item.q_name = name

    (block,) = q_lineups.build_lineup_blocks([item], SimpleNamespace(name="Synthetic AO"))

    assert block["text"]["text"].endswith("\n" + f"@{name}".replace("@", "@\u2060"))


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
    repository = MagicMock()
    monkeypatch.setattr(q_lineups, "get_api_attendance_repository", lambda: repository)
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

    repository.take_q.assert_called_once_with(1, 42)

    blocks = sent.call_args.args[1]
    text = " ".join(block.get("text", {}).get("text", "") for block in blocks)
    assert "*&lt;!channel&gt; AO:*" in text
    assert "<!channel>" not in text


@pytest.mark.parametrize("character", ["@", "&", "x"])
def test_a_long_q_name_never_takes_a_lineup_row_past_slacks_section_limit(character):
    item = _lineup_item("https://storage.googleapis.com/f3-public-images/user-avatars/42.png")
    item.q_name = character * 5000

    (block,) = q_lineups.build_lineup_blocks([item], SimpleNamespace(name="Synthetic AO"))

    assert len(block["text"]["text"]) <= 3000
    assert block["text"]["text"].endswith("…")
