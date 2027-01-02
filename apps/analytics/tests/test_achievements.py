from __future__ import annotations

from datetime import date

import pytest
from achievement_data import (
    AO_ID,
    BOOTCAMP,
    COFFEETERIA,
    OTHER_AO_ID,
    PAX,
    REGION_ID,
    TAG_ID,
    Q,
    add_event,
    publish_files,
    source_database,
)

from analytics.achievements import EarnedAwards, RuleError, open_datasets, parse_rule, users_who_met

TODAY = date(2026, 3, 15)
YEAR_START = date(2026, 1, 1)
PAX_ONLY = {PAX: "pax"}


@pytest.fixture
def db():
    with source_database() as connection:
        yield connection


@pytest.fixture
def earned(db, tmp_path):
    """Publish the source data, then work out {(user, first day of the period)} for a rule."""

    def run(*, today=TODAY, since=YEAR_START, **fields):
        files = publish_files(db, tmp_path)
        with open_datasets(files) as datasets:
            awards = users_who_met(datasets, parse_rule(rule(**fields)), today=today, since=since)
        return {(user_id, award.earned_on) for award in awards for user_id in award.user_ids}

    return run


def rule(*, metric="posts", threshold=1, cadence="monthly", filters=None):
    return {
        "id": 7,
        "name": "A",
        "autoCadence": cadence,
        "autoThresholdType": metric,
        "autoThreshold": threshold,
        "autoFilters": filters,
    }


def test_posts_count_actual_attendance_at_active_events_per_period(db, earned):
    add_event(db, 1, date(2026, 1, 5), PAX_ONLY)
    add_event(db, 2, date(2026, 1, 12), PAX_ONLY)
    add_event(db, 3, date(2026, 2, 2), PAX_ONLY)
    add_event(db, 4, date(2026, 2, 3), PAX_ONLY, is_planned=True, pax_count=1)
    add_event(db, 5, date(2026, 2, 4), PAX_ONLY, is_active=False)
    add_event(db, 6, date(2025, 12, 31), PAX_ONLY)
    add_event(db, 7, date(2026, 4, 1), PAX_ONLY)

    assert earned(threshold=2) == {(PAX, date(2026, 1, 1))}
    assert earned(threshold=3) == set()


def test_attendance_counts_with_or_without_a_saved_pax_count(db, earned):
    add_event(db, 1, date(2026, 1, 5), PAX_ONLY, pax_count=12)
    add_event(db, 2, date(2026, 1, 12), PAX_ONLY)

    assert earned(threshold=2) == {(PAX, date(2026, 1, 1))}


@pytest.mark.parametrize(
    ("cadence", "expected"),
    [
        ("weekly", {(PAX, date(2026, 1, 5)), (PAX, date(2026, 3, 2))}),
        ("monthly", {(PAX, date(2026, 1, 1)), (PAX, date(2026, 3, 1))}),
        ("quarterly", {(PAX, date(2026, 1, 1))}),
        ("yearly", {(PAX, date(2026, 1, 1))}),
        # A lifetime award has no period of its own, so it is dated the day of the run.
        ("lifetime", {(PAX, TODAY)}),
    ],
)
def test_cadence_sets_the_award_period(db, earned, cadence, expected):
    add_event(db, 1, date(2026, 1, 7), PAX_ONLY)
    add_event(db, 2, date(2026, 3, 4), PAX_ONLY)
    add_event(db, 3, date(2024, 6, 1), PAX_ONLY)

    assert earned(cadence=cadence) == expected


def test_each_quarter_is_its_own_period(db, earned):
    for event_id, month in enumerate((3, 4, 6, 7, 10), start=1):
        add_event(db, event_id, date(2025, month, 28), PAX_ONLY)

    assert earned(cadence="quarterly", since=date(2025, 1, 1)) == {
        (PAX, date(2025, month, 1)) for month in (1, 4, 7, 10)
    }


def test_lifetime_counts_every_year_up_to_the_run_date(db, earned):
    add_event(db, 1, date(2020, 6, 1), PAX_ONLY)
    add_event(db, 2, TODAY, PAX_ONLY)
    add_event(db, 3, date(2026, 3, 16), PAX_ONLY)

    assert earned(cadence="lifetime", threshold=2) == {(PAX, TODAY)}
    assert earned(cadence="lifetime", threshold=3) == set()


WEEK_1 = (PAX, date(2025, 12, 29))
WEEK_53 = (PAX, date(2026, 12, 28))


@pytest.mark.parametrize(
    ("today", "since", "threshold", "expected"),
    [
        (date(2025, 12, 31), date(2025, 12, 29), 2, {WEEK_1}),
        (date(2025, 12, 31), date(2025, 12, 29), 3, set()),
        (date(2026, 1, 4), date(2025, 12, 29), 3, {WEEK_1}),
        (date(2026, 12, 31), date(2025, 12, 29), 1, {WEEK_1, WEEK_53}),
        (date(2027, 1, 3), date(2025, 12, 29), 2, {WEEK_1, WEEK_53}),
        (date(2027, 1, 4), date(2027, 1, 4), 1, set()),
    ],
)
def test_a_week_that_crosses_new_year_is_one_period(db, earned, today, since, threshold, expected):
    add_event(db, 1, date(2025, 12, 28), PAX_ONLY)
    add_event(db, 2, date(2025, 12, 29), PAX_ONLY)
    add_event(db, 3, date(2025, 12, 31), PAX_ONLY)
    add_event(db, 4, date(2026, 1, 2), PAX_ONLY)
    add_event(db, 5, date(2026, 12, 30), PAX_ONLY)
    add_event(db, 6, date(2027, 1, 1), PAX_ONLY)

    assert earned(cadence="weekly", today=today, since=since, threshold=threshold) == expected


@pytest.mark.parametrize(
    ("cadence", "expected"),
    [
        ("monthly", {(PAX, date(2025, 6, 1)), (PAX, date(2025, 12, 1))}),
        ("quarterly", {(PAX, date(2025, 4, 1)), (PAX, date(2025, 10, 1))}),
        ("yearly", {(PAX, date(2025, 1, 1))}),
    ],
)
def test_other_cadences_keep_the_calendar_year_at_new_year(db, earned, cadence, expected):
    add_event(db, 1, date(2025, 6, 2), PAX_ONLY)
    add_event(db, 2, date(2025, 12, 30), PAX_ONLY)

    assert earned(cadence=cadence, today=date(2025, 12, 31), since=date(2025, 1, 1)) == expected


@pytest.mark.parametrize(
    ("cadence", "last_day", "period"),
    [
        ("weekly", date(2026, 1, 4), date(2025, 12, 29)),
        ("monthly", date(2025, 12, 31), date(2025, 12, 1)),
        ("quarterly", date(2025, 12, 31), date(2025, 10, 1)),
        ("yearly", date(2025, 12, 31), date(2025, 1, 1)),
    ],
)
def test_a_period_is_recomputed_whole_until_its_last_day_leaves_the_window(db, earned, cadence, last_day, period):
    # Both posts are needed, so a window that cut the period in two would award nobody.
    add_event(db, 1, period, PAX_ONLY)
    add_event(db, 2, last_day, PAX_ONLY)
    run = {"cadence": cadence, "threshold": 2, "today": date(2026, 2, 1)}

    assert earned(**run, since=last_day) == {(PAX, period)}
    assert earned(**run, since=date.fromordinal(last_day.toordinal() + 1)) == set()


def test_qs_count_only_q_attendance(db, earned):
    add_event(db, 1, date(2026, 1, 5), {Q: "q", PAX: "co_q"})
    add_event(db, 2, date(2026, 1, 6), {Q: "q", PAX: "pax"})

    assert earned(metric="qs", threshold=1) == {(Q, date(2026, 1, 1))}
    assert earned(metric="qs", threshold=2) == {(Q, date(2026, 1, 1))}
    assert earned(metric="qs", threshold=3) == set()


def test_unique_aos_count_distinct_aos_but_not_region_events(db, earned):
    add_event(db, 1, date(2026, 1, 5), PAX_ONLY)
    add_event(db, 2, date(2026, 1, 6), PAX_ONLY)
    add_event(db, 3, date(2026, 1, 7), PAX_ONLY, org_id=OTHER_AO_ID)
    add_event(db, 4, date(2026, 1, 8), PAX_ONLY, org_id=REGION_ID)

    assert earned(metric="unique_aos", threshold=2) == {(PAX, date(2026, 1, 1))}
    assert earned(metric="unique_aos", threshold=3) == set()


def test_posts_at_ao_count_only_the_filtered_ao(db, earned):
    add_event(db, 1, date(2026, 1, 5), PAX_ONLY)
    add_event(db, 2, date(2026, 2, 6), PAX_ONLY, org_id=OTHER_AO_ID)

    filters = {"include": [{"ao_org_id": OTHER_AO_ID}]}
    assert earned(metric="posts_at_ao", filters=filters) == {(PAX, date(2026, 2, 1))}


@pytest.mark.parametrize(
    "filters",
    [
        {"include": [{"event_category": ["first_f"]}]},
        {"include": [{"event_category": ["first_f", "third_f"]}]},
        {"include": [{"event_type_id": [BOOTCAMP]}]},
        {"include": [{"event_type_id": [BOOTCAMP, 3]}]},
        {"include": [{"first_f_ind": 1}]},
        {"include": [{"first_f_ind": True}]},
        {"include": [{"second_f_ind": 0}]},
        {"exclude": [{"event_category": ["second_f"]}]},
        {"exclude": [{"event_type_id": [COFFEETERIA]}]},
        {"exclude": [{"event_tag_id": [TAG_ID]}]},
        {"exclude": [{"event_tag_id": [TAG_ID, 2]}]},
        {"exclude": [{"second_f_ind": 1}]},
        {"exclude": [{"ao_org_id": OTHER_AO_ID}]},
    ],
)
def test_filters_keep_only_the_matching_event(db, earned, filters):
    add_event(db, 1, date(2026, 1, 5), PAX_ONLY)
    add_event(db, 2, date(2026, 2, 6), PAX_ONLY, org_id=OTHER_AO_ID, type_ids=(COFFEETERIA,), tag_ids=(TAG_ID,))

    assert earned(filters=filters) == {(PAX, date(2026, 1, 1))}


@pytest.mark.parametrize(
    "filters",
    [
        None,
        {},
        {"include": [], "exclude": []},
        {"include": [{}], "exclude": [{}]},
        {"include": [{"event_type_id": []}], "exclude": [{"event_tag_id": []}]},
        {"exclude": [{"event_category": ["first_f"]}, {"event_type_id": [BOOTCAMP]}, {"event_tag_id": [TAG_ID]}]},
        {"exclude": [{"ao_org_id": AO_ID}]},
        {"include": [{"first_f_ind": 0, "second_f_ind": 0}]},
    ],
)
def test_an_event_without_types_tags_or_an_ao_passes_filters_that_do_not_name_it(db, earned, filters):
    add_event(db, 1, date(2026, 1, 5), PAX_ONLY, org_id=REGION_ID, type_ids=())

    assert earned(filters=filters) == {(PAX, date(2026, 1, 1))}


def test_an_event_with_several_types_is_one_post(db, earned):
    add_event(db, 1, date(2026, 1, 5), PAX_ONLY, type_ids=(BOOTCAMP, COFFEETERIA), tag_ids=(TAG_ID,))

    assert earned(threshold=1) == {(PAX, date(2026, 1, 1))}
    assert earned(threshold=2) == set()


def test_every_key_in_a_clause_must_match(db, earned):
    add_event(db, 1, date(2026, 1, 5), PAX_ONLY, tag_ids=(TAG_ID,))
    add_event(db, 2, date(2026, 2, 5), PAX_ONLY)

    clause = {"event_category": ["first_f"], "event_tag_id": [TAG_ID]}
    assert earned(filters={"include": [clause]}) == {(PAX, date(2026, 1, 1))}
    assert earned(filters={"exclude": [clause]}) == {(PAX, date(2026, 2, 1))}


def test_an_event_matching_any_exclude_clause_is_dropped(db, earned):
    add_event(db, 1, date(2026, 1, 5), PAX_ONLY, tag_ids=(TAG_ID,))
    add_event(db, 2, date(2026, 2, 5), PAX_ONLY, org_id=OTHER_AO_ID)
    add_event(db, 3, date(2026, 3, 5), PAX_ONLY)

    filters = {"exclude": [{"event_tag_id": [TAG_ID]}, {"ao_org_id": OTHER_AO_ID}]}
    assert earned(filters=filters) == {(PAX, date(2026, 3, 1))}


def test_include_clauses_must_all_match(db, earned):
    add_event(db, 1, date(2026, 1, 5), PAX_ONLY, tag_ids=(TAG_ID,))
    add_event(db, 2, date(2026, 1, 6), PAX_ONLY)
    add_event(db, 3, date(2026, 1, 7), PAX_ONLY, type_ids=(COFFEETERIA,), tag_ids=(TAG_ID,))

    filters = {"include": [{"event_category": ["first_f"]}, {"event_tag_id": [TAG_ID]}]}
    assert earned(filters=filters, threshold=1) == {(PAX, date(2026, 1, 1))}
    assert earned(filters=filters, threshold=2) == set()


def test_users_are_grouped_by_period_in_order(db, tmp_path):
    add_event(db, 1, date(2026, 2, 5), {Q: "q", PAX: "pax"})
    add_event(db, 2, date(2026, 1, 5), {Q: "q"})

    with open_datasets(publish_files(db, tmp_path)) as datasets:
        awards = users_who_met(datasets, parse_rule(rule()), today=TODAY, since=YEAR_START)

    assert awards == [EarnedAwards(date(2026, 1, 1), (Q,)), EarnedAwards(date(2026, 2, 1), (PAX, Q))]


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"autoCadence": None}, "unsupported_cadence"),
        ({"autoCadence": "daily"}, "unsupported_cadence"),
        ({"autoThresholdType": None}, "unsupported_metric"),
        ({"autoThresholdType": "burpees"}, "unsupported_metric"),
        ({"autoThreshold": None}, "invalid_threshold"),
        ({"autoThreshold": 0}, "invalid_threshold"),
        ({"autoThreshold": True}, "invalid_threshold"),
        ({"autoFilters": []}, "invalid_filters"),
        ({"autoFilters": {"includes": []}}, "invalid_filters"),
        ({"autoFilters": {"include": {}}}, "invalid_filters"),
        ({"autoFilters": {"include": [3]}}, "invalid_filters"),
        ({"autoFilters": {"include": [{"event_name": ["x"]}]}}, "invalid_filters"),
        ({"autoFilters": {"include": [{"event_type_id": 3}]}}, "invalid_filters"),
        ({"autoFilters": {"include": [{"event_type_id": ["3"]}]}}, "invalid_filters"),
        ({"autoFilters": {"exclude": [{"event_tag_id": [True]}]}}, "invalid_filters"),
        ({"autoFilters": {"include": [{"event_category": ["4th_f"]}]}}, "invalid_filters"),
        ({"autoFilters": {"include": [{"first_f_ind": 2}]}}, "invalid_filters"),
        ({"autoFilters": {"include": [{"ao_org_id": "50"}]}}, "invalid_filters"),
        ({"autoThresholdType": "posts_at_ao"}, "missing_ao_filter"),
        ({"autoThresholdType": "posts_at_ao", "autoFilters": None}, "missing_ao_filter"),
        (
            {"autoThresholdType": "posts_at_ao", "autoFilters": {"exclude": [{"ao_org_id": 50}]}},
            "missing_ao_filter",
        ),
    ],
)
def test_a_rule_that_is_incomplete_or_not_understood_is_refused(changes, reason):
    with pytest.raises(RuleError) as raised:
        parse_rule(rule() | changes)
    assert raised.value.reason == reason
