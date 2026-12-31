"""The migration that creates `slackbot.backblast_cross_posts` fills it from `event_instances.meta`."""

import json
from datetime import date
from pathlib import Path

import pytest
from sqlalchemy import text

from tests import postgres_fixture
from tests.attendance_type_db import TEAM_ID, create_schema, seed_event

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

MIGRATION = Path(__file__).resolve().parents[4] / "packages/db/drizzle/0055_slackbot_post_tables.sql"
POST = {"team_id": TEAM_ID, "channel": "C_DR", "ts": "999.000100"}


@pytest.fixture
def postgres_schema():
    return create_schema


def _statements():
    return MIGRATION.read_text().split("--> statement-breakpoint")


def _run(engine, statements):
    with engine.begin() as connection:
        for statement in statements:
            connection.exec_driver_sql(statement)


def _migrate(engine):
    """Run the whole migration on a database that has the older tables but not the ones it creates."""
    with engine.begin() as connection:
        connection.execute(text("DROP TABLE slackbot.backblast_cross_posts, slackbot.q_lineup_posts"))
    _run(engine, _statements())


def _event_with_meta(engine, event_id, meta):
    seed_event(engine, start_date=date(2026, 12, 2), event_id=event_id)
    with engine.begin() as connection:
        connection.execute(
            text("UPDATE event_instances SET meta = CAST(:meta AS jsonb) WHERE id = :id"),
            {"meta": json.dumps(meta), "id": event_id},
        )


def _cross_posts(engine):
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT event_instance_id, slack_space_id, channel_id, slack_ts "
                "FROM slackbot.backblast_cross_posts ORDER BY 1, 2"
            )
        )
        return [tuple(row) for row in rows]


def test_existing_cross_posts_are_copied_and_meta_is_left_alone(isolated_postgres):
    meta = {"Custom": "value", "downrange_posts": [POST]}
    _event_with_meta(isolated_postgres, 100, meta)

    _migrate(isolated_postgres)

    assert _cross_posts(isolated_postgres) == [(100, 1, "C_DR", "999.000100")]
    with isolated_postgres.connect() as connection:
        assert connection.execute(text("SELECT meta FROM event_instances WHERE id = 100")).scalar_one() == meta


@pytest.mark.parametrize(
    "meta",
    [
        None,
        ["downrange_posts"],
        {"downrange_posts": None},
        {"downrange_posts": "text"},
        {"downrange_posts": ["text", None]},
        {"downrange_posts": [{**POST, "team_id": "T_GONE"}]},
        {"downrange_posts": [{**POST, "ts": None}]},
        {"downrange_posts": [{**POST, "ts": f"{'9' * 26}.000100"}]},
        {"downrange_posts": [{**POST, "ts": "not-a-ts"}]},
        {"downrange_posts": [{**POST, "channel": ""}]},
        {"downrange_posts": [{"team_id": TEAM_ID, "ts": "999.000100"}]},
    ],
)
def test_an_unusable_entry_is_skipped_without_stopping_the_others(isolated_postgres, meta):
    _event_with_meta(isolated_postgres, 100, meta)
    _event_with_meta(isolated_postgres, 101, {"downrange_posts": [POST]})

    _migrate(isolated_postgres)

    assert _cross_posts(isolated_postgres) == [(101, 1, "C_DR", "999.000100")]


def test_the_last_entry_for_a_workspace_wins(isolated_postgres):
    _event_with_meta(isolated_postgres, 100, {"downrange_posts": [{**POST, "ts": "1.000000"}, POST]})

    _migrate(isolated_postgres)

    assert _cross_posts(isolated_postgres) == [(100, 1, "C_DR", "999.000100")]


def test_repeating_the_copy_adds_what_is_missing_and_keeps_what_the_bot_saved(isolated_postgres):
    _event_with_meta(isolated_postgres, 100, {"downrange_posts": [POST]})
    _migrate(isolated_postgres)
    with isolated_postgres.begin() as connection:
        connection.execute(text("UPDATE slackbot.backblast_cross_posts SET slack_ts = '1000.000000'"))
    _event_with_meta(isolated_postgres, 101, {"downrange_posts": [POST]})

    _run(isolated_postgres, [s for s in _statements() if "INSERT INTO" in s])

    assert _cross_posts(isolated_postgres) == [(100, 1, "C_DR", "1000.000000"), (101, 1, "C_DR", "999.000100")]


def test_events_are_read_before_the_foreign_keys_lock_them():
    """The locks last until the migration commits, so a copy made after them blocks saves to events meanwhile."""
    statements = _statements()
    copy = next(i for i, statement in enumerate(statements) if "INSERT INTO" in statement)
    first_key = next(i for i, statement in enumerate(statements) if "FOREIGN KEY" in statement)
    assert copy < first_key
