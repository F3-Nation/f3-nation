import datetime

import pytest
from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    BackblastDismissal,
    Base,
    Event,
    EventInstance,
    EventType,
    EventType_x_EventInstance,
    Location,
    Org,
    Org_Type,
    Series_Exception,
    User,
)
from sqlalchemy import select, text
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.sql.operators import in_op

from tests import postgres_fixture
from utilities.database import special_queries

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

START = datetime.date(2026, 12, 1)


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
def engine(monkeypatch, isolated_postgres):
    # special_queries binds get_session at import, so the shared fixture's patch
    # of f3_data_models.utils does not reach it.
    session_factory = sessionmaker(bind=isolated_postgres)
    monkeypatch.setattr(special_queries, "get_session", lambda backend=None: session_factory())
    return isolated_postgres


@pytest.fixture
def schedule(engine):
    """A region with one AO; event ids are inserted out of date order so ordering comes from the query."""
    with Session(engine) as session:
        session.add_all(
            [
                Org(id=100, org_type=Org_Type.region, name="Region", is_active=True),
                Org(id=10, parent_id=100, org_type=Org_Type.ao, name="The Forge", is_active=True),
                EventType(id=1, name="Bootcamp", event_category="first_f"),
                EventType(id=2, name="Ruck", event_category="first_f"),
                User(id=1, f3_name="Viewer", email="viewer@example.invalid"),
                User(id=2, f3_name="Chip", email="chip@example.invalid"),
                User(id=3, f3_name="Dale", email="dale@example.invalid"),
                User(id=4, f3_name="Pickle", email="pickle@example.invalid"),
            ]
        )
        session.flush()
        day_offsets = {5: 0, 3: 1, 4: 1, 1: 2, 2: 3}
        for event_id, offset in day_offsets.items():
            session.add(
                EventInstance(
                    id=event_id,
                    org_id=10,
                    name=f"Event {event_id}",
                    start_date=START + datetime.timedelta(days=offset),
                    start_time="0515",
                    is_active=True,
                    highlight=False,
                )
            )
        session.flush()
        # Event 6 has no event type, so the schedule leaves it out.
        session.add(
            EventInstance(
                id=6, org_id=10, name="Event 6", start_date=START, start_time="0515", is_active=True, highlight=False
            )
        )
        session.flush()
        session.add_all([EventType_x_EventInstance(event_instance_id=i, event_type_id=1) for i in day_offsets])
        # Event 3 has two event types: it must still come back as one schedule entry.
        session.add(EventType_x_EventInstance(event_instance_id=3, event_type_id=2))
        session.flush()
        # Chip is the Q, who counts toward the headcount; Pickle's attendance is a backblast record, not a planned
        # HC, so it doesn't. The headcount is 3.
        for attendance_id, user_id, attendance_type, is_planned in [
            (1, 2, Attendance_Type.q, True),
            (2, 1, Attendance_Type.pax, True),
            (3, 3, Attendance_Type.pax, True),
            (4, 4, Attendance_Type.pax, False),
        ]:
            session.add(
                Attendance(
                    id=attendance_id,
                    event_instance_id=3,
                    user_id=user_id,
                    is_planned=is_planned,
                    attendance_type=attendance_type,
                )
            )
        # Event 1 has a planned HC but no Q, so it stays in "open Q only" and must carry its headcount there.
        session.add(
            Attendance(id=5, event_instance_id=1, user_id=3, is_planned=True, attendance_type=Attendance_Type.pax)
        )
        session.commit()
    return engine


def _base_filters():
    return [EventInstance.start_date >= START, EventInstance.is_active, Org.parent_id.in_([100])]


def test_event_with_two_types_is_listed_once_with_both_types(schedule):
    results = special_queries.home_schedule_query(1, _base_filters(), limit=10)

    assert [r.event.id for r in results] == [5, 3, 4, 1, 2]
    two_type_event = next(r for r in results if r.event.id == 3)
    assert sorted(t.name for t in two_type_event.event_types) == ["Bootcamp", "Ruck"]


def test_a_days_events_are_latest_start_first_then_by_ao_name(schedule):
    """Ids run against the expected order, and the time-less event sorts after the timed ones."""
    day = START + datetime.timedelta(days=4)
    with Session(schedule) as session:
        session.add(Org(id=11, parent_id=100, org_type=Org_Type.ao, name="Brickyard", is_active=True))
        session.flush()
        for event_id, org_id, start_time in [(7, 10, "0600"), (8, 11, "0515"), (9, 10, "0515"), (10, 11, "0600"),
                                             (11, 11, None)]:  # fmt: skip
            session.add(
                EventInstance(
                    id=event_id,
                    org_id=org_id,
                    name=f"Event {event_id}",
                    start_date=day,
                    start_time=start_time,
                    is_active=True,
                    highlight=False,
                )
            )
            session.flush()
            session.add(EventType_x_EventInstance(event_instance_id=event_id, event_type_id=1))
        session.commit()

    results = special_queries.home_schedule_query(1, [*_base_filters(), EventInstance.start_date == day], limit=10)

    assert [r.event.id for r in results] == [10, 7, 8, 9, 11]


def test_event_type_filter_matches_any_of_an_events_types(schedule):
    filters = [*_base_filters(), EventInstance.event_types.any(EventType.id.in_([2]))]

    results = special_queries.home_schedule_query(1, filters, limit=10)

    assert [r.event.id for r in results] == [3]
    assert sorted(t.name for t in results[0].event_types) == ["Bootcamp", "Ruck"]


def test_offset_pages_through_events_without_gaps_or_repeats(schedule):
    pages = [special_queries.home_schedule_query(1, _base_filters(), limit=2, offset=o) for o in (0, 2, 4)]

    assert [[r.event.id for r in page] for page in pages] == [[5, 3], [4, 1], [2]]


def test_attendance_counts_and_viewer_flags(schedule):
    results = special_queries.home_schedule_query(1, _base_filters(), limit=10)
    by_id = {r.event.id: r for r in results}

    assert by_id[3].hc_count == 3
    assert by_id[3].planned_qs == "Chip"
    assert by_id[3].user_attending == 1
    assert not by_id[3].user_q
    assert not by_id[4].hc_count


def test_viewer_who_is_q_is_flagged(schedule):
    results = special_queries.home_schedule_query(2, _base_filters(), limit=10)

    assert next(r for r in results if r.event.id == 3).user_q == 1


@pytest.mark.parametrize(
    ("kwargs", "expected_ids"),
    [({"only_users_events": True}, [3]), ({"open_q_only": True}, [5, 4, 1, 2])],
)
def test_attendance_filters_list_each_event_once(schedule, kwargs, expected_ids):
    results = special_queries.home_schedule_query(1, _base_filters(), limit=10, **kwargs)

    assert [r.event.id for r in results] == expected_ids
    if 3 in expected_ids:
        assert sorted(t.name for t in results[0].event_types) == ["Bootcamp", "Ruck"]
        # This path carries the attendance summary through the page, so it must match the unfiltered path.
        assert (results[0].hc_count, results[0].planned_qs, results[0].user_attending) == (3, "Chip", 1)
    if kwargs.get("open_q_only"):
        event_1 = next(r for r in results if r.event.id == 1)
        assert (event_1.hc_count, event_1.planned_qs, event_1.user_attending) == (1, None, 0)


def test_open_q_only_leaves_out_an_event_whose_only_q_has_no_f3_name(schedule):
    # Event 4 gets a planned Q with no F3 name, so its Q list is empty but it already has a leader. Event 5 gets a
    # nameless Co-Q who is not planned, which does not count.
    with Session(schedule) as session:
        session.add(User(id=7, f3_name=None, email="nameless@example.invalid"))
        session.flush()
        session.add_all(
            [
                Attendance(id=10, event_instance_id=4, user_id=7, is_planned=True, attendance_type=Attendance_Type.q),
                Attendance(
                    id=11, event_instance_id=5, user_id=7, is_planned=False, attendance_type=Attendance_Type.co_q
                ),
            ]
        )
        session.commit()

    results = special_queries.home_schedule_query(1, _base_filters(), limit=10, open_q_only=True)

    assert [r.event.id for r in results] == [5, 1, 2]
    all_events = special_queries.home_schedule_query(1, _base_filters(), limit=10)
    assert next(r for r in all_events if r.event.id == 4).planned_qs is None


def test_open_q_only_leaves_out_an_event_led_only_by_a_planned_co_q(schedule):
    with Session(schedule) as session:
        session.add(
            Attendance(id=12, event_instance_id=2, user_id=4, is_planned=True, attendance_type=Attendance_Type.co_q)
        )
        session.commit()

    results = special_queries.home_schedule_query(1, _base_filters(), limit=10, open_q_only=True)

    assert [r.event.id for r in results] == [5, 4, 1]


def test_attendance_filters_page_with_offset(schedule):
    first = special_queries.home_schedule_query(1, _base_filters(), limit=2, open_q_only=True)
    second = special_queries.home_schedule_query(1, _base_filters(), limit=2, offset=2, open_q_only=True)

    assert [r.event.id for r in first] == [5, 4]
    assert [r.event.id for r in second] == [1, 2]


@pytest.fixture
def three_regions(schedule):
    """Adds Brook (region 200), with an event at its own location and one with none, and a third region (300) whose
    only event the viewer HC'd."""
    with Session(schedule) as session:
        session.add_all(
            [
                Org(id=200, org_type=Org_Type.region, name="Brook", is_active=True),
                Org(id=20, parent_id=200, org_type=Org_Type.ao, name="Brook AO", is_active=True),
                Org(id=300, org_type=Org_Type.region, name="Other", is_active=True),
                Org(id=30, parent_id=300, org_type=Org_Type.ao, name="Other AO", is_active=True),
            ]
        )
        session.flush()
        session.add(Location(id=50, org_id=200, name="Brook Park", is_active=True))
        session.flush()
        for event_id, org_id, day, start_time, location_id in [
            (21, 20, 0, "0600", 50),
            (22, 20, 1, "0515", None),
            (31, 30, 1, "0515", None),
        ]:
            session.add(
                EventInstance(
                    id=event_id,
                    org_id=org_id,
                    location_id=location_id,
                    name=f"Event {event_id}",
                    start_date=START + datetime.timedelta(days=day),
                    start_time=start_time,
                    is_active=True,
                    highlight=False,
                )
            )
            session.flush()
            session.add(EventType_x_EventInstance(event_instance_id=event_id, event_type_id=1))
        session.add(Attendance(id=31, event_instance_id=31, user_id=1, is_planned=True))
        session.flush()
        session.commit()
    return schedule


def _scope(**kwargs):
    scope = special_queries.calendar_scope_filter(**kwargs)
    return [EventInstance.start_date >= START, EventInstance.is_active, *scope]


def test_scope_over_several_regions_lists_each_regions_events(three_regions):
    results = special_queries.home_schedule_query(1, _scope(region_ids=[100, 200]), limit=20)

    assert [r.event.id for r in results] == [21, 5, 22, 3, 4, 1, 2]


@pytest.mark.parametrize("kwargs", [{"region_ids": [100, 200]}, {"region_ids": [100], "ao_ids": [10]}])
def test_region_and_ao_scope_filter_only_on_the_events_org_id(kwargs):
    """Each scope filter is one `event_instances.org_id IN (...)` condition, so Postgres can find a region's events
    through the org_id index. An OR that also reads the outer `orgs` join can't use any index, so Postgres would read
    every future event in the nation."""
    for clause in special_queries.calendar_scope_filter(**kwargs):
        assert clause.left.compare(EventInstance.__table__.c.org_id), str(clause)
        assert clause.operator is in_op, str(clause)


def test_ao_and_location_selections_from_different_regions_combine(three_regions):
    """The home region groups by AO and Brook by location: either selection lets an event through."""
    results = special_queries.home_schedule_query(
        1, _scope(region_ids=[100, 200], ao_ids=[10], location_ids=[50]), limit=20
    )

    assert [r.event.id for r in results] == [21, 5, 3, 4, 1, 2]


def test_users_events_without_a_region_scope_cover_every_region(three_regions):
    results = special_queries.home_schedule_query(1, _scope(region_ids=None), limit=20, only_users_events=True)

    assert [r.event.id for r in results] == [31, 3]


def test_event_region_is_its_aos_parent_or_its_own_region(three_regions):
    with Session(three_regions) as session:
        session.add_all(
            [
                Org(id=500, org_type=Org_Type.sector, name="Sector", is_active=True),
                Org(id=400, parent_id=500, org_type=Org_Type.area, name="Area", is_active=True),
            ]
        )
        session.flush()
        session.add(
            EventInstance(id=40, org_id=200, name="Region event", start_date=START, is_active=True, highlight=False)
        )
        session.add(
            EventInstance(id=41, org_id=400, name="Area event", start_date=START, is_active=True, highlight=False)
        )
        session.commit()

    assert special_queries.get_event_region_id(21) == 200
    assert special_queries.get_event_region_id(40) == 200
    assert special_queries.get_event_region_id(41) == 400
    assert special_queries.get_event_region_id(5) == 100
    assert special_queries.get_event_region_id(999) is None


@pytest.fixture
def private_events(three_regions):
    """Home event 5 and Brook event 21 are private; Brook event 22 belongs to a private series."""
    with Session(three_regions) as session:
        session.add(Event(id=1, org_id=20, name="Private series", start_date=START, is_private=True))
        session.flush()
        session.get(EventInstance, 5).is_private = True
        session.get(EventInstance, 21).is_private = True
        session.get(EventInstance, 22).series_id = 1
        session.commit()
    return three_regions


def test_other_regions_private_events_are_left_out_and_the_home_regions_kept(private_events):
    results = special_queries.home_schedule_query(1, _scope(region_ids=[100, 200], home_region_id=100), limit=20)

    assert [r.event.id for r in results] == [5, 3, 4, 1, 2]


def test_only_public_active_events_are_open_to_other_regions(private_events):
    with Session(private_events) as session:
        session.get(EventInstance, 31).is_active = False
        session.commit()

    assert special_queries.is_event_open_to_other_regions(3) is True
    assert special_queries.is_event_open_to_other_regions(21) is False  # private event
    assert special_queries.is_event_open_to_other_regions(22) is False  # private series
    assert special_queries.is_event_open_to_other_regions(31) is False  # inactive
    assert special_queries.is_event_open_to_other_regions(999) is False


def test_selections_outside_the_scope_are_dropped(three_regions):
    with Session(three_regions) as session:
        session.add_all(
            [
                Location(id=51, org_id=20, name="Brook AO field", is_active=True),
                Location(id=60, org_id=100, name="Home field", is_active=True),
                EventType(id=3, name="Brook only", event_category="first_f", specific_org_id=200),
                EventType(id=4, name="Home only", event_category="first_f", specific_org_id=100),
            ]
        )
        session.commit()

    # Brook (200) has left the scope: its AO, its locations (direct and through its AO) and its own type go.
    assert special_queries.selections_in_scope([100, 300], [10, 20, 30], [], [1, 3, 4]) == ([10, 30], [], [1, 4])
    assert special_queries.selections_in_scope([100, 300], [], [50, 51, 60], [], [100, 300]) == ([], [60], [])
    # In scope, each kind is kept, in the order given.
    assert special_queries.selections_in_scope([100, 200], [20], [], [3]) == ([20], [], [3])
    assert special_queries.selections_in_scope([100, 200], [], [51, 50], [], [200]) == ([], [51, 50], [])


def test_closed_events_are_not_open_to_other_regions(three_regions):
    with Session(three_regions) as session:
        session.get(EventInstance, 21).series_exception = Series_Exception.closed
        session.commit()

    assert special_queries.is_event_open_to_other_regions(21) is False
    assert special_queries.is_event_open_to_other_regions(22) is True


def test_other_planned_q_counts_only_someone_elses_planned_q(schedule):
    # Event 3: Chip (2) is the Q; the viewer (1) and Dale (3) are HCs. Event 1 has only Dale's HC.
    assert special_queries.has_other_planned_q(3, 1) is True
    assert special_queries.has_other_planned_q(3, 2) is False
    assert special_queries.has_other_planned_q(1, 1) is False


def test_my_events_still_leave_out_other_regions_private_events(private_events):
    # The viewer is also signed up for Brook's private event 21, its private-series event 22 and the home region's
    # private event 5.
    with Session(private_events) as session:
        for attendance_id, event_id in [(41, 21), (42, 22), (43, 5)]:
            session.add(Attendance(id=attendance_id, event_instance_id=event_id, user_id=1, is_planned=True))
            session.flush()
        session.commit()
    mine = EventInstance.id.in_(
        select(Attendance.event_instance_id).where(Attendance.user_id == 1, Attendance.is_planned)
    )

    results = special_queries.home_schedule_query(
        1, [*_scope(region_ids=None, home_region_id=100), mine], limit=20, only_users_events=True
    )

    assert [r.event.id for r in results] == [5, 31, 3]


def test_events_under_an_inactive_ao_or_region_are_not_open_to_other_regions(three_regions):
    with Session(three_regions) as session:
        session.get(Org, 20).is_active = False  # Brook AO
        session.get(Org, 300).is_active = False  # the third region
        session.commit()

    assert special_queries.is_event_open_to_other_regions(21) is False
    assert special_queries.is_event_open_to_other_regions(31) is False
    assert special_queries.is_event_open_to_other_regions(3) is True


def test_selections_the_filter_no_longer_offers_are_dropped(three_regions):
    with Session(three_regions) as session:
        session.add(Org(id=21, parent_id=200, org_type=Org_Type.ao, name="Closed AO", is_active=False))
        session.add(Location(id=52, org_id=200, name="Old field", is_active=False))
        session.commit()

    # Brook lists AOs: its inactive AO 21 goes, and so does location 50, which the filter only offers when Brook
    # lists locations.
    assert special_queries.selections_in_scope([100, 200], [20, 21], [50], []) == ([20], [], [])
    # Brook lists locations: its AO 20 goes, and so does inactive location 52.
    assert special_queries.selections_in_scope([100, 200], [10, 20], [50, 52], [], [200]) == ([10], [50], [])


def test_qs_awaiting_a_preblast_cover_other_regions_open_events(three_regions):
    with Session(three_regions) as session:
        session.add(Event(id=1, org_id=20, name="Private series", start_date=START, is_private=True))
        session.flush()
        session.get(EventInstance, 4).is_private = True  # the home region's own private event stays listed
        session.get(EventInstance, 22).series_id = 1
        session.get(EventInstance, 31).series_exception = Series_Exception.closed
        session.get(EventInstance, 2).preblast_ts = 1700000000.0001
        # The viewer's HC on 31 becomes a Q.
        session.get(Attendance, 31).attendance_type = Attendance_Type.q
        for attendance_id, event_id, user_id in [(51, 4, 1), (52, 21, 1), (53, 22, 1), (55, 2, 1), (56, 1, 2)]:
            session.add(
                Attendance(
                    id=attendance_id,
                    event_instance_id=event_id,
                    user_id=user_id,
                    is_planned=True,
                    attendance_type=Attendance_Type.q,
                )
            )
            session.flush()
        session.commit()

    events = special_queries.upcoming_qs_awaiting_preblast(1, 100, START)

    # 22 is in a private series, 31 is closed, 2 already has its preblast posted and 1's Q is someone else.
    assert [e.id for e in events] == [21, 4]
    assert events[0].org.name == "Brook AO"


def test_a_regions_own_event_is_open_to_other_regions_while_the_region_is_active(three_regions):
    with Session(three_regions) as session:
        session.add(
            EventInstance(id=40, org_id=200, name="Region event", start_date=START, is_active=True, highlight=False)
        )
        session.flush()
        session.add(EventType_x_EventInstance(event_instance_id=40, event_type_id=1))
        session.add(
            Attendance(id=60, event_instance_id=40, user_id=1, is_planned=True, attendance_type=Attendance_Type.q)
        )
        session.flush()
        session.commit()

    assert special_queries.is_event_open_to_other_regions(40) is True
    assert [e.id for e in special_queries.upcoming_qs_awaiting_preblast(1, 100, START)] == [40]

    with Session(three_regions) as session:
        session.get(Org, 200).is_active = False
        session.commit()

    assert special_queries.is_event_open_to_other_regions(40) is False
    assert special_queries.upcoming_qs_awaiting_preblast(1, 100, START) == []


def test_qs_awaiting_a_backblast_cover_other_regions_open_events(three_regions):
    with Session(three_regions) as session:
        session.add(Event(id=1, org_id=20, name="Private series", start_date=START, is_private=True))
        session.flush()
        session.get(EventInstance, 4).is_private = True  # the home region's own private event stays listed
        session.get(EventInstance, 22).series_id = 1
        session.get(EventInstance, 31).series_exception = Series_Exception.closed
        session.get(EventInstance, 2).backblast_ts = 1700000000.0001
        session.add(BackblastDismissal(event_instance_id=3, kind="already_posted"))
        # Neither the other kind nor the old key in meta hides an event from the picker.
        session.add(BackblastDismissal(event_instance_id=4, kind="removed_from_list"))
        session.get(EventInstance, 21).meta = {"backblast_reminder_dismissed": True}
        session.get(Attendance, 31).attendance_type = Attendance_Type.q
        session.get(Attendance, 2).attendance_type = Attendance_Type.co_q  # the viewer's HC on 3 becomes a Co-Q
        for attendance_id, event_id, user_id, attendance_type in [
            (51, 4, 1, Attendance_Type.q),
            (52, 21, 1, Attendance_Type.co_q),
            (53, 22, 1, Attendance_Type.q),
            (55, 2, 1, Attendance_Type.q),
            (56, 1, 2, Attendance_Type.q),
            (57, 5, 1, Attendance_Type.pax),
        ]:
            session.add(
                Attendance(
                    id=attendance_id,
                    event_instance_id=event_id,
                    user_id=user_id,
                    is_planned=True,
                    attendance_type=attendance_type,
                )
            )
            session.flush()
        session.commit()

    events = special_queries.past_qs_awaiting_backblast(1, 100, START + datetime.timedelta(days=3))

    # 22 is in a private series, 31 is closed, 3's reminder was dismissed, 2 already has its backblast posted, 1's Q
    # is someone else and the viewer only HC'd 5.
    assert sorted(e.id for e in events) == [4, 21]
    assert next(e for e in events if e.id == 21).org.name == "Brook AO"
    # Events after the given date haven't happened yet.
    assert [e.id for e in special_queries.past_qs_awaiting_backblast(1, 100, START)] == [21]
