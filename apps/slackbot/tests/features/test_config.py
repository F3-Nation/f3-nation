import os
import sys
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from features import config, connect
from infrastructure.api_client.exceptions import F3ApiAuthError, F3ApiError
from utilities import constants
from utilities.database.orm import SlackSettings
from utilities.slack import actions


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


ADMIN = (SimpleNamespace(id=8, f3_name="Synthetic Admin"), SimpleNamespace(slack_id="U_ADMIN"))
ME = (SimpleNamespace(id=7, f3_name="Synthetic Me"), SimpleNamespace(slack_id="U1"))


def _open_settings(monkeypatch, *, admins, api_error=None, org_id=42, logger=None):
    """Opens settings as F3 user 7. ``admins`` is what each read of the region's admins returns, in order."""
    monkeypatch.setattr(config, "ALL_USERS_ARE_ADMINS", False)
    monkeypatch.setattr(config, "get_user", MagicMock(return_value=SimpleNamespace(user_id=7)))
    monkeypatch.setattr(config, "get_admin_users", MagicMock(side_effect=admins))
    api = MagicMock()
    api.post.side_effect = api_error
    monkeypatch.setattr(connect, "get_f3_api_client", lambda: api)
    client = MagicMock()
    body = {"text": "", "user_id": "U1", actions.LOADING_ID: "V_LOADING"}
    config.build_config_form(body, client, logger or MagicMock(), {}, SlackSettings(team_id="T1", org_id=org_id))
    return api, str(client.views_update.call_args.kwargs["view"])


def test_opening_settings_in_a_region_with_no_admin_claims_the_role(monkeypatch):
    api, view = _open_settings(monkeypatch, admins=[[]])

    api.post.assert_called_once_with("/v1/org/region/42/first-admin", json={}, acting_user_id=7)
    assert actions.REGION_INFO_BUTTON in view


def test_opening_settings_in_a_region_with_an_admin_claims_nothing(monkeypatch):
    api, view = _open_settings(monkeypatch, admins=[[ADMIN]])

    api.post.assert_not_called()
    assert "<@U_ADMIN>" in view
    assert actions.REGION_INFO_BUTTON not in view


def test_losing_the_claim_to_someone_else_shows_who_the_admin_is(monkeypatch):
    _, view = _open_settings(monkeypatch, admins=[[], [ADMIN]], api_error=F3ApiError(409, '{"code": "CONFLICT"}'))

    assert "<@U_ADMIN>" in view
    assert actions.REGION_INFO_BUTTON not in view


def test_opening_settings_in_an_unconnected_workspace_claims_nothing(monkeypatch):
    api, view = _open_settings(monkeypatch, admins=[[]], org_id=None)

    api.post.assert_not_called()
    assert actions.CONFIG_CONNECT in view
    assert actions.REGION_INFO_BUTTON not in view


def test_a_member_made_admin_while_their_claim_was_refused_sees_the_admin_settings(monkeypatch):
    _, view = _open_settings(monkeypatch, admins=[[], [ME]], api_error=F3ApiError(409, '{"code": "CONFLICT"}'))

    assert actions.REGION_INFO_BUTTON in view


def _logged(logger, level):
    return [call.args[0] for call in getattr(logger, level).call_args_list]


@pytest.mark.parametrize(
    "code, reason, level",
    [
        ("ACTING_USER_INVALID", config.NO_ADMIN_ACCOUNT_INACTIVE, "warning"),
        ("UNAUTHORIZED", config.NO_ADMIN_CLAIM_REFUSED, "error"),
        ("ACTING_USER_NOT_ALLOWED", config.NO_ADMIN_CLAIM_REFUSED, "error"),
    ],
)
def test_a_member_refused_the_role_still_gets_their_own_settings_and_the_reason(monkeypatch, code, reason, level):
    logger = MagicMock()
    _, view = _open_settings(
        monkeypatch, admins=[[]], api_error=F3ApiAuthError(401, f'{{"code": "{code}"}}'), logger=logger
    )

    assert reason in view
    assert actions.CONFIG_EMERGENCY_INFO in view
    assert actions.REGION_INFO_BUTTON not in view
    assert any(
        "first_admin_refused status=401" in line and f"code={code}" in line and "region_id=42" in line
        for line in _logged(logger, level)
    )


@pytest.mark.parametrize(("code", "logs_detail"), [("UNAUTHORIZED", True), ("ACTING_USER_INVALID", False)])
def test_a_refusal_maintainers_must_fix_logs_what_the_api_said(monkeypatch, code, logs_detail):
    logger = MagicMock()
    detail = f'{{"code": "{code}", "message": "Not connected, ask pax@example.com"}}'
    _open_settings(monkeypatch, admins=[[]], api_error=F3ApiAuthError(401, detail), logger=logger)

    details = [line for line in _logged(logger, "warning") if "first_admin_refused_detail" in line]
    assert len(details) == logs_detail
    assert all("Not connected" in line and "pax@example.com" not in line for line in details)


FAULTS = [F3ApiError(0, "timed out"), F3ApiError(400, '{"code": "BAD_REQUEST"}'), F3ApiError(500, "")]


@pytest.mark.parametrize("error", [*FAULTS, F3ApiError(409, '{"code": "CONFLICT"}')])
def test_a_claim_that_fails_still_shows_the_member_their_own_settings(monkeypatch, error):
    logger = MagicMock()
    _, view = _open_settings(monkeypatch, admins=[[], []], api_error=error, logger=logger)

    assert config.NO_ADMIN_CLAIM_FAILED in view
    assert actions.CONFIG_EMERGENCY_INFO in view
    assert actions.REGION_INFO_BUTTON not in view
    [line] = _logged(logger, "error")
    assert f"first_admin_failed status={error.status_code}" in line and "region_id=42" in line


@pytest.mark.parametrize("error", FAULTS)
def test_a_fault_is_logged_even_if_the_region_gained_an_admin(monkeypatch, error):
    logger = MagicMock()
    _, view = _open_settings(monkeypatch, admins=[[], [ADMIN]], api_error=error, logger=logger)

    assert "<@U_ADMIN>" in view
    assert config.NO_ADMIN_CLAIM_FAILED not in view
    assert actions.REGION_INFO_BUTTON not in view
    [line] = _logged(logger, "error")
    assert f"first_admin_failed status={error.status_code}" in line


def test_a_claim_that_timed_out_after_it_was_saved_shows_the_admin_settings(monkeypatch):
    _, view = _open_settings(monkeypatch, admins=[[], [ME]], api_error=F3ApiError(0, "timed out"))

    assert actions.REGION_INFO_BUTTON in view
