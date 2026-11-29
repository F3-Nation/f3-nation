import pytest
from f3_data_models.models import Base, Location, Org, Org_Type
from sqlalchemy import text
from sqlalchemy.orm import Session, sessionmaker

from features.calendar import nearby_events
from tests import postgres_fixture
from utilities.database import special_queries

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
def regions(monkeypatch, isolated_postgres):
    """Regions around a home region centred on 35.0, -80.0; a tenth of a degree of latitude is about 6.9 miles."""
    session_factory = sessionmaker(bind=isolated_postgres)
    monkeypatch.setattr(special_queries, "get_session", lambda backend=None: session_factory())
    orgs = [
        Org(id=HOME, org_type=Org_Type.region, name="Home", is_active=True),
        Org(id=10, parent_id=HOME, org_type=Org_Type.ao, name="Home AO", is_active=True),
        # Brook's only location is on its AO, so its centre comes from AO locations.
        Org(id=200, org_type=Org_Type.region, name="Brook", is_active=True),
        Org(id=20, parent_id=200, org_type=Org_Type.ao, name="Brook AO", is_active=True),
        # Cedar averages a region-level location and an AO location to 35.1.
        Org(id=300, org_type=Org_Type.region, name="Cedar", is_active=True),
        Org(id=30, parent_id=300, org_type=Org_Type.ao, name="Cedar AO", is_active=True),
        Org(id=400, org_type=Org_Type.region, name="Distant", is_active=True),
        Org(id=500, org_type=Org_Type.region, name="Unmapped", is_active=True),
        Org(id=600, org_type=Org_Type.region, name="Closed", is_active=False),
    ]
    locations = [
        (1, HOME, 34.95),
        (2, 10, 35.05),
        (3, 20, 35.2),
        (4, 300, 35.05),
        (5, 30, 35.15),
        # An inactive location must not pull Cedar's centre away.
        (6, 30, 40.0, False),
        (7, 400, 35.5),
        (8, 500, None),
        (9, 600, 35.01),
    ]
    with Session(isolated_postgres) as session:
        session.add_all(orgs)
        session.flush()
        for location_id, org_id, latitude, *active in locations:
            session.add(
                Location(
                    id=location_id,
                    org_id=org_id,
                    name=f"Location {location_id}",
                    is_active=active[0] if active else True,
                    latitude=latitude,
                    longitude=-80.0 if latitude is not None else None,
                )
            )
        session.commit()


def test_nearby_regions_are_active_regions_within_range_nearest_first(regions):
    nearby = nearby_events.get_nearby_regions(HOME, max_miles=25)

    assert [(r.org_id, r.name) for r in nearby] == [(300, "Cedar"), (200, "Brook")]
    assert [round(r.distance_miles) for r in nearby] == [7, 14]


def test_region_with_no_mapped_location_has_no_nearby_regions(regions):
    assert nearby_events.get_nearby_regions(500, max_miles=25) == []


def test_active_regions_leave_out_inactive_regions_aos_and_unknown_ids(regions):
    found = special_queries.get_active_regions([HOME, 200, 600, 10, 999])

    assert {org.id for org in found} == {HOME, 200}
