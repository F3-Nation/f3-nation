import datetime
import json

import pytest
from f3_data_models.models import Base, Event, EventInstance, Location, Org, Org_Type, Series_Exception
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
        Org(id=900, org_type=Org_Type.area, name="Piedmont", is_active=True),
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
        (10, 900, 35.02),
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


@pytest.fixture
def special_events(regions, isolated_postgres, monkeypatch):
    """Highlighted events tomorrow around Home's centre (35.0, -80.0), keyed by name to their event ids."""
    tomorrow = datetime.date(2026, 6, 2)
    monkeypatch.setattr(nearby_events, "current_date_cst", lambda: datetime.date(2026, 6, 1))
    events = [
        # (id, name, org_id, location_id, highlight)
        (1, "Home AO Convergence", 10, 2, True),
        (2, "Home Region Convergence", HOME, 1, True),
        (3, "Brook AO Convergence", 20, 3, True),
        (4, "Distant Region Convergence", 400, 7, True),
        (5, "Home AO Regular Beatdown", 10, 2, False),
        (6, "Piedmont Area Convergence", 900, 10, True),
    ]
    # (id, name, org_id, location_id, private event, private series, closed)
    hidden_from_others = [
        (7, "Home AO Private Convergence", 10, 2, True, False, False),
        (8, "Brook AO Private Convergence", 20, 3, True, False, False),
        (9, "Brook AO Private Series Convergence", 20, 3, False, True, False),
        (10, "Home AO Closed Convergence", 10, 2, False, False, True),
        (11, "Home Region Private Convergence", HOME, 1, True, False, False),
    ]
    with Session(isolated_postgres) as session:
        for event_id, name, org_id, location_id, highlight in events:
            session.add(
                EventInstance(
                    id=event_id,
                    name=name,
                    org_id=org_id,
                    location_id=location_id,
                    start_date=tomorrow,
                    highlight=highlight,
                    is_active=True,
                )
            )
        for event_id, name, org_id, location_id, private, private_series, closed in hidden_from_others:
            series_id = None
            if private_series:
                series_id = 100 + event_id
                session.add(
                    Event(id=series_id, name=name, org_id=org_id, start_date=tomorrow, is_private=True, is_active=True)
                )
                session.flush()
            session.add(
                EventInstance(
                    id=event_id,
                    name=name,
                    org_id=org_id,
                    location_id=location_id,
                    series_id=series_id,
                    start_date=tomorrow,
                    highlight=True,
                    is_active=True,
                    is_private=private,
                    series_exception=Series_Exception.closed if closed else None,
                )
            )
        session.commit()


def test_nearby_special_events_include_the_regions_own_events(special_events):
    rows = nearby_events.get_nearby_special_events(HOME, 35.0, -80.0, max_miles=25, user_id=None)

    assert sorted((row.event.name, row.region_org.id) for row in rows) == [
        ("Brook AO Convergence", 200),
        ("Home AO Convergence", HOME),
        # A private event is listed only to its own region; other regions' private events and closed events are not.
        ("Home AO Private Convergence", HOME),
        ("Home Region Convergence", HOME),
        ("Home Region Private Convergence", HOME),
        # An event above region level is labelled with the org that hosts it.
        ("Piedmont Area Convergence", 900),
    ]


def test_a_region_level_special_event_is_labelled_with_its_own_region(special_events):
    rows = nearby_events.get_nearby_special_events(HOME, 35.0, -80.0, max_miles=50, user_id=None)

    distant = next(row for row in rows if row.event.name == "Distant Region Convergence")
    assert (distant.region_org.id, distant.region_org.name) == (400, "Distant")


def test_hc_on_a_region_level_special_event_announces_in_that_region(special_events):
    rows = nearby_events.get_nearby_special_events(HOME, 35.0, -80.0, max_miles=50, user_id=None)
    distant = [row for row in rows if row.event.name == "Distant Region Convergence"]

    blocks = nearby_events._build_nearby_events_blocks(distant, max_miles=50, sort_by="distance", center_found=True)

    section = blocks[-1].as_form_field()
    assert json.loads(section["accessory"]["value"])["region_org_id"] == 400
    assert ":house: Distant (35 mi)\n" in section["text"]["text"]


def test_hc_on_an_ao_special_event_announces_in_its_parent_region(special_events):
    rows = nearby_events.get_nearby_special_events(HOME, 35.0, -80.0, max_miles=25, user_id=None)
    brook = [row for row in rows if row.event.name == "Brook AO Convergence"]

    blocks = nearby_events._build_nearby_events_blocks(brook, max_miles=25, sort_by="distance", center_found=True)

    section = blocks[-1].as_form_field()
    assert json.loads(section["accessory"]["value"])["region_org_id"] == 200
    assert ":house: Brook • Brook AO (14 mi)\n" in section["text"]["text"]


def test_nearby_special_events_leave_out_other_regions_inactive_orgs(special_events, isolated_postgres):
    tomorrow = datetime.date(2026, 6, 2)
    with Session(isolated_postgres) as session:
        session.add_all(
            [
                Org(id=21, parent_id=200, org_type=Org_Type.ao, name="Brook Closed AO", is_active=False),
                Org(id=700, org_type=Org_Type.region, name="Shut", is_active=False),
            ]
        )
        session.flush()
        session.add(Location(id=11, org_id=700, name="Location 11", is_active=True, latitude=35.03, longitude=-80.0))
        session.flush()
        for event_id, name, org_id, location_id in [
            (12, "Closed AO Convergence", 21, 3),
            (13, "Shut Region Convergence", 700, 11),
        ]:
            session.add(
                EventInstance(
                    id=event_id,
                    name=name,
                    org_id=org_id,
                    location_id=location_id,
                    start_date=tomorrow,
                    highlight=True,
                    is_active=True,
                )
            )
        session.commit()

    rows = nearby_events.get_nearby_special_events(HOME, 35.0, -80.0, max_miles=25, user_id=None)

    names = {row.event.name for row in rows}
    assert "Closed AO Convergence" not in names
    assert "Shut Region Convergence" not in names
    assert "Brook AO Convergence" in names


def test_nearby_escapes_every_name_on_a_row(special_events, isolated_postgres):
    with Session(isolated_postgres) as session:
        session.get(Org, 200).name = "<!channel> Brook"
        session.get(Org, 20).name = "<https://example.com|Brook> AO"
        session.get(EventInstance, 3).name = "<@U1> Convergence"
        session.get(Location, 3).name = "<https://x|Loc>"
        session.commit()
    rows = nearby_events.get_nearby_special_events(HOME, 35.0, -80.0, max_miles=25, user_id=None)
    brook = [row for row in rows if row.event.id == 3]

    blocks = nearby_events._build_nearby_events_blocks(brook, max_miles=25, sort_by="distance", center_found=True)

    text = blocks[-1].as_form_field()["text"]["text"]
    assert ":house: &lt;!channel&gt; Brook • &lt;https://example.com|Brook&gt; AO (14 mi)\n" in text
    assert "*&lt;@U1&gt; Convergence*" in text
    assert "|&lt;https://x|Loc&gt;>" in text


def test_a_nearby_row_with_long_names_fits_one_section(special_events, isolated_postgres):
    with Session(isolated_postgres) as session:
        # Escaping turns each `&` into five characters.
        session.get(Org, 200).name = "&" * 700
        session.get(Org, 20).name = "&" * 700
        session.get(EventInstance, 3).name = "&" * 700
        session.commit()
    rows = nearby_events.get_nearby_special_events(HOME, 35.0, -80.0, max_miles=25, user_id=None)
    brook = [row for row in rows if row.region_org.id == 200]

    blocks = nearby_events._build_nearby_events_blocks(brook, max_miles=25, sort_by="distance", center_found=True)

    text = blocks[-1].as_form_field()["text"]["text"]
    assert len(text) <= 3000
    assert "&amp;…" in text
