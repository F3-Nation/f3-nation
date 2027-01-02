"""Award automatic achievements from the current analytics release, through the F3 API."""

from __future__ import annotations

import tempfile
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from zoneinfo import ZoneInfo

import duckdb
from google.api_core.exceptions import GoogleAPIError
from google.cloud.storage import Client as StorageClient  # type: ignore[import-untyped]

from .achievements import DATASETS, EarnedAwards, RuleError, open_datasets, parse_rule, users_who_met
from .current_release import CurrentReleaseError, download_datasets, read_current_release
from .f3_api import AwardCounts, F3ApiClient, F3ApiError
from .logging import JsonLogger
from .materializations import ANALYTICS_PRODUCT
from .publication import GcsPublisher
from .settings import AwardSettings, Settings

# A missed or failed daily ETL run leaves a release this old; awarding from it would hide that from everyone.
MAX_RELEASE_AGE = timedelta(hours=36)
# Backblasts are often saved late, so a period stays open to new awards for a while after it ends.
LOOKBACK = timedelta(days=35)
# The API refuses dates before 2000, and an award is dated the first day of its period: the ISO week holding
# January 1, 2000 starts in 1999. Starting a year later keeps every period clear of that limit.
EARLIEST_FROM = date(2001, 1, 1)
SOURCES = ("auto", "backfill")
_USERS_PER_CALL = 500


@dataclass(frozen=True, slots=True)
class AwardOptions:
    dry_run: bool = False
    achievement_id: int | None = None
    since: date | None = None
    source: str = "auto"


def central_date(now: datetime) -> date:
    """The API refuses awards dated after today in US Central time, so the run uses the same day."""
    return now.astimezone(ZoneInfo("America/Chicago")).date()


def award_achievements(
    settings: AwardSettings,
    storage_client: StorageClient,
    options: AwardOptions,
    *,
    now: datetime,
    logger: JsonLogger,
) -> bool:
    """Award every automatic achievement; returns whether all of them succeeded."""
    today = central_date(now)
    since = options.since or today - LOOKBACK
    publisher = GcsPublisher(storage_client, cast(Settings, settings), product=ANALYTICS_PRODUCT)

    def log_retry(error: F3ApiError, wait_seconds: int) -> None:
        logger.warning(
            "analytics.achievements.api_retried", reason=error.reason, status=error.status, wait_seconds=wait_seconds
        )

    api = F3ApiClient(settings.api_base_url, settings.api_key, on_retry=log_retry)
    with tempfile.TemporaryDirectory(prefix="achievements-") as workspace:
        try:
            release = read_current_release(publisher, now=now, max_age=MAX_RELEASE_AGE)
            files = download_datasets(publisher, release, DATASETS, Path(workspace))
        except CurrentReleaseError as error:
            logger.error("analytics.achievements.release_refused", error, reason=error.reason)
            return False
        except GoogleAPIError as error:
            logger.error("analytics.achievements.release_refused", error, reason="release_unavailable")
            return False
        except ValueError as error:
            # The pointer, a manifest or a data file isn't what was published.
            logger.error("analytics.achievements.release_refused", error, reason="release_invalid")
            return False
        try:
            achievements = api.automatic_achievements()
        except F3ApiError as error:
            logger.error("analytics.achievements.rules_unavailable", error, reason=error.reason, status=error.status)
            return False
        if options.achievement_id is not None:
            achievements = [item for item in achievements if item.get("id") == options.achievement_id]
            if not achievements:
                logger.error("analytics.achievements.achievement_not_listed", achievement_id=options.achievement_id)
                return False
        logger.info(
            "analytics.achievements.started",
            release_id=release.release_id,
            release_created_at=release.created_at.isoformat(),
            today=today.isoformat(),
            since=since.isoformat(),
            source=options.source,
            dry_run=options.dry_run,
            achievement_id=options.achievement_id,
        )
        failed_count = 0
        with open_datasets(files) as datasets:
            for achievement in achievements:
                if not _award_one(datasets, api, achievement, options, today, since, logger):
                    failed_count += 1
        logger.info("analytics.achievements.finished", achievement_count=len(achievements), failed_count=failed_count)
        return failed_count == 0


def _award_one(
    datasets: duckdb.DuckDBPyConnection,
    api: F3ApiClient,
    achievement: dict[str, Any],
    options: AwardOptions,
    today: date,
    since: date,
    logger: JsonLogger,
) -> bool:
    """Award one achievement. A failure is logged and returned, so the run goes on to the next one."""
    achievement_id = achievement.get("id")
    counts = AwardCounts()
    earned_on: str | None = None
    try:
        if not isinstance(achievement_id, int):
            raise RuleError("missing_id")
        earned = users_who_met(datasets, parse_rule(achievement), today=today, since=since)
        if not options.dry_run:
            for period in earned:
                earned_on = period.earned_on.isoformat()
                for start in range(0, len(period.user_ids), _USERS_PER_CALL):
                    user_ids = list(period.user_ids[start : start + _USERS_PER_CALL])
                    counts += api.award_bulk(achievement_id, user_ids, earned_on, options.source)
    except (RuleError, F3ApiError, duckdb.Error) as error:
        logger.error(
            "analytics.achievements.achievement_failed",
            error,
            achievement_id=achievement_id,
            reason=getattr(error, "reason", "query_failed"),
            status=getattr(error, "status", None),
            earned_on=earned_on,
            **_counts_context(counts),
        )
        return False
    logger.info(
        "analytics.achievements.achievement_completed",
        achievement_id=achievement_id,
        **_completed_context(earned, None if options.dry_run else counts),
    )
    return True


def _completed_context(earned: list[EarnedAwards], counts: AwardCounts | None) -> dict[str, Any]:
    """``met_count`` covers everyone who met the rule, including users who already hold the award."""
    context: dict[str, Any] = {
        "met_count": sum(len(period.user_ids) for period in earned),
        "periods": [
            {"earned_on": period.earned_on.isoformat(), "met_count": len(period.user_ids)} for period in earned
        ],
    }
    if counts is not None:
        context |= _counts_context(counts)
    return context


def _counts_context(counts: AwardCounts) -> dict[str, int]:
    return {
        "awarded_count": counts.awarded,
        "already_awarded_count": counts.already_awarded,
        "skipped_count": counts.skipped,
    }
