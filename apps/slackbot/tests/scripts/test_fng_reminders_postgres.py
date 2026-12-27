import threading
import time
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
import pytz
from f3_data_models import utils as data_model_utils
from f3_data_models.models import User, UserReminderState
from sqlalchemy import text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from scripts import fng_reminders
from tests import postgres_fixture
from tests.attendance_type_db import create_schema

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

SETTINGS = fng_reminders.SlackSettings(team_id="T1", bot_token="xoxb")


@pytest.fixture
def postgres_schema():
    return create_schema


def _insert_fng(engine, received=None, meta=None):
    """An FNG whose battle buddy is 7. ``received`` gives him a reminder-state row; without it he has none."""
    with Session(engine) as session:
        user = User(email="fng.reminders@example.invalid", f3_name="Chip", meta=meta or {"battle_buddy": 7})
        session.add(user)
        session.flush()
        if received is not None:
            session.add(UserReminderState(user_id=user.id, fng_reminders_sent=received))
        session.commit()
        return user.id


def _load_fng(engine, user_id):
    with Session(engine) as session:
        fng = session.get(User, user_id)
        session.expunge(fng)
        return fng


def _received(engine, user_id):
    with Session(engine) as session:
        state = session.get(UserReminderState, user_id)
        return state and state.fng_reminders_sent


def _central_now(days):
    return datetime.now(pytz.timezone("US/Central")) + timedelta(days=days)


def _remind(monkeypatch, engine, user_id, dm, days=4):
    """One run for one FNG, on day 3 to 5 whatever the clocks' time zones, so the first reminder is due."""
    monkeypatch.setattr(fng_reminders, "dm_fng_contacts", dm)
    fng = _load_fng(engine, user_id)
    return fng_reminders._remind_fng(MagicMock(), SimpleNamespace(team_id="T1"), SETTINGS, 3, fng, _central_now(days))


def _deliver(client, team_id, fng, message, logger, contact_ids):
    return contact_ids


def test_a_reminder_is_counted_in_the_reminder_state_and_leaves_the_profile_alone(isolated_postgres, monkeypatch):
    meta = {"battle_buddy": 7, "brought_by": 9}
    user_id = _insert_fng(isolated_postgres, meta=meta)
    updated = _load_fng(isolated_postgres, user_id).updated

    assert _remind(monkeypatch, isolated_postgres, user_id, MagicMock(side_effect=_deliver)) == 2

    assert _received(isolated_postgres, user_id) == {"7": 1, "9": 1}
    fng = _load_fng(isolated_postgres, user_id)
    assert fng.meta == meta and fng.updated == updated


def test_counts_continue_from_the_reminder_state_not_the_profile(isolated_postgres, monkeypatch):
    # The profile's own count is stale; only the reminder state says 7 has had his first reminder.
    user_id = _insert_fng(
        isolated_postgres, received={"7": 1}, meta={"battle_buddy": 7, "fng_reminders_sent": {"7": 0}}
    )
    dm = MagicMock(side_effect=_deliver)

    assert _remind(monkeypatch, isolated_postgres, user_id, dm) == 0
    dm.assert_not_called()

    assert _remind(monkeypatch, isolated_postgres, user_id, dm, days=7) == 1
    assert _received(isolated_postgres, user_id) == {"7": 2}


def test_claiming_keeps_the_persons_nudge_opt_out(isolated_postgres, monkeypatch):
    user_id = _insert_fng(isolated_postgres, received={})
    with Session(isolated_postgres) as session:
        session.get(UserReminderState, user_id).home_region_nudge_opt_out = True
        session.commit()

    _remind(monkeypatch, isolated_postgres, user_id, MagicMock(side_effect=_deliver))

    with Session(isolated_postgres) as session:
        state = session.get(UserReminderState, user_id)
        assert state.home_region_nudge_opt_out is True and state.fng_reminders_sent == {"7": 1}
        assert state.updated > state.created


@pytest.mark.parametrize("received", [None, {}], ids=["no row yet", "row with no counts"])
def test_overlapping_runs_send_each_reminder_once(isolated_postgres, monkeypatch, received):
    user_id = _insert_fng(isolated_postgres, received=received)
    # Both runs read him before either sends, as a forced run started during the scheduled one would.
    fng = _load_fng(isolated_postgres, user_id)
    now = _central_now(4)
    first_sending = threading.Event()

    def dm(client, team_id, fng, text, logger, contact_ids):
        if not first_sending.is_set():
            first_sending.set()
            time.sleep(3)  # the second run reaches the lock while this one is still sending
        return contact_ids

    dm_mock = MagicMock(side_effect=dm)
    monkeypatch.setattr(fng_reminders, "dm_fng_contacts", dm_mock)
    # The second run's first look finds nothing sent, so only the count re-read under the lock can stop it.
    monkeypatch.setattr(fng_reminders, "_reminders_received", lambda user_id: {})

    first_errors = []

    def remind():
        fng_reminders._remind_fng(MagicMock(), SimpleNamespace(team_id="T1"), SETTINGS, 3, fng, now)

    def remind_first():
        try:
            remind()
        except Exception as exc:  # a thread would otherwise swallow it
            first_errors.append(exc)

    first = threading.Thread(target=remind_first)
    first.start()
    assert first_sending.wait(10)
    started = time.monotonic()
    remind()
    waited = time.monotonic() - started
    first.join(10)

    assert not first.is_alive() and not first_errors
    assert dm_mock.call_count == 1
    assert waited < 2  # read the first run's claim without waiting for its send
    assert _received(isolated_postgres, user_id) == {"7": 1}


def test_lock_timeout_lasts_only_for_the_locking_transaction(isolated_postgres):
    user_id = _insert_fng(isolated_postgres)

    with data_model_utils.session_scope() as session:
        assert fng_reminders._lock_reminder_state(session, user_id).user_id == user_id
        assert session.execute(text("SHOW lock_timeout")).scalar() == fng_reminders.LOCK_TIMEOUT
    with data_model_utils.session_scope() as session:
        assert session.execute(text("SHOW lock_timeout")).scalar() == "0"


def test_no_row_lock_is_held_while_the_dm_is_sent(isolated_postgres, monkeypatch):
    user_id = _insert_fng(isolated_postgres)

    def dm(client, team_id, fng, text_, logger, contact_ids):
        # Neither a profile edit nor an overlapping run arriving mid-send may wait on this job.
        with isolated_postgres.begin() as connection:
            connection.execute(text("SELECT id FROM users WHERE id = :id FOR UPDATE NOWAIT"), {"id": user_id})
            connection.execute(
                text("SELECT user_id FROM user_reminder_state WHERE user_id = :id FOR UPDATE NOWAIT"),
                {"id": user_id},
            )
        return []  # undelivered, so the claim is handed back too

    dm_mock = MagicMock(side_effect=dm)
    _remind(monkeypatch, isolated_postgres, user_id, dm_mock)

    assert dm_mock.call_count == 1
    assert _received(isolated_postgres, user_id) == {}


def test_claim_needs_no_write_access_to_users(isolated_postgres):
    # SELECT ... FOR UPDATE on users needs UPDATE on it, so locking his profile row would fail for a login that can
    # only read shared tables.
    user_id = _insert_fng(isolated_postgres)
    with isolated_postgres.begin() as connection:
        for statement in (
            "CREATE ROLE reader_of_shared_tables",
            "GRANT USAGE ON SCHEMA public TO reader_of_shared_tables",
            "GRANT SELECT ON users TO reader_of_shared_tables",
            "GRANT SELECT, INSERT, UPDATE ON user_reminder_state TO reader_of_shared_tables",
        ):
            connection.execute(text(statement))

    with data_model_utils.session_scope() as session:
        session.execute(text("SET LOCAL ROLE reader_of_shared_tables"))
        state = fng_reminders._lock_reminder_state(session, user_id)
        state.fng_reminders_sent = {"7": 1}

    assert _received(isolated_postgres, user_id) == {"7": 1}


def test_claim_for_a_deleted_fng_is_skipped(isolated_postgres):
    user_id = _insert_fng(isolated_postgres, received={"7": 1})
    with isolated_postgres.begin() as connection:
        connection.execute(text("DELETE FROM users WHERE id = :id"), {"id": user_id})

    assert fng_reminders._claim_reminder(SETTINGS, user_id, 6, 2) is None
    assert _received(isolated_postgres, user_id) is None


def _hold_state_lock(engine, user_id, received):
    """Opens a transaction that locks the FNG's reminder-state row; ``received`` is written only when it commits.
    An UPDATE sent earlier would make the claim's INSERT wait too, hiding a missing row lock."""
    session = Session(engine)
    state = session.get(UserReminderState, user_id, with_for_update=True)
    state.fng_reminders_sent = received
    return session


def test_claim_waits_for_another_writers_lock_and_reads_its_count(isolated_postgres):
    user_id = _insert_fng(isolated_postgres, received={})
    holder = _hold_state_lock(isolated_postgres, user_id, {"7": 1})
    result = []
    claim = threading.Thread(target=lambda: result.append(fng_reminders._claim_reminder(SETTINGS, user_id, 3, 1)))
    try:
        claim.start()
        time.sleep(0.2)
        assert claim.is_alive()  # blocked on the row lock
        holder.commit()
    finally:
        holder.close()
    claim.join(10)

    assert not claim.is_alive() and result == [None]
    assert _received(isolated_postgres, user_id) == {"7": 1}


def test_claim_gives_up_after_lock_timeout(isolated_postgres, monkeypatch):
    monkeypatch.setattr(fng_reminders, "LOCK_TIMEOUT", "200ms")
    user_id = _insert_fng(isolated_postgres, received={})
    holder = _hold_state_lock(isolated_postgres, user_id, {"7": 1})
    # Released after a while, so a claim that waits without a bound fails the test instead of hanging it.
    release = threading.Timer(3, holder.rollback)
    release.start()
    try:
        started = time.monotonic()
        with pytest.raises(OperationalError) as raised:
            fng_reminders._claim_reminder(SETTINGS, user_id, 3, 1)
        assert time.monotonic() - started < 2
        assert raised.value.orig.pgcode == "55P03"  # lock_not_available
    finally:
        release.cancel()
        release.join()
        holder.close()
