from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import duckdb
import pytest
from test_publication import Blob, Storage, Stored, _release, reset, seed_legacy_pointer, settings

from analytics.current_release import CurrentReleaseError, download_datasets, read_current_release
from analytics.publication import GcsPublisher, canonical_json_bytes

# `_release` stamps every release it writes with this creation time.
CREATED_AT = datetime(2026, 9, 1, 0, 2, tzinfo=timezone.utc)
MAX_AGE = timedelta(hours=36)


@pytest.fixture
def publisher(tmp_path):
    reset()
    return GcsPublisher(Storage(), settings(tmp_path), product="analytics")


def _commit(publisher, run_id, created_at="2026-09-01T00:02:00Z"):
    release, digest = _release(publisher, run_id)
    return publisher.commit_pointer(run_id, release, digest, run_id, "revision", created_at)


def _reason(publisher, now=CREATED_AT):
    with pytest.raises(CurrentReleaseError) as raised:
        read_current_release(publisher, now=now, max_age=MAX_AGE)
    return raised.value.reason


def test_a_release_exactly_at_the_age_limit_is_read_and_an_older_one_is_refused(publisher):
    _commit(publisher, "run-1")

    assert read_current_release(publisher, now=CREATED_AT + MAX_AGE, max_age=MAX_AGE).release_id == "run-1"
    assert _reason(publisher, CREATED_AT + MAX_AGE + timedelta(seconds=1)) == "release_too_old"


def test_rolling_back_does_not_make_an_old_release_fresh(publisher):
    _commit(publisher, "run-1")
    current = _commit(publisher, "run-2")
    publisher.rollback_pointer(
        "run-1", expected_generation=current["pointerGeneration"], created_at="2026-09-05T00:00:00Z"
    )

    assert _reason(publisher, datetime(2026, 9, 5, 1, tzinfo=timezone.utc)) == "release_too_old"


def test_a_missing_pointer_is_refused(publisher):
    assert _reason(publisher) == "no_current_release"


def test_a_release_manifest_the_pointer_does_not_pin_is_refused(publisher):
    _commit(publisher, "run-1")
    key = "analytics/releases/run-1/release.json"
    stored = Blob.objects[key]
    manifest = json.loads(stored.content) | {"producerRevision": "tampered"}
    Blob.objects[key] = Stored(canonical_json_bytes(manifest), stored.generation)

    assert _reason(publisher) == "release_manifest_mismatch"


def test_a_release_with_an_older_dataset_version_is_refused(publisher, tmp_path):
    release, _ = _release(publisher, "run-1", legacy=True)
    seed_legacy_pointer(publisher, release)
    current = read_current_release(publisher, now=CREATED_AT, max_age=MAX_AGE)

    with pytest.raises(CurrentReleaseError) as raised:
        download_datasets(publisher, current, ("event_info",), tmp_path)
    assert raised.value.reason == "unsupported_dataset_version"


def test_the_requested_datasets_are_downloaded_and_readable(publisher, tmp_path):
    _commit(publisher, "run-1")
    current = read_current_release(publisher, now=CREATED_AT, max_age=MAX_AGE)

    files = download_datasets(publisher, current, ("event_info", "attendance_info"), tmp_path)

    assert set(files) == {"event_info", "attendance_info"}
    for paths in files.values():
        (path,) = paths
        assert duckdb.execute("SELECT COUNT(*) FROM read_parquet(?)", [str(path)]).fetchone() == (1,)


@pytest.mark.parametrize("target", ["manifest.json", "partitions/event_info-0.parquet"])
def test_an_object_that_changed_after_publication_is_refused(publisher, tmp_path, target):
    _commit(publisher, "run-1")
    current = read_current_release(publisher, now=CREATED_AT, max_age=MAX_AGE)
    key = f"analytics/releases/run-1/event_info/{target}"
    Blob.objects[key] = Stored(Blob.objects[key].content, Blob.objects[key].generation + 1000)

    with pytest.raises(ValueError, match="generation changed"):
        download_datasets(publisher, current, ("event_info",), tmp_path)
