"""A source database for the award tests, published through the datasets' own SQL."""

from __future__ import annotations

from datetime import date
from pathlib import Path

import duckdb
from test_analytics_views import fixture

from analytics.materializations import select_materializations
from analytics.source import materialize

REGION_ID = 40
AO_ID = 50
OTHER_AO_ID = 51
BOOTCAMP = 1  # 1st F
COFFEETERIA = 2  # 2nd F
TAG_ID = 1
PAX = 10
Q = 11
DATASETS = ("event_info", "attendance_info")


def source_database() -> duckdb.DuckDBPyConnection:
    db = fixture()
    for table in (
        "attendance",
        "users",
        "event_tags_x_event_instances",
        "event_tags",
        "event_instances_x_event_types",
        "event_types",
        "event_instances",
    ):
        db.execute(f"DELETE FROM pg.public.{table}")
    db.execute("INSERT INTO pg.public.orgs (id, parent_id, org_type, name) VALUES (51, 40, 'ao', 'Other AO')")
    db.execute("INSERT INTO pg.public.event_types VALUES (1, 'Bootcamp', 'first_f'), (2, 'Coffeeteria', 'second_f')")
    db.execute("INSERT INTO pg.public.event_tags VALUES (1, 'Convergence')")
    db.executemany(
        "INSERT INTO pg.public.users VALUES (?, ?, 40, NULL, 'active')", [(PAX, "Private Pax"), (Q, "Private Q")]
    )
    return db


def add_event(
    db: duckdb.DuckDBPyConnection,
    event_id: int,
    start_date: date,
    attendees: dict[int, str],
    *,
    org_id: int = AO_ID,
    type_ids: tuple[int, ...] = (BOOTCAMP,),
    tag_ids: tuple[int, ...] = (),
    is_planned: bool = False,
    is_active: bool = True,
    pax_count: int | None = None,
) -> None:
    """One event with ``attendees`` ({user id: attendance type}) recorded as actual (or planned) attendance."""
    db.execute(
        "INSERT INTO pg.public.event_instances (id, org_id, start_date, pax_count, is_active) VALUES (?, ?, ?, ?, ?)",
        [event_id, org_id, start_date, pax_count, is_active],
    )
    for type_id in type_ids:
        db.execute("INSERT INTO pg.public.event_instances_x_event_types VALUES (?, ?)", [event_id, type_id])
    for tag_id in tag_ids:
        db.execute("INSERT INTO pg.public.event_tags_x_event_instances VALUES (?, ?)", [event_id, tag_id])
    for user_id, attendance_type in attendees.items():
        db.execute(
            "INSERT INTO pg.public.attendance VALUES (?, ?, ?, '{}', NULL, NULL, ?, ?)",
            [event_id * 1000 + user_id, user_id, event_id, is_planned, attendance_type],
        )


def publish_files(db: duckdb.DuckDBPyConnection, directory: Path) -> dict[str, tuple[Path, ...]]:
    definitions = [item for item in select_materializations(None, product="analytics") if item.name in DATASETS]
    return {
        item.name: materialize(db, directory / item.name, item, "2026-03-15T00:00:00+00:00", "2026-03-15").parquet_files
        for item in definitions
    }
