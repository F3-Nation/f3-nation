"""Settings handlers preserve delivery state owned by the calendar worker."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import SlackSpace

from features import achievements, custom_fields, db_admin, reporting, special_events
from utilities.database.orm import SlackSettings
from utilities.slack import actions


def _body(values):
    return {"view": {"blocks": [], "state": {"values": {key: {key: value} for key, value in values.items()}}}}


def _radio(value):
    return {"type": "radio_buttons", "selected_option": {"value": value}}


@pytest.mark.parametrize(
    "handler", ["reporting", "special_events", "custom_add", "custom_delete", "custom_menu", "achievements", "make_org"]
)
def test_handlers_patch_only_their_owned_settings(monkeypatch, handler):
    record = SlackSettings(
        team_id="T1", custom_fields={"Distance": {"name": "Distance", "type": "Text", "enabled": True}}
    )
    writes = MagicMock()
    monkeypatch.setattr(reporting.DbManager, "update_records", writes)
    for module in (special_events, custom_fields, achievements):
        monkeypatch.setattr(module, "update_local_region_records", MagicMock())
    monkeypatch.setattr(custom_fields, "build_custom_field_menu", MagicMock())
    if handler == "reporting":
        body = _body(
            {
                reporting.MONTHLY_REPORTS_ENABLED: {
                    "type": "checkboxes",
                    "selected_options": [{"value": "monthly_summary"}],
                },
                reporting.REGION_REPORTING_CHANNEL: {"type": "channels_select", "selected_channel": "C_REPORTS"},
            }
        )
        reporting.handle_reporting_edit(body, MagicMock(), MagicMock(), {}, record)
        expected = {
            "reporting_ao_monthly_summary_enabled": False,
            "reporting_region_monthly_summary_enabled": True,
            "reporting_region_channel": "C_REPORTS",
        }
    elif handler == "special_events":
        body = _body(
            {
                actions.SPECIAL_EVENTS_ENABLED: {"type": "checkboxes", "selected_options": [{"value": "enable"}]},
                actions.SPECIAL_EVENTS_POST_DAYS: {"type": "plain_text_input", "value": "12"},
                actions.SPECIAL_EVENTS_INFO_CANVAS_CHANNEL: {
                    "type": "conversations_select",
                    "selected_conversation": "C_EVENTS",
                },
            }
        )
        special_events.handle_special_settings_edit(body, MagicMock(), MagicMock(), {}, record)
        expected = {"special_events_enabled": True, "special_events_post_days": 12, "canvas_channel": "C_EVENTS"}
    elif handler == "custom_add":
        body = _body(
            {
                actions.CUSTOM_FIELD_ADD_NAME: {"type": "plain_text_input", "value": "Pace"},
                actions.CUSTOM_FIELD_ADD_TYPE: _radio("Text"),
                actions.CUSTOM_FIELD_ADD_OPTIONS: {"type": "plain_text_input", "value": ""},
            }
        )
        custom_fields.handle_custom_field_add(body, MagicMock(), MagicMock(), {}, record)
        assert record.custom_fields["Pace"] == {"name": "Pace", "type": "Text", "options": [], "enabled": True}
        expected = {"custom_fields": record.custom_fields}
    elif handler == "custom_delete":
        custom_fields.delete_custom_field(
            {"actions": [{"value": "Distance"}], "container": {"view_id": "V1"}}, MagicMock(), MagicMock(), {}, record
        )
        expected = {"custom_fields": {}}
    elif handler == "custom_menu":
        custom_fields.handle_custom_field_menu(
            _body({actions.CUSTOM_FIELD_ENABLE + "_Distance": _radio("disable")}), MagicMock(), MagicMock(), {}, record
        )
        assert record.custom_fields["Distance"]["enabled"] is False
        expected = {"custom_fields": record.custom_fields}
    elif handler == "achievements":
        body = _body(
            {
                achievements.ACHIEVEMENT_CONFIG_ENABLE: _radio("enabled"),
                achievements.ACHIEVEMENT_CONFIG_CHANNEL: {"type": "channels_select", "selected_channel": "C_BADGES"},
                achievements.ACHIEVEMENT_CONFIG_SEND_OPTION: _radio("post_summary"),
            }
        )
        record.org_id = 17
        body["user"] = {"id": "U1"}
        monkeypatch.setattr(achievements, "_management_settings", MagicMock(return_value=record))
        transaction = MagicMock()
        monkeypatch.setattr(achievements, "session_scope", transaction)
        writes = transaction.return_value.__enter__.return_value.query.return_value.filter.return_value.update
        achievements.handle_config_form(body, MagicMock(), MagicMock(), {}, record)
        expected = {
            "send_achievements": 1,
            "achievement_channel": "C_BADGES",
            "achievement_send_option": "post_summary",
        }
    else:
        monkeypatch.setattr(db_admin, "get_region_record", MagicMock(return_value=record))
        monkeypatch.setattr(db_admin, "get_user", MagicMock(return_value=SimpleNamespace(user_id=3)))
        monkeypatch.setattr(db_admin.DbManager, "create_record", MagicMock(return_value=SimpleNamespace(id=7)))
        monkeypatch.setattr(db_admin.DbManager, "find_first_record", MagicMock(return_value=SimpleNamespace(id=9)))
        db_admin.handle_make_org({"team": {"id": "T1"}, "user": {"id": "U1"}}, MagicMock(), MagicMock(), {}, record)
        expected = {"org_id": 7}
    writes.assert_called_once()
    fields = writes.call_args.args[0] if handler == "achievements" else writes.call_args.kwargs["fields"]
    patch = fields[SlackSpace.settings]
    assert patch.right.clause.value == expected


def _add_dropdown(monkeypatch, options):
    record = SlackSettings(
        team_id="T1", custom_fields={"Distance": {"name": "Distance", "type": "Text", "options": [], "enabled": True}}
    )
    writes = MagicMock()
    monkeypatch.setattr(custom_fields.DbManager, "update_records", writes)
    monkeypatch.setattr(custom_fields, "update_local_region_records", MagicMock())
    client = MagicMock()
    body = _body(
        {
            actions.CUSTOM_FIELD_ADD_NAME: {"type": "plain_text_input", "value": "Surface"},
            actions.CUSTOM_FIELD_ADD_TYPE: {"type": "static_select", "selected_option": {"value": "Dropdown"}},
            actions.CUSTOM_FIELD_ADD_OPTIONS: {"type": "plain_text_input", "value": options},
        }
    )
    body["user"] = {"id": "U1"}
    custom_fields.handle_custom_field_add(body, client, MagicMock(), {}, record)
    return record, writes, client


@pytest.mark.parametrize("options", ["Road,Trail,", " Road , ,Trail", "Road, Road,Trail ,Trail"])
def test_custom_dropdown_saves_only_trimmed_nonblank_options(monkeypatch, options):
    record, writes, client = _add_dropdown(monkeypatch, options)

    assert record.custom_fields["Surface"]["options"] == ["Road", "Trail"]
    writes.assert_called_once()
    patch = writes.call_args.kwargs["fields"][SlackSpace.settings]
    assert patch.right.clause.value["custom_fields"]["Surface"]["options"] == ["Road", "Trail"]
    client.chat_postMessage.assert_not_called()


@pytest.mark.parametrize("options", [",", " , ", " ", None])
def test_custom_dropdown_without_options_is_refused_and_changes_nothing(monkeypatch, options):
    record, writes, client = _add_dropdown(monkeypatch, options)

    client.chat_postMessage.assert_called_once_with(
        channel="U1", text="Please provide a name and options for the custom field."
    )
    writes.assert_not_called()
    assert record.custom_fields == {"Distance": {"name": "Distance", "type": "Text", "options": [], "enabled": True}}


def test_bot_log_channel_setup_patches_only_bot_log_channel(monkeypatch):
    from utilities import bot_logger, helper_functions

    record = SlackSettings(team_id="T1", editing_locked=0)
    writes = MagicMock()
    monkeypatch.setattr(bot_logger.DbManager, "update_records", writes)
    monkeypatch.setattr(helper_functions, "update_local_region_records", MagicMock())
    client = MagicMock()
    client.conversations_create.return_value = {"channel": {"id": "C_LOGS"}}

    bot_logger.post_bot_log(client, record, "Event edited", MagicMock())

    writes.assert_called_once()
    patch = writes.call_args.kwargs["fields"][SlackSpace.settings]
    assert patch.right.clause.value == {"bot_log_channel": "C_LOGS"}
    client.chat_postMessage.assert_called_once_with(channel="C_LOGS", text="Event edited")
