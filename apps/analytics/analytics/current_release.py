"""Read the datasets of a product's current release."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from .materializations import MATERIALIZATIONS_BY_NAME
from .publication import GcsPublisher, _download, _download_file


class CurrentReleaseError(RuntimeError):
    """The current release can't be used. ``reason`` is a fixed token that is safe to log."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True, slots=True)
class CurrentRelease:
    release_id: str
    created_at: datetime
    datasets: dict[str, Any]


def read_current_release(publisher: GcsPublisher, *, now: datetime, max_age: timedelta) -> CurrentRelease:
    """Return the release the product pointer selects, or refuse it when it is older than ``max_age``.

    The age is that of the release, not of the pointer: a rollback rewrites the pointer but leaves its data old.
    """
    current = publisher.read_current_pointer()
    if current is None:
        raise CurrentReleaseError("no_current_release")
    pointer, _ = current
    created_at = datetime.fromisoformat(pointer["createdAtUtc"])
    if now - created_at > max_age:
        raise CurrentReleaseError("release_too_old")
    release_id = pointer["releaseId"]
    blob = publisher.bucket.blob(f"{publisher.prefix}/releases/{release_id}/release.json")
    content = _download(blob, str(pointer["manifestGeneration"]))
    if hashlib.sha256(content).hexdigest() != pointer["manifestSha256"]:
        raise CurrentReleaseError("release_manifest_mismatch")
    return CurrentRelease(release_id, created_at, json.loads(content)["datasets"])


def download_datasets(
    publisher: GcsPublisher, release: CurrentRelease, names: tuple[str, ...], directory: Path
) -> dict[str, tuple[Path, ...]]:
    """Download each named dataset's Parquet files below ``directory``, pinned to the published generations."""
    return {name: _download_dataset(publisher, release, name, directory / name) for name in names}


def _download_dataset(publisher: GcsPublisher, release: CurrentRelease, name: str, directory: Path) -> tuple[Path, ...]:
    entry = release.datasets.get(name)
    # A rollback can select a release whose dataset lacks columns this version has.
    if entry is None or entry["schemaVersion"] != MATERIALIZATIONS_BY_NAME[name].schema_version:
        raise CurrentReleaseError("unsupported_dataset_version")
    dataset_prefix = f"{publisher.prefix}/releases/{release.release_id}/{name}"
    manifest_blob = publisher.bucket.blob(f"{dataset_prefix}/manifest.json")
    manifest = json.loads(_download(manifest_blob, str(entry["manifestGeneration"])))
    directory.mkdir()
    paths: list[Path] = []
    for item in manifest["objects"]:
        filename = Path(item["uri"]).name
        path = directory / filename
        blob = publisher.bucket.blob(f"{dataset_prefix}/partitions/{filename}")
        _download_file(blob, str(item["generation"]), path, expected_size=int(item["sizeBytes"]))
        paths.append(path)
    return tuple(paths)
