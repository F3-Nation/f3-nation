"""The region Calendar Settings form's per-AO Q lineup options."""

from unittest.mock import MagicMock

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from features.calendar import config
from tests import postgres_fixture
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

    return database.update_records.call_args.kwargs["fields"][config.SlackSpace.settings].right.clause.value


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


def test_saving_calendar_reposting_enabled(monkeypatch):
    saved = _save({"calendar_config_repost_calendar_image": _radio("yes")}, monkeypatch)
    assert saved["q_image_repost_on_changes"] is True


def test_calendar_reposting_defaults_off_and_can_be_disabled(monkeypatch):
    assert SlackSettings(team_id="T1").q_image_repost_on_changes is False
    assert (
        _save({"calendar_config_repost_calendar_image": _radio("no")}, monkeypatch)["q_image_repost_on_changes"]
        is False
    )


def test_repost_option_precedes_channel_and_shows_saved_preference(monkeypatch):
    posted = []
    monkeypatch.setattr(config.orm.BlockView, "post_modal", lambda self, **_kwargs: posted.append(self))
    config.build_calendar_general_config_form(
        {"trigger_id": "x"},
        MagicMock(),
        MagicMock(),
        {},
        SlackSettings(team_id="T1", org_id=1, q_image_repost_on_changes=True),
    )
    (form,) = posted
    inputs = [b for b in form.blocks if getattr(b, "element", None)]
    i = next(i for i, b in enumerate(inputs) if b.action == config.CALENDAR_CONFIG_REPOST_CALENDAR_IMAGE)
    assert inputs[i].element.initial_value == "yes"
    assert inputs[i + 1].action == config.CALENDAR_CONFIG_CALENDAR_IMAGE_CHANNEL
    assert inputs[i + 1].optional is True


isolated_postgres = postgres_fixture.isolated_postgres


@pytest.fixture
def postgres_schema():
    return lambda engine: config.SlackSpace.__table__.create(engine)


@postgres_fixture.requires_postgres
def test_save_preserves_job_metadata_and_other_workspaces_in_postgres(isolated_postgres):
    with Session(isolated_postgres) as session:
        session.add_all(
            [
                config.SlackSpace(
                    team_id="T1",
                    settings={
                        "q_image_posting_ts": "current-ts",
                        "q_image_posting_channel": "C_OLD",
                        "q_image_posted_channel": None,
                        "unrelated": "keep",
                    },
                ),
                config.SlackSpace(team_id="T2", settings={"q_image_repost_on_changes": False}),
            ]
        )
        session.commit()
    state = {
        config.CALENDAR_CONFIG_REPOST_CALENDAR_IMAGE: {config.CALENDAR_CONFIG_REPOST_CALENDAR_IMAGE: _radio("yes")}
    }
    config.handle_calendar_config_general(
        {"view": {"blocks": [], "state": {"values": state}}},
        MagicMock(),
        MagicMock(),
        {},
        SlackSettings(team_id="T1", org_id=1, q_image_posting_ts="stale-ts"),
    )
    with Session(isolated_postgres) as session:
        first = session.scalar(select(config.SlackSpace).where(config.SlackSpace.team_id == "T1"))
        second = session.scalar(select(config.SlackSpace).where(config.SlackSpace.team_id == "T2"))
        assert first.settings["q_image_repost_on_changes"] is True
        assert first.settings["q_image_posting_ts"] == "current-ts"
        assert first.settings["q_image_posted_channel"] == "C_OLD"
        assert first.settings["unrelated"] == "keep"
        assert second.settings == {"q_image_repost_on_changes": False}


@postgres_fixture.requires_postgres
def test_unrelated_save_preserves_newer_calendar_delivery(isolated_postgres, monkeypatch):
    from features import config as general_config

    monkeypatch.setattr(general_config, "update_local_region_records", lambda: None)
    delivery = {
        "q_image_posting_ts": "new-ts",
        "q_image_last_repost_at": "2026-12-11T03:00:00+00:00",
        "q_image_pending_message_deletions": [{"channel": "C1", "ts": "old-ts"}],
    }
    with Session(isolated_postgres) as session:
        session.add(config.SlackSpace(team_id="T1", settings=delivery))
        session.add(config.SlackSpace(team_id="T2", settings={"email_enabled": 1}))
        session.commit()
    general_config.handle_config_email_post(
        {"view": {"blocks": [], "state": {"values": {}}}},
        MagicMock(),
        MagicMock(),
        {},
        SlackSettings(team_id="T1", q_image_posting_ts="stale-ts"),
    )
    with Session(isolated_postgres) as session:
        first = session.scalar(select(config.SlackSpace).where(config.SlackSpace.team_id == "T1"))
        other = session.scalar(select(config.SlackSpace).where(config.SlackSpace.team_id == "T2"))
        assert all(first.settings[k] == v for k, v in delivery.items())
        assert first.settings["email_enabled"] == 0
        assert other.settings == {"email_enabled": 1}


@postgres_fixture.requires_postgres
def test_disable_cancels_pending_even_with_an_older_refresh(isolated_postgres):
    from scripts.calendar_images import _calendar_settings_update

    with Session(isolated_postgres) as session:
        session.add(
            config.SlackSpace(
                team_id="T1", settings={"q_image_repost_on_changes": True, "q_image_repost_pending": False}
            )
        )
        session.commit()
    config.handle_calendar_config_general(
        {"view": {"blocks": [], "state": {"values": {}}}},
        MagicMock(),
        MagicMock(),
        {},
        SlackSettings(team_id="T1", q_image_repost_on_changes=True),
    )
    with Session(isolated_postgres) as session:
        session.query(config.SlackSpace).filter(config.SlackSpace.team_id == "T1").update(
            {
                "settings": _calendar_settings_update(
                    {"q_image_repost_on_changes": True, "q_image_repost_pending": False},
                    {"q_image_repost_on_changes": True, "q_image_repost_pending": True},
                )
            }
        )
        session.commit()
        saved = session.scalar(select(config.SlackSpace).where(config.SlackSpace.team_id == "T1")).settings
        assert saved["q_image_repost_on_changes"] is False
        assert saved["q_image_repost_pending"] is False
