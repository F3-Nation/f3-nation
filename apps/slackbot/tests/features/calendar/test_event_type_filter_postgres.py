"""Calendar Home's event-type filter, against a real database (#1907)."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import Base, EventType, Org, Org_Type
from sqlalchemy import text
from sqlalchemy.orm import Session, sessionmaker

from features.calendar import home
from tests import postgres_fixture
from utilities.database import special_queries
from utilities.slack import actions

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

HOME = 100


@pytest.fixture
def postgres_schema():
    def create(engine):
        with engine.begin() as connection:
            connection.execute(text("CREATE EXTENSION IF NOT EXISTS citext"))
            for schema in {t.schema for t in Base.metadata.tables.values() if t.schema}:
                connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        Base.metadata.create_all(engine)

    return create


@pytest.fixture
def event_types(monkeypatch, isolated_postgres):
    """A region with an active and a deleted (inactive) type of its own, an active and an inactive nation-wide type,
    and another region's type."""
    # special_queries binds get_session at import, so the shared fixture's patch of f3_data_models.utils misses it.
    session_factory = sessionmaker(bind=isolated_postgres)
    monkeypatch.setattr(special_queries, "get_session", lambda backend=None: session_factory())
    monkeypatch.setattr(home, "get_nearby_regions", lambda *args, **kwargs: [])
    with Session(isolated_postgres) as session:
        session.add_all(
            [
                Org(id=HOME, org_type=Org_Type.region, name="Home", is_active=True),
                Org(id=200, org_type=Org_Type.region, name="Brook", is_active=True),
            ]
        )
        session.flush()
        session.add_all(
            [
                EventType(id=1, name="Bootcamp", event_category="first_f", is_active=True),
                EventType(id=2, name="Retired nation-wide", event_category="first_f", is_active=False),
                EventType(id=3, name="Home ruck", event_category="first_f", specific_org_id=HOME, is_active=True),
                EventType(id=4, name="Home deleted", event_category="first_f", specific_org_id=HOME, is_active=False),
                EventType(id=5, name="Brook only", event_category="first_f", specific_org_id=200, is_active=True),
            ]
        )
        session.commit()


def _offered_type_ids() -> list[str]:
    regions = home._Regions(SimpleNamespace(org_id=HOME, calendar_group_by_option="ao"))
    inputs = home._fill_filter_options(home._filter_input_blocks(), regions, [HOME], MagicMock())
    type_input = next(b for b in inputs if b.action == actions.CALENDAR_HOME_EVENT_TYPE_FILTER)
    return sorted(o.value for o in type_input.element.options)


def test_event_type_filter_leaves_out_deleted_types_and_keeps_active_ones(event_types):
    assert _offered_type_ids() == ["1", "3"]


def test_a_selected_type_that_was_deleted_is_dropped(event_types):
    assert special_queries.selections_in_scope([HOME], [], [], [3, 4, 2, 1]) == ([], [], [3, 1])
