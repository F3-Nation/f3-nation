"""`record_downrange_posts` sets `meta.downrange_posts` without touching the rest of `meta`."""

from datetime import date

import pytest
from f3_data_models.models import EventInstance
from sqlalchemy.orm import Session

from features import backblast
from tests import postgres_fixture
from tests.attendance_type_db import create_schema, seed_event

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

POSTS = [{"team_id": "T_DR", "channel": "C_DR", "ts": "999.000"}]


@pytest.fixture
def postgres_schema():
    return create_schema


def _meta(engine, event_id):
    with Session(engine) as session:
        return session.get(EventInstance, event_id).meta


def _set_meta(engine, event_id, meta):
    with Session(engine) as session:
        session.get(EventInstance, event_id).meta = meta
        session.commit()


def test_a_reading_stored_after_the_save_is_kept(isolated_postgres):
    event_id = seed_event(isolated_postgres, start_date=date(2026, 12, 2))
    # What the save stored, then a weather capture that landed after it.
    _set_meta(isolated_postgres, event_id, {"Custom": "value", "weather": {"status": "unavailable"}})

    backblast.record_downrange_posts(event_id, POSTS)

    assert _meta(isolated_postgres, event_id) == {
        "Custom": "value",
        "weather": {"status": "unavailable"},
        "downrange_posts": POSTS,
    }


@pytest.mark.parametrize("meta", [None, "null"], ids=["sql_null", "json_null"])
def test_a_meta_that_is_not_an_object_becomes_one(isolated_postgres, meta):
    event_id = seed_event(isolated_postgres, start_date=date(2026, 12, 2))
    with isolated_postgres.begin() as connection:
        connection.exec_driver_sql(
            "update event_instances set meta = %s::jsonb where id = %s"
            if meta
            else "update event_instances set meta = null where id = %s",
            (meta, event_id) if meta else (event_id,),
        )

    backblast.record_downrange_posts(event_id, POSTS)

    assert _meta(isolated_postgres, event_id) == {"downrange_posts": POSTS}
