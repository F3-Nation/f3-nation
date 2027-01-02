"""Work out who met each automatic achievement's rule, from the published event and attendance datasets.

The API decides which stored year and period an award counts toward, from a date inside the period. The periods here
must therefore start and end where the API's do: ISO weeks, and calendar months, quarters and years.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from itertools import groupby
from pathlib import Path
from types import MappingProxyType
from typing import Any

import duckdb

LIFETIME = "lifetime"
_PERIOD_UNITS = MappingProxyType({"weekly": "week", "monthly": "month", "quarterly": "quarter", "yearly": "year"})
_METRICS = MappingProxyType(
    {
        "posts": "COUNT(*)",
        # Posts, narrowed to an AO by the ao_org_id filter that parse_rule requires.
        "posts_at_ao": "COUNT(*)",
        "qs": "COUNT(*) FILTER (WHERE a.q_ind = 1)",
        # ao_org_id is null for an event held at the region itself, which is not an AO.
        "unique_aos": "COUNT(DISTINCT e.ao_org_id)",
    }
)
_CATEGORIES = ("first_f", "second_f", "third_f")
_ID_LISTS = MappingProxyType({"event_type_id": "event_type_ids", "event_tag_id": "event_tag_ids"})
DATASETS = ("event_info", "attendance_info")


class RuleError(ValueError):
    """A stored rule is incomplete or not understood. ``reason`` is a fixed token that is safe to log."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True, slots=True)
class Rule:
    cadence: str
    metric: str
    threshold: int
    event_condition: str
    parameters: dict[str, Any]


@dataclass(frozen=True, slots=True)
class EarnedAwards:
    """The users who met a rule in one period; ``earned_on`` is a date inside it."""

    earned_on: date
    user_ids: tuple[int, ...]


def parse_rule(achievement: dict[str, Any]) -> Rule:
    """Read an achievement's rule as the API returns it.

    Anything not understood is refused rather than ignored: dropping an unknown filter would count more events, and an
    award given by mistake is never taken back.
    """
    cadence: Any = achievement.get("autoCadence")
    if cadence != LIFETIME and cadence not in _PERIOD_UNITS:
        raise RuleError("unsupported_cadence")
    metric: Any = achievement.get("autoThresholdType")
    if metric not in _METRICS:
        raise RuleError("unsupported_metric")
    threshold: Any = achievement.get("autoThreshold")
    if not _is_int(threshold) or threshold < 1:
        raise RuleError("invalid_threshold")
    parameters: dict[str, Any] = {}
    filters: Any = achievement.get("autoFilters")
    condition = _event_condition(filters, parameters)
    if metric == "posts_at_ao" and not any("ao_org_id" in clause for clause in (filters or {}).get("include", [])):
        # Without an AO this metric would count every post.
        raise RuleError("missing_ao_filter")
    return Rule(cadence, metric, threshold, condition, parameters)


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _event_condition(filters: Any, parameters: dict[str, Any]) -> str:
    """The SQL condition for events that match every include clause and no exclude clause; fills ``parameters``."""
    if filters is None:
        return "TRUE"
    if not isinstance(filters, dict) or not filters.keys() <= {"include", "exclude"}:
        raise RuleError("invalid_filters")
    conditions: list[str] = []
    for kind, prefix in (("include", ""), ("exclude", "NOT ")):
        clauses = filters.get(kind, [])
        if not isinstance(clauses, list):
            raise RuleError("invalid_filters")
        for clause in clauses:
            condition = _clause_condition(clause, parameters)
            if condition:
                conditions.append(f"{prefix}({condition})")
    return " AND ".join(conditions) or "TRUE"


def _clause_condition(clause: Any, parameters: dict[str, Any]) -> str:
    """The SQL condition for events matching every key of one clause, or an empty string when it sets none."""
    if not isinstance(clause, dict):
        raise RuleError("invalid_filters")
    conditions: list[str] = []

    def bind(value: Any) -> str:
        name = f"filter_{len(parameters)}"
        parameters[name] = value
        return f"${name}"

    for key, value in clause.items():
        if key in _ID_LISTS:
            if not isinstance(value, list) or not all(_is_int(item) for item in value):
                raise RuleError("invalid_filters")
            if value:
                conditions.append(f"list_has_any(e.{_ID_LISTS[key]}, {bind(value)}::INTEGER[])")
        elif key == "event_category":
            if not isinstance(value, list) or not all(item in _CATEGORIES for item in value):
                raise RuleError("invalid_filters")
            if value:
                conditions.append(f"({' OR '.join(_has_category(category) for category in value)})")
        elif key.removesuffix("_ind") in _CATEGORIES and key.endswith("_ind"):
            if value not in (0, 1):
                raise RuleError("invalid_filters")
            has_category = _has_category(key.removesuffix("_ind"))
            conditions.append(has_category if value else f"NOT {has_category}")
        elif key == "ao_org_id" and _is_int(value):
            conditions.append(f"e.org_id = {bind(value)}")
        else:
            raise RuleError("invalid_filters")
    return " AND ".join(conditions)


def _has_category(category: str) -> str:
    # The indicator counts the event's types in the category, and is null for an event without types.
    return f"(COALESCE(e.{category}_ind, 0) > 0)"


def _period_start(cadence: str, day: date) -> date:
    if cadence == "weekly":
        return day - timedelta(days=day.weekday())
    if cadence == "monthly":
        return day.replace(day=1)
    if cadence == "quarterly":
        return day.replace(month=(day.month - 1) // 3 * 3 + 1, day=1)
    return day.replace(month=1, day=1)


def open_datasets(files: dict[str, tuple[Path, ...]]) -> duckdb.DuckDBPyConnection:
    """Open the downloaded datasets as views named after them."""
    connection = duckdb.connect(
        ":memory:", config={"autoinstall_known_extensions": "false", "autoload_known_extensions": "false"}
    )
    try:
        for name, paths in files.items():
            connection.read_parquet([str(path) for path in paths]).create_view(name)
    except BaseException:
        connection.close()
        raise
    return connection


def users_who_met(datasets: duckdb.DuckDBPyConnection, rule: Rule, *, today: date, since: date) -> list[EarnedAwards]:
    """The users who met ``rule`` in each period that ended on or after ``since``, oldest period first.

    The current period is always included, and no event after ``today`` counts. A lifetime rule has one period, which
    covers every event whatever ``since`` is.
    """
    parameters = rule.parameters | {"today": today, "threshold": rule.threshold}
    if rule.cadence == LIFETIME:
        earned_on = "$today::DATE"
        window = "TRUE"
    else:
        earned_on = f"CAST(date_trunc('{_PERIOD_UNITS[rule.cadence]}', e.start_date) AS DATE)"
        # Starting at the first day of the period that holds `since` counts that period whole.
        window = "e.start_date >= $window_start"
        parameters["window_start"] = _period_start(rule.cadence, since)
    rows = datasets.execute(
        f"""
        SELECT {earned_on} AS earned_on, a.user_id
        FROM attendance_info a
        JOIN event_info e ON e.id = a.event_instance_id
        WHERE e.start_date <= $today AND {window} AND {rule.event_condition}
        GROUP BY ALL
        HAVING {_METRICS[rule.metric]} >= $threshold
        ORDER BY earned_on, a.user_id
        """,
        parameters,
    ).fetchall()
    return [
        EarnedAwards(period, tuple(user_id for _, user_id in users))
        for period, users in groupby(rows, key=lambda row: row[0])
    ]
