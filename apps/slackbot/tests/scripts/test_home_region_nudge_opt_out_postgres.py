"""An opt-out tapped on a nudge is saved in the member's reminder state, and the monthly job honors it."""

import logging
from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    EventInstance,
    Org,
    Org_Type,
    Org_x_SlackSpace,
    SlackSpace,
    SlackUser,
    User,
    UserReminderState,
)
from sqlalchemy.orm import Session

from scripts import home_region_nudge as nudge
from tests import postgres_fixture
from tests.attendance_type_db import create_schema

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

HOME_REGION = 100
OTHER_REGION = 200
STAYS = 1
TRAVELS = 2
SLACK_IDS = {STAYS: "U_STAYS", TRAVELS: "U_TRAVELS"}


@pytest.fixture
def postgres_schema():
    return create_schema


@pytest.fixture
def engine(isolated_postgres, monkeypatch):
    """Two members of one home region who each did all their recent posting in another, so both are due a nudge."""
    with Session(isolated_postgres) as session:
        for org_id, name in ((HOME_REGION, "Home"), (OTHER_REGION, "Other")):
            session.add(Org(id=org_id, org_type=Org_Type.region, name=name, is_active=True))
        session.add(SlackSpace(id=1, team_id="T1"))
        session.flush()
        session.add(Org_x_SlackSpace(org_id=HOME_REGION, slack_space_id=1))
        for user_id, slack_id in SLACK_IDS.items():
            session.add(User(id=user_id, email=f"pax{user_id}@example.test", home_region_id=HOME_REGION))
            session.flush()
            session.add(
                SlackUser(
                    slack_id=slack_id,
                    user_name=slack_id,
                    email=f"pax{user_id}@example.test",
                    is_admin=False,
                    is_owner=False,
                    is_bot=False,
                    slack_team_id="T1",
                    user_id=user_id,
                )
            )
        for event_id in range(1, nudge.MIN_POSTS_30 + 1):
            session.add(
                EventInstance(id=event_id, org_id=OTHER_REGION, start_date=date.today(), name="Event", is_active=True)
            )
            session.flush()
            for user_id in SLACK_IDS:
                session.add(
                    Attendance(
                        event_instance_id=event_id,
                        user_id=user_id,
                        is_planned=False,
                        attendance_type=Attendance_Type.pax,
                    )
                )
        session.commit()
    # The script holds its own reference to get_session, which the fixture patches only in the data-model package.
    monkeypatch.setattr(nudge, "get_session", lambda: Session(isolated_postgres))
    regions = [{"id": HOME_REGION, "name": "Home"}, {"id": OTHER_REGION, "name": "Other"}]
    monkeypatch.setattr(
        nudge, "get_f3_api_client", lambda: SimpleNamespace(get=lambda *args, **kwargs: {"orgs": regions})
    )
    monkeypatch.setattr(nudge, "fetch_all_pages", lambda *args, **kwargs: regions)
    return isolated_postgres


def _nudged(monkeypatch):
    client = MagicMock()
    monkeypatch.setattr(nudge, "slack_client_for_team", lambda team_id: client)
    nudge.send_home_region_nudges(force=True)
    return {call.kwargs["channel"] for call in client.chat_postMessage.call_args_list}


def _tap_opt_out(user_id):
    client = MagicMock()
    body = {
        "actions": [{"value": "opt_out"}],
        "user": {"id": SLACK_IDS[user_id], "team_id": "T1"},
        "channel": {"id": "D1"},
        "message": {"ts": "1700000000.000300"},
    }
    nudge.handle_home_region_opt_out(body, client, logging.getLogger("tests.home_region"), {}, None)
    return client


def test_member_who_opts_out_is_not_nudged_again(engine, monkeypatch):
    assert _nudged(monkeypatch) == {"U_STAYS", "U_TRAVELS"}

    client = _tap_opt_out(STAYS)

    assert client.chat_update.call_args.kwargs["text"] == nudge.MSG_OPT_OUT
    assert _nudged(monkeypatch) == {"U_TRAVELS"}


def test_member_who_opts_out_while_the_job_runs_is_not_nudged(engine, monkeypatch):
    user_ids = {slack_id: user_id for user_id, slack_id in SLACK_IDS.items()}
    client = MagicMock()

    def opt_the_other_member_out(channel, **kwargs):
        (other,) = SLACK_IDS.keys() - {user_ids[channel]}
        nudge.save_nudge_opt_out(other)

    client.chat_postMessage.side_effect = opt_the_other_member_out
    monkeypatch.setattr(nudge, "slack_client_for_team", lambda team_id: client)

    nudge.send_home_region_nudges(force=True)

    assert client.chat_postMessage.call_count == 1


def test_opting_out_leaves_the_profile_and_reminder_counts_alone(engine):
    with Session(engine) as session:
        session.get(User, STAYS).meta = {"battle_buddy": 7}
        session.add(UserReminderState(user_id=STAYS, fng_reminders_sent={"7": 2}))
        session.commit()
        updated = session.get(User, STAYS).updated

    _tap_opt_out(STAYS)

    with Session(engine) as session:
        user, state = session.get(User, STAYS), session.get(UserReminderState, STAYS)
        assert user.meta == {"battle_buddy": 7} and user.updated == updated
        assert state.home_region_nudge_opt_out is True and state.fng_reminders_sent == {"7": 2}


def test_state_without_an_opt_out_and_a_stale_profile_flag_do_not_stop_the_nudge(engine, monkeypatch):
    with Session(engine) as session:
        session.add(UserReminderState(user_id=STAYS, fng_reminders_sent={"7": 1}))
        session.get(User, TRAVELS).meta = {"home_region_nudge_opt_out": True}
        session.commit()

    assert _nudged(monkeypatch) == {"U_STAYS", "U_TRAVELS"}
