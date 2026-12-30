import logging
import os
import sys
import threading
import time
from collections import namedtuple
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import pandas as pd

# DataFrame.style imports pandas' Styler, which imports matplotlib when it is
# installed, and matplotlib's first import builds its font cache from every
# system font. Paying that here keeps it out of the threaded tests' timeouts.
import pandas.io.formats.style  # noqa: F401
import pytest
import pytz
from slack_sdk.errors import SlackApiError

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from scripts import calendar_images
from scripts.calendar_images import _calendar_time_sort_key, _normalize_label_value, _prepare_calendar_labels
from tests import log_privacy


def v1_filename(region_id=1, week="current", timestamp="20260930T100000000000Z", fingerprint="a" * 64):
    return f"{region_id}-{week}-v1-{timestamp}-{fingerprint}-abcdefghij.png"


def image_metadata(settings, at, week="current"):
    metadata = calendar_images.parse_calendar_image_filename(
        settings[f"calendar_image_{week}"], 1, week, at.replace(tzinfo=UTC)
    )
    assert metadata is not None
    return metadata


INVALID_FILENAMES = [
    None,
    "",
    123,
    {},
    "invalid",
    "1-current.png",
    "2-current-abcdefghij.png",
    "1-next-abcdefghij.png",
    v1_filename(region_id=0),
    v1_filename(region_id=-1),
    v1_filename(region_id="01"),
    v1_filename(region_id=2),
    v1_filename(week="next"),
    v1_filename(week="fourth"),
    v1_filename().replace("-v1-", "-v2-"),
    v1_filename(timestamp="20260931T100000000000Z"),
    v1_filename(timestamp="20261301T100000000000Z"),
    v1_filename(timestamp="00000930T100000000000Z"),
    v1_filename(timestamp="20260930T240000000000Z"),
    v1_filename(timestamp="20260930T100000000001Z"),
    v1_filename(timestamp="20260930T10000000000Z"),
    v1_filename(timestamp="20260930T100000000000+00:00"),
    v1_filename(fingerprint="a" * 63),
    v1_filename(fingerprint="a" * 65),
    v1_filename(fingerprint="A" * 64),
    v1_filename(fingerprint="g" * 64),
    v1_filename().replace("abcdefghij", "abcdefghi"),
    v1_filename().replace("abcdefghij", "abcdefghijk"),
    v1_filename().replace("abcdefghij", "Abcdefghij"),
    v1_filename().replace("abcdefghij", "abcdefghi1"),
    v1_filename().replace(".png", ".jpg"),
    v1_filename() + "\n",
    " " + v1_filename(),
    "../" + v1_filename(),
    "..\\" + v1_filename(),
    "/mnt/calendar-images/" + v1_filename(),
    "https://storage.googleapis.com/f3nation-calendar-images/" + v1_filename(),
]


@pytest.mark.parametrize("region_id", [1, 2147483647])
@pytest.mark.parametrize("week", ["current", "next", "third"])
def test_v1_filename_metadata_round_trip(region_id, week):
    query_start = datetime(2026, 9, 30, 10, 23, 45, 123456, tzinfo=UTC)
    fingerprint = "0123456789abcdef" * 4
    filename = v1_filename(region_id, week, "20260930T102345123456Z", fingerprint)
    assert calendar_images.parse_calendar_image_filename(filename, region_id, week, query_start) == (
        query_start,
        fingerprint,
    )
    assert calendar_images.calendar_image_is_safe_to_delete(filename, region_id, week, query_start)


@pytest.mark.parametrize("filename", INVALID_FILENAMES)
def test_invalid_filename_cannot_establish_freshness_or_authorize_deletion(filename):
    query_start = datetime(2026, 9, 30, 10, tzinfo=UTC)
    assert calendar_images.parse_calendar_image_filename(filename, 1, "current", query_start) is None
    assert not calendar_images.calendar_image_is_safe_to_delete(filename, 1, "current", query_start)


def test_legacy_filename_can_be_deleted_but_has_no_freshness_metadata():
    query_start = datetime(2026, 9, 30, 10, tzinfo=UTC)
    legacy = "1-current-abcdefghij.png"
    assert calendar_images.parse_calendar_image_filename(legacy, 1, "current", query_start) is None
    assert calendar_images.calendar_image_is_safe_to_delete(legacy, 1, "current", query_start)


def test_normalize_label_value_supports_nullable_mixed_values_without_float_suffixes():
    values = [530, 530.0, float("nan"), None, "Q 1"]

    normalized = [_normalize_label_value(value) for value in values]

    assert normalized == ["530", "530", "", "", "Q 1"]
    label = normalized[4] + "\n" + normalized[4] + " " + normalized[0]
    assert label == "Q 1\nQ 1 530"


def test_prepare_calendar_labels_constructs_expected_label_branches():
    events = pd.DataFrame(
        {
            "start_time": [530.0, 615.0, 700.0, 745.0, 800.0],
            "q_name": [None, "Q Alpha", "Q Bravo", "Q Charlie", "Q PAX"],
            "event_acronym": ["EC", "EC", "EC", "EC", "EC"],
            "event_tag": [None, None, "Special", "Tagged", None],
            "pax_count": [None, None, None, 12.0, 8.0],
            "ao_name": ["AO"] * 5,
            "ao_description": [None] * 5,
            "location_name": [None] * 5,
            "location_description": [None] * 5,
            "location_address_street": [None] * 5,
        }
    )

    _prepare_calendar_labels(events)

    assert events["event_time"].tolist() == ["0530", "0615", "0700", "0745", "0800"]
    assert events["label"].tolist() == [
        "OPEN!\nEC 0530",
        "Q Alpha\nEC 0615",
        "Q Bravo\nSpecial\n0700",
        "Q Charlie\nTagged\nPAX: 12",
        "Q PAX\nPAX: 8",
    ]
    assert events["event_tag"].tolist() == ["", "", "Special", "Tagged", ""]
    assert events["ao_description"].isna().all()
    assert events["location_name"].isna().all()
    assert events["location_description"].isna().all()
    assert events["location_address_street"].isna().all()


def test_prepare_calendar_labels_preserves_preformatted_times_and_nullable_metadata():
    events = pd.DataFrame(
        {
            "start_time": ["0930", "1000", None],
            "q_name": ["Q One", "Q Two", "Q Three"],
            "event_acronym": ["EC", "EC", "EC"],
            "event_tag": [None, None, None],
            "pax_count": [None, None, None],
            "ao_name": ["AO", "AO", "AO"],
            "ao_description": [None, "Description", None],
            "location_name": [None, "Location", None],
            "location_description": [None, "Details", None],
            "location_address_street": [None, "Street", None],
        }
    )

    _prepare_calendar_labels(events)

    assert events["event_time"].tolist() == ["0930", "1000", ""]
    assert events["label"].tolist() == ["Q One\nEC 0930", "Q Two\nEC 1000", "Q Three\nEC "]
    assert events.loc[0, "ao_description"] is None
    assert events.loc[0, "location_name"] is None
    assert events.loc[0, "location_description"] is None
    assert events.loc[0, "location_address_street"] is None


def test_calendar_time_sort_key_places_missing_times_last_and_preserves_lexicographic_order():
    times = ["", "1000", "0930"]

    assert sorted(times, key=_calendar_time_sort_key) == ["0930", "1000", ""]


def _apply_settings_update(settings, expression):
    if isinstance(expression, dict):
        return deepcopy(expression)
    updated = deepcopy(settings)
    for key in expression.left.right.clause.value:
        updated.pop(key, None)
    payload = expression.right
    if hasattr(payload, "whens"):
        payload = payload.whens[0][1] if settings.get("q_image_repost_on_changes") is False else payload.else_
    updated.update(payload.clause.value)
    return updated


@pytest.fixture
def calendar_generation(monkeypatch):
    """Drive real weekly generation with query rows and capture exported tables."""
    now = datetime(2026, 9, 30, 10)
    settings = {"team_id": "TEST1057", "calendar_weeks_shown": 1, "q_image_posting_enabled": False}
    space = SimpleNamespace(settings=settings)
    session = MagicMock()
    session.__enter__.return_value = session
    query = session.query.return_value
    for method in ("select_from", "join", "outerjoin", "filter", "params"):
        getattr(query, method).return_value = query
    exports = []
    pending = None

    def update(payload):
        nonlocal pending
        pending = _apply_settings_update(settings, payload["settings"])
        return 1

    def commit():
        nonlocal pending
        assert pending is not None, "settings UPDATE must precede commit"
        settings.clear()
        settings.update(deepcopy(pending))
        pending = None

    def rollback():
        nonlocal pending
        pending = None

    query.update.side_effect = update
    query.scalar.side_effect = lambda: deepcopy(settings)
    session.commit.side_effect = commit
    session.rollback.side_effect = rollback

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            if tz is None:
                return now
            return pytz.UTC.localize(now).astimezone(tz)

    def event_row(ao_name, updated, q_updated=None, **overrides):
        values = {
            "start_date": date(2026, 10, 1),
            "start_time": "0530",
            "event_updated": updated,
            "pax_count": None,
            "series_exception": None,
            "event_tag": None,
            "event_tag_color": None,
            "event_type": "Bootcamp",
            "event_acronym": "BC",
            "ao_name": ao_name,
            "ao_description": None,
            "ao_parent_id": 1,
            "q_name": None,
            "location_name": None,
            "location_description": None,
            "location_address_street": None,
            "q_last_updated": q_updated,
            "region_name": "Test region",
            "region_id": 1,
        }
        values.update(overrides)
        query.statement.selected_columns = [SimpleNamespace(key=key) for key in values]
        return namedtuple("CalendarRow", values)(**values)

    def export(style, filename, **kwargs):
        exports.append((filename, style.data.copy()))

    def run(rows, at, force=False, special_events=None):
        nonlocal now, pending
        pending = None
        now = at
        exports.clear()
        space.settings = deepcopy(settings)
        monkeypatch.setattr(calendar_images, "get_session", MagicMock(side_effect=[session]))
        session.query.return_value.all.side_effect = [
            [(SimpleNamespace(id=1, name="Test region"), None, space)],
            rows,
            [],
            *([special_events] if special_events is not None else []),
            rows,
        ]
        if special_events is not None:
            query.options.return_value = query
        calendar_images.generate_calendar_images(force=force)
        return list(exports)

    monkeypatch.setattr(calendar_images, "export_table_png", export)
    monkeypatch.setattr(calendar_images, "get_session", lambda: session)
    monkeypatch.setattr(
        session, "refresh", lambda record, attribute_names: setattr(record, "settings", deepcopy(settings))
    )
    monkeypatch.setattr(calendar_images, "datetime", Clock)
    monkeypatch.setattr(calendar_images, "current_date_cst", lambda: date(2026, 9, 30))
    monkeypatch.setattr(calendar_images, "LOCAL_DEVELOPMENT", False)
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", "f3_staging")
    monkeypatch.setattr(calendar_images, "update_local_region_records", lambda: None)
    monkeypatch.setattr(calendar_images.storage.os, "remove", lambda path: None)
    monkeypatch.setattr(pd.DataFrame, "to_csv", lambda *args, **kwargs: None)
    # An empty query still exposes its selected columns.
    event_row("Schema AO", now)
    return run, event_row, settings, session


@pytest.fixture
def overlapping_calendar_runs(calendar_generation, monkeypatch):
    """Separate workers/sessions sharing persisted settings, storage, and a DB lock."""
    _, row, settings, existing_session = calendar_generation
    settings["calendar_weeks_shown"] = 3
    columns = existing_session.query.return_value.statement.selected_columns
    worker = threading.local()
    database_locks = {}
    state = SimpleNamespace(
        rows=[],
        files={},
        operations=[],
        lock_owner=None,
        pause_delete=None,
        pause_discovery=None,
        paused=threading.Event(),
        resume=threading.Event(),
        refresh_lock_attempted=threading.Event(),
        fail_commit_for=None,
        pause_after_commit=None,
    )

    def record(action):
        state.operations.append((worker.name, action, state.lock_owner))

    def pause():
        state.paused.set()
        assert state.resume.wait(timeout=10), "overlapping run was not released"

    def session_factory():
        session = MagicMock()
        session.__enter__.return_value = session
        space = SimpleNamespace(settings=deepcopy(settings))
        pending = None
        owned_lock = None

        def execute(statement):
            nonlocal owned_lock
            assert "pg_advisory_xact_lock" in str(statement)
            assert not worker.work_transaction, "work connection/table locks retained while waiting"
            (lock_key,) = statement.compile().params.values()
            assert isinstance(lock_key, int)
            region_lock = database_locks.setdefault(lock_key, threading.Lock())
            if worker.name == "refresh":
                state.refresh_lock_attempted.set()
            assert region_lock.acquire(timeout=10), "calendar region lock was not released"
            owned_lock = region_lock
            state.lock_owner = worker.name
            record("lock")

        def close(*args):
            nonlocal owned_lock
            if owned_lock is not None:
                record("unlock")
                state.lock_owner = None
                owned_lock.release()
                owned_lock = None
            worker.work_transaction = False

        def refresh(record_to_refresh, attribute_names):
            assert attribute_names == ["settings"]
            worker.work_transaction = True
            record("refresh_settings")
            record_to_refresh.settings = deepcopy(settings)

        def read_regions():
            worker.work_transaction = True
            if worker.name == state.pause_discovery:
                pause()
            return [(SimpleNamespace(id=1, name="Test region"), None, space)]

        def read_events():
            worker.work_transaction = True
            record("read_events")
            return list(state.rows)

        def update(payload):
            nonlocal pending
            pending = _apply_settings_update(settings, payload["settings"])
            return 1

        def commit():
            nonlocal pending
            assert pending is not None, "settings UPDATE must precede commit"
            if worker.name == state.fail_commit_for:
                raise RuntimeError("DB commit failed")
            record("commit")
            settings.clear()
            settings.update(pending)
            pending = None
            # PostgreSQL releases this session's transaction locks at commit.
            close()
            if worker.name == state.pause_after_commit:
                pause()

        def rollback():
            nonlocal pending
            pending = None
            record("rollback")
            close()

        def chain_query():
            query = MagicMock()
            for method in ("select_from", "join", "outerjoin", "filter", "params"):
                getattr(query, method).return_value = query
            return query

        events = chain_query()
        events.statement.selected_columns = columns
        events.all.side_effect = read_events
        regions = chain_query()
        regions.all.side_effect = read_regions
        tags = chain_query()
        tags.all.return_value = []
        updates = chain_query()
        updates.update.side_effect = update

        def query(*entities):
            if len(entities) == 3 and entities[0] is calendar_images.Org:
                return regions
            if len(entities) == 1 and entities[0] is calendar_images.EventTag:
                return tags
            if len(entities) == 1 and entities[0] is calendar_images.SlackSpace:
                return updates
            return events

        session.query.side_effect = query
        session.execute.side_effect = execute
        session.refresh.side_effect = refresh
        session.commit.side_effect = commit
        session.rollback.side_effect = rollback
        session.close.side_effect = close
        session.__exit__.side_effect = close
        return session

    def export(style, filename, **kwargs):
        record("export")
        state.files[filename] = worker.name

    def copy(source, destination):
        record("copy")
        state.files[destination] = state.files[source]

    def remove(path):
        if worker.name == "cleanup" and path == state.pause_delete:
            pause()
        record("delete")
        if path not in state.files:
            raise FileNotFoundError(path)
        del state.files[path]

    def run(name, force=False):
        worker.name = name
        worker.work_transaction = False
        calendar_images.generate_calendar_images(force=force)

    monkeypatch.setattr(calendar_images, "DB_SCHEMA", "f3_prod")
    monkeypatch.setattr(calendar_images, "get_session", session_factory)
    monkeypatch.setattr(calendar_images, "export_table_png", export)
    monkeypatch.setattr(calendar_images.storage.shutil, "copyfile", copy)
    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    return state, run, row, settings


@pytest.mark.parametrize("week_index", [0, 1, 2])
@pytest.mark.parametrize("had_image", [False, True])
def test_overlapping_refresh_waits_through_stable_deletion(overlapping_calendar_runs, week_index, had_image):
    state, run, row, settings = overlapping_calendar_runs
    week = ("current", "next", "third")[week_index]
    stable_path = f"/mnt/calendar-images/1-{week}.png"
    if had_image:
        existing = v1_filename(week=week, timestamp="20260929T100000000000Z")
        settings[f"calendar_image_{week}"] = existing
        state.files[f"/mnt/calendar-images/{existing}"] = "old"
        state.files[stable_path] = "old"
    state.pause_delete = stable_path
    with ThreadPoolExecutor(max_workers=2) as executor:
        cleanup = executor.submit(run, "cleanup")
        try:
            if not state.paused.wait(timeout=5):
                cleanup.result(timeout=1)
                pytest.fail("cleanup did not reach stable deletion")
            assert f"calendar_image_{week}" not in settings
            state.rows = [
                row("New AO", datetime(2026, 9, 30, 9), start_date=date(2026, 10, 1) + timedelta(weeks=week_index))
            ]
            refresh = executor.submit(run, "refresh", True)
            deadline = time.monotonic() + 10
            while not (state.refresh_lock_attempted.is_set() or refresh.done()):
                assert time.monotonic() < deadline, "refresh neither locked nor finished"
                time.sleep(0.01)
            if not state.refresh_lock_attempted.is_set():
                # Without locking the refresh finishes while deletion is paused.
                refresh.result(timeout=5)
            else:
                assert not refresh.done()
                assert not any(owner == "refresh" and action == "export" for owner, action, _ in state.operations)
        finally:
            state.resume.set()
        cleanup.result(timeout=5)
        refresh.result(timeout=5)
    assert state.files.get(stable_path) == "refresh"
    assert f"/mnt/calendar-images/{settings[f'calendar_image_{week}']}" in state.files
    assert all(owner == lock_owner for owner, action, lock_owner in state.operations if action != "rollback")


@pytest.mark.parametrize("week_index", [0, 1, 2])
def test_waiting_run_refreshes_settings_and_events_after_region_lock(overlapping_calendar_runs, week_index):
    state, run, row, settings = overlapping_calendar_runs
    state.pause_discovery = "cleanup"
    with ThreadPoolExecutor(max_workers=2) as executor:
        cleanup = executor.submit(run, "cleanup")
        try:
            if not state.paused.wait(timeout=5):
                cleanup.result(timeout=1)
                pytest.fail("cleanup did not reach region discovery")
            state.rows = [
                row("New AO", datetime(2026, 9, 30, 9), start_date=date(2026, 10, 1) + timedelta(weeks=week_index))
            ]
            executor.submit(run, "refresh", True).result(timeout=5)
            committed = deepcopy(settings)
        finally:
            state.resume.set()
        cleanup.result(timeout=5)
    week = ("current", "next", "third")[week_index]
    assert state.files.get(f"/mnt/calendar-images/1-{week}.png") == "refresh"
    assert f"/mnt/calendar-images/{settings[f'calendar_image_{week}']}" in state.files
    assert settings == committed
    assert not any(owner == "cleanup" and action in {"export", "commit"} for owner, action, _ in state.operations)
    assert all(owner == lock_owner for owner, action, lock_owner in state.operations if action != "rollback")


@pytest.mark.parametrize("refresh_commit_fails", [False, True])
@pytest.mark.parametrize("week_index", [0, 1, 2])
def test_cleanup_revalidates_when_refresh_publishes_between_commit_and_relock(
    overlapping_calendar_runs, week_index, refresh_commit_fails
):
    state, run, row, settings = overlapping_calendar_runs
    week = ("current", "next", "third")[week_index]
    existing = v1_filename(week=week, timestamp="20260929T100000000000Z")
    settings[f"calendar_image_{week}"] = existing
    state.files[f"/mnt/calendar-images/{existing}"] = "old"
    state.files[f"/mnt/calendar-images/1-{week}.png"] = "old"
    state.pause_after_commit = "cleanup"
    if refresh_commit_fails:
        state.fail_commit_for = "refresh"
    with ThreadPoolExecutor(max_workers=2) as executor:
        cleanup = executor.submit(run, "cleanup")
        try:
            assert state.paused.wait(timeout=5), "cleanup did not reach its committed state"
            assert state.lock_owner is None
            state.rows = [
                row("New AO", datetime(2026, 9, 30, 9), start_date=date(2026, 10, 1) + timedelta(weeks=week_index))
            ]
            executor.submit(run, "refresh", True).result(timeout=5)
            committed = deepcopy(settings)
            new_backing_paths = {
                path for path, owner in state.files.items() if owner == "refresh" and f"1-{week}-v1-" in path
            }
        finally:
            state.resume.set()
        cleanup.result(timeout=5)
    assert settings == committed
    assert state.files[f"/mnt/calendar-images/1-{week}.png"] == "refresh"
    assert len(new_backing_paths) == 1
    assert new_backing_paths <= state.files.keys()
    assert (f"calendar_image_{week}" in settings) == (not refresh_commit_fails)
    assert f"/mnt/calendar-images/{existing}" not in state.files
    assert all(owner == lock_owner for owner, action, lock_owner in state.operations if action != "rollback")


@pytest.mark.parametrize("use_session", [False, True])
@pytest.mark.parametrize(
    ("cutoff", "days_ahead", "included"),
    [
        (14, [], []),
        (14, [30], []),
        (14, [15, 14, 1], [1, 14]),
        (None, [30], [30]),
        (None, list(range(11, -1, -1)), list(range(10))),
        ("missing", [30], [30]),
        (0, [0, 1], []),
    ],
)
def test_special_event_blocks_only_include_displayable_events(monkeypatch, use_session, cutoff, days_ahead, included):
    today = date(2026, 9, 30)
    monkeypatch.setattr(calendar_images, "current_date_cst", lambda: today)
    events = [
        SimpleNamespace(
            name=f"Event day {day}",
            start_date=today + timedelta(days=day),
            start_time="0530",
            org=SimpleNamespace(name="Synthetic AO"),
            preblast_ts=None,
        )
        for day in days_ahead
    ]
    settings = {"org_id": 1}
    if cutoff != "missing":
        settings["calendar_config_special_days_out"] = cutoff
    session = MagicMock() if use_session else None
    if session is not None:
        session.query.return_value.options.return_value.filter.return_value.all.return_value = events
    else:
        monkeypatch.setattr(calendar_images.DbManager, "find_records", lambda **kwargs: events)

    result = [block.to_dict() for block in calendar_images.create_special_events_blocks(settings, session)]

    if not included:
        assert result == []
    else:
        assert [block["type"] for block in result] == ["header", "section"]
        expected = "".join(
            f"{index}. *Event day {day}* - {(today + timedelta(days=day)).strftime('%A, %B %d')}"
            " - 0530 @ Synthetic AO\n"
            for index, day in enumerate(included, 1)
        )
        assert result[1]["text"] == {"type": "mrkdwn", "text": expected}


def test_special_event_blocks_order_by_date_then_start_time(monkeypatch):
    today = date(2026, 9, 30)
    monkeypatch.setattr(calendar_images, "current_date_cst", lambda: today)
    org = SimpleNamespace(name="Synthetic AO")
    later = [
        SimpleNamespace(
            name=f"Late {i}", start_date=today + timedelta(days=1), start_time="0600", org=org, preblast_ts=None
        )
        for i in range(10)
    ]
    early = SimpleNamespace(
        name="Early", start_date=today + timedelta(days=1), start_time="0500", org=org, preblast_ts=None
    )
    earliest_date = SimpleNamespace(name="Today", start_date=today, start_time="0700", org=org, preblast_ts=None)
    monkeypatch.setattr(calendar_images.DbManager, "find_records", lambda **kwargs: [*later, early, earliest_date])

    result = [block.to_dict() for block in calendar_images.create_special_events_blocks({"org_id": 1})]

    lines = result[1]["text"]["text"].splitlines()
    assert len(lines) == 10
    assert lines[0].startswith("1. *Today*")
    assert lines[1].startswith("2. *Early*")


def test_calendar_refresh_commits_when_special_events_are_outside_window(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    settings.update(
        org_id=1,
        bot_token="synthetic-token",
        q_image_posting_enabled=True,
        q_image_posting_channel="synthetic-channel",
        calendar_config_special_days_out=14,
        calendar_image_current="1-current-oldimagexx.png",
    )
    event = SimpleNamespace(start_date=date(2026, 10, 30), start_time="0530")
    payloads = []

    def post(**kwargs):
        payload = [block.to_dict() for block in kwargs["blocks"]]
        payloads.append(payload)
        if any(block["type"] == "section" and not block.get("text", {}).get("text") for block in payload):
            raise SlackApiError("Invalid empty section", {"ok": False, "error": "invalid_blocks"})
        return {"ok": True, "ts": "synthetic-message"}

    client = MagicMock()
    client.chat_postMessage.side_effect = post
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *args, **kwargs: client)
    exports = run([row("Synthetic AO", now)], now, force=True, special_events=[event])

    assert len(exports) == 1
    assert image_metadata(settings, now)[0] == now.replace(tzinfo=UTC)
    assert settings["q_image_posting_ts"] == "synthetic-message"
    assert [block["type"] for block in payloads[0]] == ["header", "image", "actions"]
    session.commit.assert_called_once()
    session.rollback.assert_not_called()


def test_special_events_leave_out_closed_events(monkeypatch):
    # Run the real filters against a minimal SQLite copy of the tables they touch.
    from sqlalchemy import create_engine, select, text

    today = date(2026, 9, 30)
    monkeypatch.setattr(calendar_images, "current_date_cst", lambda: today)
    captured = {}

    def find_records(cls, filters, joinedloads=None):
        captured["filters"] = filters
        return []

    monkeypatch.setattr(calendar_images.DbManager, "find_records", find_records)
    calendar_images.special_events_text({"org_id": 1, "team_id": "T1"})

    engine = create_engine("sqlite://")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE orgs (id integer PRIMARY KEY, parent_id integer)"))
        connection.execute(
            text(
                "CREATE TABLE event_instances (id integer PRIMARY KEY, org_id integer, start_date date, "
                "is_active boolean, highlight boolean, series_exception text)"
            )
        )
        connection.execute(text("INSERT INTO orgs (id, parent_id) VALUES (1, NULL), (11, 1)"))
        connection.execute(
            text(
                "INSERT INTO event_instances (id, org_id, start_date, is_active, highlight, series_exception) VALUES "
                "(1, 11, '2026-10-01', 1, 1, NULL), (2, 11, '2026-10-02', 1, 1, 'closed'), "
                "(3, 11, '2026-10-03', 1, 1, 'different-time'), (4, 1, '2026-10-04', 1, 1, 'closed')"
            )
        )
        rows = connection.execute(
            select(calendar_images.EventInstance.id)
            .where(*captured["filters"])
            .order_by(calendar_images.EventInstance.id)
        )
        listed = [row[0] for row in rows]

    assert listed == [1, 3]


def test_special_event_blocks_reuse_generation_session(monkeypatch):
    session = MagicMock()
    session.query.return_value.options.return_value.filter.return_value.all.return_value = []
    find_records = MagicMock(side_effect=AssertionError("must not open another DB session while locked"))
    monkeypatch.setattr(calendar_images.DbManager, "find_records", find_records)
    assert calendar_images.create_special_events_blocks({"org_id": 1}, session) == []
    session.query.assert_called_once_with(calendar_images.EventInstance)
    find_records.assert_not_called()


@pytest.mark.parametrize("failure", ["export", "slack_rejected", "slack_ambiguous", "commit", "interrupt"])
def test_region_lock_released_after_failure_or_interruption(overlapping_calendar_runs, monkeypatch, failure):
    state, run, row, settings = overlapping_calendar_runs
    state.rows = [row("AO", datetime(2026, 9, 30, 9))]
    export = calendar_images.export_table_png

    def fail_export(style, filename, **kwargs):
        if state.lock_owner == "cleanup":
            if failure == "interrupt":
                raise KeyboardInterrupt()
            raise RuntimeError("Export failed")
        export(style, filename, **kwargs)

    if failure in {"export", "interrupt"}:
        monkeypatch.setattr(calendar_images, "export_table_png", fail_export)
    elif failure.startswith("slack_"):
        settings.update(q_image_posting_enabled=True, q_image_posting_channel="TEST_CHANNEL", bot_token="test-token")

        def post(*args, **kwargs):
            if state.lock_owner == "cleanup":
                raise calendar_images.CalendarSlackPostError(safe_to_discard=failure == "slack_rejected")

        monkeypatch.setattr(calendar_images, "post_calendar_to_slack", post)
    else:
        state.fail_commit_for = "cleanup"
    before = deepcopy(settings)
    with ThreadPoolExecutor(max_workers=1) as executor:
        attempted = executor.submit(run, "cleanup", True)
        if failure == "interrupt":
            with pytest.raises(KeyboardInterrupt):
                attempted.result(timeout=5)
        else:
            attempted.result(timeout=5)
        assert state.lock_owner is None
        assert settings == before
        executor.submit(run, "refresh", True).result(timeout=5)
    assert state.lock_owner is None
    assert state.files.get("/mnt/calendar-images/1-current.png") == "refresh"
    assert f"/mnt/calendar-images/{settings['calendar_image_current']}" in state.files


@pytest.mark.parametrize("delay_seconds", [3600, 3601, 86401])
@pytest.mark.parametrize("change_source", ["event", "q"])
def test_delayed_hourly_run_rebuilds_stale_image(calendar_generation, delay_seconds, change_source):
    run, row, settings, _ = calendar_generation
    baseline_time = datetime(2026, 9, 30, 10)
    control = row("Control AO", baseline_time - timedelta(hours=1))
    baseline = run([control], baseline_time)
    assert len(baseline) == 1
    assert "One-time AO" not in baseline[0][1].to_string()
    baseline_image = settings["calendar_image_current"]

    changed_at = baseline_time + timedelta(seconds=1)
    event = row(
        "One-time AO",
        changed_at if change_source == "event" else baseline_time - timedelta(hours=1),
        changed_at if change_source == "q" else None,
    )
    next_run = changed_at + timedelta(seconds=delay_seconds)
    regenerated = run([control, event], next_run)
    assert len(regenerated) == 1
    assert "One-time AO" in regenerated[0][1].to_string()
    assert "0530" in regenerated[0][1].to_string()
    assert settings["calendar_image_current"] != baseline_image
    assert image_metadata(settings, next_run)[0] == next_run.replace(tzinfo=UTC)

    # An unchanged week does not keep rebuilding, even on the next hourly run.
    rebuilt_image = settings["calendar_image_current"]
    assert run([control, event], next_run + timedelta(hours=1)) == []
    assert settings["calendar_image_current"] == rebuilt_image
    assert image_metadata(settings, next_run)[0] == next_run.replace(tzinfo=UTC)
    assert len(run([control, event], next_run + timedelta(hours=1), force=True)) == 1


def test_region_id_is_bound_for_initial_and_cleanup_calendar_reads(calendar_generation):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    settings["calendar_image_current"] = "1-current-abcdefghij.png"

    query = session.query.return_value
    bound_regions = []

    def bind_region(**params):
        assert params == {calendar_images.CALENDAR_REGION_BIND_PARAMETER: 1}
        bound_regions.append(params[calendar_images.CALENDAR_REGION_BIND_PARAMETER])
        return query

    query.params.side_effect = bind_region
    assert len(run([row("AO", now - timedelta(days=1))], now)) == 1
    # The legacy filename queues cleanup, which performs an initial locked read
    # and a cleanup reread after reacquiring the lock.
    assert bound_regions == [1, 1]


def test_complete_production_calendar_query_compiles_with_isolated_region_bindings():
    from sqlalchemy import Integer, bindparam, create_mock_engine
    from sqlalchemy.orm import Session

    engine = create_mock_engine("postgresql+psycopg2://", lambda *args, **kwargs: None)
    week_start = date(2026, 10, 1)
    with Session(engine) as session:
        query, region_org = calendar_images._build_calendar_query(session, week_start, week_start + timedelta(weeks=3))

        for region_id in (7, 19):
            compiled = (
                query.filter(region_org.id == bindparam("calendar_outer_region_id", type_=Integer))
                .params(
                    **{
                        calendar_images.CALENDAR_REGION_BIND_PARAMETER: region_id,
                        "calendar_outer_region_id": region_id,
                    }
                )
                .statement.compile(dialect=engine.dialect)
            )
            sql = str(compiled)
            assert sql.count("parent_id = %(calendar_region_id)s") == 2
            assert "id = %(calendar_outer_region_id)s" in sql
            assert compiled.params[calendar_images.CALENDAR_REGION_BIND_PARAMETER] == region_id
            assert compiled.params["calendar_outer_region_id"] == region_id
            assert compiled.binds[calendar_images.CALENDAR_REGION_BIND_PARAMETER].type.python_type is int


def test_legacy_image_without_metadata_rebuilds_once(calendar_generation, monkeypatch):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    legacy = "1-current-abcdefghij.png"
    settings["calendar_image_current"] = legacy
    remove = MagicMock()
    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    rows = [row("One-time AO", now - timedelta(days=2))]
    assert len(run(rows, now)) == 1
    assert image_metadata(settings, now)[0] == now.replace(tzinfo=UTC)
    remove.assert_called_once_with(f"/mnt/calendar-images/{legacy}")
    assert run(rows, now + timedelta(hours=1)) == []


def test_calendar_table_html_escapes_user_names(calendar_generation, monkeypatch):
    run, row, _, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    rendered = []
    monkeypatch.setattr(calendar_images, "export_table_png", lambda style, filename: rendered.append(style.to_html()))
    q_name = '<img src="http://169.254.169.254/latest">'
    ao_name = "<b>Spoofed AO</b>"
    run([row(ao_name, now - timedelta(days=2), q_name=q_name)], now)
    assert len(rendered) == 1
    html = rendered[0]
    assert "&lt;img src=&#34;http://169.254.169.254/latest&#34;&gt;" in html
    assert "&lt;b&gt;Spoofed AO&lt;/b&gt;" in html
    assert "<img" not in html
    assert "<b>" not in html


def test_calendar_table_html_escapes_column_headers():
    df = pd.DataFrame({"<i>Mon</i>": ["x"]})
    styles = [{"selector": "th", "props": []}]
    color_dicts = {"region": {}, "nation_not_black": {}, "nation_black": {}, "generic": {}}

    html = calendar_images._style_calendar_table(df, styles, color_dicts).to_html()

    assert "&lt;i&gt;Mon&lt;/i&gt;" in html
    assert "<i>" not in html


def test_settings_update_does_not_print_region_secrets(calendar_generation, capsys):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    secrets = {
        "bot_token": "xoxb-secret-bot-token",
        "email_password": "secret-smtp-password",
        "downrange_invite_link": "https://join.slack.com/t/secret-invite",
        "email_to": "secret-to@example.com",
        "email_user": "secret-user@example.com",
    }
    settings.update(secrets)
    assert len(run([row("One-time AO", now - timedelta(days=2))], now)) == 1
    assert settings["bot_token"] == secrets["bot_token"]
    output = capsys.readouterr()
    for value in secrets.values():
        assert value not in output.out
        assert value not in output.err


def test_failed_export_keeps_previous_filename_and_metadata(calendar_generation, monkeypatch):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    existing = v1_filename()
    settings["calendar_image_current"] = existing

    fail_export = MagicMock(side_effect=RuntimeError("Export failed"))
    monkeypatch.setattr(calendar_images, "export_table_png", fail_export)
    assert run([row("One-time AO", now + timedelta(seconds=1))], now + timedelta(hours=2)) == []
    fail_export.assert_called_once()
    assert settings["calendar_image_current"] == existing
    assert image_metadata(settings, now)[0] == now.replace(tzinfo=UTC)


def test_changes_during_rendering_remain_pending(calendar_generation, monkeypatch):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10, 0, 0, 123456)
    rows = [row("One-time AO", now - timedelta(hours=2))]
    real_export = calendar_images.export_table_png
    query_clock = calendar_images.datetime

    class ExportCompletionClock(datetime):
        @classmethod
        def now(cls, tz=None):
            completed_at = now + timedelta(seconds=30)
            if tz is None:
                return completed_at
            return pytz.UTC.localize(completed_at).astimezone(tz)

    def export_with_change(*args, **kwargs):
        real_export(*args, **kwargs)
        rows[0] = row("One-time AO", now + timedelta(seconds=1))
        monkeypatch.setattr(calendar_images, "datetime", ExportCompletionClock)

    monkeypatch.setattr(calendar_images, "export_table_png", export_with_change)
    assert len(run(rows, now)) == 1
    assert image_metadata(settings, now)[0] == now.replace(tzinfo=UTC)
    monkeypatch.setattr(calendar_images, "datetime", query_clock)
    monkeypatch.setattr(calendar_images, "export_table_png", real_export)
    assert len(run(rows, now + timedelta(hours=2))) == 1


@pytest.mark.parametrize("filename", INVALID_FILENAMES)
def test_invalid_filename_regenerates_without_crashing_or_deletion(calendar_generation, monkeypatch, filename):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    settings["calendar_image_current"] = filename
    remove = MagicMock()
    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    assert len(run([row("One-time AO", now - timedelta(days=2))], now)) == 1
    assert image_metadata(settings, now)[0] == now.replace(tzinfo=UTC)
    remove.assert_not_called()
    assert run([row("One-time AO", now - timedelta(days=2))], now + timedelta(hours=1)) == []


@pytest.mark.parametrize("updated", [datetime(2026, 9, 30, 10), datetime(2026, 9, 30, 10, tzinfo=UTC)])
def test_filename_timestamp_compares_utc_database_timestamps(updated):
    query_start = datetime(2026, 9, 30, 11, tzinfo=UTC)
    args = (query_start, "a" * 64)
    assert not calendar_images.calendar_image_is_stale(v1_filename(), 1, "current", updated, *args)
    assert not calendar_images.calendar_image_is_stale(
        v1_filename(), 1, "current", updated - timedelta(seconds=1), *args
    )
    assert calendar_images.calendar_image_is_stale(v1_filename(), 1, "current", updated + timedelta(seconds=1), *args)
    assert calendar_images.calendar_image_is_stale(v1_filename(), 1, "current", updated, query_start, "b" * 64)


def test_generated_settings_refresh_region_cache(calendar_generation, monkeypatch):
    from utilities import helper_functions

    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    settings["calendar_weeks_shown"] = 3
    cache = {}
    monkeypatch.setattr(helper_functions, "REGION_RECORDS", cache)
    monkeypatch.setattr(
        helper_functions.DbManager,
        "find_records",
        lambda *args, **kwargs: [SimpleNamespace(settings=settings, team_id=settings["team_id"])],
    )
    monkeypatch.setattr(calendar_images, "update_local_region_records", helper_functions.update_local_region_records)
    rows = [row("AO", now, start_date=date(2026, 10, 1) + timedelta(weeks=i)) for i in range(3)]
    assert len(run(rows, now)) == 3
    region = cache[settings["team_id"]]
    assert {key for key in settings if key.startswith("calendar_image_")} == {
        "calendar_image_current",
        "calendar_image_next",
        "calendar_image_third",
    }
    for week in ("current", "next", "third"):
        assert getattr(region, f"calendar_image_{week}") == settings[f"calendar_image_{week}"]
        assert image_metadata(settings, now, week)[0] == now.replace(tzinfo=UTC)
        assert not hasattr(region, f"calendar_image_{week}_generated_at")
        assert not hasattr(region, f"calendar_image_{week}_fingerprint")


@pytest.mark.parametrize("num_weeks,removed_weeks", [(1, ["next", "third"]), (2, ["third"])])
def test_stale_week_cleanup_removes_filename_with_metadata(monkeypatch, num_weeks, removed_weeks):
    removed = []
    monkeypatch.setattr(calendar_images.storage.os, "remove", removed.append)
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", "f3_staging")
    settings = {}
    for week in ("current", "next", "third"):
        settings[f"calendar_image_{week}"] = v1_filename(week=week)
    assert calendar_images.remove_stale_week_images(settings, 1, num_weeks)
    for index, week in enumerate(("current", "next", "third")):
        assert (f"calendar_image_{week}" in settings) == (index < num_weeks)
    assert removed == [f"/mnt/calendar-images/{v1_filename(week=week)}" for week in removed_weeks]


def test_local_development_exports_to_mount_and_removes_replaced_image_after_commit(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    monkeypatch.setattr(calendar_images, "LOCAL_DEVELOPMENT", True)
    now = datetime(2026, 9, 30, 10)
    rows = [row("AO", now - timedelta(days=1))]
    [(path, _)] = run(rows, now)
    old = settings["calendar_image_current"]
    assert path == f"/mnt/calendar-images/{old}"

    removed = []

    def remove(path):
        assert session.commit.call_count == 2
        removed.append(path)

    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    # LOCAL_DEVELOPMENT regenerates on every run, without force.
    run(rows, now + timedelta(hours=1))

    assert settings["calendar_image_current"] != old
    assert removed == [f"/mnt/calendar-images/{old}"]


def test_emulator_uploads_copies_and_deletes_calendar_images_over_http(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    monkeypatch.setenv("GCS_EMULATOR_HOST", "localhost:9023")
    monkeypatch.setenv("SLACKBOT_ENV", "production")
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", "f3_prod")
    calls = []

    def export(style, filename, **kwargs):
        with open(filename, "wb") as f:
            f.write(b"png bytes")

    def respond(method):
        def call(url, **kwargs):
            calls.append((method, url, kwargs))
            response = calendar_images.storage.requests.Response()
            response.status_code = 200
            return response

        return call

    monkeypatch.setattr(calendar_images, "export_table_png", export)
    monkeypatch.setattr(calendar_images.storage.requests, "post", respond("POST"))
    monkeypatch.setattr(calendar_images.storage.requests, "delete", respond("DELETE"))
    objects = "http://localhost:9023/storage/v1/b/f3nation-calendar-images/o"
    now = datetime(2026, 9, 30, 10)

    run([row("AO", now - timedelta(days=1))], now)

    first = settings["calendar_image_current"]
    posts = [(url, kwargs) for method, url, kwargs in calls if method == "POST"]
    [(upload_url, upload), (copy_url, _)] = posts
    assert upload_url == "http://localhost:9023/upload/storage/v1/b/f3nation-calendar-images/o"
    assert upload["params"]["name"] == first
    assert upload["headers"] == {"Content-Type": "image/png"}
    assert upload["data"] == b"png bytes"
    assert copy_url == f"{objects}/{first}/copyTo/b/f3nation-calendar-images/o/1-current.png"

    calls.clear()
    run([row("AO renamed", now)], now + timedelta(hours=1))

    assert settings["calendar_image_current"] != first
    assert f"{objects}/{first}" in [url for method, url, _ in calls if method == "DELETE"]


@pytest.mark.parametrize("remaining", ["control", "empty", "q_removed", "moved", "ao_renamed", "ao_description"])
def test_content_changes_invalidate_images_even_with_old_timestamps(calendar_generation, remaining):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    old = now - timedelta(days=1)
    control = row("Control", old)
    event = row("Event", old, old, q_name="Q One")
    assert len(run([control, event], now)) == 1
    before = deepcopy(settings)
    changed = {
        "control": [control],
        "empty": [],
        "q_removed": [control, row("Event", old)],
        "moved": [control, row("Event", old, start_date=date(2026, 10, 8))],
        "ao_renamed": [control, row("Renamed", old, old, q_name="Q One")],
        "ao_description": [control, row("Event", old, old, q_name="Q One", ao_description="New description")],
    }[remaining]
    regenerated = run(changed, now + timedelta(hours=1))
    if remaining == "empty":
        assert regenerated == []
        assert not any(key.startswith("calendar_image_current") for key in settings)
    else:
        assert len(regenerated) == 1
        assert settings["calendar_image_current"] != before["calendar_image_current"]
        assert image_metadata(settings, now + timedelta(hours=1))[1] != image_metadata(before, now)[1]
    assert session.commit.call_count == 2
    assert run(changed, now + timedelta(hours=2)) == []


@pytest.mark.parametrize("changed_index", [0, 1, 2])
def test_three_weeks_only_changed_week_is_persisted(calendar_generation, changed_index):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    settings["calendar_weeks_shown"] = 3
    rows = [row("AO", now - timedelta(days=1), start_date=date(2026, 10, 1) + timedelta(weeks=i)) for i in range(3)]
    assert len(run(rows, now)) == 3
    before = deepcopy(settings)
    rows[changed_index] = row(
        "Changed", now + timedelta(seconds=1), start_date=date(2026, 10, 1) + timedelta(weeks=changed_index)
    )
    assert len(run(rows, now + timedelta(hours=1))) == 1
    for index, week in enumerate(("current", "next", "third")):
        assert (settings[f"calendar_image_{week}"] != before[f"calendar_image_{week}"]) == (index == changed_index)
        expected_time = now + timedelta(hours=1) if index == changed_index else now
        assert image_metadata(settings, now + timedelta(hours=1), week)[0] == expected_time.replace(tzinfo=UTC)


@pytest.mark.parametrize("source_index,target_index", [(0, 1), (1, 2), (2, 0)])
def test_moving_last_event_cleans_source_and_refreshes_only_destination(
    calendar_generation, source_index, target_index
):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    old = now - timedelta(days=1)
    settings["calendar_weeks_shown"] = 3
    rows = [row(f"AO {i}", old, start_date=date(2026, 10, 1) + timedelta(weeks=i)) for i in range(3)]
    assert len(run(rows, now)) == 3
    before = deepcopy(settings)
    rows[source_index] = row(f"AO {source_index}", old, start_date=date(2026, 10, 1) + timedelta(weeks=target_index))
    assert len(run(rows, now + timedelta(hours=1))) == 1
    for index, week in enumerate(("current", "next", "third")):
        key = f"calendar_image_{week}"
        if index == source_index:
            assert key not in settings
        elif index == target_index:
            assert settings[key] != before[key]
            assert image_metadata(settings, now + timedelta(hours=1), week)[1] != image_metadata(before, now, week)[1]
        else:
            assert settings[key] == before[key]
    assert run(rows, now + timedelta(hours=2)) == []


@pytest.mark.parametrize("grouping", ["ao", "location"])
def test_legacy_empty_displayed_week_is_removed(calendar_generation, grouping):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    settings.update(
        calendar_weeks_shown=2,
        calendar_group_by_option=grouping,
        calendar_image_next="1-next-abcdefghij.png",
    )
    assert len(run([row("AO", now - timedelta(days=1))], now)) == 1
    assert not any(key.startswith("calendar_image_next") for key in settings)
    assert run([row("AO", now - timedelta(days=1))], now + timedelta(hours=1)) == []


@pytest.mark.parametrize("schema", ["f3_staging", "f3_prod"])
@pytest.mark.parametrize("force", [False, True])
def test_empty_region_without_images_is_unchanged(calendar_generation, monkeypatch, force, schema):
    run, _, settings, session = calendar_generation
    settings["calendar_weeks_shown"] = 3
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", schema)
    before = deepcopy(settings)
    assert run([], datetime(2026, 9, 30, 10), force=force) == []
    assert settings == before
    session.query.return_value.update.assert_not_called()
    session.commit.assert_not_called()


@pytest.mark.parametrize("schema", ["f3_staging", "f3_prod"])
@pytest.mark.parametrize("filename", INVALID_FILENAMES)
def test_empty_week_never_deletes_unrecognized_backing_files(calendar_generation, monkeypatch, schema, filename):
    run, _, settings, session = calendar_generation
    settings["calendar_image_current"] = filename
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", schema)

    def remove(path):
        assert session.commit.call_count == 1
        assert "calendar_image_current" not in settings
        assert path in {f"/mnt/calendar-images/1-{week}.png" for week in ("current", "next", "third")}

    remove_mock = MagicMock(side_effect=remove)
    monkeypatch.setattr(calendar_images.storage.os, "remove", remove_mock)
    assert run([], datetime(2026, 9, 30, 10)) == []
    assert "calendar_image_current" not in settings
    session.commit.assert_called_once()
    if schema == "f3_prod":
        assert {call.args[0] for call in remove_mock.call_args_list} == {
            f"/mnt/calendar-images/1-{week}.png" for week in ("current", "next", "third")
        }
        assert remove_mock.call_count == 3
    else:
        remove_mock.assert_not_called()


def test_missing_empty_weeks_do_not_create_images(calendar_generation):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    settings["calendar_weeks_shown"] = 3
    assert len(run([row("AO", now - timedelta(days=1))], now)) == 1
    assert not any(key.startswith(("calendar_image_next", "calendar_image_third")) for key in settings)


@pytest.mark.parametrize("schema", ["f3_staging", "f3_prod"])
@pytest.mark.parametrize("filename", ["1-third-abcdefghij.png", v1_filename(week="third")])
def test_empty_region_still_cleans_up_hidden_weeks(calendar_generation, monkeypatch, schema, filename):
    run, _, settings, session = calendar_generation
    settings.update(
        calendar_image_third=filename,
        q_image_posting_enabled=True,
        q_image_posting_channel="TEST_CHANNEL",
        bot_token="test-token",
    )
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", schema)

    def remove(path):
        assert session.commit.call_count == 1
        assert "calendar_image_third" not in settings

    remove_mock = MagicMock(side_effect=remove)
    monkeypatch.setattr(calendar_images.storage.os, "remove", remove_mock)
    post = MagicMock()
    monkeypatch.setattr(calendar_images, "post_calendar_to_slack", post)
    assert run([], datetime(2026, 9, 30, 10)) == []
    assert not any(key.startswith("calendar_image_") for key in settings)
    session.commit.assert_called_once()
    post.assert_called_once()
    remove_mock.assert_any_call(f"/mnt/calendar-images/{filename}")
    if schema == "f3_prod":
        for week in ("current", "next", "third"):
            remove_mock.assert_any_call(f"/mnt/calendar-images/1-{week}.png")
    assert remove_mock.call_count == (4 if schema == "f3_prod" else 1)


@pytest.mark.parametrize("schema", ["f3_staging", "f3_prod"])
@pytest.mark.parametrize("commit_fails", [False, True])
def test_last_event_removal_refreshes_post_and_defers_deletion(calendar_generation, monkeypatch, schema, commit_fails):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    run([row("AO", now - timedelta(days=1))], now)
    settings.update(q_image_posting_enabled=True, q_image_posting_channel="TEST_CHANNEL", bot_token="test-token")
    before = deepcopy(settings)
    old_image = settings["calendar_image_current"]
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", schema)

    def post(updated_settings, *args, **kwargs):
        assert not any(key.startswith("calendar_image_current") for key in updated_settings)

    post_mock = MagicMock(side_effect=post)
    monkeypatch.setattr(calendar_images, "post_calendar_to_slack", post_mock)

    def remove(path):
        assert session.commit.call_count == 2
        assert "calendar_image_current" not in settings

    remove_mock = MagicMock(side_effect=remove)
    monkeypatch.setattr(calendar_images.storage.os, "remove", remove_mock)
    if commit_fails:
        session.commit.side_effect = RuntimeError("commit failed")
    assert run([], now + timedelta(hours=1)) == []
    post_mock.assert_called_once()
    if commit_fails:
        assert settings == before
        remove_mock.assert_not_called()
        session.rollback.assert_called_once()
    else:
        assert not any(key.startswith("calendar_image_current") for key in settings)
        remove_mock.assert_any_call(f"/mnt/calendar-images/{old_image}")
        if schema == "f3_prod":
            for week in ("current", "next", "third"):
                remove_mock.assert_any_call(f"/mnt/calendar-images/1-{week}.png")
        assert remove_mock.call_count == (4 if schema == "f3_prod" else 1)


def test_slack_api_error_without_response_is_ambiguous():
    error = SlackApiError("No response received", response=None)
    assert calendar_images._slack_attempt_was_rejected(error) is False


@pytest.mark.parametrize("outcome", ["update", "fallback", "both_fail", "initial_fail"])
@pytest.mark.parametrize("failure_mode", ["exception", "not_ok"])
@pytest.mark.parametrize("change", ["empty", "replacement"])
def test_slack_posting_controls_calendar_persistence_and_deletion(
    calendar_generation, monkeypatch, outcome, failure_mode, change
):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    run([row("Original AO", now - timedelta(days=1))], now)
    old_backing = settings["calendar_image_current"]
    settings.update(q_image_posting_enabled=True, q_image_posting_channel="TEST_CHANNEL", bot_token="test-token")
    if outcome != "initial_fail":
        settings["q_image_posting_ts"] = "old-ts"
    before = deepcopy(settings)
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", "f3_prod")
    copy = MagicMock()
    monkeypatch.setattr(calendar_images.storage.shutil, "copyfile", copy)
    client = MagicMock()
    client.chat_update.return_value = {"ok": True}
    client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}

    def fail(method):
        if failure_mode == "exception":
            method.side_effect = RuntimeError("Slack API failed")
        else:
            method.return_value = {"ok": False, "error": "test_failure"}

    if outcome in {"fallback", "both_fail"}:
        fail(client.chat_update)
    failed = outcome in {"both_fail", "initial_fail"}
    if failed:
        fail(client.chat_postMessage)
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *args, **kwargs: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda settings, session=None: [])

    def remove(path):
        if session.commit.call_count == 1:
            assert failed
            assert settings == before
            assert path != f"/mnt/calendar-images/{old_backing}"
        else:
            assert session.commit.call_count == 2
            assert settings != before

    remove_mock = MagicMock(side_effect=remove)
    monkeypatch.setattr(calendar_images.storage.os, "remove", remove_mock)
    changed_rows = [] if change == "empty" else [row("Changed AO", now - timedelta(days=1))]
    exports = run(changed_rows, now + timedelta(hours=1))
    assert len(exports) == (1 if change == "replacement" else 0)
    assert copy.call_count == (1 if change == "replacement" else 0)
    assert client.chat_update.call_count == (0 if outcome == "initial_fail" else 1)
    assert client.chat_postMessage.call_count == (0 if outcome == "update" else 1)
    if failed:
        assert settings == before
        assert session.query.return_value.update.call_count == 1
        assert session.commit.call_count == 1
        session.rollback.assert_called_once()
        expected_cleanup = [path for path, _ in exports] if failure_mode == "not_ok" else []
        assert [call.args[0] for call in remove_mock.call_args_list] == expected_cleanup
        remove_mock.reset_mock()
        # The persisted old snapshot makes the next scheduled run retry naturally.
        client.chat_update.side_effect = None
        client.chat_update.return_value = {"ok": True}
        client.chat_postMessage.side_effect = None
        client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}
        client.reset_mock()
        retry_exports = run(changed_rows, now + timedelta(hours=2))
        assert len(retry_exports) == (1 if change == "replacement" else 0)
        assert client.chat_update.call_count == (0 if outcome == "initial_fail" else 1)
        assert client.chat_postMessage.call_count == (1 if outcome == "initial_fail" else 0)
    else:
        session.rollback.assert_not_called()
    assert session.query.return_value.update.call_count == 2
    assert session.commit.call_count == 2
    assert settings.get("calendar_image_current") != old_backing
    assert settings["q_image_posting_ts"] == ("new-ts" if outcome in {"fallback", "initial_fail"} else "old-ts")
    remove_mock.assert_any_call(f"/mnt/calendar-images/{old_backing}")
    if change == "empty":
        assert "calendar_image_current" not in settings
        remove_mock.assert_any_call("/mnt/calendar-images/1-current.png")
    else:
        assert settings["calendar_image_current"] == (retry_exports if failed else exports)[0][0].split("/")[-1]
        assert all(call.args[0] != "/mnt/calendar-images/1-current.png" for call in remove_mock.call_args_list)


@pytest.mark.parametrize("schema", ["f3_staging", "f3_prod"])
@pytest.mark.parametrize("num_weeks", [1, 3])
@pytest.mark.parametrize(
    "failure",
    [
        "initial_rejected",
        "initial_timeout",
        "both_rejected",
        "update_timeout_post_rejected",
        "update_rejected_post_timeout",
        "update_timeout_post_success",
        "sdk_rejected",
        "sdk_unknown",
        "commit",
    ],
)
def test_new_backing_cleanup_only_for_failed_slack_post(calendar_generation, monkeypatch, schema, num_weeks, failure):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    settings["calendar_weeks_shown"] = num_weeks
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", schema)
    files = set()
    export = calendar_images.export_table_png

    def write_export(style, filename, **kwargs):
        export(style, filename, **kwargs)
        files.add(filename)

    monkeypatch.setattr(calendar_images, "export_table_png", write_export)
    copy = MagicMock(side_effect=lambda source, destination: files.add(destination))
    monkeypatch.setattr(calendar_images.storage.shutil, "copyfile", copy)

    def remove(path):
        if path not in files:
            raise FileNotFoundError(path)
        files.remove(path)

    remove_mock = MagicMock(side_effect=remove)
    monkeypatch.setattr(calendar_images.storage.os, "remove", remove_mock)
    rows = [
        row(f"AO {i}", now - timedelta(days=1), start_date=date(2026, 10, 1) + timedelta(weeks=i))
        for i in range(num_weeks)
    ]
    old_paths = {path for path, _ in run(rows, now)}
    settings.update(
        q_image_posting_enabled=True,
        q_image_posting_channel="TEST_CHANNEL",
        bot_token="test-token",
        q_image_posting_ts="old-ts",
    )
    initial_post = failure in {"initial_rejected", "initial_timeout", "sdk_unknown"}
    if initial_post:
        settings.pop("q_image_posting_ts")
    before = deepcopy(settings)
    prior_files = files.copy()
    remove_mock.reset_mock()
    copy.reset_mock()
    client = MagicMock()
    client.chat_update.return_value = {"ok": True}
    client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *args, **kwargs: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda settings, session=None: [])
    if failure in {"both_rejected", "update_rejected_post_timeout"}:
        client.chat_update.return_value = {"ok": False}
    elif failure in {"update_timeout_post_rejected", "update_timeout_post_success"}:
        client.chat_update.side_effect = TimeoutError("Slack update timed out")
    if failure in {"initial_rejected", "both_rejected", "update_timeout_post_rejected"}:
        client.chat_postMessage.return_value = {"ok": False}
    elif failure in {"initial_timeout", "update_rejected_post_timeout"}:
        client.chat_postMessage.side_effect = TimeoutError("Slack post timed out")
    if failure == "sdk_rejected":
        client.chat_update.side_effect = SlackApiError("Slack rejected update", {"ok": False})
        client.chat_postMessage.side_effect = SlackApiError("Slack rejected post", {"ok": False})
    elif failure == "sdk_unknown":
        client.chat_postMessage.side_effect = SlackApiError("Unknown response", {"error": "unknown"})
    elif failure == "commit":
        session.commit.side_effect = RuntimeError("DB commit failed")
    changed_rows = [
        row(f"Changed AO {i}", now - timedelta(days=1), start_date=date(2026, 10, 1) + timedelta(weeks=i))
        for i in range(num_weeks)
    ]
    new_paths = {path for path, _ in run(changed_rows, now + timedelta(hours=1))}
    assert len(new_paths) == num_weeks
    assert new_paths.isdisjoint(old_paths)
    assert copy.call_count == (num_weeks if schema == "f3_prod" else 0)
    if failure == "update_timeout_post_success":
        client.chat_update.assert_called_once()
        client.chat_postMessage.assert_called_once()
        assert session.commit.call_count == 2
        assert settings["q_image_posting_ts"] == "new-ts"
        assert new_paths <= files
        assert not old_paths & files
        session.rollback.assert_not_called()
        return
    assert settings == before
    assert old_paths <= files
    session.rollback.assert_called_once()
    assert client.chat_update.call_count == (0 if initial_post else 1)
    if failure != "commit":
        client.chat_postMessage.assert_called_once()
        cleanup_allowed = failure in {"initial_rejected", "both_rejected", "sdk_rejected"}
        assert {call.args[0] for call in remove_mock.call_args_list} == (new_paths if cleanup_allowed else set())
        assert remove_mock.call_count == (num_weeks if cleanup_allowed else 0)
        assert files == (prior_files if cleanup_allowed else prior_files | new_paths)
        assert session.query.return_value.update.call_count == 1
        assert session.commit.call_count == 1
        client.chat_update.side_effect = None
        client.chat_update.return_value = {"ok": True}
        client.chat_postMessage.side_effect = None
        client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}
        retry_paths = {path for path, _ in run(changed_rows, now + timedelta(hours=2))}
        assert len(retry_paths) == num_weeks
        assert retry_paths <= files
        assert not files & old_paths
        assert (new_paths <= files) == (not cleanup_allowed)
        assert session.commit.call_count == 2
    else:
        client.chat_postMessage.assert_not_called()
        urls = [
            block.image_url for block in client.chat_update.call_args.kwargs["blocks"] if hasattr(block, "image_url")
        ]
        assert {url.rsplit("/", 1)[-1] for url in urls} == {path.rsplit("/", 1)[-1] for path in new_paths}
        assert files == prior_files | new_paths
        remove_mock.assert_not_called()
        assert session.query.return_value.update.call_count == 2
        assert session.commit.call_count == 2


def test_failed_slack_post_does_not_delete_export_matching_a_persisted_filename(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    rows = [row("AO", now - timedelta(days=1))]
    run(rows, now)
    existing = settings["calendar_image_current"]
    settings.update(q_image_posting_enabled=True, q_image_posting_channel="TEST_CHANNEL", bot_token="test-token")
    before = deepcopy(settings)
    nonce = existing.rsplit("-", 1)[-1].removesuffix(".png")
    monkeypatch.setattr(calendar_images.random, "choices", lambda alphabet, k: list(nonce))
    monkeypatch.setattr(
        calendar_images,
        "post_calendar_to_slack",
        MagicMock(side_effect=calendar_images.CalendarSlackPostError(safe_to_discard=True)),
    )
    remove = MagicMock()
    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    exports = run(rows, now, force=True)
    assert exports[0][0] == f"/mnt/calendar-images/{existing}"
    assert settings == before
    remove.assert_not_called()
    assert session.commit.call_count == 1
    session.rollback.assert_called_once()


@pytest.mark.parametrize("week_index", [0, 1, 2])
@pytest.mark.parametrize("other_week_has_events", [False, True])
def test_failed_stable_deletion_retries_without_settings_write_or_slack_post(
    calendar_generation, monkeypatch, week_index, other_week_has_events
):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    week = ("current", "next", "third")[week_index]
    settings["calendar_weeks_shown"] = 3
    rows = [row("Removed AO", now - timedelta(days=1), start_date=date(2026, 10, 1) + timedelta(weeks=week_index))]
    remaining = []
    if other_week_has_events:
        remaining = [
            row(
                "Remaining AO",
                now - timedelta(days=1),
                start_date=date(2026, 10, 1) + timedelta(weeks=(week_index + 1) % 3),
            )
        ]
    run(rows + remaining, now)
    old_backing = settings[f"calendar_image_{week}"]
    settings.update(q_image_posting_enabled=True, q_image_posting_channel="TEST_CHANNEL", bot_token="test-token")
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", "f3_prod")
    post = MagicMock()
    monkeypatch.setattr(calendar_images, "post_calendar_to_slack", post)
    stable_path = f"/mnt/calendar-images/1-{week}.png"
    files = {stable_path, f"/mnt/calendar-images/{old_backing}"}
    stable_attempts = 0

    def remove(path):
        nonlocal stable_attempts
        assert session.commit.call_count == 2
        assert f"calendar_image_{week}" not in settings
        if path == stable_path:
            stable_attempts += 1
            if stable_attempts == 1:
                raise OSError("temporary stable-file deletion failure")
        if path not in files:
            raise FileNotFoundError(path)
        files.remove(path)

    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    assert run(remaining, now + timedelta(hours=1)) == []
    assert stable_attempts == 1
    assert files == {stable_path}
    post.assert_called_once()
    assert session.query.return_value.update.call_count == 2
    committed = deepcopy(settings)
    assert run(remaining, now + timedelta(hours=2)) == []
    assert stable_attempts == 2
    assert files == set()
    assert settings == committed
    assert session.query.return_value.update.call_count == 2
    assert session.commit.call_count == 2
    post.assert_called_once()
    assert run(remaining, now + timedelta(hours=3)) == []
    assert session.query.return_value.update.call_count == 2
    assert session.commit.call_count == 2
    post.assert_called_once()
    session.rollback.assert_not_called()


def test_persistence_fixture_consumes_updates_on_commit_and_rollback(calendar_generation):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    run([row("AO", now - timedelta(days=1))], now)
    with pytest.raises(AssertionError, match="settings UPDATE must precede commit"):
        session.commit()
    session.query.return_value.update({"settings": deepcopy(settings)})
    session.rollback()
    with pytest.raises(AssertionError, match="settings UPDATE must precede commit"):
        session.commit()


@pytest.mark.parametrize("missing_operation", ["update", "commit"])
def test_settings_require_a_new_update_and_commit_each_run(calendar_generation, missing_operation):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    rows = [row("AO", now - timedelta(days=1))]
    run(rows, now)
    before = deepcopy(settings)
    if missing_operation == "update":
        session.query.return_value.update.side_effect = lambda payload: None
    else:
        session.commit.side_effect = lambda: None
    assert len(run(rows, now + timedelta(hours=1), force=True)) == 1
    assert settings == before
    if missing_operation == "update":
        session.rollback.assert_called_once()


@pytest.mark.parametrize("schema", ["f3_staging", "f3_prod"])
@pytest.mark.parametrize("failure", ["later_export", "commit"])
def test_failure_preserves_all_persisted_images_and_rolls_back(calendar_generation, monkeypatch, failure, schema):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    settings["calendar_weeks_shown"] = 2
    rows = [row("AO", now - timedelta(days=1), start_date=date(2026, 10, 1) + timedelta(weeks=i)) for i in range(2)]
    run(rows, now)
    before = deepcopy(settings)
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", schema)
    copyfile = MagicMock()
    monkeypatch.setattr(calendar_images.storage.shutil, "copyfile", copyfile)
    remove = MagicMock()
    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    if failure == "later_export":
        original = calendar_images.export_table_png

        def export(style, filename, **kwargs):
            if "-next-" in filename:
                raise RuntimeError("later week failed")
            original(style, filename, **kwargs)

        monkeypatch.setattr(calendar_images, "export_table_png", export)
    else:
        session.commit.side_effect = RuntimeError("commit failed")
    run(rows, now + timedelta(hours=1), force=True)
    assert settings == before
    session.rollback.assert_called_once()
    remove.assert_not_called()
    if schema == "f3_prod":
        assert copyfile.call_count == (1 if failure == "later_export" else 2)
    else:
        copyfile.assert_not_called()


def test_old_images_deleted_only_after_commit(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    rows = [row("AO", now - timedelta(days=1))]
    run(rows, now)
    old = settings["calendar_image_current"]

    def remove(path):
        assert session.commit.call_count == 2
        assert settings["calendar_image_current"] != old
        assert path.endswith(old)

    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    run(rows, now + timedelta(hours=1), force=True)


@pytest.mark.parametrize("copy_fails", [False, True])
def test_production_stable_copy_precedes_commit_and_failure_aborts_region(calendar_generation, monkeypatch, copy_fails):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    rows = [row("AO", now - timedelta(days=1))]
    run(rows, now)
    before = deepcopy(settings)
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", "f3_prod")

    def copy(source, destination):
        assert session.commit.call_count == 1
        assert settings == before
        assert destination == "/mnt/calendar-images/1-current.png"
        if copy_fails:
            raise OSError("stable copy failed")

    copy_mock = MagicMock(side_effect=copy)
    monkeypatch.setattr(calendar_images.storage.shutil, "copyfile", copy_mock)
    remove = MagicMock()
    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    run(rows, now + timedelta(hours=1), force=True)
    copy_mock.assert_called_once()
    if copy_fails:
        assert settings == before
        assert session.commit.call_count == 1
        session.rollback.assert_called_once()
        remove.assert_not_called()
    else:
        assert session.commit.call_count == 2
        assert settings["calendar_image_current"] != before["calendar_image_current"]
        assert {call.args[0] for call in remove.call_args_list} == {
            f"/mnt/calendar-images/{before['calendar_image_current']}",
            "/mnt/calendar-images/1-next.png",
            "/mnt/calendar-images/1-third.png",
        }
        assert remove.call_count == 3


def test_row_order_does_not_invalidate_fingerprint(calendar_generation):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    rows = [row("AO A", now - timedelta(days=1)), row("AO B", now - timedelta(days=1))]
    run(rows, now)
    before = deepcopy(settings)
    assert run(list(reversed(rows)), now + timedelta(hours=1)) == []
    assert settings == before


def test_unused_metadata_does_not_invalidate_fingerprint(calendar_generation):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    run([row("AO", now - timedelta(days=1))], now)
    before = deepcopy(settings)
    changed = row(
        "AO",
        now - timedelta(hours=2),
        region_name="Renamed region",
        event_type="Renamed type",
    )
    assert run([changed], now + timedelta(hours=1)) == []
    assert settings == before


def test_calendar_colors_invalidate_fingerprint(calendar_generation):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    rows = [row("AO", now - timedelta(days=1))]
    run(rows, now)
    before = image_metadata(settings, now)[1]
    settings["open_event_color"] = "Red"
    assert len(run(rows, now + timedelta(hours=1))) == 1
    assert image_metadata(settings, now + timedelta(hours=1))[1] != before


def test_late_commit_with_old_transaction_start_is_detected(calendar_generation):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    transaction_start = now - timedelta(minutes=10)
    run([row("Before", transaction_start)], now)
    # Same transaction-start timestamp, but new snapshot after its late commit.
    assert len(run([row("After", transaction_start)], now + timedelta(hours=1))) == 1
    assert image_metadata(settings, now + timedelta(hours=1))[0] == (now + timedelta(hours=1)).replace(tzinfo=UTC)


@pytest.fixture
def slack_post(monkeypatch):
    """`post_calendar_to_slack` against a mock client, returning (client, settings, post)."""
    client = MagicMock()
    settings = {"team_id": "T123", "q_image_posting_channel": "C123", "q_image_posting_ts": "old-ts"}
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *args, **kwargs: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda settings, session=None: [])
    return client, settings, lambda: calendar_images.post_calendar_to_slack(settings, 1, first_sunday_run=False)


@pytest.mark.parametrize(
    "make_error",
    [log_privacy.slack_error, log_privacy.database_error, lambda: RuntimeError(log_privacy.SENSITIVE_TEXT)],
)
def test_failed_message_update_logs_privately_then_posts_new_message(slack_post, caplog, capsys, make_error):
    client, settings, post = slack_post
    client.chat_update.side_effect = make_error()
    client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}

    post()

    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.calendar_images.message_update_failed", level=logging.WARNING)
    assert record.json_fields["team_id"] == "T123"
    assert not log_privacy.error_events(caplog, "slack.calendar_images.message_update_failed")
    assert record.json_fields["error_type"] == type(client.chat_update.side_effect).__name__
    assert settings["q_image_posting_ts"] == "new-ts"
    assert not log_privacy.error_events(caplog, "slack.calendar_images.post_failed")


def test_failed_new_post_logs_privately_and_raises(slack_post, caplog, capsys):
    client, settings, post = slack_post
    client.chat_update.side_effect = log_privacy.slack_error("message_not_found")
    client.chat_postMessage.side_effect = log_privacy.slack_error("channel_not_found")

    with pytest.raises(calendar_images.CalendarSlackPostError) as raised:
        post()

    log_privacy.assert_private(caplog, capsys)
    (update,) = log_privacy.error_events(caplog, "slack.calendar_images.message_update_failed", level=logging.WARNING)
    (failed,) = log_privacy.error_events(caplog, "slack.calendar_images.post_failed")
    assert update.json_fields["slack_error"] == "message_not_found"
    assert failed.json_fields == {
        "event": "slack.calendar_images.post_failed",
        "team_id": "T123",
        "error_type": "SlackApiError",
        "slack_error": "channel_not_found",
        "error_stack": failed.json_fields["error_stack"],
    }
    assert raised.value.safe_to_discard is True
    assert settings["q_image_posting_ts"] == "old-ts"


def test_failed_region_logs_privately_and_rolls_back(calendar_generation, caplog, capsys):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    session.commit.side_effect = log_privacy.database_error()

    run([row("AO", now - timedelta(days=1))], now)

    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.calendar_images.region_failed")
    assert record.json_fields["region_id"] == 1
    assert record.json_fields["error_type"] == "StatementError"
    session.rollback.assert_called_once()
    assert "calendar_image_current" not in settings


def test_failed_old_image_delete_logs_privately_and_keeps_new_settings(
    calendar_generation, monkeypatch, caplog, capsys
):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    run([row("AO", now - timedelta(days=1))], now)
    old_backing = settings["calendar_image_current"]

    def remove(path):
        if path.endswith(old_backing):
            raise OSError(log_privacy.SENSITIVE_TEXT)

    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    run([row("Changed AO", now - timedelta(days=1))], now + timedelta(hours=1))

    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.calendar_images.old_image_delete_failed")
    assert record.json_fields["region_id"] == 1
    assert record.json_fields["error_type"] == "OSError"
    assert settings["calendar_image_current"] not in (None, old_backing)
    assert not log_privacy.error_events(caplog, "slack.calendar_images.region_failed")


def test_failed_unposted_image_cleanup_logs_privately_and_fails_region(
    calendar_generation, monkeypatch, caplog, capsys
):
    run, row, settings, session = calendar_generation
    now = datetime(2026, 9, 30, 10)
    run([row("AO", now - timedelta(days=1))], now)
    before = deepcopy(settings)
    settings.update(q_image_posting_enabled=True, q_image_posting_channel="C123")
    client = MagicMock()
    client.chat_postMessage.return_value = {"ok": False, "error": "channel_not_found"}
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *args, **kwargs: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda settings, session=None: [])

    def remove(path):
        raise OSError(log_privacy.SENSITIVE_TEXT)

    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    run([row("Changed AO", now - timedelta(days=1))], now + timedelta(hours=1))

    log_privacy.assert_private(caplog, capsys)
    (cleanup,) = log_privacy.error_events(caplog, "slack.calendar_images.unposted_image_delete_failed")
    assert cleanup.json_fields["region_id"] == 1
    (region,) = log_privacy.error_events(caplog, "slack.calendar_images.region_failed")
    assert region.json_fields["error_type"] == "CalendarSlackPostError"
    assert settings["calendar_image_current"] == before["calendar_image_current"]


def test_failed_stale_image_delete_logs_privately_and_still_clears_settings(monkeypatch, caplog, capsys):
    monkeypatch.setattr(calendar_images, "DB_SCHEMA", "f3_staging")

    def remove(path):
        raise OSError(log_privacy.SENSITIVE_TEXT)

    monkeypatch.setattr(calendar_images.storage.os, "remove", remove)
    settings = {f"calendar_image_{week}": v1_filename(week=week) for week in ("current", "next")}

    assert calendar_images.remove_stale_week_images(settings, 1, 1)

    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.calendar_images.stale_image_delete_failed")
    assert record.json_fields["region_id"] == 1
    assert "calendar_image_next" not in settings


@pytest.mark.parametrize(
    "description, expected_label",
    [(None, "Synthetic AO"), ("", "Synthetic AO"), ("New description", "Synthetic AO\nNew description")],
)
def test_ao_group_label_uses_saved_description(calendar_generation, description, expected_label):
    run, row, _, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    exports = run([row("Synthetic AO", now, ao_description=description)], now, force=True)
    assert len(exports) == 1
    table = exports[0][1]
    assert table["AO\nLocation"].iloc[0] == expected_label


def test_special_event_names_are_shown_as_typed_not_as_slack_markup(monkeypatch):
    today = date(2026, 9, 30)
    monkeypatch.setattr(calendar_images, "current_date_cst", lambda: today)
    event = SimpleNamespace(
        name="<!channel> Convergence",
        start_date=today,
        start_time="0600",
        org=SimpleNamespace(name="<https://example.com|Home> AO"),
        preblast_ts=None,
    )

    text = calendar_images.create_special_events_text([event], {"org_id": 1})

    assert (
        text
        == "1. *&lt;!channel&gt; Convergence* - Wednesday, September 30 - 0600 @ &lt;https://example.com|Home&gt; AO\n"
    )


def test_a_workspace_without_a_region_lists_no_special_events(monkeypatch):
    lookup = MagicMock(return_value=[SimpleNamespace(name="Nation Convergence")])
    monkeypatch.setattr(calendar_images.DbManager, "find_records", lookup)

    assert calendar_images.special_events_text({"org_id": None}) == ""
    lookup.assert_not_called()


def test_an_untimed_special_event_is_listed_after_the_timed_ones_that_day(monkeypatch):
    today = date(2026, 9, 30)
    monkeypatch.setattr(calendar_images, "current_date_cst", lambda: today)
    org = SimpleNamespace(name="Synthetic AO")
    untimed = SimpleNamespace(name="Untimed", start_date=today, start_time=None, org=org, preblast_ts=None)
    blank = SimpleNamespace(name="Blank", start_date=today, start_time="", org=org, preblast_ts=None)
    timed = SimpleNamespace(name="Timed", start_date=today, start_time="0600", org=org, preblast_ts=None)
    monkeypatch.setattr(calendar_images.DbManager, "find_records", lambda **kwargs: [untimed, blank, timed])

    lines = calendar_images.special_events_text({"org_id": 1}).splitlines()

    assert [line.split("*")[1] for line in lines] == ["Timed", "Untimed", "Blank"]
    assert lines[1] == "2. *Untimed* - Wednesday, September 30 - TBD @ Synthetic AO"
    assert lines[2] == "3. *Blank* - Wednesday, September 30 - TBD @ Synthetic AO"


def test_a_long_special_events_list_is_posted_in_sections_slack_accepts(monkeypatch):
    today = date(2026, 9, 30)
    monkeypatch.setattr(calendar_images, "current_date_cst", lambda: today)
    org = SimpleNamespace(name="Synthetic AO")
    # Escaping turns each `&` into five characters, so ten long names outgrow one section.
    events = [
        SimpleNamespace(name="&" * 300, start_date=today, start_time=f"06{i:02d}", org=org, preblast_ts=None)
        for i in range(10)
    ]
    monkeypatch.setattr(calendar_images.DbManager, "find_records", lambda **kwargs: events)

    blocks = [block.to_dict() for block in calendar_images.create_special_events_blocks({"org_id": 1})]

    sections = [block["text"]["text"] for block in blocks[1:]]
    assert blocks[0]["type"] == "header"
    assert len(sections) > 1
    assert all(len(text) <= 3000 for text in sections)
    assert "".join(sections) == calendar_images.special_events_text({"org_id": 1})


def test_one_very_long_special_event_still_fits_a_section(monkeypatch):
    today = date(2026, 9, 30)
    monkeypatch.setattr(calendar_images, "current_date_cst", lambda: today)
    # Escaping turns each `&` into five characters.
    event = SimpleNamespace(
        name="&" * 600, start_date=today, start_time="0600", org=SimpleNamespace(name="&" * 600), preblast_ts=None
    )
    monkeypatch.setattr(calendar_images.DbManager, "find_records", lambda **kwargs: [event])

    blocks = [block.to_dict() for block in calendar_images.create_special_events_blocks({"org_id": 1})]

    assert [len(block["text"]["text"]) <= 3000 for block in blocks[1:]] == [True]
    # A shortened name ends on a whole escape sequence and says it was cut.
    assert "&amp;…*" in blocks[1]["text"]["text"]


def test_reposting_publishes_before_deleting_previous_message(slack_post):
    client, settings, post = slack_post
    settings["q_image_repost_on_changes"] = True
    client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}
    client.chat_delete.return_value = {"ok": True}

    post()
    assert client.chat_delete.call_count == 0
    calendar_images.retry_calendar_message_deletions(settings)

    assert [call[0] for call in client.method_calls] == ["chat_postMessage", "chat_delete"]
    client.chat_delete.assert_called_once_with(channel="C123", ts="old-ts")
    assert settings["q_image_posting_ts"] == "new-ts"


def test_reposting_waits_an_hour_and_keeps_a_pending_change(slack_post):
    client, settings, post = slack_post
    settings.update(q_image_repost_on_changes=True, q_image_last_repost_at=datetime.now(UTC).isoformat())
    client.chat_update.return_value = {"ok": True}

    post()

    client.chat_postMessage.assert_not_called()
    client.chat_delete.assert_not_called()
    assert settings["q_image_posting_ts"] == "old-ts"
    assert settings["q_image_repost_pending"] is True


def test_failed_old_message_deletion_keeps_new_post_and_retries(slack_post, caplog, capsys):
    client, settings, post = slack_post
    settings["q_image_repost_on_changes"] = True
    client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}
    client.chat_delete.side_effect = log_privacy.slack_error("ratelimited")

    post()
    calendar_images.retry_calendar_message_deletions(settings)

    assert settings["q_image_posting_ts"] == "new-ts"
    assert settings["q_image_pending_message_deletions"] == [{"channel": "C123", "ts": "old-ts"}]
    log_privacy.assert_private(caplog, capsys)
    client.chat_delete.side_effect = None
    client.chat_delete.return_value = {"ok": True}
    assert calendar_images.retry_calendar_message_deletions(settings) is True
    assert settings["q_image_pending_message_deletions"] == []
    assert client.chat_postMessage.call_count == 1


def test_forced_render_of_unchanged_content_does_not_repost(slack_post):
    client, settings, post = slack_post
    settings.update(q_image_repost_on_changes=True, calendar_image_current=v1_filename())
    client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}
    client.chat_delete.return_value = {"ok": True}
    client.chat_update.return_value = {"ok": True}
    post()
    settings["q_image_last_repost_at"] = (datetime.now(UTC) - timedelta(hours=2)).isoformat()
    settings["calendar_image_current"] = v1_filename(timestamp="20260930T120000000000Z")

    post()

    assert client.chat_postMessage.call_count == 1
    assert client.chat_update.call_count == 1


def test_generation_defers_repost_until_hour_boundary(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    client = MagicMock()
    client.chat_postMessage.side_effect = [{"ok": True, "ts": "first-ts"}, {"ok": True, "ts": "second-ts"}]
    client.chat_update.return_value = {"ok": True}
    client.chat_delete.return_value = {"ok": True}
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])
    settings.update(q_image_posting_enabled=True, q_image_repost_on_changes=True, q_image_posting_channel="C123")
    now = datetime(2026, 9, 30, 10)
    run([row("Before", now)], now)
    run([row("After", now + timedelta(minutes=20))], now + timedelta(minutes=20))
    assert client.chat_postMessage.call_count == 1
    assert settings["q_image_repost_pending"] is True

    run([row("After", now + timedelta(minutes=20))], now + timedelta(hours=1))

    assert client.chat_postMessage.call_count == 2
    assert settings["q_image_posting_ts"] == "second-ts"
    assert settings["q_image_repost_pending"] is False
    client.chat_delete.assert_called_once_with(channel="C123", ts="first-ts")
    run([row("After", now + timedelta(minutes=20))], now + timedelta(hours=2))
    assert client.chat_postMessage.call_count == 2
    session.rollback.assert_not_called()


@pytest.mark.parametrize("failure", ["rejected", "ambiguous"])
def test_failed_repost_never_deletes_old_message(slack_post, failure):
    client, settings, post = slack_post
    settings["q_image_repost_on_changes"] = True
    client.chat_postMessage.side_effect = (
        SlackApiError("rejected", {"ok": False, "error": "channel_not_found"})
        if failure == "rejected"
        else TimeoutError("transport timeout")
    )
    with pytest.raises(calendar_images.CalendarSlackPostError) as caught:
        post()
    assert caught.value.safe_to_discard is (failure == "rejected")
    assert settings["q_image_posting_ts"] == "old-ts"
    client.chat_delete.assert_not_called()


def test_deletion_failure_retains_images_until_next_generation(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    client = MagicMock()
    client.chat_postMessage.side_effect = [{"ok": True, "ts": "first-ts"}, {"ok": True, "ts": "second-ts"}]
    client.chat_update.return_value = {"ok": True}
    client.chat_delete.side_effect = SlackApiError("retry", {"ok": False, "error": "ratelimited"})
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])
    deleted = MagicMock()
    monkeypatch.setattr(calendar_images.storage, "delete", deleted)
    settings.update(q_image_posting_enabled=True, q_image_repost_on_changes=True, q_image_posting_channel="C123")
    now = datetime(2026, 9, 30, 10)
    run([row("Before", now)], now)
    old_image = settings["calendar_image_current"]
    run([row("After", now)], now + timedelta(hours=1))
    assert settings["q_image_posting_ts"] == "second-ts"
    assert old_image in settings["q_image_deferred_file_deletions"]
    deleted.assert_not_called()
    client.chat_delete.side_effect = None
    client.chat_delete.return_value = {"ok": True}

    run([row("After", now)], now + timedelta(hours=2))

    assert settings["q_image_pending_message_deletions"] == []
    deleted.assert_called_once_with(calendar_images.storage.CALENDAR_IMAGES, old_image)
    assert client.chat_postMessage.call_count == 2
    session.rollback.assert_not_called()


def test_slow_message_deletion_preserves_a_newer_refresh(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    client = MagicMock()
    client.chat_postMessage.side_effect = [{"ok": True, "ts": "first-ts"}, {"ok": True, "ts": "second-ts"}]
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])
    settings.update(q_image_posting_enabled=True, q_image_repost_on_changes=True, q_image_posting_channel="C123")
    now = datetime(2026, 9, 30, 10)
    run([row("Before", now)], now)
    newer_image = v1_filename(timestamp="20260930T111000000000Z", fingerprint="b" * 64)

    def delete_after_another_refresh(**_kwargs):
        settings["calendar_image_current"] = newer_image
        settings["q_image_repost_pending"] = True
        settings["unrelated_setting"] = "newer value"
        return {"ok": True}

    client.chat_delete.side_effect = delete_after_another_refresh
    run([row("After", now)], now + timedelta(hours=1))

    assert settings["calendar_image_current"] == newer_image
    assert settings["q_image_repost_pending"] is True
    assert settings["unrelated_setting"] == "newer value"
    assert settings["q_image_pending_message_deletions"] == []
    session.rollback.assert_not_called()


def test_reposting_after_channel_switch_deletes_from_original_channel(slack_post):
    client, settings, post = slack_post
    settings.update(q_image_repost_on_changes=True, q_image_posted_channel="C_OLD")
    client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}
    client.chat_delete.return_value = {"ok": True}
    post()
    calendar_images.retry_calendar_message_deletions(settings)
    assert client.chat_postMessage.call_args.kwargs["channel"] == "C123"
    client.chat_delete.assert_called_once_with(channel="C_OLD", ts="old-ts")
    assert settings["q_image_posted_channel"] == "C123"


def test_failed_replacement_commit_does_not_delete_previous_message(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    client = MagicMock()
    client.chat_postMessage.side_effect = [{"ok": True, "ts": "first-ts"}, {"ok": True, "ts": "second-ts"}]
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])
    settings.update(q_image_posting_enabled=True, q_image_repost_on_changes=True, q_image_posting_channel="C123")
    now = datetime(2026, 9, 30, 10)
    run([row("Before", now)], now)
    before = deepcopy(settings)
    session.commit.side_effect = RuntimeError("commit failed")

    run([row("After", now)], now + timedelta(hours=1))

    assert settings == before
    client.chat_delete.assert_not_called()
    session.rollback.assert_called_once()


@pytest.mark.parametrize("failure", [OSError("storage unavailable"), FileNotFoundError("already deleted")])
def test_deferred_file_cleanup_survives_storage_failure(calendar_generation, monkeypatch, failure):
    run, row, settings, session = calendar_generation
    client = MagicMock()
    client.chat_postMessage.side_effect = [{"ok": True, "ts": "first-ts"}, {"ok": True, "ts": "second-ts"}]
    client.chat_delete.return_value = {"ok": True}
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])
    deleted = MagicMock(side_effect=failure)
    monkeypatch.setattr(calendar_images.storage, "delete", deleted)
    settings.update(q_image_posting_enabled=True, q_image_repost_on_changes=True, q_image_posting_channel="C123")
    now = datetime(2026, 9, 30, 10)
    run([row("Before", now)], now)
    old_image = settings["calendar_image_current"]
    run([row("After", now)], now + timedelta(hours=1))
    if isinstance(failure, FileNotFoundError):
        assert not settings.get("q_image_deferred_file_deletions")
    else:
        assert old_image in settings["q_image_deferred_file_deletions"]
    deleted.reset_mock(side_effect=True)
    run([row("After", now)], now + timedelta(hours=2))
    if isinstance(failure, FileNotFoundError):
        deleted.assert_not_called()
    else:
        deleted.assert_called_once_with(calendar_images.storage.CALENDAR_IMAGES, old_image)
    assert not settings.get("q_image_deferred_file_deletions")
    assert client.chat_postMessage.call_count == 2


@pytest.mark.parametrize("elapsed", [timedelta(minutes=20), timedelta(hours=2)])
def test_channel_only_change_with_matching_hash(slack_post, elapsed):
    client, settings, post = slack_post
    settings["q_image_repost_on_changes"] = True
    client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}
    client.chat_update.return_value = {"ok": True}
    post()
    client.reset_mock()
    settings.update(q_image_posting_channel="C_NEW", q_image_last_repost_at=(datetime.now(UTC) - elapsed).isoformat())
    post()
    if elapsed < timedelta(hours=1):
        client.chat_update.assert_called_once()
        assert client.chat_update.call_args.kwargs["channel"] == "C123"
        assert settings["q_image_posted_channel"] == "C123"
        assert settings["q_image_repost_pending"] is True
    else:
        client.chat_postMessage.assert_called_once()
        assert client.chat_postMessage.call_args.kwargs["channel"] == "C_NEW"
        assert settings["q_image_posted_channel"] == "C_NEW"


@pytest.mark.parametrize("elapsed", [timedelta(minutes=20), timedelta(hours=2)])
def test_missing_calendar_recovers_subject_to_cooldown(slack_post, elapsed, caplog):
    client, settings, post = slack_post
    settings["q_image_repost_on_changes"] = True
    client.chat_postMessage.return_value = {"ok": True, "ts": "new-ts"}
    post()
    client.reset_mock()
    settings["q_image_last_repost_at"] = (datetime.now(UTC) - elapsed).isoformat()
    client.chat_update.side_effect = SlackApiError("missing", {"ok": False, "error": "message_not_found"})
    post()
    if elapsed < timedelta(hours=1):
        client.chat_postMessage.assert_not_called()
        assert settings["q_image_repost_pending"] is True
        assert "slack.calendar_images.replacement_deferred" in caplog.text
    else:
        client.chat_postMessage.assert_called_once()


def test_accepted_replacement_is_adopted_after_failed_save(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    client = MagicMock()
    client.chat_postMessage.side_effect = [{"ok": True, "ts": "first-ts"}, {"ok": True, "ts": "accepted-ts"}]
    client.chat_delete.return_value = {"ok": True}
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])
    settings.update(q_image_posting_enabled=True, q_image_repost_on_changes=True, q_image_posting_channel="C123")
    deleted = MagicMock()
    monkeypatch.setattr(calendar_images.storage, "delete", deleted)
    now = datetime(2026, 9, 30, 10)
    run([row("Before", now)], now)
    original_image = settings["calendar_image_current"]
    commit = session.commit.side_effect
    calls = 0

    def fail_after_claim():
        nonlocal calls
        calls += 1
        if calls == 2:
            raise RuntimeError("ownership save failed")
        commit()

    session.commit.side_effect = fail_after_claim
    run([row("After", now)], now + timedelta(hours=1))
    assert settings["q_image_posting_ts"] == "first-ts"
    attempt = settings["q_image_delivery_attempt"]
    assert attempt["id"] == client.chat_postMessage.call_args.kwargs["metadata"]["event_payload"]["delivery_id"]
    client.conversations_history.return_value = {
        "ok": True,
        "messages": [
            {
                "ts": "accepted-ts",
                "metadata": {"event_type": "f3_calendar_replacement", "event_payload": {"delivery_id": attempt["id"]}},
            }
        ],
    }
    session.commit.side_effect = commit
    run([row("After", now)], now + timedelta(hours=2))
    assert client.chat_postMessage.call_count == 2
    assert settings["q_image_posting_ts"] == "accepted-ts"
    assert not settings.get("q_image_delivery_attempt")
    client.chat_delete.assert_called_once_with(channel="C123", ts="first-ts")

    deleted.assert_any_call(calendar_images.storage.CALENDAR_IMAGES, original_image)
    assert original_image not in (settings.get("q_image_deferred_file_deletions") or [])


def test_hidden_location_edit_does_not_repost(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    client = MagicMock()
    client.chat_postMessage.return_value = {"ok": True, "ts": "first-ts"}
    client.chat_update.return_value = {"ok": True}
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])
    settings.update(q_image_posting_enabled=True, q_image_repost_on_changes=True, q_image_posting_channel="C123")
    now = datetime(2026, 9, 30, 10)
    run([row("AO", now, location_address_street="Old")], now)
    run([row("AO", now + timedelta(hours=2), location_address_street="New")], now + timedelta(hours=2))
    assert client.chat_postMessage.call_count == 1
    assert settings["q_image_repost_pending"] is False


def test_disabling_reposting_clears_pending_work(slack_post):
    client, settings, post = slack_post
    settings.update(q_image_repost_on_changes=False, q_image_repost_pending=True)
    client.chat_update.return_value = {"ok": True}
    post()
    assert settings["q_image_repost_pending"] is False


def test_unresolved_acceptance_never_blindly_resends(slack_post):
    client, settings, post = slack_post
    settings["q_image_repost_on_changes"] = True
    client.chat_postMessage.side_effect = TimeoutError("lost response")
    with pytest.raises(calendar_images.CalendarSlackPostError):
        post()
    client.conversations_history.return_value = {"ok": True, "messages": []}
    with pytest.raises(calendar_images.CalendarSlackPostError):
        post()
    assert client.chat_postMessage.call_count == 1
    assert settings["q_image_delivery_attempt"]
    client.chat_delete.assert_not_called()


def test_repost_diagnostics_do_not_log_bad_values(monkeypatch, caplog, capsys):
    settings = {
        "team_id": "T1",
        "q_image_pending_message_deletions": [{"channel": "C1", "ts": "old"}],
        "q_image_last_repost_at": "private-invalid-value",
    }
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: None)
    assert calendar_images.retry_calendar_message_deletions(settings) is False
    assert calendar_images.calendar_repost_is_due(settings, datetime.now(UTC)) is True
    assert "message_delete_no_client" in caplog.text
    assert "invalid_repost_timestamp" in caplog.text
    assert "private-invalid-value" not in caplog.text


def test_failed_old_channel_does_not_retain_unrelated_new_images(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    client = MagicMock()
    client.chat_postMessage.side_effect = [
        {"ok": True, "ts": "first"},
        {"ok": True, "ts": "second"},
        {"ok": True, "ts": "third"},
    ]

    def delete(**kw):
        if kw["ts"] == "first":
            raise SlackApiError("lost access", {"ok": False, "error": "channel_not_found"})
        return {"ok": True}

    client.chat_delete.side_effect = delete
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])
    deleted = MagicMock()
    monkeypatch.setattr(calendar_images.storage, "delete", deleted)
    settings.update(q_image_posting_enabled=True, q_image_repost_on_changes=True, q_image_posting_channel="C1")
    now = datetime(2026, 9, 30, 10)
    run([row("Before", now)], now)
    first_image = settings["calendar_image_current"]
    settings["q_image_posting_channel"] = "C2"
    run([row("After", now)], now + timedelta(hours=1))
    second_image = settings["calendar_image_current"]
    client.chat_delete.reset_mock()
    run([row("Latest", now)], now + timedelta(hours=2))
    assert [call.kwargs["ts"] for call in client.chat_delete.call_args_list] == ["first", "second"]
    deleted.assert_called_once_with(calendar_images.storage.CALENDAR_IMAGES, second_image)
    assert first_image in settings["q_image_deferred_file_deletions"]
    assert len(settings["q_image_pending_message_deletions"]) == 1


def test_unresolved_recovery_does_not_render_more_files(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    client = MagicMock()
    client.chat_postMessage.side_effect = TimeoutError("lost response")
    client.conversations_history.return_value = {"ok": True, "messages": []}
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])
    settings.update(q_image_posting_enabled=True, q_image_repost_on_changes=True, q_image_posting_channel="C1")
    now = datetime(2026, 9, 30, 10)
    assert run([row("AO", now)], now)
    for hour in (1, 2):
        assert run([row("AO", now)], now + timedelta(hours=hour)) == []
    assert client.chat_postMessage.call_count == 1


def test_replacement_disconnect_is_not_replayed_by_sdk(slack_post, monkeypatch):
    from http.client import RemoteDisconnected

    from slack_sdk import WebClient
    from slack_sdk.http_retry import handler

    _, settings, post = slack_post
    settings["q_image_repost_on_changes"] = True
    client = WebClient(token="synthetic-token", proxy="")
    sent = MagicMock(side_effect=RemoteDisconnected("response lost"))
    monkeypatch.setattr(client, "_perform_urllib_http_request_internal", sent)
    monkeypatch.setattr(handler.time, "sleep", lambda *_: None)
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    with pytest.raises(calendar_images.CalendarSlackPostError):
        post()
    assert sent.call_count == 1
    assert client.retry_handlers
    assert settings["q_image_delivery_attempt"]


@pytest.mark.parametrize("wrapped", [True, False])
@pytest.mark.parametrize("error", ["internal_error", "fatal_error", "unknown_server_error"])
def test_ambiguous_slack_error_retains_replacement_attempt(slack_post, error, wrapped):
    client, settings, post = slack_post
    settings["q_image_repost_on_changes"] = True
    response = {"ok": False, "error": error}
    if wrapped:
        client.chat_postMessage.side_effect = SlackApiError("server error", response)
    else:
        client.chat_postMessage.return_value = response
    with pytest.raises(calendar_images.CalendarSlackPostError) as caught:
        post()
    assert caught.value.safe_to_discard is False
    assert settings["q_image_delivery_attempt"]
    client.chat_delete.assert_not_called()


def test_blocks_only_changes_are_checked_without_rendering(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    client = MagicMock()
    client.chat_postMessage.side_effect = [{"ok": True, "ts": "first"}, {"ok": True, "ts": "second"}]
    client.chat_update.return_value = {"ok": True}
    client.chat_delete.return_value = {"ok": True}
    text = ["First"]
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(
        calendar_images, "create_special_events_blocks", lambda *_: [calendar_images.blocks.SectionBlock(text=text[0])]
    )
    settings.update(q_image_posting_enabled=True, q_image_repost_on_changes=True, q_image_posting_channel="C1")
    now = datetime(2026, 9, 30, 10)
    run([row("AO", now)], now)
    text[0] = "Changed special days"
    assert run([row("AO", now)], now + timedelta(minutes=20)) == []
    assert client.chat_postMessage.call_count == 1
    assert settings["q_image_repost_pending"] is True
    assert run([row("AO", now)], now + timedelta(hours=1)) == []
    assert client.chat_postMessage.call_count == 2
    assert run([row("AO", now)], now + timedelta(hours=2)) == []
    assert client.chat_postMessage.call_count == 2


def test_opt_out_resumes_refresh_without_losing_uncertain_attempt(calendar_generation, monkeypatch):
    run, row, settings, session = calendar_generation
    client = MagicMock()
    client.chat_postMessage.side_effect = [{"ok": True, "ts": "first"}, TimeoutError("lost response")]
    client.chat_update.return_value = {"ok": True}
    monkeypatch.setattr(calendar_images, "slack_client_for_team", lambda *_: client)
    monkeypatch.setattr(calendar_images, "create_special_events_blocks", lambda *_: [])
    deleted = MagicMock()
    monkeypatch.setattr(calendar_images.storage, "delete", deleted)
    settings.update(q_image_posting_enabled=True, q_image_repost_on_changes=True, q_image_posting_channel="C1")
    now = datetime(2026, 9, 30, 10)
    run([row("Before", now)], now)
    run([row("Uncertain", now)], now + timedelta(hours=1))
    attempt = deepcopy(settings["q_image_delivery_attempt"])
    uncertain_file = attempt["images"]["calendar_image_current"]
    settings["q_image_repost_on_changes"] = False
    assert run([row("After opt out", now)], now + timedelta(hours=2))
    assert settings["q_image_delivery_attempt"] == attempt
    assert settings["calendar_image_current"] != uncertain_file
    client.chat_update.assert_called_once()
    assert client.chat_update.call_args.kwargs["ts"] == "first"
    client.conversations_history.assert_not_called()
    assert client.chat_postMessage.call_count == 2
    assert uncertain_file not in [c.args[1] for c in deleted.call_args_list]

    settings["q_image_repost_on_changes"] = True
    client.conversations_history.return_value = {
        "ok": True,
        "messages": [
            {
                "ts": "accepted-second",
                "metadata": {"event_type": "f3_calendar_replacement", "event_payload": {"delivery_id": attempt["id"]}},
            }
        ],
    }
    client.chat_delete.return_value = {"ok": True}
    run([row("After opt out", now)], now + timedelta(hours=3))
    assert not settings.get("q_image_delivery_attempt")
    assert settings["q_image_posting_ts"] == "accepted-second"
    assert client.chat_postMessage.call_count == 2


@pytest.mark.parametrize("error", ["rate_limited", "ratelimited"])
def test_throttled_replacement_can_retry_on_later_refresh(slack_post, error):
    client, settings, post = slack_post
    settings["q_image_repost_on_changes"] = True
    client.chat_postMessage.side_effect = SlackApiError("throttled", {"ok": False, "error": error})
    with pytest.raises(calendar_images.CalendarSlackPostError) as caught:
        post()
    assert caught.value.safe_to_discard is True
    assert not settings.get("q_image_delivery_attempt")
    assert client.chat_postMessage.call_count == 1
    client.chat_postMessage.side_effect = None
    client.chat_postMessage.return_value = {"ok": True, "ts": "later-ts"}
    post()
    assert settings["q_image_posting_ts"] == "later-ts"
    assert client.chat_postMessage.call_count == 2
    client.conversations_history.assert_not_called()


@pytest.mark.parametrize("confirmed", [False, True])
def test_opt_out_unresolved_delivery_logs_blocked_refresh(slack_post, caplog, confirmed):
    client, settings, post = slack_post
    settings.update(q_image_repost_on_changes=False, q_image_delivery_attempt={"id": "uncertain"})
    if confirmed:
        settings["q_image_posting_ts"] = "confirmed"
        client.chat_update.side_effect = SlackApiError("missing", {"ok": False, "error": "message_not_found"})
    else:
        settings.pop("q_image_posting_ts", None)
    post()
    expected = "confirmed_message_missing" if confirmed else "delivery_paused_unresolved_attempt"
    assert "slack.calendar_images." + expected in caplog.text
    assert any(record.levelno == logging.ERROR for record in caplog.records)
    client.chat_postMessage.assert_not_called()
    client.conversations_history.assert_not_called()


def test_special_events_text_handles_event_org_with_null_meta(monkeypatch):
    today = date(2026, 9, 30)
    monkeypatch.setattr(calendar_images, "current_date_cst", lambda: today)
    org_without_meta = SimpleNamespace(name="Synthetic AO", meta=None)
    org_with_channel = SimpleNamespace(name="Channel AO", meta={"slack_channel_id": "C12345"})
    no_meta_event = SimpleNamespace(
        name="Convergence",
        start_date=today,
        start_time="0600",
        org=org_without_meta,
        preblast_ts=1700000000.0,
    )
    channel_event = SimpleNamespace(
        name="With Channel",
        start_date=today,
        start_time="0700",
        org=org_with_channel,
        preblast_ts=1700000001.0,
    )
    monkeypatch.setattr(calendar_images.DbManager, "find_records", lambda **kwargs: [no_meta_event, channel_event])

    text = calendar_images.special_events_text({"org_id": 1, "team_id": "T1"})

    assert "1. *Convergence* - Wednesday, September 30 - 0600 @ Synthetic AO\n" in text
    assert "2. *With Channel* - Wednesday, September 30 - 0700 @ Channel AO\n" in text
    assert text.count("Click here to go to the preblast thread!") == 1
    assert "slack://channel?team=T1&id=C12345&ts=1700000001.000000" in text


def test_debug_csv_path_includes_region_id_and_replaces_separators():
    assert calendar_images._debug_csv_path(7, "North/South", 1) == "debug_7_North_South_1.csv"
    assert calendar_images._debug_csv_path(7, "North\\South", 1) == "debug_7_North_South_1.csv"


def test_debug_csv_path_keeps_names_without_separators():
    assert calendar_images._debug_csv_path(7, "North South", 1) == "debug_7_North South_1.csv"


def test_debug_csv_path_distinguishes_regions_with_similar_names():
    slashed = calendar_images._debug_csv_path(1, "North/South", 1)
    underscored = calendar_images._debug_csv_path(2, "North_South", 1)
    assert slashed != underscored


def test_write_debug_csv_for_slashed_region_stays_in_cwd(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    df = pd.DataFrame({"ao_name": ["AO1", "AO2"]})

    calendar_images._write_debug_csv(df, 7, "North/South", 1)

    assert (tmp_path / "debug_7_North_South_1.csv").is_file()
    assert not (tmp_path / "debug_North").exists()


def test_generate_calendar_images_continues_when_debug_write_fails(calendar_generation, monkeypatch):
    run, row, settings, _ = calendar_generation
    now = datetime(2026, 9, 30, 10)
    logged = MagicMock()
    monkeypatch.setattr(calendar_images, "log_error_event", logged)
    monkeypatch.setattr(pd.DataFrame, "to_csv", MagicMock(side_effect=OSError("no space left on device")))

    exports = run([row("Synthetic AO", now)], now, force=True)

    assert len(exports) == 1
    debug_calls = [
        call for call in logged.call_args_list if call.args[1] == "slack.calendar_images.debug_csv_write_failed"
    ]
    assert debug_calls
    assert all(call.kwargs["level"] == logging.WARNING for call in debug_calls)
    assert all("week" in call.kwargs for call in debug_calls)
