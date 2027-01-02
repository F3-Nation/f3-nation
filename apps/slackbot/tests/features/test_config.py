import json
import os
import sys
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from features import config
from utilities import constants
from utilities.database.orm import SlackSettings
from utilities.slack import actions


@pytest.mark.parametrize(
    ("org_id", "user_id", "override", "no_admins", "expect_admin", "expect_achievements"),
    [
        pytest.param(42, 1, False, False, True, True, id="enabled-admin"),
        pytest.param(43, 1, False, False, True, False, id="excluded-admin"),
        pytest.param(42, 2, False, False, False, False, id="member"),
        pytest.param(42, 2, True, False, True, True, id="admin-override"),
        pytest.param(42, 1, False, True, True, True, id="enabled-first-admin"),
        pytest.param(43, 1, False, True, True, False, id="excluded-first-admin"),
        pytest.param(None, 1, False, True, False, False, id="unlinked"),
    ],
)
def test_settings_menu(monkeypatch, org_id, user_id, override, no_admins, expect_admin, expect_achievements):
    monkeypatch.delenv("SECRET_ADMIN_PASSWORD", raising=False)
    monkeypatch.setattr(config, "ALL_USERS_ARE_ADMINS", override)
    monkeypatch.setattr(constants, "ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS", [42])
    monkeypatch.setattr(config, "get_user", MagicMock(return_value=SimpleNamespace(user_id=user_id)))
    admins = [(SimpleNamespace(id=1), SimpleNamespace(slack_id="U1"))]
    admin_lists = [[] if no_admins else admins, admins if org_id is not None else []]
    monkeypatch.setattr(config, "get_admin_users", MagicMock(side_effect=admin_lists))
    promote = MagicMock()
    monkeypatch.setattr(config, "make_user_admin", promote)
    region = SlackSettings(team_id="T1", org_id=org_id)

    for view_id in ("V1", "V2"):
        client = MagicMock()
        body = {"user_id": f"U{user_id}", "text": "", actions.LOADING_ID: view_id}
        config.build_config_form(body, client, MagicMock(), {}, region)

        client.views_update.assert_called_once()
        update = client.views_update.call_args.kwargs
        assert update["view_id"] == view_id
        view = update["view"]
        assert view["type"] == "modal"
        assert view["callback_id"] == actions.CONFIG_CALLBACK_ID
        buttons = [
            element["action_id"]
            for block in view["blocks"]
            if block["type"] == "actions"
            for element in block["elements"]
            if element["type"] == "button"
        ]
        assert actions.CONFIG_USER_SETTINGS in buttons
        assert (actions.CONFIG_CALENDAR in buttons) == expect_admin
        assert buttons.count(actions.CONFIG_ACHIEVEMENTS) == int(expect_achievements)
        headings = [
            i
            for i, block in enumerate(view["blocks"])
            if block["type"] == "header" and block["text"]["text"] == "Achievement Management"
        ]
        assert len(headings) == int(expect_achievements)
        if expect_achievements:
            assert json.loads(view["private_metadata"]) == {"org_id": org_id}
            section = view["blocks"][headings[0] + 1]
            assert section["type"] == "actions"
            assert section["elements"][0]["action_id"] == actions.CONFIG_ACHIEVEMENTS
        if no_admins and org_id is not None:
            promote.assert_called_once_with(org_id, user_id)
        else:
            promote.assert_not_called()


def selected_values(**overrides):
    values = {
        actions.KOTTER_REPORT_ENABLE: "enable",
        actions.KOTTER_REPORT_RECIPIENT_USERS: [],
        actions.KOTTER_REPORT_INCLUDE_ADMINS: "no",
        actions.KOTTER_REPORT_INCLUDE_SITE_QS: "no",
        actions.KOTTER_REPORT_SEND_MODE: "group",
        actions.KOTTER_REPORT_DAY: "0",
        actions.KOTTER_REPORT_HOUR_CST: "8",
        actions.KOTTER_REPORT_NO_POST_WEEKS: "2",
        actions.KOTTER_REPORT_REMOVE_WEEKS: "4",
        actions.KOTTER_REPORT_HOME_AO_WEEKS: "8",
        actions.KOTTER_REPORT_NO_Q_WEEKS: "12",
        actions.KOTTER_REPORT_NO_Q_POSTS: "4",
    }
    values.update(overrides)
    return values


def test_invalid_enabled_kotter_config_does_not_save_and_updates_wait_view(monkeypatch):
    region_record = SlackSettings(team_id="T1")
    update_view = MagicMock()
    update_db = MagicMock()
    monkeypatch.setattr(config.forms.KOTTER_REPORT_CONFIG_FORM, "get_selected_values", lambda body: selected_values())
    monkeypatch.setattr(config, "update_submission_wait_view", update_view)
    monkeypatch.setattr(config.DbManager, "update_records", update_db)

    config.handle_kotter_report_config_post({"view": {"id": "V123"}}, MagicMock(), MagicMock(), {}, region_record)

    update_db.assert_not_called()
    update_view.assert_called_once()
    assert update_view.call_args.kwargs["view_id"] == "V123"
    assert update_view.call_args.kwargs["level"] == constants.AlertLevel.ERROR
    assert "at least one delivery destination" in update_view.call_args.kwargs["text"]


def test_valid_kotter_config_saves_and_updates_success_wait_view(monkeypatch):
    region_record = SlackSettings(team_id="T1")
    update_view = MagicMock()
    update_db = MagicMock()
    monkeypatch.setattr(
        config.forms.KOTTER_REPORT_CONFIG_FORM,
        "get_selected_values",
        lambda body: selected_values(**{actions.KOTTER_REPORT_RECIPIENT_USERS: ["U123"]}),
    )
    monkeypatch.setattr(config, "update_submission_wait_view", update_view)
    monkeypatch.setattr(config.DbManager, "update_records", update_db)
    monkeypatch.setattr(config, "update_local_region_records", MagicMock())

    config.handle_kotter_report_config_post({"submission_view_id": "V456"}, MagicMock(), MagicMock(), {}, region_record)

    update_db.assert_called_once()
    assert region_record.kotter_report_recipient_users == ["U123"]
    update_view.assert_called_once()
    assert update_view.call_args.kwargs["view_id"] == "V456"
    assert update_view.call_args.kwargs["level"] == constants.AlertLevel.SUCCESS
    assert "saved successfully" in update_view.call_args.kwargs["text"]


def _general_form_initial_weather(monkeypatch, region_record):
    monkeypatch.setattr(
        config.DbManager, "find_first_record", lambda *args, **kwargs: config.SlackSpace(settings=vars(region_record))
    )
    client = MagicMock()
    config.build_config_general_form({"trigger_id": "TR1"}, client, MagicMock(), {}, region_record)
    view = client.views_push.call_args.kwargs["view"]
    block = next(b for b in view["blocks"] if b.get("block_id") == actions.CONFIG_BACKBLAST_WEATHER)
    return block["element"]["initial_option"]["value"]


def test_backblast_weather_setting_defaults_to_weather_without_gloom_index(monkeypatch):
    assert _general_form_initial_weather(monkeypatch, SlackSettings(team_id="T1")) == constants.BACKBLAST_WEATHER_ONLY


@pytest.mark.parametrize(
    ("weather_enabled", "gloom_index_enabled", "expected"),
    [
        (True, None, constants.BACKBLAST_WEATHER_ONLY),
        (True, False, constants.BACKBLAST_WEATHER_ONLY),
        (None, True, constants.BACKBLAST_WEATHER_WITH_GLOOM_INDEX),
        (True, True, constants.BACKBLAST_WEATHER_WITH_GLOOM_INDEX),
        (False, None, constants.BACKBLAST_WEATHER_OFF),
        (False, True, constants.BACKBLAST_WEATHER_OFF),
    ],
)
def test_backblast_weather_setting_shows_saved_choice(monkeypatch, weather_enabled, gloom_index_enabled, expected):
    region_record = SlackSettings(
        team_id="T1", backblast_weather_enabled=weather_enabled, backblast_gloom_index_enabled=gloom_index_enabled
    )
    assert _general_form_initial_weather(monkeypatch, region_record) == expected


def _general_settings_query(monkeypatch):
    session = MagicMock()
    monkeypatch.setattr(config, "session_scope", lambda: nullcontext(session))
    return session.query.return_value


def _submit_general_form(monkeypatch, weather_choice):
    region_record = SlackSettings(team_id="T1")
    query = _general_settings_query(monkeypatch)
    monkeypatch.setattr(config, "update_local_region_records", MagicMock())
    body = {
        "view": {
            "blocks": [],
            "state": {
                "values": {
                    actions.CONFIG_BACKBLAST_WEATHER: {
                        actions.CONFIG_BACKBLAST_WEATHER: {
                            "type": "radio_buttons",
                            "selected_option": {"value": weather_choice},
                        }
                    }
                }
            },
        }
    }
    config.handle_config_general_post(body, MagicMock(), MagicMock(), {}, region_record)
    saved = query.filter.return_value.update.call_args.args[0][config.SlackSpace.settings].right.clause.value
    return saved["backblast_weather_enabled"], saved["backblast_gloom_index_enabled"]


@pytest.mark.parametrize(
    ("choice", "expected"),
    [
        (constants.BACKBLAST_WEATHER_WITH_GLOOM_INDEX, (True, True)),
        (constants.BACKBLAST_WEATHER_ONLY, (True, False)),
        (constants.BACKBLAST_WEATHER_OFF, (False, False)),
        # Values a settings modal opened on the previous version still submits.
        ("yes", (True, False)),
        ("no", (False, False)),
    ],
)
def test_backblast_weather_setting_saves_choice(monkeypatch, choice, expected):
    assert _submit_general_form(monkeypatch, choice) == expected


@pytest.mark.parametrize(("enabled", "expected"), [(None, "on"), (False, "off"), (True, "on")])
def test_preblast_reminder_choice_in_general_settings(monkeypatch, enabled, expected):
    settings = {"team_id": "T1", "org_id": 1}
    if enabled is not None:
        settings["preblast_reminders_enabled"] = enabled
    monkeypatch.setattr(
        config.DbManager, "find_first_record", lambda *args, **kwargs: config.SlackSpace(settings=settings)
    )
    client = MagicMock()
    cached = SlackSettings(team_id="T1", preblast_reminders_enabled=not enabled)
    config.build_config_general_form({"trigger_id": "TR1", "user": {"id": "U1"}}, client, MagicMock(), {}, cached)

    blocks = client.views_push.call_args.kwargs["view"]["blocks"]
    time_index = next(
        i for i, block in enumerate(blocks) if block.get("block_id") == actions.CONFIG_PREBLAST_REMINDER_TIME
    )
    switch = blocks[time_index - 1]
    assert switch["block_id"] == "preblast_reminders_enabled"
    assert switch["element"]["initial_option"]["value"] == expected


@pytest.mark.parametrize(("choice", "expected"), [("off", False), ("on", True), (None, None)])
def test_general_settings_patch_preblast_reminders_only_for_explicit_choice(monkeypatch, choice, expected):
    record = SlackSettings(team_id="T1", preblast_reminders_enabled=not expected, preblast_reminder_hour_cst=0)
    query = _general_settings_query(monkeypatch)
    refresh = MagicMock()
    monkeypatch.setattr(config, "update_local_region_records", refresh)
    time = actions.CONFIG_PREBLAST_REMINDER_TIME
    switch = actions.CONFIG_PREBLAST_REMINDERS_ENABLED
    values = {time: {time: {"type": "timepicker", "selected_time": "00:00"}}}
    if choice is not None:
        values[switch] = {switch: {"type": "radio_buttons", "selected_option": {"value": choice}}}

    body = {"view": {"blocks": [], "state": {"values": values}}}
    config.handle_config_general_post(body, MagicMock(), MagicMock(), {}, record)

    refresh.assert_called_once_with()
    assert query.filter.call_args.args[0].compare(config.SlackSpace.team_id == "T1")
    saved = query.filter.return_value.update.call_args.args[0][config.SlackSpace.settings].right.clause.value
    assert saved["preblast_reminder_hour_cst"] == 0
    if choice is None:
        assert "preblast_reminders_enabled" not in saved
    else:
        assert saved["preblast_reminders_enabled"] is expected


def test_rejected_general_settings_save_warns_with_workspace_only(monkeypatch):
    query = _general_settings_query(monkeypatch)
    query.filter.return_value.update.return_value = 0
    refresh = MagicMock()
    monkeypatch.setattr(config, "update_local_region_records", refresh)
    logger = MagicMock()
    client = MagicMock()
    body = {"user": {"id": "U1"}, "view": {"blocks": [], "state": {"values": {}}}}

    config.handle_config_general_post(body, client, logger, {}, SlackSettings(team_id="T1"))

    logger.warning.assert_called_once_with("slack.config.general_save_rejected team_id=%s", "T1")
    assert client.chat_postMessage.call_args.kwargs["channel"] == "U1"
    refresh.assert_not_called()


def test_failed_general_settings_save_leaves_cached_reminders_unchanged(monkeypatch):
    record = SlackSettings(team_id="T1", preblast_reminders_enabled=True)
    query = _general_settings_query(monkeypatch)
    query.filter.return_value.update.side_effect = RuntimeError("write failed")
    switch = actions.CONFIG_PREBLAST_REMINDERS_ENABLED
    values = {switch: {switch: {"type": "radio_buttons", "selected_option": {"value": "off"}}}}
    body = {"user": {"id": "U1"}, "view": {"blocks": [], "state": {"values": values}}}
    client = MagicMock()

    logger = MagicMock()
    config.handle_config_general_post(body, client, logger, {}, record)
    client.chat_postMessage.assert_called_once()
    assert "error_type=RuntimeError" in str(logger.mock_calls)
    assert "write failed" not in str(logger.mock_calls)

    assert client.chat_postMessage.call_args.kwargs["channel"] == "U1"
    assert record.preblast_reminders_enabled is True


def test_missing_stored_settings_do_not_offer_cached_reminder_choice(monkeypatch):
    monkeypatch.setattr(config.DbManager, "find_first_record", lambda *args, **kwargs: None)
    client = MagicMock()
    body = {"trigger_id": "TR1", "user": {"id": "U1"}}
    config.build_config_general_form(body, client, MagicMock(), {}, SlackSettings(team_id="T1"))
    client.views_push.assert_not_called()
    assert client.chat_postMessage.call_args.kwargs["channel"] == "U1"
