from datetime import date
from unittest.mock import Mock

import pytest
from f3_data_models.models import Org_x_SlackSpace, Role, Role_x_User_x_Org, SlackSpace, User, User_Status
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from features import config
from tests import postgres_fixture
from tests.attendance_type_db import AO_ID, Q_USER, REGION_ID, SLACK_IDS, TEAM_ID, create_schema, seed_event
from utilities.database.orm import SlackSettings
from utilities.slack import actions

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres
SWITCH = actions.CONFIG_PREBLAST_REMINDERS_ENABLED
HOUR = actions.CONFIG_PREBLAST_REMINDER_TIME


@pytest.fixture
def postgres_schema():
    return create_schema


@pytest.fixture
def workspace(isolated_postgres, monkeypatch):
    seed_event(isolated_postgres, start_date=date(2026, 1, 12))
    with Session(isolated_postgres) as session:
        session.add(Role(id=1, name="admin"))
        session.flush()
        session.add(Role_x_User_x_Org(role_id=1, user_id=Q_USER, org_id=REGION_ID))
        session.commit()
    monkeypatch.setattr(config, "update_local_region_records", Mock())
    return isolated_postgres


def open_form():
    client = Mock()
    body = {"user": {"id": SLACK_IDS[Q_USER]}, "trigger_id": "TR1"}
    config.build_config_general_form(body, client, Mock(), {}, SlackSettings(team_id=TEAM_ID))
    return client.views_push.call_args.kwargs["view"]


def submit(view, choice):
    client = Mock()
    values = {
        SWITCH: {SWITCH: {"type": "radio_buttons", "selected_option": {"value": choice}}},
        HOUR: {HOUR: {"type": "timepicker", "selected_time": "00:00"}},
    }
    body = {"user": {"id": SLACK_IDS[Q_USER]}, "view": {**view, "state": {"values": values}}}
    config.handle_config_general_post(body, client, Mock(), {}, SlackSettings(team_id=TEAM_ID, org_id=REGION_ID))
    return client


def stored(engine):
    with Session(engine) as session:
        return session.scalar(select(SlackSpace.settings).where(SlackSpace.team_id == TEAM_ID))


@pytest.mark.parametrize("change", ["revoked", "unlinked", "other_org", "inactive", "reassigned"])
def test_lost_access_hides_switch_and_rejects_open_form(workspace, change):
    view = open_form()
    assert SWITCH in [block.get("block_id") for block in view["blocks"]]
    with workspace.begin() as conn:
        if change == "revoked":
            conn.execute(delete(Role_x_User_x_Org))
        elif change == "unlinked":
            conn.execute(delete(Org_x_SlackSpace))
        elif change == "other_org":
            conn.execute(update(Role_x_User_x_Org).values(org_id=AO_ID))
        elif change == "inactive":
            conn.execute(update(User).where(User.id == Q_USER).values(status=User_Status.inactive))
        else:
            conn.execute(update(SlackSpace).values(settings={"team_id": TEAM_ID, "org_id": 99}))

    before = stored(workspace)
    client = submit(view, "off")
    assert stored(workspace) == before
    assert client.chat_postMessage.call_args.kwargs["channel"] == SLACK_IDS[Q_USER]
    blocks = [block.get("block_id") for block in open_form()["blocks"]]
    assert SWITCH not in blocks
    assert HOUR in blocks


def test_admin_can_disable_then_reenable_at_midnight(workspace):
    view = open_form()
    for choice in ("off", "on"):
        submit(view, choice).chat_postMessage.assert_not_called()
        settings = stored(workspace)
        assert settings["preblast_reminders_enabled"] is (choice == "on")
        assert settings["preblast_reminder_hour_cst"] == 0
        view = open_form()
        elements = {b["block_id"]: b["element"] for b in view["blocks"] if "element" in b}
        assert elements[SWITCH]["initial_option"]["value"] == choice
        assert elements[HOUR]["initial_time"] == "00:00"


def test_unlinked_workspace_can_save_other_settings_without_overwriting_opt_out(workspace):
    submit(open_form(), "off")
    with workspace.begin() as conn:
        conn.execute(delete(Org_x_SlackSpace))
    view = open_form()
    assert SWITCH not in [block.get("block_id") for block in view["blocks"]]
    values = {HOUR: {HOUR: {"type": "timepicker", "selected_time": "08:00"}}}
    body = {"user": {"id": SLACK_IDS[Q_USER]}, "view": {**view, "state": {"values": values}}}
    config.handle_config_general_post(body, Mock(), Mock(), {}, SlackSettings(team_id=TEAM_ID))
    settings = stored(workspace)
    assert settings["preblast_reminders_enabled"] is False
    assert settings["preblast_reminder_hour_cst"] == 8
