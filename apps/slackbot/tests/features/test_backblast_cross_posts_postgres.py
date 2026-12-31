"""Cross-posted backblasts are tracked in `slackbot.backblast_cross_posts`, so an edit updates each copy."""

import logging
from datetime import date
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import EventInstance, Org, Org_Type, Org_x_SlackSpace, SlackSpace, User
from sqlalchemy import text
from sqlalchemy.orm import Session

from features import backblast
from tests import postgres_fixture
from tests.attendance_type_db import REGION_ID, create_schema, seed_event

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

EVENT_ID = 100
# Two other regions that accept copies: org id, which is also the workspace's id and its member's user id.
DOWNRANGE = {30: "T_THIRTY", 40: "T_FORTY"}


@pytest.fixture
def postgres_schema():
    return create_schema


@pytest.fixture
def slack(isolated_postgres, monkeypatch):
    """One event attended from two other regions, and each region's Slack client by team id."""
    seed_event(isolated_postgres, start_date=date(2026, 12, 2), event_id=EVENT_ID)
    with Session(isolated_postgres) as session:
        for key, team_id in DOWNRANGE.items():
            settings = {
                "team_id": team_id,
                "downrange_channel_posting": "enabled",
                "downrange_channel": f"C_{team_id}",
            }
            session.add(Org(id=key, org_type=Org_Type.region, name=f"Region {key}", is_active=True))
            session.add(SlackSpace(id=key, team_id=team_id, settings=settings))
            session.flush()
            session.add(Org_x_SlackSpace(org_id=key, slack_space_id=key))
            session.add(User(id=key, email=f"{key}@example.test", f3_name=f"Visitor {key}", home_region_id=key))
        session.commit()
    clients = {team_id: MagicMock() for team_id in DOWNRANGE.values()}
    for key, team_id in DOWNRANGE.items():
        clients[team_id].chat_postMessage.return_value = {"ts": f"{key}.000100"}
    monkeypatch.setattr(backblast, "slack_client_for_team", clients.__getitem__)
    monkeypatch.setattr(backblast.time, "sleep", lambda _seconds: None)
    return clients


def _cross_post(*, event_id=EVENT_ID, update_existing=False):
    backblast.cross_post_downrange(
        logging.getLogger("tests.cross_posts"),
        event_instance_id=event_id,
        event_region_id=REGION_ID,
        region_name="Region",
        user_ids=list(DOWNRANGE),
        update_existing=update_existing,
        title="Workout",
        image_alt_text="Workout",
        the_date=date(2026, 12, 2),
        ao_name="AO",
        q_name="Q",
        poster_name="Q",
        coqs_names="",
        pax_names="",
        fngs_formatted="",
        count=2,
        custom_fields={},
        moleskin={"type": "rich_text", "elements": []},
        image_urls=[],
        icon_url=None,
    )


def _saved(engine):
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT event_instance_id, slack_space_id, channel_id, slack_ts "
                "FROM slackbot.backblast_cross_posts ORDER BY slack_space_id"
            )
        )
        return [tuple(row) for row in rows]


BOTH_SAVED = [
    (EVENT_ID, 30, "C_T_THIRTY", "30.000100"),
    (EVENT_ID, 40, "C_T_FORTY", "40.000100"),
]


def test_each_copy_is_saved_and_the_event_is_left_alone(isolated_postgres, slack):
    with Session(isolated_postgres) as session:
        session.get(EventInstance, EVENT_ID).meta = {"Custom": "value"}
        session.commit()

    _cross_post()

    assert _saved(isolated_postgres) == BOTH_SAVED
    with Session(isolated_postgres) as session:
        assert session.get(EventInstance, EVENT_ID).meta == {"Custom": "value"}


def test_an_edit_updates_the_saved_messages_and_posts_nothing_new(isolated_postgres, slack):
    _cross_post()
    for client in slack.values():
        client.chat_postMessage.reset_mock()

    _cross_post(update_existing=True)

    for _event_id, space_id, channel, ts in BOTH_SAVED:
        client = slack[DOWNRANGE[space_id]]
        client.chat_postMessage.assert_not_called()
        update = client.chat_update.call_args.kwargs
        assert (update["channel"], update["ts"]) == (channel, ts)
    assert _saved(isolated_postgres) == BOTH_SAVED


def test_an_edit_posts_to_a_region_that_has_no_copy_yet(isolated_postgres, slack):
    _cross_post()
    with isolated_postgres.begin() as connection:
        connection.execute(text("DELETE FROM slackbot.backblast_cross_posts WHERE slack_space_id = 40"))
    slack["T_FORTY"].chat_postMessage.return_value = {"ts": "41.000100"}

    _cross_post(update_existing=True)

    slack["T_FORTY"].chat_update.assert_not_called()
    assert _saved(isolated_postgres) == [BOTH_SAVED[0], (EVENT_ID, 40, "C_T_FORTY", "41.000100")]


def test_an_edit_leaves_another_events_copies_alone(isolated_postgres, slack):
    _cross_post()
    seed_event(isolated_postgres, start_date=date(2026, 12, 3), event_id=101)
    for key, team_id in DOWNRANGE.items():
        slack[team_id].chat_postMessage.return_value = {"ts": f"{key}.000200"}

    _cross_post(event_id=101, update_existing=True)

    for client in slack.values():
        client.chat_update.assert_not_called()
    assert sorted(_saved(isolated_postgres)) == [
        *BOTH_SAVED,
        (101, 30, "C_T_THIRTY", "30.000200"),
        (101, 40, "C_T_FORTY", "40.000200"),
    ]


def test_posting_again_replaces_the_saved_message(isolated_postgres, slack):
    _cross_post()
    slack["T_THIRTY"].chat_postMessage.return_value = {"ts": "31.000100"}

    _cross_post()

    assert _saved(isolated_postgres) == [(EVENT_ID, 30, "C_T_THIRTY", "31.000100"), BOTH_SAVED[1]]
    with isolated_postgres.connect() as connection:
        updated_later = connection.execute(
            text("SELECT updated_at > created_at FROM slackbot.backblast_cross_posts WHERE slack_space_id = 30")
        ).scalar_one()
    assert updated_later


@pytest.mark.parametrize(("failing", "kept"), [("T_THIRTY", BOTH_SAVED[1]), ("T_FORTY", BOTH_SAVED[0])])
def test_a_failed_post_does_not_lose_the_other_copy(isolated_postgres, slack, failing, kept):
    slack[failing].chat_postMessage.side_effect = RuntimeError("Slack is down")

    _cross_post()

    assert _saved(isolated_postgres) == [kept]


def test_each_copy_is_saved_before_the_next_one_is_posted(isolated_postgres, slack):
    saved_before_each_post = []

    def post(**_kwargs):
        saved_before_each_post.append(len(_saved(isolated_postgres)))
        return {"ts": "50.000100"}

    for client in slack.values():
        client.chat_postMessage.side_effect = post

    _cross_post()

    assert saved_before_each_post == [0, 1]


def test_the_old_metadata_is_not_read(isolated_postgres, slack):
    with Session(isolated_postgres) as session:
        session.get(EventInstance, EVENT_ID).meta = {
            "downrange_posts": [{"team_id": "T_THIRTY", "channel": "C_OLD", "ts": "1.000000"}]
        }
        session.commit()

    _cross_post(update_existing=True)

    slack["T_THIRTY"].chat_update.assert_not_called()
    assert _saved(isolated_postgres) == BOTH_SAVED
