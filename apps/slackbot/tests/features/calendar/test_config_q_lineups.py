"""The region Calendar Settings form's per-AO Q lineup options."""

from contextlib import nullcontext
from unittest.mock import MagicMock

import pytest
from sqlalchemy import func, select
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
    monkeypatch.setattr(config, "calendar_settings_lock", lambda _: nullcontext(database))

    config.handle_calendar_config_general(
        {"view": {"blocks": [], "state": {"values": state}}},
        MagicMock(),
        MagicMock(),
        {},
        SlackSettings(team_id="T1", org_id=1),
    )

    return database.query.return_value.filter.return_value.update.call_args.args[0][
        config.SlackSpace.settings
    ].right.clause.value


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
    def create(engine):
        from f3_data_models.models import Org, Org_x_SlackSpace

        config.SlackSpace.__table__.create(engine)
        Org.__table__.create(engine)
        Org_x_SlackSpace.__table__.create(engine)

    return create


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


@postgres_fixture.requires_postgres
@pytest.mark.parametrize("enabled", [False, True])
def test_delivery_claim_obeys_current_preference(isolated_postgres, monkeypatch, enabled):
    from scripts import calendar_images

    saved = {
        "team_id": "T1",
        "q_image_repost_on_changes": enabled,
        "q_image_posting_enabled": True,
        "q_image_posting_channel": "C1",
        "q_image_posted_channel": "C1",
        "q_image_posting_ts": "old-ts",
    }
    with Session(isolated_postgres) as session:
        session.add(config.SlackSpace(team_id="T1", settings=saved))
        session.commit()
        stale = {**saved, "q_image_repost_on_changes": True}
        client = MagicMock()
        client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}
        client.chat_update.return_value = {"ok": True}
        monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
        monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])
        calendar_images.post_calendar_to_slack(stale, 1, False, session)
        if enabled:
            client.chat_postMessage.assert_called_once()
            client.chat_update.assert_not_called()
        else:
            client.chat_postMessage.assert_not_called()
            client.chat_update.assert_called_once()
            assert client.chat_update.call_args.kwargs["ts"] == "old-ts"
            assert stale["q_image_repost_on_changes"] is False


@postgres_fixture.requires_postgres
@pytest.mark.parametrize("action", ["clear", "adopt"])
def test_operator_recovery_previews_and_applies_exact_attempt(isolated_postgres, monkeypatch, capsys, action):
    import json

    from f3_data_models.models import Org, Org_Type, Org_x_SlackSpace

    from scripts import calendar_delivery_recovery

    attempt = {
        "id": "attempt-1",
        "channel": "C1",
        "previous_ts": "old-ts",
        "previous_channel": "C1",
        "previous_images": ["old.png"],
        "images": {"calendar_image_current": "new.png"},
        "content_hash": "content",
        "oldest": "1",
    }
    saved = {
        "team_id": "T1",
        "q_image_delivery_attempt": attempt,
        "q_image_posting_ts": "old-ts",
        "q_image_repost_on_changes": True,
    }
    with Session(isolated_postgres) as session:
        space = config.SlackSpace(team_id="T1", settings=saved)
        org = Org(name="Synthetic region", org_type=Org_Type.region, is_active=True)
        session.add_all([space, org, config.SlackSpace(team_id="T2", settings={"unrelated": "keep"})])
        session.flush()
        session.add(Org_x_SlackSpace(org_id=org.id, slack_space_id=space.id))
        session.commit()
    monkeypatch.setattr(calendar_delivery_recovery, "get_session", lambda: Session(isolated_postgres))
    client = MagicMock()
    client.conversations_history.return_value = {
        "ok": True,
        "messages": [
            {
                "ts": "accepted-ts",
                "metadata": {"event_type": "f3_calendar_replacement", "event_payload": {"delivery_id": "attempt-1"}},
            }
        ],
    }
    client_factory = MagicMock(return_value=client)
    monkeypatch.setattr(calendar_delivery_recovery, "slack_client_for_team", client_factory)
    args = [action, "--team", "T1", "--attempt", "attempt-1"]
    args += ["--confirm-unsent"] if action == "clear" else ["--message-ts", "accepted-ts"]
    wrong = ["stale-id" if value == "attempt-1" else value for value in args]
    assert calendar_delivery_recovery.main(wrong + ["--apply"]) == 1
    if action == "clear":
        assert (
            calendar_delivery_recovery.main([value for value in args if value != "--confirm-unsent"] + ["--apply"]) == 1
        )
    else:
        message = client.conversations_history.return_value["messages"][0]
        message["metadata"]["event_payload"]["delivery_id"] = "wrong-attempt"
        assert calendar_delivery_recovery.main(args + ["--apply"]) == 1
        message["metadata"]["event_payload"]["delivery_id"] = "attempt-1"
    assert calendar_delivery_recovery.main(args) == 0
    assert json.loads(capsys.readouterr().out)["applied"] is False
    if action == "adopt":
        assert client_factory.call_args.kwargs == {"read_only": True}
    with Session(isolated_postgres) as session:
        assert session.scalar(select(config.SlackSpace.settings).where(config.SlackSpace.team_id == "T1")) == saved
    assert calendar_delivery_recovery.main(args + ["--apply"]) == 0
    if action == "adopt":
        assert client_factory.call_args.kwargs == {"read_only": False}
    with Session(isolated_postgres) as session:
        result = session.scalar(select(config.SlackSpace.settings).where(config.SlackSpace.team_id == "T1"))
        assert session.scalar(select(config.SlackSpace.settings).where(config.SlackSpace.team_id == "T2")) == {
            "unrelated": "keep"
        }
        assert result["q_image_delivery_attempt"] is None
        if action == "adopt":
            assert result["q_image_posting_ts"] == "accepted-ts"
            assert result["q_image_pending_message_deletions"][0]["ts"] == "old-ts"
        else:
            assert result["q_image_posting_ts"] == "old-ts"
            assert "new.png" in result["q_image_deferred_file_deletions"]
    assert calendar_delivery_recovery.main(args + ["--apply"]) == 1


@postgres_fixture.requires_postgres
def test_claim_is_refused_if_operator_clears_it_after_commit(isolated_postgres):
    from sqlalchemy import event

    from scripts.calendar_images import CalendarRegionSnapshotChanged, _save_delivery_attempt

    saved = {
        "team_id": "T1",
        "q_image_repost_on_changes": True,
        "q_image_posting_enabled": True,
        "q_image_posting_channel": "C1",
        "q_image_posting_ts": "old",
    }
    with Session(isolated_postgres) as session:
        session.add(config.SlackSpace(team_id="T1", settings=saved))
        session.commit()

        def clear_committed_attempt(_):
            with Session(isolated_postgres) as operator:
                operator.query(config.SlackSpace).filter(config.SlackSpace.team_id == "T1").update(
                    {
                        "settings": {
                            **saved,
                            "q_image_delivery_attempt": None,
                            "q_image_pending_message_deletions": [{"channel": "C1", "ts": "newer-predecessor"}],
                        }
                    }
                )
                operator.commit()

        session.execute(select(func.pg_advisory_xact_lock(2098001)))
        event.listen(session, "after_commit", clear_committed_attempt, once=True)
        with pytest.raises(CalendarRegionSnapshotChanged):
            _save_delivery_attempt(saved, {"id": "claimed-id", "channel": "C1"}, session, 2098001)

        session.rollback()
        with Session(isolated_postgres) as observer:
            current = observer.scalar(select(config.SlackSpace.settings).where(config.SlackSpace.team_id == "T1"))
            assert current["q_image_pending_message_deletions"] == [{"channel": "C1", "ts": "newer-predecessor"}]


@postgres_fixture.requires_postgres
def test_refused_claim_does_not_commit_or_release_region_lock(isolated_postgres):
    from sqlalchemy import event

    from scripts.calendar_images import _save_delivery_attempt

    saved = {"team_id": "T1", "q_image_repost_on_changes": False}
    with Session(isolated_postgres) as session:
        session.add(config.SlackSpace(team_id="T1", settings=saved))
        session.commit()
        session.execute(select(func.pg_advisory_xact_lock(2098002)))
        committed = MagicMock()
        event.listen(session, "after_commit", committed)
        assert _save_delivery_attempt(saved, {"id": "claim", "channel": "C1"}, session, None) is False
        committed.assert_not_called()
        assert session.in_transaction()
        with Session(isolated_postgres) as contender:
            assert contender.scalar(select(func.pg_try_advisory_xact_lock(2098002))) is False


@postgres_fixture.requires_postgres
@pytest.mark.parametrize(
    "change",
    [
        {"q_image_posting_channel": "C_NEW"},
        {"q_image_repost_on_changes": False},
        {"q_image_posting_enabled": False},
        {"q_image_posting_ts": "newer"},
        {"q_image_posted_channel": "C_OTHER"},
    ],
)
def test_changed_delivery_settings_abort_unsent_claim(isolated_postgres, change, monkeypatch):
    from sqlalchemy import event

    from scripts import calendar_images

    client = MagicMock()
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])

    saved = {
        "team_id": "T1",
        "q_image_repost_on_changes": True,
        "q_image_posting_enabled": True,
        "q_image_posting_channel": "C1",
        "q_image_posting_ts": "old",
        "unrelated": "keep",
    }
    with Session(isolated_postgres) as session:
        session.add(config.SlackSpace(team_id="T1", settings=saved))
        session.commit()

        def change_after_claim(_):
            with Session(isolated_postgres) as editor:
                latest = editor.scalar(select(config.SlackSpace.settings).where(config.SlackSpace.team_id == "T1"))
                editor.query(config.SlackSpace).filter(config.SlackSpace.team_id == "T1").update(
                    {"settings": {**latest, **change, "q_image_pending_message_deletions": [{"ts": "newer"}]}}
                )
                editor.commit()

        event.listen(session, "after_commit", change_after_claim, once=True)
        with pytest.raises(calendar_images.CalendarSlackPostError) as caught:
            calendar_images.post_calendar_to_slack(saved, 2, False, session, 2098003)
        assert isinstance(caught.value.__cause__, calendar_images.CalendarRegionSnapshotChanged)
        client.chat_postMessage.assert_not_called()
        client.chat_update.assert_not_called()
        client.chat_delete.assert_not_called()
    with Session(isolated_postgres) as observer:
        current = observer.scalar(select(config.SlackSpace.settings).where(config.SlackSpace.team_id == "T1"))
        assert current["q_image_delivery_attempt"] is None
        assert all(current[key] == value for key, value in change.items())
        assert current["unrelated"] == "keep"
        assert current["q_image_pending_message_deletions"] == [{"ts": "newer"}]


@postgres_fixture.requires_postgres
@pytest.mark.parametrize("held_region", [7, 8])
def test_calendar_settings_save_waits_for_delivery_lock(isolated_postgres, held_region):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from f3_data_models.models import Org, Org_Type, Org_x_SlackSpace
    from sqlalchemy import event

    from utilities.database.settings import calendar_region_lock_key

    with Session(isolated_postgres) as setup:
        space = config.SlackSpace(team_id="T1", settings={"q_image_posting_channel": "C_OLD", "unrelated": "keep"})
        org = Org(id=7, name="Synthetic region", org_type=Org_Type.region, is_active=True)
        other = Org(id=8, name="Other synthetic region", org_type=Org_Type.region, is_active=True)
        setup.add_all([space, org, other])
        setup.flush()
        setup.add_all([Org_x_SlackSpace(org_id=value, slack_space_id=space.id) for value in [7, 8]])
        setup.commit()
    attempting_lock = Event()

    def before_execute(conn, cursor, statement, parameters, context, executemany):
        if "pg_advisory_xact_lock" in statement and calendar_region_lock_key(held_region) in parameters.values():
            attempting_lock.set()

    body = {
        "view": {
            "blocks": [],
            "state": {
                "values": {
                    config.CALENDAR_CONFIG_CALENDAR_IMAGE_CHANNEL: {
                        config.CALENDAR_CONFIG_CALENDAR_IMAGE_CHANNEL: {
                            "type": "channels_select",
                            "selected_channel": "C_NEW",
                        }
                    }
                }
            },
        }
    }
    with Session(isolated_postgres) as delivery:
        delivery.execute(select(func.pg_advisory_xact_lock(calendar_region_lock_key(held_region))))
        event.listen(isolated_postgres, "before_cursor_execute", before_execute)
        try:
            with ThreadPoolExecutor(max_workers=1) as executor:
                future = executor.submit(
                    config.handle_calendar_config_general,
                    body,
                    MagicMock(),
                    MagicMock(),
                    {},
                    SlackSettings(team_id="T1", org_id=999),
                )
                try:
                    assert attempting_lock.wait(5)
                    assert not future.done()
                    with Session(isolated_postgres) as observer:
                        current = observer.scalar(
                            select(config.SlackSpace.settings).where(config.SlackSpace.team_id == "T1")
                        )
                        assert current["q_image_posting_channel"] == "C_OLD"
                finally:
                    delivery.rollback()
                future.result(timeout=5)
        finally:
            event.remove(isolated_postgres, "before_cursor_execute", before_execute)
    with Session(isolated_postgres) as observer:
        current = observer.scalar(select(config.SlackSpace.settings).where(config.SlackSpace.team_id == "T1"))
        assert current["q_image_posting_channel"] == "C_NEW"
        assert current["unrelated"] == "keep"


@postgres_fixture.requires_postgres
def test_calendar_settings_save_uses_one_pool_connection(isolated_postgres, monkeypatch):
    from f3_data_models import utils as model_utils
    from f3_data_models.models import Org, Org_Type, Org_x_SlackSpace
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    with Session(isolated_postgres) as setup:
        space = config.SlackSpace(team_id="T1", settings={"unrelated": "keep"})
        org = Org(name="Synthetic pool region", org_type=Org_Type.region, is_active=True)
        setup.add_all([space, org])
        setup.flush()
        setup.add(Org_x_SlackSpace(org_id=org.id, slack_space_id=space.id))
        setup.commit()
    engine = create_engine(isolated_postgres.url, pool_size=1, max_overflow=0, pool_timeout=0.2)
    factory = sessionmaker(bind=engine)
    monkeypatch.setattr(model_utils, "get_session", lambda backend=None: factory())
    try:
        body = {
            "view": {
                "blocks": [],
                "state": {
                    "values": {
                        config.CALENDAR_CONFIG_REPOST_CALENDAR_IMAGE: {
                            config.CALENDAR_CONFIG_REPOST_CALENDAR_IMAGE: _radio("yes")
                        }
                    }
                },
            }
        }
        config.handle_calendar_config_general(
            body, MagicMock(), MagicMock(), {}, SlackSettings(team_id="T1", org_id=99)
        )
        with Session(engine) as observer:
            saved = observer.scalar(select(config.SlackSpace.settings).where(config.SlackSpace.team_id == "T1"))
            assert saved["q_image_repost_on_changes"] is True
            assert saved["unrelated"] == "keep"
    finally:
        engine.dispose()
