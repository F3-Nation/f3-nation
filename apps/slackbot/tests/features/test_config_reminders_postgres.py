import json
from datetime import date
from unittest.mock import Mock

import pytest
from f3_data_models.models import (
    Org,
    Org_Type,
    Org_x_SlackSpace,
    Role,
    Role_x_User_x_Org,
    SlackSpace,
    SlackUser,
    User,
    User_Status,
)
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from features import achievements, config
from tests import postgres_fixture
from tests.attendance_type_db import AO_ID, PAX_USER, Q_USER, REGION_ID, SLACK_IDS, TEAM_ID, create_schema, seed_event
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


def open_form(actor=Q_USER):
    client = Mock()
    body = {"user": {"id": SLACK_IDS[actor]}, "trigger_id": "TR1"}
    config.build_config_general_form(body, client, Mock(), {}, SlackSettings(team_id=TEAM_ID))
    return client.views_push.call_args.kwargs["view"]


def submit(view, choice, actor=Q_USER, posting_option=None, times="displayed", edits=None):
    client = Mock()
    values = {
        SWITCH: {SWITCH: {"type": "radio_buttons", "selected_option": {"value": choice}}},
        HOUR: {HOUR: {"type": "timepicker", "selected_time": "00:00"}},
    }
    elements = {b["block_id"]: b["element"] for b in view["blocks"] if "element" in b}
    option = actions.CONFIG_AUTOMATED_PREBLAST
    values[option] = {
        option: {
            "type": "radio_buttons",
            "selected_option": {"value": posting_option or elements[option]["initial_option"]["value"]},
        }
    }
    for action in (actions.CONFIG_AUTOMATED_PREBLAST_TIME, actions.CONFIG_SCHEDULED_PREBLAST_TIME):
        if times != "omitted":
            selected = None if times == "cleared" else elements[action]["initial_time"]
            values[action] = {action: {"type": "timepicker", "selected_time": (edits or {}).get(action, selected)}}
    body = {"user": {"id": SLACK_IDS[actor]}, "view": {**view, "state": {"values": values}}}
    config.handle_config_general_post(body, client, Mock(), {}, SlackSettings(team_id=TEAM_ID, org_id=REGION_ID))
    return client


def stored(engine):
    with Session(engine) as session:
        return session.scalar(select(SlackSpace.settings).where(SlackSpace.team_id == TEAM_ID))


@pytest.mark.parametrize(
    "change",
    [
        "not_region",
        "inactive_region",
        "other_team",
        "revoked_unchanged",
        "non_admin",
        "revoked",
        "unlinked",
        "other_org",
        "inactive",
        "reassigned",
    ],
)
def test_lost_access_hides_switch_and_rejects_open_form(workspace, change):
    view = open_form()
    assert SWITCH in [block.get("block_id") for block in view["blocks"]]
    with workspace.begin() as conn:
        if change == "not_region":
            conn.execute(update(Org).where(Org.id == REGION_ID).values(org_type=Org_Type.ao))
        elif change == "inactive_region":
            conn.execute(update(Org).where(Org.id == REGION_ID).values(is_active=False))
        elif change == "other_team":
            conn.execute(update(SlackUser).where(SlackUser.user_id == Q_USER).values(slack_team_id="T_OTHER"))
        elif change == "non_admin":
            conn.execute(update(Role).values(name="member"))
        elif change in ("revoked", "revoked_unchanged"):
            conn.execute(delete(Role_x_User_x_Org))
        elif change == "unlinked":
            conn.execute(
                SlackSpace.__table__.insert().values(
                    id=2, team_id="T_OTHER", settings={"team_id": "T_OTHER", "org_id": REGION_ID}
                )
            )
            conn.execute(Org_x_SlackSpace.__table__.insert().values(org_id=REGION_ID, slack_space_id=2))
            conn.execute(delete(Org_x_SlackSpace).where(Org_x_SlackSpace.slack_space_id == 1))
        elif change == "other_org":
            conn.execute(update(Role_x_User_x_Org).values(org_id=AO_ID))
        elif change == "inactive":
            conn.execute(update(User).where(User.id == Q_USER).values(status=User_Status.inactive))
        else:
            conn.execute(update(SlackSpace).values(settings={"team_id": TEAM_ID, "org_id": 99}))

    before = stored(workspace)
    client = submit(view, "on" if change == "revoked_unchanged" else "off")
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


@pytest.mark.parametrize("opener", [Q_USER, PAX_USER])
def test_member_cannot_reuse_admin_form_or_forge_switch(workspace, opener):
    assert SWITCH not in [block.get("block_id") for block in open_form(PAX_USER)["blocks"]]
    before = stored(workspace)
    client = submit(open_form(opener), "off", PAX_USER)
    assert stored(workspace) == before
    assert client.chat_postMessage.call_args.kwargs["channel"] == SLACK_IDS[PAX_USER]


def test_stale_form_cannot_undo_opt_out(workspace):
    stale = open_form()
    submit(open_form(), "off")
    submit(stale, "on").chat_postMessage.assert_not_called()
    assert stored(workspace)["preblast_reminders_enabled"] is False


def test_toggle_preserves_unconfigured_automatic_posts(workspace):
    view = open_form()
    elements = {b["block_id"]: b["element"] for b in view["blocks"] if "element" in b}
    assert elements[actions.CONFIG_AUTOMATED_PREBLAST]["initial_option"]["value"] == "disable"
    submit(view, "off")
    settings = stored(workspace)
    assert settings["preblast_reminders_enabled"] is False
    assert not settings.get("automated_preblast_option")
    assert settings.get("automated_preblast_hour_cst") is None
    assert settings.get("scheduled_preblast_hour_cst") is None


@pytest.mark.parametrize("option", ["always", "q_only", "no_q_only"])
@pytest.mark.parametrize("times", ["displayed", "cleared", "omitted"])
def test_explicitly_enabling_posts_saves_displayed_times(workspace, times, option):
    submit(open_form(), "off", posting_option=option, times=times)
    settings = stored(workspace)
    assert settings["automated_preblast_option"] == option
    assert settings["automated_preblast_hour_cst"] == 12
    assert settings["scheduled_preblast_hour_cst"] == 12


def test_disabling_automatic_posts_saves_disabled_option(workspace):
    submit(open_form(), "on", posting_option="q_only")
    assert stored(workspace)["automated_preblast_option"] == "q_only"
    submit(open_form(), "on", posting_option="disable")
    assert stored(workspace)["automated_preblast_option"] == "disable"


@pytest.mark.parametrize("times,expected", [("cleared", 12), ("omitted", 8), ("displayed", 8)])
def test_posting_times_reset_only_when_cleared(workspace, times, expected):
    settings = stored(workspace)
    settings.update(automated_preblast_hour_cst=8, scheduled_preblast_hour_cst=8)
    with workspace.begin() as conn:
        conn.execute(update(SlackSpace).where(SlackSpace.team_id == TEAM_ID).values(settings=settings))
    submit(open_form(), "off", times=times)
    saved = stored(workspace)
    assert saved["automated_preblast_hour_cst"] == expected
    assert saved["scheduled_preblast_hour_cst"] == expected


@pytest.mark.parametrize(
    "scheduled_edit,concurrent_hour,expected", [(None, None, 8), ("11:00", None, 11), (None, 15, 15)]
)
def test_editing_automatic_hour_preserves_displayed_schedule(workspace, scheduled_edit, concurrent_hour, expected):
    settings = stored(workspace)
    settings.update(automated_preblast_option="q_only", automated_preblast_hour_cst=8)
    with workspace.begin() as conn:
        conn.execute(update(SlackSpace).where(SlackSpace.team_id == TEAM_ID).values(settings=settings))
    view = open_form()
    scheduled = actions.CONFIG_SCHEDULED_PREBLAST_TIME
    element = next(b["element"] for b in view["blocks"] if b.get("block_id") == scheduled)
    assert element["initial_time"] == "08:00"
    if concurrent_hour is not None:
        settings["scheduled_preblast_hour_cst"] = concurrent_hour
        with workspace.begin() as conn:
            conn.execute(update(SlackSpace).where(SlackSpace.team_id == TEAM_ID).values(settings=settings))
    edits = {actions.CONFIG_AUTOMATED_PREBLAST_TIME: "09:00"}
    if scheduled_edit:
        edits[scheduled] = scheduled_edit
    submit(view, "off", edits=edits)
    saved = stored(workspace)
    assert saved["automated_preblast_hour_cst"] == 9
    assert saved["scheduled_preblast_hour_cst"] == expected


@pytest.mark.parametrize(
    "times,automatic,scheduled,expected",
    [
        ("displayed", 9, 15, (9, 15)),
        ("omitted", 9, 15, (9, 15)),
        ("displayed", None, 15, (12, 15)),
        ("displayed", 0, None, (0, 12)),
    ],
)
def test_enabling_posts_keeps_concurrent_hours(workspace, times, automatic, scheduled, expected):
    view = open_form()
    settings = stored(workspace)
    settings.update(automated_preblast_hour_cst=automatic, scheduled_preblast_hour_cst=scheduled)
    with workspace.begin() as conn:
        conn.execute(update(SlackSpace).where(SlackSpace.team_id == TEAM_ID).values(settings=settings))

    submit(view, "on", posting_option="q_only", times=times)
    saved = stored(workspace)
    assert saved["automated_preblast_option"] == "q_only"
    assert (saved["automated_preblast_hour_cst"], saved["scheduled_preblast_hour_cst"]) == expected


@pytest.mark.parametrize(
    "change",
    [
        "none",
        "revoked",
        "inactive",
        "unlinked",
        "reassigned",
        "old_view",
        "stale_cache",
        "excluded",
        "wrong_team",
        "lost_identity",
        "before_write",
    ],
)
def test_achievement_management_rechecks_access(workspace, monkeypatch, change):
    monkeypatch.setattr(achievements, "ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS", [REGION_ID, 99])
    monkeypatch.setattr(achievements, "update_local_region_records", Mock())
    monkeypatch.setattr(achievements.AchievementService, "get_all_achievements", Mock(return_value=[]))
    region = SlackSettings(team_id=TEAM_ID, org_id=REGION_ID)
    client = Mock()
    body = {
        "user": {"id": SLACK_IDS[Q_USER]},
        "team": {"id": TEAM_ID},
        "trigger_id": "TR1",
        "view": {"private_metadata": json.dumps({"org_id": REGION_ID})},
    }
    achievements.build_config_form(body, client, Mock(), {}, region)
    view = client.views_push.call_args.kwargs["view"]
    with workspace.begin() as conn:
        if change == "revoked":
            conn.execute(delete(Role_x_User_x_Org))
        elif change == "inactive":
            conn.execute(update(User).where(User.id == Q_USER).values(status=User_Status.inactive))
        elif change == "unlinked":
            conn.execute(delete(Org_x_SlackSpace))
        elif change == "reassigned":
            conn.execute(update(SlackSpace).values(settings={"team_id": TEAM_ID, "org_id": 99}))
        elif change == "old_view":
            view["private_metadata"] = json.dumps({"org_id": 99})
        elif change == "stale_cache":
            region.org_id = 99
        elif change == "wrong_team":
            body["team"]["id"] = "T_OTHER"
        elif change == "lost_identity":
            conn.execute(delete(SlackUser).where(SlackUser.user_id == Q_USER))
        elif change == "before_write":
            patch = achievements.settings_patch

            def revoke_then_patch(*args):
                with workspace.begin() as connection:
                    connection.execute(delete(Role_x_User_x_Org))
                return patch(*args)

            monkeypatch.setattr(achievements, "settings_patch", revoke_then_patch)
        elif change == "excluded":
            monkeypatch.setattr(achievements, "ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS", [])

    before = stored(workspace)
    key = achievements.ACHIEVEMENT_CONFIG_ENABLE
    view["state"] = {"values": {key: {key: {"type": "radio_buttons", "selected_option": {"value": "enabled"}}}}}
    body["view"] = view
    logger = Mock()
    achievements.handle_config_form(body, client, logger, {}, region)
    if change == "before_write":
        logger.warning.assert_called_once_with(
            "slack.achievement.management_denied",
            extra={"json_fields": {"team_id": TEAM_ID, "org_id": REGION_ID}},
        )
    if change == "none":
        assert stored(workspace)["send_achievements"] == 1
        client.chat_postMessage.assert_not_called()
        return

    assert stored(workspace) == before
    assert client.chat_postMessage.call_args.kwargs["channel"] == SLACK_IDS[Q_USER]
    client.reset_mock()
    save = Mock()
    remove = Mock()
    monkeypatch.setattr(achievements, "save_achievement", save)
    monkeypatch.setattr(achievements, "deactivate_achievement", remove)
    monkeypatch.setattr(
        achievements, "_find_achievement", Mock(return_value=Mock(is_active=True, specific_org_id=REGION_ID))
    )
    name = achievements.ACHIEVEMENT_NEW_NAME
    view["state"] = {"values": {name: {name: {"type": "plain_text_input", "value": "Badge"}}}}
    achievements.build_config_form(body, client, Mock(), {}, region)
    achievements.build_new_achievement_form(body, client, Mock(), {}, region)
    achievements.build_manage_achievements_form(body, client, Mock(), {}, region)
    achievements.handle_new_achievement_form(body, client, Mock(), {}, region)
    for value in ("delete_5", "edit_5"):
        body["actions"] = [{"selected_option": {"value": value}}]
        achievements.handle_manage_overflow(body, client, Mock(), {}, region)
    view["private_metadata"] = json.dumps({**json.loads(view["private_metadata"]), "edit_achievement_id": 5})
    achievements.handle_new_achievement_form(body, client, Mock(), {}, region)
    save.assert_not_called()
    remove.assert_not_called()
    client.views_push.assert_not_called()
    client.views_update.assert_not_called()
    assert client.chat_postMessage.call_count == 7
