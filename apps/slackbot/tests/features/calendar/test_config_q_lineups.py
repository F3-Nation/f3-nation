"""The region Calendar Settings form's per-AO Q lineup options."""

from unittest.mock import MagicMock

from features.calendar import config
from utilities.database.orm import SlackSettings
from utilities.slack import actions


def _radio(value):
    return {"type": "radio_buttons", "selected_option": {"value": value}}


def _save(values: dict, monkeypatch) -> dict:
    """Submit the General Calendar Settings form; return the settings it saves."""
    state = {
        actions.CALENDAR_CONFIG_Q_LINEUP: {actions.CALENDAR_CONFIG_Q_LINEUP: _radio("yes")},
        config.CALENDAR_CONFIG_Q_LINEUP_METHOD: {config.CALENDAR_CONFIG_Q_LINEUP_METHOD: _radio("yes_per_ao")},
        config.CALENDAR_CONFIG_Q_LINEUP_TIME: {
            config.CALENDAR_CONFIG_Q_LINEUP_TIME: {"type": "timepicker", "selected_time": "17:00"}
        },
    }
    for block_id, state_value in values.items():
        state[block_id] = {block_id: state_value}
    database = MagicMock()
    monkeypatch.setattr(config, "DbManager", database)

    config.handle_calendar_config_general(
        {"view": {"blocks": [], "state": {"values": state}}},
        MagicMock(),
        MagicMock(),
        {},
        SlackSettings(team_id="T1", org_id=1),
    )

    return database.update_records.call_args.kwargs["fields"][config.SlackSpace.settings]


def test_saving_the_form_stores_open_slots_only_and_two_weeks(monkeypatch):
    saved = _save(
        {
            config.CALENDAR_CONFIG_Q_LINEUP_UNFILLED_ONLY: _radio("yes"),
            config.CALENDAR_CONFIG_Q_LINEUP_WEEKS: _radio("2"),
        },
        monkeypatch,
    )

    assert (saved["send_q_lineups_unfilled_only"], saved["send_q_lineups_weeks"]) == (True, 2)


def test_saving_the_form_stores_every_lineup_and_one_week(monkeypatch):
    saved = _save(
        {
            config.CALENDAR_CONFIG_Q_LINEUP_UNFILLED_ONLY: _radio("no"),
            config.CALENDAR_CONFIG_Q_LINEUP_WEEKS: _radio("1"),
        },
        monkeypatch,
    )

    assert (saved["send_q_lineups_unfilled_only"], saved["send_q_lineups_weeks"]) == (False, 1)


def test_the_form_shows_the_saved_options(monkeypatch):
    posted = []
    monkeypatch.setattr(config.orm.BlockView, "post_modal", lambda self, **_kwargs: posted.append(self))
    region = SlackSettings(team_id="T1", org_id=1, send_q_lineups_unfilled_only=True, send_q_lineups_weeks=2)

    config.build_calendar_general_config_form({"trigger_id": "x"}, MagicMock(), MagicMock(), {}, region)

    (form,) = posted
    initial = {block.action: block.element.initial_value for block in form.blocks if getattr(block, "element", None)}
    assert (initial[config.CALENDAR_CONFIG_Q_LINEUP_UNFILLED_ONLY], initial[config.CALENDAR_CONFIG_Q_LINEUP_WEEKS]) == (
        "yes",
        "2",
    )


def test_reopening_the_form_keeps_a_midnight_lineup_time(monkeypatch):
    posted = []
    monkeypatch.setattr(config.orm.BlockView, "post_modal", lambda self, **_kwargs: posted.append(self))
    region = SlackSettings(team_id="T1", org_id=1, send_q_lineups_hour_cst=0)

    config.build_calendar_general_config_form({"trigger_id": "x"}, MagicMock(), MagicMock(), {}, region)

    (form,) = posted
    initial = {block.action: block.element.initial_value for block in form.blocks if getattr(block, "element", None)}
    assert initial[config.CALENDAR_CONFIG_Q_LINEUP_TIME] == "00:00"
