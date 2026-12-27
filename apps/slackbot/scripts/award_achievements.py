"""Auto-award achievements script. Not live: nothing schedules it, so it runs only by hand.

A run without --dry-run writes awards and sends Slack announcements. Achievements are not live (see
features/achievements.py).

Usage from the repository root:
  uv run --directory apps/slackbot --group scripts python -m scripts.award_achievements --dry-run

Core logic:
  1. Load active, auto_award achievements
  2. For each achievement + each elapsed (award_year, award_period) of the current year (or lifetime),
     compute the metric defined by auto_threshold_type over actual attendance at active events,
     subject to auto_filters
  3. Identify users whose metric >= auto_threshold
  4. Respect region scoping (specific_org_id => user.home_region_id must match)
  5. Insert missing rows into achievements_x_users (award_year/period keyed) (unless --dry-run)
  6. Announce new awards in each region's Slack workspace

Idempotent: already-awarded combinations are skipped.

Periods:
  - award_year == calendar year for all non-lifetime cadences
  - weekly periods use ISO week numbers (1..53); monthly 1..12; quarterly 1..4; yearly single period 1
  - lifetime uses award_year = -1, award_period = -1

auto_filters: {"include": [clause, ...], "exclude": [clause, ...]}. An event counts when it matches every
include clause and no exclude clause; see _filter_conditions for clause keys.

Threshold types: 'posts' (attendance count), 'unique_aos' (distinct AOs attended), 'qs' (times the user
was the Q, not counting Co-Q) and 'posts_at_ao' (posts, narrowed to an AO by an ao_org_id filter).
"""

from __future__ import annotations

import logging
import os
import sys

sys.path.append(os.path.join(os.path.dirname(__file__), ".."))

import argparse
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any, Dict, List, Sequence, Tuple

from f3_data_models.models import (
    Achievement,
    Achievement_x_User,
    Attendance,
    Attendance_Type,
    Event_Category,
    EventInstance,
    EventTag_x_EventInstance,
    EventType,
    EventType_x_EventInstance,
    Org,
    Org_Type,
    Org_x_SlackSpace,
    SlackSpace,
    SlackUser,
    User,
)
from f3_data_models.utils import get_session
from slack_sdk.web import WebClient
from sqlalchemy import ColumnElement, Integer, and_, case, distinct, func, literal, not_, or_, select, tuple_
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from utilities.database.orm import SlackSettings
from utilities.helper_functions import escape_mrkdwn, log_error_event
from utilities.slack_tokens.client import slack_client_for_team

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Filter & metric helpers
# ---------------------------------------------------------------------------


SUPPORTED_THRESHOLD_TYPES = {"posts", "unique_aos", "qs", "posts_at_ao"}

F_INDICATORS = {
    "first_f_ind": Event_Category.first_f,
    "second_f_ind": Event_Category.second_f,
    "third_f_ind": Event_Category.third_f,
}


def _ids(values: Any) -> list[int]:
    return [v for v in values or [] if isinstance(v, int)]


def _has_event_type(*criteria: ColumnElement[bool]) -> ColumnElement[bool]:
    """True when the event has an event type matching `criteria`."""
    return (
        select(EventType_x_EventInstance.event_instance_id)
        .join(EventType, EventType.id == EventType_x_EventInstance.event_type_id)
        .where(EventType_x_EventInstance.event_instance_id == EventInstance.id, *criteria)
        .exists()
    )


def _clause_condition(clause: Any) -> ColumnElement[bool] | None:
    """The condition an event meets when it matches every key of one filter clause, or None for an empty clause."""
    if not isinstance(clause, dict):
        return None
    conditions: list[ColumnElement[bool]] = []
    categories = [Event_Category[c] for c in clause.get("event_category") or [] if c in Event_Category.__members__]
    if categories:
        conditions.append(_has_event_type(EventType.event_category.in_(categories)))
    type_ids = _ids(clause.get("event_type_id"))
    if type_ids:
        conditions.append(_has_event_type(EventType.id.in_(type_ids)))
    tag_ids = _ids(clause.get("event_tag_id"))
    if tag_ids:
        conditions.append(
            select(EventTag_x_EventInstance.event_instance_id)
            .where(
                EventTag_x_EventInstance.event_instance_id == EventInstance.id,
                EventTag_x_EventInstance.event_tag_id.in_(tag_ids),
            )
            .exists()
        )
    for key, category in F_INDICATORS.items():
        flag = clause.get(key)
        if flag is not None:
            has_category = _has_event_type(EventType.event_category == category)
            conditions.append(has_category if flag else ~has_category)
    ao_org_id = clause.get("ao_org_id")
    if isinstance(ao_org_id, int):
        conditions.append(EventInstance.org_id == ao_org_id)
    return and_(*conditions) if conditions else None


def _filter_conditions(auto_filters: Dict[str, Any]) -> list[ColumnElement[bool]]:
    """Conditions on the event for an achievement's `auto_filters`.

    An event counts when it matches every include clause and no exclude clause. Within a clause every key
    must match, and a key with a list matches any of its values. Unknown keys are ignored.
    """
    includes = [c for c in map(_clause_condition, auto_filters.get("include") or []) if c is not None]
    excludes = [c for c in map(_clause_condition, auto_filters.get("exclude") or []) if c is not None]
    if excludes:
        includes.append(not_(or_(*excludes)))
    return includes


def _build_metric_columns(threshold_type: str):
    if threshold_type in ("posts", "posts_at_ao"):
        # posts_at_ao is posts narrowed to an AO by an ao_org_id filter; without one it counts every post.
        return func.count(Attendance.id)
    if threshold_type == "unique_aos":
        # Events held at the region itself rather than at an AO don't count.
        return func.count(distinct(case((Org.org_type == Org_Type.ao, EventInstance.org_id))))
    if threshold_type == "qs":
        return func.count(Attendance.id).filter(Attendance.attendance_type == Attendance_Type.q)
    raise ValueError(f"Unsupported auto_threshold_type: {threshold_type}")


def _compute_all_period_metrics(
    session: Session, achievement: Achievement, threshold_type: str, today: date
) -> list[tuple[int, int, int, int]]:
    """Return list of (user_id, award_year, award_period, metric).

    Counts actual (not planned) attendance at active events, one query per achievement covering every
    elapsed period of the current year (or lifetime).
    """
    print(f"Computing metrics for achievement={achievement.id} ({threshold_type})...")
    metric_col = _build_metric_columns(threshold_type)
    cadence = str(achievement.auto_cadence.name).lower()

    filters = [
        Attendance.is_planned.is_(False),
        EventInstance.is_active.is_(True),
        EventInstance.start_date <= today,
        *_filter_conditions(achievement.auto_filters or {}),
    ]
    if achievement.specific_org_id:
        filters.append(User.home_region_id == achievement.specific_org_id)

    year = today.year
    if cadence == "lifetime":
        award_year = literal(-1)
        period_expr = literal(-1)
    else:
        award_year = literal(year)
        filters.append(EventInstance.start_date >= date(year, 1, 1))
        month = func.extract("month", EventInstance.start_date)
        if cadence == "weekly":
            period_expr = func.extract("week", EventInstance.start_date)
        elif cadence == "monthly":
            period_expr = month
        elif cadence == "quarterly":
            period_expr = func.floor((month - 1) / 3) + 1
        elif cadence == "yearly":
            period_expr = literal(1)
        else:
            raise ValueError(f"Unsupported cadence: {cadence}")

    query = (
        select(
            Attendance.user_id.label("user_id"),
            func.cast(award_year, Integer).label("award_year"),
            func.cast(period_expr, Integer).label("award_period"),
            metric_col.label("metric"),
        )
        .join(EventInstance, EventInstance.id == Attendance.event_instance_id)
        .join(Org, Org.id == EventInstance.org_id)
        .join(User, User.id == Attendance.user_id)
        .where(*filters)
        .group_by("user_id", "award_year", "award_period")
    )
    rows = [(r[0], r[1], r[2], int(r[3])) for r in session.execute(query).all()]
    if cadence == "weekly":
        # Weeks are ISO week numbers keyed by calendar year; weeks past the current ISO week are dropped.
        # Early-January days in the previous ISO year's last week are dropped until the run date reaches that
        # week number, then counted with late December's week of the same number. When late December falls in
        # the next ISO year's week 1, this keeps only week 1 and counts those days with early January's.
        rows = [r for r in rows if 1 <= r[2] <= today.isocalendar().week]
    return rows


# ---------------------------------------------------------------------------
# Core awarding logic
# ---------------------------------------------------------------------------


@dataclass
class CandidateAward:
    achievement_id: int
    user_id: int
    award_year: int
    award_period: int
    metric: int


def process_achievement(session: Session, achievement: Achievement, today: date) -> List[CandidateAward]:
    if not achievement.auto_award or not achievement.is_active:
        return []
    if not achievement.auto_threshold or not achievement.auto_threshold_type:
        return []

    threshold_type = str(achievement.auto_threshold_type).lower()
    if threshold_type not in SUPPORTED_THRESHOLD_TYPES:
        return []

    all_rows = _compute_all_period_metrics(session, achievement, threshold_type, today)
    if not all_rows:
        return []

    # Collect unique (year, period)
    period_keys = {(r[1], r[2]) for r in all_rows}

    # Prefetch all existing awards for this achievement & these periods
    existing_map: dict[tuple[int, int], set[int]] = {k: set() for k in period_keys}
    period_list = list(period_keys)
    if period_list:
        existing_query = (
            select(
                Achievement_x_User.user_id,
                Achievement_x_User.award_year,
                Achievement_x_User.award_period,
            )
            .filter(Achievement_x_User.achievement_id == achievement.id)
            .filter(tuple_(Achievement_x_User.award_year, Achievement_x_User.award_period).in_(list(period_keys)))
        )
        # Note: Using period_keys directly inside IN since SQLAlchemy will expand tuple set properly.
        # If dialect issues arise, replace with list(year_period_tuples).
        for user_id, y, p in session.execute(existing_query).all():
            existing_map.setdefault((y, p), set()).add(user_id)

    awards: list[CandidateAward] = []
    for user_id, award_year, award_period, metric in all_rows:
        if metric >= achievement.auto_threshold and user_id not in existing_map.get((award_year, award_period), set()):
            awards.append(
                CandidateAward(
                    achievement_id=achievement.id,
                    user_id=user_id,
                    award_year=award_year,
                    award_period=award_period,
                    metric=metric,
                )
            )
    return awards


def award_candidates(session: Session, candidates: Sequence[CandidateAward], dry_run: bool) -> None:
    """Persist awards efficiently.

    Uses a single bulk INSERT .. ON CONFLICT DO NOTHING for Postgres to avoid per-row round trips.
    Falls back to no-op when dry-run.
    """
    if not candidates:
        return
    if dry_run:
        for c in candidates:
            print(
                "[DRY-RUN] Would award achievement="
                f"{c.achievement_id} user={c.user_id} year={c.award_year} "
                f"period={c.award_period} metric={c.metric}"
            )
        print(f"[DRY-RUN] Total new awards: {len(candidates)}")
        return

    now = datetime.now(UTC).date()
    rows = [
        {
            "achievement_id": c.achievement_id,
            "user_id": c.user_id,
            "award_year": c.award_year,
            "award_period": c.award_period,
            "date_awarded": now,
        }
        for c in candidates
    ]

    # Bulk insert with ON CONFLICT DO NOTHING (composite PK prevents duplicates in races)
    stmt = pg_insert(Achievement_x_User).values(rows)
    stmt = stmt.on_conflict_do_nothing(
        index_elements=[
            Achievement_x_User.achievement_id,
            Achievement_x_User.user_id,
            Achievement_x_User.award_year,
            Achievement_x_User.award_period,
        ]
    )
    result = session.execute(stmt)
    session.commit()

    inserted = result.rowcount if result.rowcount is not None else 0
    print(f"Inserted {inserted} new achievement awards (requested {len(rows)}).")
    if inserted < len(rows):
        print("Some awards already existed and were skipped.")


# ---------------------------------------------------------------------------
# Achievement posting logic
# ---------------------------------------------------------------------------


@dataclass
class AwardedUserInfo:
    """Container for user info needed to post achievements."""

    user_id: int
    slack_user_id: str


@dataclass
class RegionAchievementGroup:
    """Groups achievement candidates by region for posting."""

    team_id: str
    slack_settings: SlackSettings
    # Map of achievement_id -> list of (AwardedUserInfo, CandidateAward)
    achievements: Dict[int, List[Tuple[AwardedUserInfo, CandidateAward]]]


def _build_achievement_message(achievement: Achievement, user_tag: str) -> str:
    """Build a message for a single achievement award."""
    msg = f"🏆 *{escape_mrkdwn(achievement.name)}*"
    if achievement.description:
        msg += f"\n_{escape_mrkdwn(achievement.description)}_"
    msg += f"\n\nEarned by {user_tag}!"
    if achievement.image_url:
        msg += f"\n{achievement.image_url}"
    return msg


def _build_achievement_blocks(achievement: Achievement, user_tag: str) -> List[Dict]:
    """Build Slack blocks for a single achievement award."""
    blocks = [
        {
            "type": "section",
            "text": {"type": "mrkdwn", "text": f"🏆 *{escape_mrkdwn(achievement.name)}*\nEarned by {user_tag}!"},
        }
    ]
    if achievement.description:
        blocks.append(
            {"type": "context", "elements": [{"type": "mrkdwn", "text": f"_{escape_mrkdwn(achievement.description)}_"}]}
        )
    if achievement.image_url:
        blocks.append({"type": "image", "image_url": achievement.image_url, "alt_text": achievement.name})
    return blocks


def _build_summary_message(achievement: Achievement, user_awards: List[Tuple[AwardedUserInfo, CandidateAward]]) -> str:
    """Build a summary line for an achievement with multiple earners."""
    user_mentions = []
    user_counts: Dict[str, int] = defaultdict(int)

    for user_info, _candidate in user_awards:
        user_counts[user_info.slack_user_id] += 1

    for slack_user_id, count in user_counts.items():
        mention = f"<@{slack_user_id}>"
        if count > 1:
            mention += f" (x{count})"
        user_mentions.append(mention)

    earners = ", ".join(user_mentions)
    desc = f": {escape_mrkdwn(achievement.description)}" if achievement.description else ""
    return f"🏆 *{escape_mrkdwn(achievement.name)}*{desc}\nEarned by {earners}"


def _build_dm_message(achievement: Achievement) -> str:
    """Build a DM message for an individual achievement notification."""
    msg = f"🎉 Congratulations! You've earned an achievement!\n\n🏆 *{escape_mrkdwn(achievement.name)}*"
    if achievement.description:
        msg += f"\n_{escape_mrkdwn(achievement.description)}_"
    if achievement.image_url:
        msg += f"\n{achievement.image_url}"
    return msg


def _build_dm_blocks(achievement: Achievement) -> List[Dict]:
    """Build Slack blocks for an achievement DM."""
    blocks = [
        {
            "type": "section",
            "text": {
                "type": "mrkdwn",
                "text": f"🎉 Congratulations! You've earned an achievement!\n\n🏆 *{escape_mrkdwn(achievement.name)}*",
            },
        }
    ]
    if achievement.description:
        blocks.append(
            {"type": "context", "elements": [{"type": "mrkdwn", "text": f"_{escape_mrkdwn(achievement.description)}_"}]}
        )
    if achievement.image_url:
        blocks.append({"type": "image", "image_url": achievement.image_url, "alt_text": achievement.name})
    return blocks


def post_achievements(session: Session, candidates: Sequence[CandidateAward], dry_run: bool) -> List[str]:
    """Post achievement notifications based on each region's settings.

    Returns the team ids whose Slack client lookup or any Slack post failed.
    A workspace with no installation, or with no achievement channel when it
    posts to a channel, is skipped without counting. A send_in_dms_only
    workspace needs no channel.

    Groups candidates by their home region's Slack space and posts according
    to the region's achievement_send_option setting:
    - post_individually: Post each achievement separately in achievement_channel
    - post_summary: Post a daily summary grouped by achievement in achievement_channel
    - send_in_dms_only: Send DM to each user for their achievements
    """
    if not candidates:
        return []

    # Gather all unique user_ids and achievement_ids
    user_ids = list({c.user_id for c in candidates})
    achievement_ids = list({c.achievement_id for c in candidates})

    # Load users with their home regions
    users_query = select(User).filter(User.id.in_(user_ids))
    users_by_id: Dict[int, User] = {u.id: u for u in session.scalars(users_query).all()}

    # Load achievements
    achievements_query = select(Achievement).filter(Achievement.id.in_(achievement_ids))
    achievements_by_id: Dict[int, Achievement] = {a.id: a for a in session.scalars(achievements_query).all()}

    # Find unique home_region_ids (filter out None)
    home_region_ids = list({u.home_region_id for u in users_by_id.values() if u.home_region_id})
    if not home_region_ids:
        print("No users with home regions found. Skipping achievement posting.")
        return []

    # Load SlackSpaces for home regions via Org_x_SlackSpace
    slack_space_query = (
        select(Org_x_SlackSpace.org_id, SlackSpace)
        .join(SlackSpace, SlackSpace.id == Org_x_SlackSpace.slack_space_id)
        .filter(Org_x_SlackSpace.org_id.in_(home_region_ids))
    )
    region_slack_spaces: Dict[int, SlackSpace] = {}
    for org_id, slack_space in session.execute(slack_space_query).all():
        region_slack_spaces[org_id] = slack_space

    if not region_slack_spaces:
        print("No Slack spaces found for user home regions. Skipping achievement posting.")
        return []

    # Get all team_ids we need slack users for
    team_ids = list({ss.team_id for ss in region_slack_spaces.values()})

    # Load SlackUsers for all our users across all relevant teams
    slack_users_query = select(SlackUser).filter(SlackUser.user_id.in_(user_ids), SlackUser.slack_team_id.in_(team_ids))
    # Map: (user_id, team_id) -> SlackUser
    slack_users_map: Dict[Tuple[int, str], SlackUser] = {}
    for su in session.scalars(slack_users_query).all():
        slack_users_map[(su.user_id, su.slack_team_id)] = su

    # Group candidates by region (team_id)
    region_groups: Dict[str, RegionAchievementGroup] = {}

    for candidate in candidates:
        user = users_by_id.get(candidate.user_id)
        if not user or not user.home_region_id:
            continue

        slack_space = region_slack_spaces.get(user.home_region_id)
        if not slack_space:
            continue

        team_id = slack_space.team_id
        slack_user = slack_users_map.get((user.id, team_id))
        if not slack_user:
            continue

        # Initialize group if needed
        if team_id not in region_groups:
            settings = (
                SlackSettings.from_stored(slack_space.settings)
                if slack_space.settings
                else SlackSettings(team_id=team_id)
            )
            region_groups[team_id] = RegionAchievementGroup(
                team_id=team_id,
                slack_settings=settings,
                achievements={},
            )

        group = region_groups[team_id]
        user_info = AwardedUserInfo(
            user_id=user.id,
            slack_user_id=slack_user.slack_id,
        )

        if candidate.achievement_id not in group.achievements:
            group.achievements[candidate.achievement_id] = []
        group.achievements[candidate.achievement_id].append((user_info, candidate))

    failed_team_ids: List[str] = []
    # Post for each region based on settings
    for team_id, group in region_groups.items():
        settings = group.slack_settings

        # Check if achievements are enabled
        if not settings.send_achievements:
            print(f"[{team_id}] Achievement posting disabled. Skipping.")
            continue

        send_option = settings.achievement_send_option or "post_summary"
        achievement_channel = settings.achievement_channel

        if dry_run:
            print(f"[DRY-RUN] [{team_id}] Would post achievements with option: {send_option}")
            for ach_id, user_awards in group.achievements.items():
                ach = achievements_by_id.get(ach_id)
                ach_name = ach.name if ach else "Unknown"
                print(f"  - {ach_name} (achievement {ach_id}): {len(user_awards)} member(s)")
            continue

        try:
            client = slack_client_for_team(team_id)
        except Exception as e:
            print(f"[{team_id}] Error getting Slack client: {type(e).__name__}. Skipping.")
            failed_team_ids.append(team_id)
            continue
        if client is None:
            print(f"[{team_id}] No Slack installation available. Skipping.")
            continue

        if send_option == "post_individually":
            sent, failed = _post_individually(client, achievement_channel, group, achievements_by_id, team_id)
        elif send_option == "post_summary":
            sent, failed = _post_summary(client, achievement_channel, group, achievements_by_id, team_id)
        elif send_option == "send_in_dms_only":
            sent, failed = _send_dms(client, group, achievements_by_id, team_id)
        else:
            print(f"[{team_id}] Unknown send_option: {send_option}. Defaulting to summary.")
            sent, failed = _post_summary(client, achievement_channel, group, achievements_by_id, team_id)
        # Counts only: the award rows record who earned what, and failures were logged with their IDs.
        fields = {
            "team_id": team_id,
            "send_option": send_option,
            "awards": sum(len(user_awards) for user_awards in group.achievements.values()),
            "messages_sent": sent,
            "messages_failed": failed,
        }
        logger.info(
            "%s",
            " ".join(["slack.achievements.region_complete", *(f"{key}={value}" for key, value in fields.items())]),
            extra={"json_fields": {"event": "slack.achievements.region_complete", **fields}},
        )
        if failed:
            failed_team_ids.append(team_id)

    return failed_team_ids


def _post_individually(
    client: WebClient,
    channel: str,
    group: RegionAchievementGroup,
    achievements_by_id: Dict[int, Achievement],
    team_id: str,
) -> Tuple[int, int]:
    """Post each achievement as an individual message; return how many messages were sent and how many failed."""
    sent = failed = 0
    if not channel:
        print(f"[{team_id}] No achievement channel configured. Skipping individual posts.")
        return sent, failed

    for ach_id, user_awards in group.achievements.items():
        achievement = achievements_by_id.get(ach_id)
        if not achievement:
            continue

        for user_info, _candidate in user_awards:
            user_tag = f"<@{user_info.slack_user_id}>"
            msg = _build_achievement_message(achievement, user_tag)
            blocks = _build_achievement_blocks(achievement, user_tag)

            try:
                client.chat_postMessage(channel=channel, text=msg, blocks=blocks)
                sent += 1
            except Exception as e:
                failed += 1
                log_error_event(
                    logger,
                    "slack.achievements.post_failed",
                    e,
                    team_id=team_id,
                    achievement_id=ach_id,
                    user_id=user_info.user_id,
                )
    return sent, failed


def _post_summary(
    client: WebClient,
    channel: str,
    group: RegionAchievementGroup,
    achievements_by_id: Dict[int, Achievement],
    team_id: str,
) -> Tuple[int, int]:
    """Post a single summary of all achievements earned; return how many messages were sent and how many failed."""
    if not channel:
        print(f"[{team_id}] No achievement channel configured. Skipping summary post.")
        return 0, 0

    # Build sections with their corresponding achievements for image support
    section_data: List[Tuple[Achievement, str]] = []
    for ach_id, user_awards in group.achievements.items():
        achievement = achievements_by_id.get(ach_id)
        if not achievement:
            continue

        section_text = _build_summary_message(achievement, user_awards)
        section_data.append((achievement, section_text))

    if not section_data:
        return 0, 0

    today_str = datetime.now(UTC).strftime("%B %d, %Y")
    header = f"📊 *Achievement Summary for {today_str}*"
    full_msg = header + "\n\n" + "\n\n".join([text for _, text in section_data])

    blocks = [
        {"type": "header", "text": {"type": "plain_text", "text": f"📊 Achievement Summary for {today_str}"}},
        {"type": "divider"},
    ]
    for achievement, section_text in section_data:
        blocks.append({"type": "section", "text": {"type": "mrkdwn", "text": section_text}})
        if achievement.image_url:
            blocks.append({"type": "image", "image_url": achievement.image_url, "alt_text": achievement.name})

    try:
        client.chat_postMessage(channel=channel, text=full_msg, blocks=blocks)
    except Exception as e:
        log_error_event(logger, "slack.achievements.summary_failed", e, team_id=team_id)
        return 0, 1
    return 1, 0


def _send_dms(
    client: WebClient,
    group: RegionAchievementGroup,
    achievements_by_id: Dict[int, Achievement],
    team_id: str,
) -> Tuple[int, int]:
    """Send DMs to each user for their achievements; return how many were sent and how many failed."""
    # Group by user to batch their achievements
    user_achievements: Dict[str, List[Tuple[Achievement, CandidateAward]]] = defaultdict(list)

    for ach_id, user_awards in group.achievements.items():
        achievement = achievements_by_id.get(ach_id)
        if not achievement:
            continue

        for user_info, candidate in user_awards:
            user_achievements[user_info.slack_user_id].append((achievement, candidate))

    sent = failed = 0
    for slack_user_id, achievements in user_achievements.items():
        for achievement, candidate in achievements:
            msg = _build_dm_message(achievement)
            blocks = _build_dm_blocks(achievement)

            try:
                client.chat_postMessage(channel=slack_user_id, text=msg, blocks=blocks)
                sent += 1
            except Exception as e:
                failed += 1
                log_error_event(
                    logger,
                    "slack.achievements.dm_failed",
                    e,
                    team_id=team_id,
                    achievement_id=achievement.id,
                    user_id=candidate.user_id,
                )
    return sent, failed


def run(achievement_id=None, dry_run=False, skip_post=False, today: date | None = None):
    print(f"Auto-award achievements started at {datetime.now(UTC).isoformat()}")
    print(f"Arguments: achievement_id={achievement_id}, dry_run={dry_run}, today={today}")

    today = today if today is not None else datetime.now(UTC).date()
    with get_session() as session:
        ach_query = select(Achievement).filter(Achievement.auto_award.is_(True), Achievement.is_active.is_(True))
        if achievement_id:
            ach_query = ach_query.filter(Achievement.id == achievement_id)
        achievements = session.scalars(ach_query).all()
        print(f"Processing {len(achievements)} achievements...")
        total_candidates = 0
        all_candidates = []
        for ach in achievements:
            cands = process_achievement(session, ach, today)
            award_candidates(session, cands, dry_run)
            total_candidates += len(cands)
            all_candidates.extend(cands)

        # Post achievement notifications
        failed_team_ids: List[str] = []
        if all_candidates and not skip_post:
            print(f"\nPosting {len(all_candidates)} achievement notifications...")
            failed_team_ids = post_achievements(session, all_candidates, dry_run)

        # save a csv of candidates for record-keeping
        if all_candidates and dry_run:
            with open(f"achievement_candidates_{today}.csv", "w") as f:
                f.write("achievement_id,user_id,award_year,award_period,metric\n")
                for c in all_candidates:
                    f.write(f"{c.achievement_id},{c.user_id},{c.award_year},{c.award_period},{c.metric}\n")
        print(f"Done. Candidates processed: {total_candidates}")

    # Awards are committed as each achievement is processed, so failing here reports the
    # failed notifications without undoing any award.
    if failed_team_ids:
        print(f"Notifications failed for {len(failed_team_ids)} workspace(s): {', '.join(failed_team_ids)}")
        raise RuntimeError(f"Achievement notifications failed for {len(failed_team_ids)} workspace(s)")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Auto-award achievements")
    parser.add_argument("--achievement-id", type=int, help="Process only a single achievement id", default=None)
    parser.add_argument("--dry-run", action="store_true", help="Do not persist, only log actions")
    parser.add_argument("--skip-post", action="store_true", help="Skip posting achievements to Slack")
    parser.add_argument(
        "--today", type=str, help="Override today's date (YYYY-MM-DD, UTC) for backfilling / testing", default=None
    )
    args = parser.parse_args(argv)
    # A command-line run needs INFO on stderr to show each region's delivery counts. A no-op when the
    # root logger already has a handler.
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    run(
        achievement_id=args.achievement_id,
        dry_run=args.dry_run,
        skip_post=args.skip_post,
        today=datetime.strptime(args.today, "%Y-%m-%d").date() if args.today else None,
    )


if __name__ == "__main__":  # pragma: no cover
    main()
