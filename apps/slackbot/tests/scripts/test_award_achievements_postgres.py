"""The award job's metrics and filters, computed against the real attendance and event tables."""

from datetime import date

import pytest
from f3_data_models.models import (
    Achievement,
    Achievement_Cadence,
    Attendance,
    Attendance_Type,
    Event_Category,
    EventInstance,
    EventTag,
    EventTag_x_EventInstance,
    EventType,
    EventType_x_EventInstance,
    Org,
    Org_Type,
    User,
)
from sqlalchemy.orm import Session

from scripts import award_achievements
from tests import postgres_fixture
from tests.attendance_type_db import create_schema

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

REGION_ID = 1
AO_ID = 2
OTHER_AO_ID = 3
OTHER_REGION_ID = 4
BOOTCAMP = 1  # 1st F
COFFEETERIA = 2  # 2nd F
TAG_ID = 1
PAX = 10
Q = 11
OUTSIDER = 12  # home region is OTHER_REGION_ID
TODAY = date(2026, 3, 15)


@pytest.fixture
def postgres_schema():
    return create_schema


@pytest.fixture
def session(isolated_postgres):
    with Session(isolated_postgres) as session:
        session.add_all(
            [
                Org(id=REGION_ID, org_type=Org_Type.region, name="Region", is_active=True),
                Org(id=OTHER_REGION_ID, org_type=Org_Type.region, name="Other Region", is_active=True),
            ]
        )
        session.flush()
        session.add_all(
            [
                Org(id=AO_ID, org_type=Org_Type.ao, name="AO", is_active=True, parent_id=REGION_ID),
                Org(id=OTHER_AO_ID, org_type=Org_Type.ao, name="Other AO", is_active=True, parent_id=REGION_ID),
                EventType(id=BOOTCAMP, name="Bootcamp", event_category=Event_Category.first_f),
                EventType(id=COFFEETERIA, name="Coffeeteria", event_category=Event_Category.second_f),
                EventTag(id=TAG_ID, name="Convergence"),
                User(id=PAX, email="pax@example.test", f3_name="Pax", home_region_id=REGION_ID),
                User(id=Q, email="q@example.test", f3_name="Q", home_region_id=REGION_ID),
                User(id=OUTSIDER, email="out@example.test", f3_name="Out", home_region_id=OTHER_REGION_ID),
            ]
        )
        session.commit()
        yield session


def add_event(
    session,
    event_id,
    start_date,
    attendees,
    *,
    org_id=AO_ID,
    type_ids=(BOOTCAMP,),
    tag_ids=(),
    is_planned=False,
    is_active=True,
):
    """One event with `attendees` ({user_id: Attendance_Type}) recorded as actual (or planned) attendance."""
    session.add(EventInstance(id=event_id, org_id=org_id, start_date=start_date, name="E", is_active=is_active))
    session.flush()
    session.add_all(EventType_x_EventInstance(event_instance_id=event_id, event_type_id=t) for t in type_ids)
    session.add_all(EventTag_x_EventInstance(event_instance_id=event_id, event_tag_id=t) for t in tag_ids)
    session.add_all(
        Attendance(event_instance_id=event_id, user_id=user_id, is_planned=is_planned, attendance_type=attendance_type)
        for user_id, attendance_type in attendees.items()
    )
    session.commit()


def achievement(session, *, threshold_type="posts", threshold=1, cadence="monthly", filters=None, org_id=None):
    record = Achievement(
        name="A",
        auto_award=True,
        is_active=True,
        auto_cadence=Achievement_Cadence[cadence],
        auto_threshold_type=threshold_type,
        auto_threshold=threshold,
        auto_filters=filters or {},
        specific_org_id=org_id,
    )
    session.add(record)
    session.commit()
    return record


def awards(session, record, today=TODAY):
    return {
        (c.user_id, c.award_year, c.award_period, c.metric)
        for c in award_achievements.process_achievement(session, record, today)
    }


PAX_ONLY = {PAX: Attendance_Type.pax}


def test_posts_count_actual_attendance_at_active_events_per_period(session):
    add_event(session, 1, date(2026, 1, 5), PAX_ONLY)
    add_event(session, 2, date(2026, 1, 12), PAX_ONLY)
    add_event(session, 3, date(2026, 2, 2), PAX_ONLY)
    add_event(session, 4, date(2026, 2, 3), PAX_ONLY, is_planned=True)
    add_event(session, 5, date(2026, 2, 4), PAX_ONLY, is_active=False)
    add_event(session, 6, date(2025, 12, 31), PAX_ONLY)
    add_event(session, 7, date(2026, 4, 1), PAX_ONLY)

    assert awards(session, achievement(session, threshold=2)) == {(PAX, 2026, 1, 2)}


@pytest.mark.parametrize(
    ("cadence", "expected"),
    [
        ("weekly", {(PAX, 2026, 2, 1), (PAX, 2026, 10, 1)}),
        ("quarterly", {(PAX, 2026, 1, 2)}),
        ("yearly", {(PAX, 2026, 1, 2)}),
        ("lifetime", {(PAX, -1, -1, 3)}),
    ],
)
def test_cadence_sets_the_award_period(session, cadence, expected):
    add_event(session, 1, date(2026, 1, 5), PAX_ONLY)
    add_event(session, 2, date(2026, 3, 2), PAX_ONLY)
    add_event(session, 3, date(2024, 6, 1), PAX_ONLY)

    assert awards(session, achievement(session, cadence=cadence)) == expected


@pytest.mark.parametrize(
    ("today", "expected"),
    [
        (date(2025, 12, 31), {(PAX, 2026, 1, 2)}),
        (date(2026, 1, 4), {(PAX, 2026, 1, 3)}),
        (date(2026, 12, 31), {(PAX, 2026, 1, 3), (PAX, 2026, 53, 1)}),
        (date(2027, 1, 3), {(PAX, 2026, 1, 3), (PAX, 2026, 53, 2)}),
        (date(2027, 1, 4), set()),
    ],
)
def test_a_week_that_crosses_new_year_is_one_period(session, today, expected):
    add_event(session, 1, date(2025, 12, 28), PAX_ONLY)
    add_event(session, 2, date(2025, 12, 29), PAX_ONLY)
    add_event(session, 3, date(2025, 12, 31), PAX_ONLY)
    add_event(session, 4, date(2026, 1, 2), PAX_ONLY)
    add_event(session, 5, date(2026, 12, 30), PAX_ONLY)
    add_event(session, 6, date(2027, 1, 1), PAX_ONLY)

    assert awards(session, achievement(session, cadence="weekly"), today) == expected


@pytest.mark.parametrize(
    ("cadence", "expected"),
    [
        ("monthly", {(PAX, 2025, 6, 1), (PAX, 2025, 12, 1)}),
        ("quarterly", {(PAX, 2025, 2, 1), (PAX, 2025, 4, 1)}),
        ("yearly", {(PAX, 2025, 1, 2)}),
    ],
)
def test_other_cadences_keep_the_calendar_year_at_new_year(session, cadence, expected):
    add_event(session, 1, date(2025, 6, 2), PAX_ONLY)
    add_event(session, 2, date(2025, 12, 30), PAX_ONLY)

    assert awards(session, achievement(session, cadence=cadence), date(2025, 12, 31)) == expected


def test_lifetime_ignores_events_after_the_run_date(session):
    add_event(session, 1, date(2020, 6, 1), PAX_ONLY)
    add_event(session, 2, date(2026, 3, 16), PAX_ONLY)

    assert awards(session, achievement(session, cadence="lifetime")) == {(PAX, -1, -1, 1)}


def test_qs_count_only_q_attendance(session):
    add_event(session, 1, date(2026, 1, 5), {Q: Attendance_Type.q, PAX: Attendance_Type.co_q})
    add_event(session, 2, date(2026, 1, 6), {Q: Attendance_Type.q})

    assert awards(session, achievement(session, threshold_type="qs", threshold=1)) == {(Q, 2026, 1, 2)}


def test_unique_aos_count_distinct_aos_but_not_region_events(session):
    add_event(session, 1, date(2026, 1, 5), PAX_ONLY)
    add_event(session, 2, date(2026, 1, 6), PAX_ONLY)
    add_event(session, 3, date(2026, 1, 7), PAX_ONLY, org_id=OTHER_AO_ID)
    add_event(session, 4, date(2026, 1, 8), PAX_ONLY, org_id=REGION_ID)

    assert awards(session, achievement(session, threshold_type="unique_aos", threshold=2)) == {(PAX, 2026, 1, 2)}


def test_posts_at_ao_count_only_the_filtered_ao(session):
    add_event(session, 1, date(2026, 1, 5), PAX_ONLY)
    add_event(session, 2, date(2026, 2, 6), PAX_ONLY, org_id=OTHER_AO_ID)
    record = achievement(session, threshold_type="posts_at_ao", filters={"include": [{"ao_org_id": OTHER_AO_ID}]})

    assert awards(session, record) == {(PAX, 2026, 2, 1)}


@pytest.mark.parametrize(
    "filters",
    [
        {"include": [{"event_category": ["first_f"]}]},
        {"include": [{"event_type_id": [BOOTCAMP]}]},
        {"include": [{"first_f_ind": 1}]},
        {"include": [{"second_f_ind": 0}]},
        {"exclude": [{"event_category": ["second_f"]}]},
        {"exclude": [{"event_type_id": [COFFEETERIA]}]},
        {"exclude": [{"event_tag_id": [TAG_ID]}]},
        {"exclude": [{"second_f_ind": 1}]},
        {"exclude": [{"ao_org_id": OTHER_AO_ID}]},
    ],
)
def test_filters_keep_only_the_matching_event(session, filters):
    add_event(session, 1, date(2026, 1, 5), PAX_ONLY)
    add_event(session, 2, date(2026, 2, 6), PAX_ONLY, org_id=OTHER_AO_ID, type_ids=(COFFEETERIA,), tag_ids=(TAG_ID,))

    assert awards(session, achievement(session, filters=filters)) == {(PAX, 2026, 1, 1)}


def test_weekly_drops_early_january_days_in_the_previous_iso_year(session):
    add_event(session, 1, date(2027, 1, 1), PAX_ONLY)  # ISO 2026-W53
    add_event(session, 2, date(2027, 1, 5), PAX_ONLY)  # ISO 2027-W01

    record = achievement(session, cadence="weekly")
    assert awards(session, record, today=date(2027, 1, 10)) == {(PAX, 2027, 1, 1)}


def test_every_key_in_a_clause_must_match(session):
    add_event(session, 1, date(2026, 1, 5), PAX_ONLY, tag_ids=(TAG_ID,))
    add_event(session, 2, date(2026, 2, 5), PAX_ONLY)
    filters = {"include": [{"event_category": ["first_f"], "event_tag_id": [TAG_ID]}]}

    assert awards(session, achievement(session, filters=filters)) == {(PAX, 2026, 1, 1)}


def test_an_event_matching_any_exclude_clause_is_dropped(session):
    add_event(session, 1, date(2026, 1, 5), PAX_ONLY, tag_ids=(TAG_ID,))
    add_event(session, 2, date(2026, 2, 5), PAX_ONLY, org_id=OTHER_AO_ID)
    add_event(session, 3, date(2026, 3, 5), PAX_ONLY)
    filters = {"exclude": [{"event_tag_id": [TAG_ID]}, {"ao_org_id": OTHER_AO_ID}]}

    assert awards(session, achievement(session, filters=filters)) == {(PAX, 2026, 3, 1)}


def test_include_clauses_must_all_match(session):
    add_event(session, 1, date(2026, 1, 5), PAX_ONLY, tag_ids=(TAG_ID,))
    add_event(session, 2, date(2026, 1, 6), PAX_ONLY)
    add_event(session, 3, date(2026, 1, 7), PAX_ONLY, type_ids=(COFFEETERIA,), tag_ids=(TAG_ID,))
    filters = {"include": [{"event_category": ["first_f"]}, {"event_tag_id": [TAG_ID]}]}

    assert awards(session, achievement(session, filters=filters)) == {(PAX, 2026, 1, 1)}


def test_region_achievement_counts_only_its_home_region_members(session):
    add_event(session, 1, date(2026, 1, 5), {PAX: Attendance_Type.pax, OUTSIDER: Attendance_Type.pax})

    assert awards(session, achievement(session, org_id=REGION_ID)) == {(PAX, 2026, 1, 1)}
    assert awards(session, achievement(session)) == {(PAX, 2026, 1, 1), (OUTSIDER, 2026, 1, 1)}


def test_a_rerun_awards_nothing_new(session):
    add_event(session, 1, date(2026, 1, 5), PAX_ONLY)
    record = achievement(session)

    award_achievements.award_candidates(
        session, award_achievements.process_achievement(session, record, TODAY), dry_run=False
    )

    assert award_achievements.process_achievement(session, record, TODAY) == []
