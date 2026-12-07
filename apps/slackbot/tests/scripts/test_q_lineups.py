import os
import sys
from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import PLANNED_Q_INDEX
from sqlalchemy.exc import IntegrityError

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from scripts import q_lineups

PLACEHOLDER = "https://www.publicdomainpictures.net/pictures/40000/t2/question-mark.jpg"


def _lineup_item(q_avatar_url, slack_avatar_url=None):
    return SimpleNamespace(
        event=SimpleNamespace(start_date=date(2026, 11, 2), start_time="0530", series_exception=None, id=1),
        event_type=SimpleNamespace(name="Bootcamp"),
        q_name="Synthetic Q",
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
            self.items = [SimpleNamespace(q_name=None, org=SimpleNamespace(id=2))]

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
