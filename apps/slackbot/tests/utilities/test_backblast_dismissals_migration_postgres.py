"""The migration that creates `backblast_dismissals` fills it from `event_instances.meta`."""

import json
from datetime import date
from pathlib import Path

import pytest
from sqlalchemy import text

from tests import postgres_fixture
from tests.attendance_type_db import create_schema, seed_event

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

(MIGRATION,) = (Path(__file__).resolve().parents[4] / "packages/db/drizzle").glob("*_backblast_dismissals.sql")


@pytest.fixture
def postgres_schema():
    return create_schema


def _run(engine, statements):
    with engine.begin() as connection:
        for statement in statements:
            connection.exec_driver_sql(statement)


def _statements():
    return MIGRATION.read_text().split("--> statement-breakpoint")


def _migrate(engine):
    """Run the whole migration on a database that has the older tables but not the one it creates."""
    _run(engine, ["DROP TABLE backblast_dismissals", *_statements()])


def _event_with_meta(engine, event_id, meta):
    seed_event(engine, start_date=date(2026, 12, 2), event_id=event_id)
    with engine.begin() as connection:
        connection.execute(
            text("UPDATE event_instances SET meta = CAST(:meta AS jsonb) WHERE id = :id"),
            {"meta": json.dumps(meta), "id": event_id},
        )


def _dismissals(engine):
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT event_instance_id, kind FROM backblast_dismissals ORDER BY 1, 2"))
        return [tuple(row) for row in rows]


def test_each_old_key_becomes_its_own_kind_and_meta_is_left_alone(isolated_postgres):
    both = {"Custom": "value", "backblast_reminder_dismissed": True, "backblast_admin_dismissed": True}
    _event_with_meta(isolated_postgres, 100, both)
    _event_with_meta(isolated_postgres, 101, {"backblast_reminder_dismissed": True})
    _event_with_meta(isolated_postgres, 102, {"backblast_admin_dismissed": True})

    _migrate(isolated_postgres)

    assert _dismissals(isolated_postgres) == [
        (100, "already_posted"),
        (100, "removed_from_list"),
        (101, "already_posted"),
        (102, "removed_from_list"),
    ]
    with isolated_postgres.connect() as connection:
        assert connection.execute(text("SELECT meta FROM event_instances WHERE id = 100")).scalar_one() == both


@pytest.mark.parametrize(
    "meta",
    [
        None,
        "backblast_reminder_dismissed",
        ["backblast_reminder_dismissed"],
        {"Custom": "value"},
        {"backblast_reminder_dismissed": False, "backblast_admin_dismissed": None},
        {"backblast_reminder_dismissed": {"nested": True}, "backblast_admin_dismissed": "text"},
    ],
)
def test_a_workout_that_was_not_dismissed_is_skipped_without_stopping_the_others(isolated_postgres, meta):
    _event_with_meta(isolated_postgres, 100, meta)
    _event_with_meta(isolated_postgres, 101, {"backblast_admin_dismissed": True})

    _migrate(isolated_postgres)

    assert _dismissals(isolated_postgres) == [(101, "removed_from_list")]


def test_repeating_the_copy_adds_only_what_is_missing(isolated_postgres):
    _event_with_meta(isolated_postgres, 100, {"backblast_reminder_dismissed": True})
    _migrate(isolated_postgres)
    with isolated_postgres.begin() as connection:
        connection.execute(text("UPDATE backblast_dismissals SET created = '2026-01-01'"))
    _event_with_meta(isolated_postgres, 101, {"backblast_admin_dismissed": True})

    _run(isolated_postgres, [s for s in _statements() if "INSERT INTO" in s])

    assert _dismissals(isolated_postgres) == [(100, "already_posted"), (101, "removed_from_list")]
    with isolated_postgres.connect() as connection:
        created = connection.execute(
            text("SELECT created::text FROM backblast_dismissals WHERE event_instance_id = 100")
        ).scalar_one()
    assert created == "2026-01-01 00:00:00"
