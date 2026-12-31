"""An opt-out tapped on a nudge is saved through the API, and the monthly job honors it."""

import json
import logging
from datetime import date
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
    User_Status,
)
from sqlalchemy.orm import Session

from infrastructure.api_client.exceptions import F3ApiAuthError, F3ApiError, F3ApiNotFoundError
from scripts import home_region_nudge as nudge
from tests import postgres_fixture
from tests.attendance_type_db import create_schema
from tests.log_privacy import error_events
from utilities.helper_functions import UnlinkedSlackIdentityError

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

HOME_REGION = 100
OTHER_REGION = 200
STAYS = 1
TRAVELS = 2
SLACK_IDS = {STAYS: "U_STAYS", TRAVELS: "U_TRAVELS"}
REGIONS = [{"id": HOME_REGION, "name": "Home"}, {"id": OTHER_REGION, "name": "Other"}]


class FakeApi:
    """The endpoints the nudge calls, keeping each member's preference. ``read_answers`` replaces a member's answer."""

    def __init__(self):
        self.wants_nudge = {}
        self.read_answers = {}
        self.save_answer = None

    def get(self, path):
        if path == "/v1/me/regions":
            return {"orgs": REGIONS}
        prefix, _, user_id = path.rpartition("/")
        assert prefix == "/v1/reminder/preferences"
        answer = self.read_answers.get(
            int(user_id), {"preferences": {"home_region_nudge": self.wants_nudge.get(int(user_id), True)}}
        )
        if isinstance(answer, Exception):
            raise answer
        return answer

    def put(self, path, json, acting_user_id):
        assert path == "/v1/me/preferences/home_region_nudge"
        if isinstance(self.save_answer, Exception):
            raise self.save_answer
        self.wants_nudge[acting_user_id] = json["value"]
        return self.save_answer or {"preferences": {"home_region_nudge": json["value"]}}


@pytest.fixture
def postgres_schema():
    return create_schema


@pytest.fixture
def api(isolated_postgres, monkeypatch):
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
    fake = FakeApi()
    monkeypatch.setattr(nudge, "get_f3_api_client", lambda: fake)
    monkeypatch.setattr(nudge, "fetch_all_pages", lambda *args, **kwargs: REGIONS)
    return fake


@pytest.fixture
def slack(monkeypatch):
    client = MagicMock()
    monkeypatch.setattr(nudge, "slack_client_for_team", lambda team_id: client)
    return client


def _nudged(slack):
    return [call.kwargs["channel"] for call in slack.chat_postMessage.call_args_list]


def _tap_opt_out(user_id, client):
    body = {
        "actions": [{"value": "opt_out"}],
        "user": {"id": SLACK_IDS[user_id], "team_id": "T1"},
        "channel": {"id": "D1"},
        "message": {"ts": "1700000000.000300"},
    }
    nudge.handle_home_region_opt_out(body, client, logging.getLogger("tests.home_region"), {}, None)


def test_member_who_opts_out_is_not_nudged_again(api, slack):
    _tap_opt_out(STAYS, slack)

    assert api.wants_nudge == {STAYS: False}
    assert slack.chat_update.call_args.kwargs["text"] == nudge.MSG_OPT_OUT
    nudge.send_home_region_nudges(force=True)
    assert _nudged(slack) == ["U_TRAVELS"]


def test_member_who_opts_out_while_the_job_runs_is_not_nudged(api, slack):
    user_ids = {slack_id: user_id for user_id, slack_id in SLACK_IDS.items()}

    def opt_the_other_member_out(channel, **kwargs):
        (other,) = SLACK_IDS.keys() - {user_ids[channel]}
        nudge.stop_nudges(other)

    slack.chat_postMessage.side_effect = opt_the_other_member_out

    nudge.send_home_region_nudges(force=True)

    assert len(_nudged(slack)) == 1


@pytest.mark.parametrize(
    "answer",
    [
        F3ApiError(0, "network"),
        F3ApiAuthError(403, "{}"),
        F3ApiNotFoundError(404, "404 Not Found"),
        {"preferences": {}},
        "<html></html>",
    ],
    ids=["network", "forbidden", "missing route", "no preference", "not JSON"],
)
def test_member_whose_preferences_cannot_be_read_is_skipped_and_the_run_reported(api, slack, caplog, answer):
    api.read_answers[STAYS] = answer

    with pytest.raises(RuntimeError, match=r"skipped for 1 member\(s\) whose preferences couldn't be read"):
        nudge.send_home_region_nudges(force=True)

    assert _nudged(slack) == ["U_TRAVELS"]
    (record,) = error_events(caplog, "slack.home_region_nudge.preference_failed")
    assert (record.json_fields["team_id"], record.json_fields["user_id"]) == ("T1", STAYS)
    assert record.json_fields["status"] == getattr(answer, "status_code", 0)


def test_inactive_member_is_not_nudged(api, slack, isolated_postgres):
    with Session(isolated_postgres) as session:
        session.get(User, STAYS).status = User_Status.inactive
        session.commit()

    nudge.send_home_region_nudges(force=True)

    assert _nudged(slack) == ["U_TRAVELS"]


def test_deleted_member_is_skipped_without_an_error(api, slack):
    api.read_answers[STAYS] = F3ApiNotFoundError(404, json.dumps({"code": "NOT_FOUND", "message": "User not found"}))

    nudge.send_home_region_nudges(force=True)

    assert _nudged(slack) == ["U_TRAVELS"]


@pytest.mark.parametrize(
    "answer",
    [F3ApiError(500, "{}"), {"preferences": {"home_region_nudge": True}}, "<html></html>"],
    ids=["error", "other value", "not JSON"],
)
def test_opt_out_that_is_not_confirmed_keeps_the_buttons(api, slack, answer):
    api.save_answer = answer

    with pytest.raises(F3ApiError):
        _tap_opt_out(STAYS, slack)

    slack.chat_update.assert_not_called()


def test_opt_out_from_an_unknown_slack_account_is_not_silent(api, slack, isolated_postgres):
    with Session(isolated_postgres) as session:
        session.query(SlackUser).filter(SlackUser.user_id == STAYS).delete()
        session.commit()

    with pytest.raises(UnlinkedSlackIdentityError):
        _tap_opt_out(STAYS, slack)

    assert api.wants_nudge == {}
    slack.chat_update.assert_not_called()
