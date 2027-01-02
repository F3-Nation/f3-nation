"""
Achievement management feature module.

Not live: these screens open only for regions listed in ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS, and nothing
schedules the automatic award job (scripts/award_achievements.py).

This module provides:
- Achievement configuration (enable/disable, channel selection)
- Create, edit, delete custom achievements for a region
- Manual achievement tagging
"""

import copy
import json
import re
from contextlib import contextmanager
from datetime import datetime
from logging import Logger, getLogger
from typing import Any, Dict, Iterator, List, Optional

import pytz
from f3_data_models.models import (
    Achievement,
    Achievement_Cadence,
    Achievement_x_User,
    EventTag,
    EventType,
    SlackSpace,
    SlackUser,
    User_Status,
)
from f3_data_models.utils import DbManager, session_scope
from slack_sdk.models.blocks import (
    ContextBlock,
    DividerBlock,
    HeaderBlock,
    InputBlock,
    SectionBlock,
)
from slack_sdk.models.blocks.basic_components import MarkdownTextObject, Option, PlainTextObject
from slack_sdk.models.blocks.block_elements import (
    ButtonElement,
    ChannelSelectElement,
    CheckboxesElement,
    NumberInputElement,
    OverflowMenuElement,
    PlainTextInputElement,
    RadioButtonsElement,
    StaticMultiSelectElement,
    StaticSelectElement,
)
from slack_sdk.web import WebClient
from sqlalchemy import or_, select
from sqlalchemy.exc import SQLAlchemyError

from infrastructure.api_client.client import get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiError
from utilities.builders import add_loading_form, send_error_response
from utilities.constants import ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS
from utilities.database.orm import SlackSettings
from utilities.database.settings import settings_patch, workspace_admin_scope
from utilities.database.special_queries import get_admin_users
from utilities.helper_functions import (
    _parse_view_private_metadata,
    escape_mrkdwn,
    get_stored_workspace_settings,
    get_user,
    inactive_user_names,
    listed_name,
    listed_names,
    log_error_event,
    parse_stored_settings,
    safe_convert,
    safe_get,
    update_local_region_records,
)
from utilities.slack.actions import LOADING_ID
from utilities.slack.sdk_orm import SdkBlockView, as_selector_options
from utilities.slack_tokens.refresh import share_token_lock

# =============================================================================
# Action IDs
# =============================================================================
# Config modal
ACHIEVEMENT_CONFIG_CALLBACK_ID = "achievement-config-id"
ACHIEVEMENT_CONFIG_ENABLE = "achievement-config-enable"
ACHIEVEMENT_CONFIG_CHANNEL = "achievement-config-channel"
ACHIEVEMENT_CONFIG_SEND_OPTION = "achievement-config-send-option"
ACHIEVEMENT_CONFIG_NEW_BTN = "achievement-config-new-btn"
ACHIEVEMENT_CONFIG_MANAGE_BTN = "achievement-config-manage-btn"
ACHIEVEMENT_CONFIG_ACHIEVEMENTS_LIST = "achievement-config-list"

# New/Edit achievement modal
ACHIEVEMENT_NEW_CALLBACK_ID = "achievement-new-id"
ACHIEVEMENT_NEW_NAME = "achievement-new-name"
ACHIEVEMENT_NEW_DESCRIPTION = "achievement-new-description"
ACHIEVEMENT_NEW_IMAGE = "achievement-new-image"
ACHIEVEMENT_NEW_AUTO_MANUAL = "achievement-new-auto-manual"
ACHIEVEMENT_NEW_PERIOD = "achievement-new-period"
ACHIEVEMENT_NEW_METRIC = "achievement-new-metric"
ACHIEVEMENT_NEW_THRESHOLD = "achievement-new-threshold"
ACHIEVEMENT_NEW_FILTER_INCLUDE_CATEGORY = "achievement-new-filter-inc-cat"
ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TYPE = "achievement-new-filter-inc-type"
ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TAG = "achievement-new-filter-inc-tag"
ACHIEVEMENT_NEW_FILTER_EXCLUDE_CATEGORY = "achievement-new-filter-exc-cat"
ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TYPE = "achievement-new-filter-exc-type"
ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TAG = "achievement-new-filter-exc-tag"
ACHIEVEMENT_NEW_HIDDEN_FILTERS_NOTICE = "achievement-new-hidden-filters-notice"

# Manage achievements modal
ACHIEVEMENT_MANAGE_CALLBACK_ID = "achievement-manage-id"
ACHIEVEMENT_MANAGE_OVERFLOW = "achievement-manage-overflow"

# Tag achievement modal (manual tagging)
ACHIEVEMENT_TAG_CALLBACK_ID = "achievement-tag-id"
ACHIEVEMENT_TAG_SELECT = "achievement-tag-select"
ACHIEVEMENT_TAG_PAX = "achievement-tag-pax"
ACHIEVEMENT_TAG_DATE = "achievement-tag-date"


# =============================================================================
# Service Class - Business Logic
# =============================================================================
class AchievementService:
    """Service class for achievement business logic."""

    @staticmethod
    def get_all_achievements(org_id: int) -> List[Achievement]:
        """Get all active achievements (region-specific + global)."""
        return DbManager.find_records(
            Achievement,
            filters=[
                Achievement.is_active,
                or_(Achievement.specific_org_id == org_id, Achievement.specific_org_id.is_(None)),
            ],
        )

    @staticmethod
    def get_region_achievements(org_id: int) -> List[Achievement]:
        """Get only region-specific achievements."""
        return DbManager.find_records(
            Achievement,
            filters=[
                Achievement.is_active,
                Achievement.specific_org_id == org_id,
            ],
        )

    @staticmethod
    def create_achievement(
        name: str,
        org_id: int,
        description: Optional[str] = None,
        image_url: Optional[str] = None,
        auto_award: bool = False,
        auto_cadence: Optional[Achievement_Cadence] = None,
        auto_threshold: Optional[int] = None,
        auto_threshold_type: Optional[str] = None,
        auto_filters: Optional[Dict[str, Any]] = None,
    ) -> dict:
        """Create a new region-specific achievement."""
        if not org_id:
            # Without a region the bot's nation-wide key would create a nation-wide achievement.
            raise AchievementRefused(UNLINKED_WORKSPACE)
        fields = _api_fields(
            name=name,
            description=description,
            image_url=image_url,
            auto_award=auto_award,
            auto_cadence=auto_cadence,
            auto_threshold=auto_threshold,
            auto_threshold_type=auto_threshold_type,
            auto_filters=auto_filters or {},
        )
        return save_achievement({**fields, "specificOrgId": org_id})

    @staticmethod
    def update_achievement(
        achievement_id: int,
        org_id: int,
        name: Optional[str] = None,
        description: Optional[str] = None,
        image_url: Optional[str] = None,
        auto_award: Optional[bool] = None,
        auto_cadence: Optional[Achievement_Cadence] = None,
        auto_threshold: Optional[int] = None,
        auto_threshold_type: Optional[str] = None,
        auto_filters: Optional[Dict[str, Any]] = None,
    ) -> None:
        """Update one of the region's own achievements; fields left as None keep their stored value."""
        _require_region_achievement(achievement_id, org_id)
        fields = _api_fields(
            name=name,
            description=description,
            image_url=image_url,
            auto_award=auto_award,
            auto_cadence=auto_cadence,
            auto_threshold=auto_threshold,
            auto_threshold_type=auto_threshold_type,
            auto_filters=auto_filters,
        )
        if fields:
            save_achievement({**fields, "id": achievement_id})

    @staticmethod
    def delete_achievement(achievement_id: int, org_id: int) -> None:
        """Soft-delete one of the region's own achievements."""
        _require_region_achievement(achievement_id, org_id)
        deactivate_achievement(achievement_id)

    @staticmethod
    def get_event_types(org_id: int) -> List[EventType]:
        """Get all event types for the org."""
        return DbManager.find_records(
            EventType,
            filters=[
                EventType.is_active,
                or_(EventType.specific_org_id == org_id, EventType.specific_org_id.is_(None)),
            ],
        )

    @staticmethod
    def get_event_tags(org_id: int) -> List[EventTag]:
        """Get all event tags for the org."""
        return DbManager.find_records(
            EventTag,
            filters=[
                EventTag.is_active,
                or_(EventTag.specific_org_id == org_id, EventTag.specific_org_id.is_(None)),
            ],
        )

    @staticmethod
    @contextmanager
    def workspace_held(settings: SlackSettings) -> Iterator[SlackSettings | None]:
        """Yields the workspace's stored settings, or None if it no longer belongs to the authorized region.

        The row stays share-locked until the block ends, so the workspace can't move to another region while
        the block waits for the API to save awards. If the API call times out, the lock is released while the
        API may still be saving. A Slack token refresh waits too, and keeps the stored token if it can't wait.
        """
        with session_scope() as session:
            # A refresh takes the token lock before the row, so taking them in the other order could deadlock.
            share_token_lock(session, settings.team_id)
            workspace = session.scalar(
                select(SlackSpace).where(SlackSpace.team_id == settings.team_id).with_for_update(read=True)
            )
            current = parse_stored_settings(workspace, settings.team_id)
            yield current if current is not None and current.org_id == settings.org_id else None

    @staticmethod
    def get_user_achievements_for_year(user_ids: List[int], year: int) -> List[Achievement_x_User]:
        """Get all achievements for users in a given year."""
        return DbManager.find_records(
            Achievement_x_User,
            filters=[
                Achievement_x_User.user_id.in_(user_ids),
                Achievement_x_User.date_awarded >= datetime(year, 1, 1),
                Achievement_x_User.date_awarded <= datetime(year, 12, 31),
            ],
        )


# =============================================================================
# F3 API calls
# =============================================================================
ACHIEVEMENT_PATH = "/v1/achievement"
UNLINKED_WORKSPACE = "This workspace isn't linked to a region, so the achievement can't be saved."
# A timed-out award may have committed, so allow more time before declaring its outcome unknown.
AWARD_TIMEOUT_SECONDS = 20.0
NOT_REGION_ACHIEVEMENT = "This achievement isn't one of your region's achievements."


class AchievementRefused(Exception):
    """The bot turned down a save or delete itself; the message is for the Slack user."""


ACHIEVEMENT_SAVE_REFUSED = "The achievement couldn't be saved. Check its name, image URL and auto-award settings."
ACHIEVEMENT_AWARD_REFUSED = "The achievement couldn't be awarded. Reopen the form and try again."
ACHIEVEMENT_AWARD_UNCONFIRMED = (
    "We couldn't confirm whether the awards were saved. Submitting the form again with the same date is safe: nobody "
    "is awarded twice, and you'll be told who already has the achievement. The form opens with today's date, so check "
    "it first. Awards that were already saved won't be announced."
)
ACHIEVEMENT_HIDDEN_FILTER_REFUSED = (
    "This achievement has a filter that isn't shown here and can no longer be saved. "
    "Change it through the API, then try again."
)


def save_achievement(fields: dict) -> dict:
    """Creates an achievement, or updates the one ``fields["id"]`` names, through the API as the bot, and
    returns what the API sent."""
    return get_f3_api_client().post(ACHIEVEMENT_PATH, json=fields)


def deactivate_achievement(achievement_id: int) -> dict:
    """Soft-deletes an achievement through the API as the bot, and returns what the API sent."""
    return get_f3_api_client().delete(f"{ACHIEVEMENT_PATH}/id/{achievement_id}")


def award_achievement(achievement_id: int, org_id: int, user_ids: List[int], earned_on: str) -> dict:
    """Awards the achievement to F3 users through the API as the bot, for the period containing ``earned_on``
    (YYYY-MM-DD), and returns what the API sent: who was newly awarded and who already held it. A reply
    without both lists raises ``F3ApiError`` with status 0, like a lost one: the awards may be saved."""
    result = get_f3_api_client().post(
        f"{ACHIEVEMENT_PATH}/id/{achievement_id}/award",
        json={"orgId": org_id, "userIds": user_ids, "earnedOn": earned_on},
        timeout_seconds=AWARD_TIMEOUT_SECONDS,
    )
    if not isinstance(result, dict) or not all(
        isinstance(result.get(key), list) for key in ("awardedUserIds", "alreadyAwardedUserIds")
    ):
        raise F3ApiError(0, "Unexpected response from achievement award")
    return result


def _api_fields(
    name: Optional[str],
    description: Optional[str],
    image_url: Optional[str],
    auto_award: Optional[bool],
    auto_cadence: Optional[Achievement_Cadence],
    auto_threshold: Optional[int],
    auto_threshold_type: Optional[str],
    auto_filters: Optional[Dict[str, Any]],
) -> dict:
    """The API's field names for every value that isn't None; the API leaves an omitted field unchanged."""
    fields = {
        "name": name,
        "description": description,
        "imageUrl": image_url,
        "autoAward": auto_award,
        "autoCadence": auto_cadence.name.lower() if auto_cadence else None,
        "autoThreshold": auto_threshold,
        "autoThresholdType": auto_threshold_type,
        "autoFilters": auto_filters,
    }
    return {key: value for key, value in fields.items() if value is not None}


FORM_FILTER_KEYS = {"event_category", "event_type_id", "event_tag_id"}


def _clauses_outside_form(auto_filters: Optional[Dict[str, Any]]) -> Dict[str, list]:
    """The stored filter clauses the edit form has no controls for (any clause with a key such as ao_org_id or
    first_f_ind), by list. Each is kept whole, since splitting a clause changes which events it matches."""
    filters = auto_filters or {}
    return {
        kind: [c for c in filters.get(kind) or [] if not isinstance(c, dict) or set(c) - FORM_FILTER_KEYS]
        for kind in ("include", "exclude")
    }


def _numeric_f_indicators(clause: Any) -> Any:
    """The clause with any true/false F indicator (such as {"first_f_ind": true} from a direct DB write) as the 1/0
    the API accepts; the award job treats both the same."""
    if not isinstance(clause, dict):
        return clause
    return {
        key: int(value) if key.endswith("_f_ind") and isinstance(value, bool) else value
        for key, value in clause.items()
    }


def _require_region_achievement(achievement_id: int, org_id: Optional[int]) -> Achievement:
    """The bot calls the API with nation-wide rights, so it refuses an achievement that isn't an active one of
    this region's, and any achievement when the workspace has no region."""
    if not org_id:
        raise AchievementRefused(UNLINKED_WORKSPACE)
    achievement = _find_achievement(achievement_id)
    if achievement is None or not achievement.is_active or achievement.specific_org_id != org_id:
        raise AchievementRefused(NOT_REGION_ACHIEVEMENT)
    return achievement


def _find_achievement(achievement_id: int) -> Optional[Achievement]:
    """The achievement, or None when there is none with this id."""
    found = DbManager.find_records(Achievement, filters=[Achievement.id == achievement_id])
    return found[0] if found else None


def _log_token(value) -> str:
    """``value`` when it is an API error or issue code (letters and underscores only), else ``?``."""
    return value if isinstance(value, str) and re.fullmatch(r"[A-Za-z_]{1,40}", value) else "?"


FILTER_REFUSAL = re.compile(r"A filter names an (AO|event type|event tag) this achievement can't use")


FILTER_REFUSAL_KEYS = {"event type": "event_type_id", "event tag": "event_tag_id"}


def _refused_for_kept_filter(error: F3ApiError, kept: Dict[str, list]) -> bool:
    """Whether the API refused the save because of a clause the edit kept: an AO reason (the form never sends an
    AO), an event type or tag reason when a kept clause names one, or a field issue under autoFilters. An event
    type or tag reason with no kept clause naming one is about the form's own pick, so its reason is shown."""
    try:
        payload = json.loads(error.detail)
        message, issues = payload.get("message"), safe_get(payload, "data", "issues")
    except (ValueError, AttributeError):
        return False
    if not (kept["include"] or kept["exclude"]):
        return False
    match = FILTER_REFUSAL.fullmatch(str(message))
    if match:
        key = FILTER_REFUSAL_KEYS.get(match.group(1))
        if key is None:
            return True
        return any(isinstance(c, dict) and key in c for kind in ("include", "exclude") for c in kept[kind])
    return isinstance(issues, list) and any(
        isinstance(issue, dict) and safe_get(issue, "path", 0) == "autoFilters" for issue in issues
    )


def _refusal(error: F3ApiError, general: str = ACHIEVEMENT_SAVE_REFUSED) -> tuple[str, str]:
    """For a refused save or award: the API's reason, or ``general`` when it gives none or reports field issues, and a
    log summary that names error codes and fields but never an input value."""
    try:
        payload = json.loads(error.detail)
    except ValueError:
        payload = None
    if not isinstance(payload, dict):
        return general, "code=?"
    summary = f"code={_log_token(payload.get('code'))}"
    issues = safe_get(payload, "data", "issues")
    if isinstance(issues, list) and issues:
        fields = [
            f"{_log_token(safe_get(issue, 'path', 0))}:{_log_token(issue.get('code'))}"
            for issue in issues
            if isinstance(issue, dict)
        ]
        return general, f"{summary} issues={','.join(fields)}"
    message = payload.get("message")
    if not isinstance(message, str) or not message:
        return general, summary
    return message, summary


# =============================================================================
# Views Class - Slack UI Construction
# =============================================================================
# Slack rejects a section whose text is over 3,000 characters; the "…and N more" notice stays inside the remainder.
ACHIEVEMENT_LIST_LIMIT = 2900


def _listed_achievements(lines: List[str]) -> str:
    """Join escaped achievement lines up to the section limit, then say how many were left out."""
    text = ""
    for index, line in enumerate(lines):
        candidate = f"{text}\n{line}" if text else line
        if text and len(candidate) > ACHIEVEMENT_LIST_LIMIT:
            return f"{text}\n_…and {len(lines) - index} more_"
        text = candidate
    return text


class AchievementViews:
    """Class for building Slack modal views related to achievements."""

    @staticmethod
    def build_config_modal(
        region_record: SlackSettings,
        achievements: List[Achievement],
    ) -> SdkBlockView:
        """Build the main achievement configuration modal."""
        # Build achievement list text
        if achievements:
            achievement_lines = []
            for a in achievements:
                scope = "🌐 Global" if a.specific_org_id is None else "📍 Region"
                mode = "Auto" if a.auto_award else "Manual"
                description = f": _{listed_name(a.description)}_" if a.description else ""
                achievement_lines.append(f"• *{listed_name(a.name)}* ({scope}, {mode}){description}")
            achievement_list_text = _listed_achievements(achievement_lines)
        else:
            achievement_list_text = "_No achievements configured_"

        blocks = [
            InputBlock(
                label=PlainTextObject(text="Enable Achievement Reporting"),
                element=RadioButtonsElement(
                    options=as_selector_options(
                        names=["Enabled", "Disabled"],
                        values=["enabled", "disabled"],
                    ),
                    action_id=ACHIEVEMENT_CONFIG_ENABLE,
                ),
                block_id=ACHIEVEMENT_CONFIG_ENABLE,
                optional=False,
            ),
            InputBlock(
                label=PlainTextObject(text="Achievement Reporting Channel"),
                element=ChannelSelectElement(
                    placeholder=PlainTextObject(text="Select a channel..."),
                    action_id=ACHIEVEMENT_CONFIG_CHANNEL,
                ),
                block_id=ACHIEVEMENT_CONFIG_CHANNEL,
                optional=True,
                hint=PlainTextObject(text="Channel where achievement announcements will be posted"),
            ),
            InputBlock(
                label=PlainTextObject(text="How should achievements be posted?"),
                element=RadioButtonsElement(
                    options=[
                        Option(
                            text=PlainTextObject(text="Post each achievement individually"),
                            value="post_individually",
                            description=PlainTextObject(
                                text="Warning! This can generate a lot of notifications in the achievement channel"
                            ),
                        ),
                        Option(
                            text=PlainTextObject(text="Post a daily summary"),
                            value="post_summary",
                            description=PlainTextObject(
                                text="This will post a single summary of all the achievements earned each day"
                            ),
                        ),
                        Option(
                            text=PlainTextObject(text="Let PAX know individually"),
                            value="send_in_dms_only",
                            description=PlainTextObject(text="The achievement channel will not be used"),
                        ),
                    ],
                    action_id=ACHIEVEMENT_CONFIG_SEND_OPTION,
                ),
                block_id=ACHIEVEMENT_CONFIG_SEND_OPTION,
                optional=False,
            ),
            DividerBlock(),
            SectionBlock(
                text=MarkdownTextObject(text="*Manage Region Achievements*"),
                accessory=ButtonElement(
                    text=PlainTextObject(text="➕ New Achievement"),
                    action_id=ACHIEVEMENT_CONFIG_NEW_BTN,
                ),
            ),
            SectionBlock(
                text=MarkdownTextObject(text="_Edit or delete region-specific achievements_"),
                accessory=ButtonElement(
                    text=PlainTextObject(text="✏️ Edit/Delete"),
                    action_id=ACHIEVEMENT_CONFIG_MANAGE_BTN,
                ),
            ),
            DividerBlock(),
            HeaderBlock(text=PlainTextObject(text="Active Achievements")),
            SectionBlock(
                text=MarkdownTextObject(text=achievement_list_text),
                block_id=ACHIEVEMENT_CONFIG_ACHIEVEMENTS_LIST,
            ),
        ]

        form = SdkBlockView(blocks=blocks)

        # Set initial values
        initial_values = {
            ACHIEVEMENT_CONFIG_ENABLE: "enabled" if region_record.send_achievements else "disabled",
            ACHIEVEMENT_CONFIG_SEND_OPTION: region_record.achievement_send_option or "post_summary",
        }
        if region_record.achievement_channel:
            initial_values[ACHIEVEMENT_CONFIG_CHANNEL] = region_record.achievement_channel

        form.set_initial_values(initial_values)

        return form

    @staticmethod
    def build_new_achievement_modal(
        org_id: int,
        event_types: List[EventType],
        event_tags: List[EventTag],
        edit_achievement: Optional[Achievement] = None,
    ) -> SdkBlockView:
        """Build the new/edit achievement modal."""
        # Period options
        period_options = as_selector_options(
            names=["Week", "Month", "Quarter", "Year", "Lifetime"],
            values=["weekly", "monthly", "quarterly", "yearly", "lifetime"],
        )

        # Metric options
        metric_names = ["Posts (attendance count)", "Qs (times as Q)", "Unique AOs"]
        metric_values = ["posts", "qs", "unique_aos"]
        # The form has no AO filter, so only offer posts_at_ao when editing an achievement already stored with it
        if edit_achievement and (edit_achievement.auto_threshold_type or "").lower() == "posts_at_ao":
            metric_names.append("Posts at an AO")
            metric_values.append("posts_at_ao")
        metric_options = as_selector_options(names=metric_names, values=metric_values)

        # Category options
        category_options = as_selector_options(
            names=["1st F (Fitness)", "2nd F (Fellowship)", "3rd F (Faith)"],
            values=["first_f", "second_f", "third_f"],
        )

        # Event type options
        event_type_options = as_selector_options(
            names=[et.name for et in event_types] if event_types else ["No event types"],
            values=[str(et.id) for et in event_types] if event_types else ["none"],
        )

        # Event tag options
        event_tag_options = as_selector_options(
            names=[et.name for et in event_tags] if event_tags else ["No event tags"],
            values=[str(et.id) for et in event_tags] if event_tags else ["none"],
        )

        blocks = [
            InputBlock(
                label=PlainTextObject(text="Achievement Name"),
                element=PlainTextInputElement(
                    placeholder=PlainTextObject(text="Enter achievement name..."),
                    action_id=ACHIEVEMENT_NEW_NAME,
                    max_length=100,
                ),
                block_id=ACHIEVEMENT_NEW_NAME,
                optional=False,
            ),
            InputBlock(
                label=PlainTextObject(text="Description"),
                element=PlainTextInputElement(
                    placeholder=PlainTextObject(text="Enter description..."),
                    action_id=ACHIEVEMENT_NEW_DESCRIPTION,
                    multiline=True,
                    max_length=500,
                ),
                block_id=ACHIEVEMENT_NEW_DESCRIPTION,
                optional=True,
            ),
            InputBlock(
                label=PlainTextObject(text="Achievement Image URL"),
                element=PlainTextInputElement(
                    placeholder=PlainTextObject(text="https://example.com/image.png"),
                    action_id=ACHIEVEMENT_NEW_IMAGE,
                ),
                block_id=ACHIEVEMENT_NEW_IMAGE,
                optional=True,
                hint=PlainTextObject(text="URL to an image for this achievement"),
            ),
            InputBlock(
                label=PlainTextObject(text="Award Mode"),
                element=RadioButtonsElement(
                    options=as_selector_options(
                        names=["Automatic (based on metrics)", "Manual (tagged by users)"],
                        values=["auto", "manual"],
                    ),
                    action_id=ACHIEVEMENT_NEW_AUTO_MANUAL,
                ),
                block_id=ACHIEVEMENT_NEW_AUTO_MANUAL,
                optional=False,
            ),
            DividerBlock(),
            HeaderBlock(text=PlainTextObject(text="Auto-Award Settings")),
            ContextBlock(
                elements=[PlainTextObject(text="Configure these settings if using automatic awards")],
            ),
            InputBlock(
                label=PlainTextObject(text="Period"),
                element=StaticSelectElement(
                    placeholder=PlainTextObject(text="Select period..."),
                    options=period_options,
                    action_id=ACHIEVEMENT_NEW_PERIOD,
                ),
                block_id=ACHIEVEMENT_NEW_PERIOD,
                optional=True,
            ),
            InputBlock(
                label=PlainTextObject(text="Metric"),
                element=StaticSelectElement(
                    placeholder=PlainTextObject(text="Select metric..."),
                    options=metric_options,
                    action_id=ACHIEVEMENT_NEW_METRIC,
                ),
                block_id=ACHIEVEMENT_NEW_METRIC,
                optional=True,
            ),
            InputBlock(
                label=PlainTextObject(text="Threshold"),
                element=NumberInputElement(
                    placeholder=PlainTextObject(text="Enter threshold..."),
                    is_decimal_allowed=False,
                    action_id=ACHIEVEMENT_NEW_THRESHOLD,
                ),
                block_id=ACHIEVEMENT_NEW_THRESHOLD,
                optional=True,
                hint=PlainTextObject(text="Minimum value to earn this achievement"),
            ),
            DividerBlock(),
            HeaderBlock(text=PlainTextObject(text="Filter Settings (Include)")),
            ContextBlock(
                elements=[PlainTextObject(text="Only count events matching these criteria")],
            ),
            InputBlock(
                label=PlainTextObject(text="Include Categories"),
                element=CheckboxesElement(
                    options=category_options,
                    action_id=ACHIEVEMENT_NEW_FILTER_INCLUDE_CATEGORY,
                ),
                block_id=ACHIEVEMENT_NEW_FILTER_INCLUDE_CATEGORY,
                optional=True,
            ),
            InputBlock(
                label=PlainTextObject(text="Include Event Types"),
                element=StaticMultiSelectElement(
                    placeholder=PlainTextObject(text="Select event types..."),
                    options=event_type_options,
                    action_id=ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TYPE,
                ),
                block_id=ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TYPE,
                optional=True,
            ),
            InputBlock(
                label=PlainTextObject(text="Include Event Tags"),
                element=StaticMultiSelectElement(
                    placeholder=PlainTextObject(text="Select event tags..."),
                    options=event_tag_options,
                    action_id=ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TAG,
                ),
                block_id=ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TAG,
                optional=True,
            ),
            DividerBlock(),
            HeaderBlock(text=PlainTextObject(text="Filter Settings (Exclude)")),
            ContextBlock(
                elements=[PlainTextObject(text="Exclude events matching these criteria")],
            ),
            InputBlock(
                label=PlainTextObject(text="Exclude Categories"),
                element=CheckboxesElement(
                    options=category_options,
                    action_id=ACHIEVEMENT_NEW_FILTER_EXCLUDE_CATEGORY,
                ),
                block_id=ACHIEVEMENT_NEW_FILTER_EXCLUDE_CATEGORY,
                optional=True,
            ),
            InputBlock(
                label=PlainTextObject(text="Exclude Event Types"),
                element=StaticMultiSelectElement(
                    placeholder=PlainTextObject(text="Select event types..."),
                    options=event_type_options,
                    action_id=ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TYPE,
                ),
                block_id=ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TYPE,
                optional=True,
            ),
            InputBlock(
                label=PlainTextObject(text="Exclude Event Tags"),
                element=StaticMultiSelectElement(
                    placeholder=PlainTextObject(text="Select event tags..."),
                    options=event_tag_options,
                    action_id=ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TAG,
                ),
                block_id=ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TAG,
                optional=True,
            ),
        ]

        # The form has no controls for some stored clauses, so say that they still apply.
        hidden = _clauses_outside_form(edit_achievement.auto_filters if edit_achievement else None)
        if hidden["include"] or hidden["exclude"]:
            include_index = next(
                i
                for i, block in enumerate(blocks)
                if getattr(block, "block_id", None) == ACHIEVEMENT_NEW_FILTER_INCLUDE_CATEGORY
            )
            blocks.insert(
                include_index,
                ContextBlock(
                    block_id=ACHIEVEMENT_NEW_HIDDEN_FILTERS_NOTICE,
                    elements=[
                        PlainTextObject(
                            text="This achievement has filters that aren't shown here, such as an AO, an F "
                            "indicator or a rule combined with one. They stay as they are and can only be changed "
                            "through the API."
                        )
                    ],
                ),
            )

        form = SdkBlockView(blocks=blocks)

        # Pre-populate if editing
        if edit_achievement:
            initial_values = {
                ACHIEVEMENT_NEW_NAME: edit_achievement.name,
                ACHIEVEMENT_NEW_AUTO_MANUAL: "auto" if edit_achievement.auto_award else "manual",
            }
            if edit_achievement.description:
                initial_values[ACHIEVEMENT_NEW_DESCRIPTION] = edit_achievement.description
            if edit_achievement.image_url:
                initial_values[ACHIEVEMENT_NEW_IMAGE] = edit_achievement.image_url
            if edit_achievement.auto_cadence:
                initial_values[ACHIEVEMENT_NEW_PERIOD] = edit_achievement.auto_cadence.name.lower()
            if edit_achievement.auto_threshold_type:
                initial_values[ACHIEVEMENT_NEW_METRIC] = edit_achievement.auto_threshold_type.lower()
            if edit_achievement.auto_threshold:
                initial_values[ACHIEVEMENT_NEW_THRESHOLD] = edit_achievement.auto_threshold

            # Parse filters
            filters = edit_achievement.auto_filters or {}
            includes = filters.get("include") or []
            excludes = filters.get("exclude") or []

            # Clauses the form can't show are skipped here and kept whole on submit. A clause mixing shown and
            # unshown keys is skipped too: prefilling its visible part would save it back as a broader rule.
            kept = _clauses_outside_form(filters)
            for inc in includes:
                if isinstance(inc, dict) and inc not in kept["include"]:
                    if "event_category" in inc:
                        initial_values[ACHIEVEMENT_NEW_FILTER_INCLUDE_CATEGORY] = inc["event_category"]
                    if "event_type_id" in inc:
                        initial_values[ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TYPE] = [
                            str(x) for x in inc["event_type_id"]
                        ]
                    if "event_tag_id" in inc:
                        initial_values[ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TAG] = [str(x) for x in inc["event_tag_id"]]

            for exc in excludes:
                if isinstance(exc, dict) and exc not in kept["exclude"]:
                    if "event_category" in exc:
                        initial_values[ACHIEVEMENT_NEW_FILTER_EXCLUDE_CATEGORY] = exc["event_category"]
                    if "event_type_id" in exc:
                        initial_values[ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TYPE] = [
                            str(x) for x in exc["event_type_id"]
                        ]
                    if "event_tag_id" in exc:
                        initial_values[ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TAG] = [str(x) for x in exc["event_tag_id"]]

            form.set_initial_values(initial_values)

        return form

    @staticmethod
    def build_manage_modal(achievements: List[Achievement]) -> SdkBlockView:
        """Build the manage achievements modal with overflow menus."""
        blocks = [
            ContextBlock(
                elements=[PlainTextObject(text="Only region-specific achievements can be edited or deleted.")],
            ),
        ]

        if not achievements:
            blocks.append(
                SectionBlock(
                    text=MarkdownTextObject(text="_No region-specific achievements found._"),
                ),
            )
        else:
            for achievement in achievements:
                mode = "🤖 Auto" if achievement.auto_award else "👤 Manual"
                blocks.append(
                    SectionBlock(
                        text=MarkdownTextObject(text=f"*{escape_mrkdwn(achievement.name)}*\n{mode}"),
                        block_id=f"{ACHIEVEMENT_MANAGE_OVERFLOW}_{achievement.id}",
                        accessory=OverflowMenuElement(
                            options=[
                                Option(text="Edit Achievement", value=f"edit_{achievement.id}"),
                                Option(text="Delete Achievement", value=f"delete_{achievement.id}"),
                            ],
                            action_id=f"{ACHIEVEMENT_MANAGE_OVERFLOW}_{achievement.id}",
                        ),
                    ),
                )

        return SdkBlockView(blocks=blocks)

    @staticmethod
    def build_tag_modal(achievements: List[Achievement]) -> SdkBlockView:
        """Build the manual achievement tagging modal."""
        achievement_options = as_selector_options(
            names=[a.name for a in achievements] if achievements else ["No achievements available"],
            values=[str(a.id) for a in achievements] if achievements else ["none"],
            descriptions=[a.description for a in achievements] if achievements else None,
        )

        blocks = [
            InputBlock(
                label=PlainTextObject(text="Achievement"),
                element=StaticSelectElement(
                    placeholder=PlainTextObject(text="Select the achievement..."),
                    options=achievement_options,
                    action_id=ACHIEVEMENT_TAG_SELECT,
                ),
                block_id=ACHIEVEMENT_TAG_SELECT,
                optional=False,
                hint=PlainTextObject(
                    text="If you don't see the achievement you're looking for, talk to your Weasel Shaker / Tech Q!"
                ),
            ),
            InputBlock(
                label=PlainTextObject(text="Select the PAX"),
                element=StaticMultiSelectElement(
                    placeholder=PlainTextObject(text="Select the PAX..."),
                    action_id=ACHIEVEMENT_TAG_PAX,
                ),
                block_id=ACHIEVEMENT_TAG_PAX,
                optional=False,
            ),
            InputBlock(
                label=PlainTextObject(text="Achievement Date"),
                element=StaticSelectElement(
                    placeholder=PlainTextObject(text="Select the date..."),
                    action_id=ACHIEVEMENT_TAG_DATE,
                ),
                block_id=ACHIEVEMENT_TAG_DATE,
                optional=False,
                hint=PlainTextObject(
                    text="Use a date in the period the achievement was earned, as some can be earned multiple times."
                ),
            ),
        ]

        return SdkBlockView(blocks=blocks)


# =============================================================================
# Handler Functions
# =============================================================================
MANAGEMENT_DENIED = "Check your region admin access. Close this and run /f3-nation-settings again."


def _management_settings(body: dict, client: WebClient, region: SlackSettings) -> SlackSettings | None:
    # The cached and stored region can both change while a modal for the previous region is open.
    org_id = _parse_view_private_metadata(body).get("org_id")
    actor = safe_get(body, "user", "id")
    team_id = safe_get(body, "team", "id") or safe_get(body, "team_id")
    if not actor:
        return None
    if (
        team_id
        and team_id == region.team_id
        and type(org_id) is int
        and org_id == region.org_id
        and org_id in ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS
    ):
        space = DbManager.find_first_record(
            SlackSpace, filters=[SlackSpace.team_id == team_id, workspace_admin_scope(actor, team_id, org_id)]
        )
        stored = parse_stored_settings(space, team_id)
        if stored is not None and stored.org_id == org_id:
            return stored
    message = UNLINKED_WORKSPACE if not region.org_id else MANAGEMENT_DENIED
    current = get_stored_workspace_settings(team_id) if team_id and team_id == region.team_id else None
    if current is not None and current.org_id != region.org_id:
        getLogger(__name__).warning(
            "slack.achievement.workspace_changed",
            extra={
                "json_fields": {"team_id": team_id, "cached_org_id": region.org_id, "stored_org_id": current.org_id}
            },
        )
        update_local_region_records()
        message = "Workspace settings changed. Close this and run /f3-nation-settings again."
    else:
        getLogger(__name__).warning(
            "slack.achievement.management_denied",
            extra={
                "json_fields": {
                    "team_id": team_id,
                    "form_org_id": org_id if type(org_id) is int else None,
                    "cached_org_id": region.org_id,
                }
            },
        )
    send_error_response(body, client, message)
    return None


def build_config_form(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    """Build and display the achievement configuration modal."""
    settings = _management_settings(body, client, region_record)
    if settings is None:
        return
    achievements = AchievementService.get_all_achievements(settings.org_id)
    form = AchievementViews.build_config_modal(settings, achievements)

    form.post_modal(
        client=client,
        trigger_id=safe_get(body, "trigger_id"),
        parent_metadata={"org_id": settings.org_id},
        title_text="Achievement Settings",
        callback_id=ACHIEVEMENT_CONFIG_CALLBACK_ID,
        new_or_add="add",
        submit_button_text="Submit",
    )


def handle_config_form(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    """Handle the achievement configuration form submission."""
    settings = _management_settings(body, client, region_record)
    if settings is None:
        return
    form_data = SdkBlockView(blocks=[]).get_selected_values(body)
    settings.send_achievements = 1 if form_data.get(ACHIEVEMENT_CONFIG_ENABLE) == "enabled" else 0
    settings.achievement_channel = form_data.get(ACHIEVEMENT_CONFIG_CHANNEL)
    settings.achievement_send_option = form_data.get(ACHIEVEMENT_CONFIG_SEND_OPTION) or "post_summary"
    patch = settings_patch(settings, ["achievement_channel", "achievement_send_option", "send_achievements"])
    with session_scope() as session:
        saved = (
            session.query(SlackSpace)
            .filter(
                SlackSpace.team_id == settings.team_id,
                workspace_admin_scope(body["user"]["id"], settings.team_id, settings.org_id),
            )
            .update({SlackSpace.settings: patch}, synchronize_session=False)
        )
    if not saved:
        logger.warning(
            "slack.achievement.management_denied",
            extra={"json_fields": {"team_id": settings.team_id, "org_id": settings.org_id}},
        )
        send_error_response(body, client, MANAGEMENT_DENIED)
        return
    update_local_region_records()


def build_new_achievement_form(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    """Build and display the new achievement modal."""
    if _management_settings(body, client, region_record) is None:
        return
    update_view_id = add_loading_form(body, client, new_or_add="add")

    service = AchievementService()
    views = AchievementViews()

    event_types = service.get_event_types(region_record.org_id)
    event_tags = service.get_event_tags(region_record.org_id)

    form = views.build_new_achievement_modal(region_record.org_id, event_types, event_tags)

    form.update_modal(
        client=client,
        view_id=update_view_id,
        title_text="New Achievement",
        callback_id=ACHIEVEMENT_NEW_CALLBACK_ID,
        parent_metadata={"org_id": region_record.org_id},
    )


def build_edit_achievement_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    achievement_id: int,
):
    """Build and display the edit achievement modal."""
    try:
        achievement = _require_region_achievement(achievement_id, region_record.org_id)
    except AchievementRefused as error:
        logger.warning(
            "slackbot.achievement.edit_out_of_region",
            extra={"json_fields": {"org_id": region_record.org_id, "achievement_id": achievement_id}},
        )
        send_error_response(body, client, str(error))
        return
    update_view_id = add_loading_form(body, client, new_or_add="add")

    service = AchievementService()
    views = AchievementViews()

    event_types = service.get_event_types(region_record.org_id)
    event_tags = service.get_event_tags(region_record.org_id)

    form = views.build_new_achievement_modal(
        region_record.org_id, event_types, event_tags, edit_achievement=achievement
    )

    form.update_modal(
        client=client,
        view_id=update_view_id,
        title_text="Edit Achievement",
        callback_id=ACHIEVEMENT_NEW_CALLBACK_ID,
        parent_metadata={"org_id": region_record.org_id, "edit_achievement_id": achievement_id},
    )


def handle_new_achievement_form(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    """Handle the new/edit achievement form submission."""
    if _management_settings(body, client, region_record) is None:
        return
    service = AchievementService()

    # Create a dummy form to parse values
    form = SdkBlockView(blocks=[])
    form_data = form.get_selected_values(body)

    # Extract form values
    name = form_data.get(ACHIEVEMENT_NEW_NAME)
    description = form_data.get(ACHIEVEMENT_NEW_DESCRIPTION)
    image_url = form_data.get(ACHIEVEMENT_NEW_IMAGE)
    auto_manual = form_data.get(ACHIEVEMENT_NEW_AUTO_MANUAL)
    period = form_data.get(ACHIEVEMENT_NEW_PERIOD)
    metric = form_data.get(ACHIEVEMENT_NEW_METRIC)
    threshold = safe_convert(form_data.get(ACHIEVEMENT_NEW_THRESHOLD), int)

    # Build auto_filters
    auto_filters = {"include": [], "exclude": []}

    # Include filters
    include_categories = form_data.get(ACHIEVEMENT_NEW_FILTER_INCLUDE_CATEGORY) or []
    include_event_types = form_data.get(ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TYPE) or []
    include_event_tags = form_data.get(ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TAG) or []

    if include_categories:
        auto_filters["include"].append({"event_category": include_categories})
    if include_event_types and include_event_types != ["none"]:
        auto_filters["include"].append({"event_type_id": [int(x) for x in include_event_types]})
    if include_event_tags and include_event_tags != ["none"]:
        auto_filters["include"].append({"event_tag_id": [int(x) for x in include_event_tags]})

    # Exclude filters
    exclude_categories = form_data.get(ACHIEVEMENT_NEW_FILTER_EXCLUDE_CATEGORY) or []
    exclude_event_types = form_data.get(ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TYPE) or []
    exclude_event_tags = form_data.get(ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TAG) or []

    if exclude_categories:
        auto_filters["exclude"].append({"event_category": exclude_categories})
    if exclude_event_types and exclude_event_types != ["none"]:
        auto_filters["exclude"].append({"event_type_id": [int(x) for x in exclude_event_types]})
    if exclude_event_tags and exclude_event_tags != ["none"]:
        auto_filters["exclude"].append({"event_tag_id": [int(x) for x in exclude_event_tags]})

    # Determine cadence
    auto_cadence = None
    if period:
        cadence_map = {
            "weekly": Achievement_Cadence.weekly,
            "monthly": Achievement_Cadence.monthly,
            "quarterly": Achievement_Cadence.quarterly,
            "yearly": Achievement_Cadence.yearly,
            "lifetime": Achievement_Cadence.lifetime,
        }
        auto_cadence = cadence_map.get(period)

    # A manual save leaves the stored auto-award rule unchanged, so a value the API would refuse (such as a
    # legacy threshold of -1 the form prefills) can't block it.
    auto = auto_manual == "auto"

    # Check if editing
    metadata = _parse_view_private_metadata(body)
    edit_achievement_id = safe_convert(metadata.get("edit_achievement_id"), int)

    # An edit keeps the stored clauses the form has no controls for, so saving it doesn't drop them.
    kept: Dict[str, list] = {"include": [], "exclude": []}
    if edit_achievement_id and auto:
        stored = _find_achievement(edit_achievement_id)
        kept = _clauses_outside_form(stored.auto_filters if stored else None)
        auto_filters = {
            kind: [_numeric_f_indicators(c) for c in kept[kind]] + auto_filters[kind] for kind in ("include", "exclude")
        }

    try:
        if edit_achievement_id:
            service.update_achievement(
                achievement_id=edit_achievement_id,
                org_id=region_record.org_id,
                name=name,
                description=description,
                image_url=image_url,
                auto_award=auto,
                auto_cadence=auto_cadence if auto else None,
                auto_threshold=threshold if auto else None,
                auto_threshold_type=metric if auto else None,
                auto_filters=auto_filters if auto else None,
            )
        elif name:
            service.create_achievement(
                name=name,
                org_id=region_record.org_id,
                description=description,
                image_url=image_url,
                auto_award=auto,
                auto_cadence=auto_cadence if auto else None,
                auto_threshold=threshold if auto else None,
                auto_threshold_type=metric if auto else None,
                auto_filters=auto_filters if auto else None,
            )
    except AchievementRefused as error:
        logger.warning(
            "slackbot.achievement.save_out_of_region "
            f"org_id={region_record.org_id} achievement_id={edit_achievement_id}"
        )
        send_error_response(body, client, str(error))
    except F3ApiError as error:
        if error.status_code not in (400, 409):
            raise
        message, summary = _refusal(error)
        if error.status_code == 400 and _refused_for_kept_filter(error, kept):
            message = ACHIEVEMENT_HIDDEN_FILTER_REFUSED
        logger.warning(
            f"slackbot.achievement.save_refused status={error.status_code} {summary} "
            f"org_id={region_record.org_id} achievement_id={edit_achievement_id}"
        )
        send_error_response(body, client, message)


def build_manage_achievements_form(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    """Build and display the manage achievements modal."""
    if _management_settings(body, client, region_record) is None:
        return
    service = AchievementService()
    views = AchievementViews()

    achievements = service.get_region_achievements(region_record.org_id)
    form = views.build_manage_modal(achievements)

    form.post_modal(
        client=client,
        trigger_id=safe_get(body, "trigger_id"),
        title_text="Manage Achievements",
        callback_id=ACHIEVEMENT_MANAGE_CALLBACK_ID,
        parent_metadata={"org_id": region_record.org_id},
        submit_button_text="None",
        new_or_add="add",
    )


def handle_manage_overflow(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    """Handle overflow menu selection in manage achievements modal."""
    if _management_settings(body, client, region_record) is None:
        return
    selected_value = safe_get(body, "actions", 0, "selected_option", "value")

    if not selected_value:
        return

    action_type, achievement_id_str = selected_value.split("_", 1)
    achievement_id = safe_convert(achievement_id_str, int)

    if action_type == "edit":
        build_edit_achievement_form(body, client, logger, context, region_record, achievement_id)
    elif action_type == "delete":
        service = AchievementService()
        try:
            service.delete_achievement(achievement_id, region_record.org_id)
        except AchievementRefused as error:
            logger.warning(
                "slackbot.achievement.delete_out_of_region "
                f"org_id={region_record.org_id} achievement_id={achievement_id}"
            )
            send_error_response(body, client, str(error))


# =============================================================================
# Tag Achievement Handlers (moved from weaselbot.py)
# =============================================================================
WORKSPACE_CHANGED = "Workspace settings changed. Reopen the achievement form."


def _authorized_award_settings(body: dict, client: WebClient, region_record: SlackSettings) -> SlackSettings | None:
    actor = safe_get(body, "user", "id") or safe_get(body, "user_id")
    team_id = region_record.team_id
    message = "Only a region admin can award achievements in this workspace."
    if actor and team_id and region_record.org_id in ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS:
        # Another instance can reassign the workspace or change its announcement channel.
        workspace = DbManager.find_first_record(SlackSpace, filters=[SlackSpace.team_id == team_id])
        stored = parse_stored_settings(workspace, team_id)
        if stored is None or stored.org_id != region_record.org_id:
            getLogger(__name__).warning(
                "slack.achievement.workspace_changed",
                extra={
                    "json_fields": {
                        "team_id": team_id,
                        "cached_org_id": region_record.org_id,
                        "stored_org_id": stored.org_id if stored else None,
                    }
                },
            )
            update_local_region_records()
            message = WORKSPACE_CHANGED
        elif any(
            identity is not None and identity.slack_id == actor and user.status == User_Status.active
            for user, identity in get_admin_users(stored.org_id, team_id)
        ):
            return stored

    if actor:
        send_error_response(body, client, message)
    elif view_id := safe_get(body, LOADING_ID):
        # Without a recipient, only the private loading view can show the refusal.
        SdkBlockView(blocks=[SectionBlock(text=MarkdownTextObject(text=message))]).update_modal(
            client=client,
            view_id=view_id,
            title_text="Tag achievements",
            callback_id="error-id",
            submit_button_text="None",
        )
    return None


def build_tag_achievement_form(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    """Build and display the tag achievement modal."""
    from utilities.slack import actions as legacy_actions
    from utilities.slack import forms as legacy_forms
    from utilities.slack import orm as legacy_orm

    if region_record.org_id not in ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS:
        form = SdkBlockView(
            blocks=[
                SectionBlock(
                    text=MarkdownTextObject(
                        text=":construction: This feature is currently in alpha testing, coming soon to all regions! :construction:"  # noqa E501
                    ),
                ),
            ]
        )
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text="Tag Achievements",
            callback_id=ACHIEVEMENT_TAG_CALLBACK_ID,
            new_or_add="add",
            submit_button_text="None",
        )
        return

    if _authorized_award_settings(body, client, region_record) is None:
        return

    update_view_id = safe_get(body, LOADING_ID)
    achievement_form = copy.deepcopy(legacy_forms.ACHIEVEMENT_FORM)
    callback_id = ACHIEVEMENT_TAG_CALLBACK_ID

    # Build achievement list
    service = AchievementService()
    achievement_list = service.get_all_achievements(region_record.org_id)

    if achievement_list:
        achievement_options = legacy_orm.as_selector_options(
            names=[achievement.name for achievement in achievement_list],
            values=[str(achievement.id) for achievement in achievement_list],
            descriptions=[achievement.description for achievement in achievement_list],
        )
    else:
        achievement_options = legacy_orm.as_selector_options(
            names=["No achievements available"],
            values=["None"],
        )

    achievement_form.set_initial_values(
        {
            legacy_actions.ACHIEVEMENT_DATE: datetime.now(pytz.timezone("US/Central")).strftime("%Y-%m-%d"),
        }
    )
    achievement_form.set_options(
        {
            legacy_actions.ACHIEVEMENT_SELECT: achievement_options,
        }
    )

    achievement_form.update_modal(
        client=client,
        view_id=update_view_id,
        callback_id=callback_id,
        title_text="Tag achievements",
    )


def _eligible_manual_achievement(achievement_id: int, org_id: int | None) -> Achievement | None:
    badge = _find_achievement(achievement_id)
    if badge and badge.is_active and badge.specific_org_id in (None, org_id):
        return badge
    return None


def handle_tag_achievement(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    """Handle the tag achievement form submission."""
    from utilities.slack import actions as legacy_actions
    from utilities.slack import forms as legacy_forms

    settings = _authorized_award_settings(body, client, region_record)
    if settings is None:
        return

    achievement_data = legacy_forms.ACHIEVEMENT_FORM.get_selected_values(body)
    achievement_id = safe_convert(safe_get(achievement_data, legacy_actions.ACHIEVEMENT_SELECT), int)
    if achievement_id is None or _eligible_manual_achievement(achievement_id, settings.org_id) is None:
        send_error_response(body, client, NOT_REGION_ACHIEVEMENT)
        return

    achievement_pax_list = safe_get(achievement_data, legacy_actions.ACHIEVEMENT_PAX)
    # Two Slack accounts can belong to one PAX, who is awarded and announced once.
    recipients = {}
    for slack_id in achievement_pax_list:
        recipient = get_user(slack_id, settings, client, logger)
        recipients.setdefault(recipient.user_id, recipient)
    achievement_slack_user_list = list(recipients.values())
    # Recipient lookups can take long enough for the achievement to change.
    achievement_info = _eligible_manual_achievement(achievement_id, settings.org_id)
    if achievement_info is None:
        send_error_response(body, client, NOT_REGION_ACHIEVEMENT)
        return
    earned_on = safe_get(achievement_data, legacy_actions.ACHIEVEMENT_DATE)
    achievement_name = escape_mrkdwn(achievement_info.name)

    # The API refuses an inactive user by F3 id, which Slack never shows, so they are named here first.
    inactive_names = inactive_user_names(achievement_slack_user_list)
    if inactive_names:
        send_error_response(
            body,
            client,
            f"Nobody was awarded: these PAX have inactive F3 accounts: {listed_names(inactive_names)}. "
            "Remove them, or have them reactivate their account, then try again.",
        )
        return

    result = None
    api_error: Optional[F3ApiError] = None
    try:
        with AchievementService.workspace_held(settings) as current:
            if current is not None:
                try:
                    result = award_achievement(
                        achievement_id, current.org_id, [pax.user_id for pax in achievement_slack_user_list], earned_on
                    )
                except F3ApiError as error:
                    # Handled after the block, so a failed release can't replace it.
                    api_error = error
    except SQLAlchemyError as error:
        if result is None and api_error is None:
            raise
        # Only releasing the lock failed: the API's answer still stands.
        log_error_event(
            logger,
            "slackbot.achievement.workspace_release_failed",
            error,
            org_id=settings.org_id,
            achievement_id=achievement_id,
        )
    if api_error is not None:
        # A lost or unreadable response (status 0), a timeout or a server error can come after the awards were saved.
        if not api_error.refused:
            log_error_event(
                logger,
                "slackbot.achievement.award_unconfirmed",
                api_error,
                status=api_error.status_code,
                cause=type(api_error.__cause__).__name__ if api_error.__cause__ else None,
                org_id=settings.org_id,
                achievement_id=achievement_id,
            )
            send_error_response(body, client, ACHIEVEMENT_AWARD_UNCONFIRMED)
            return
        if api_error.status_code != 400:
            raise api_error
        message, summary = _refusal(api_error, ACHIEVEMENT_AWARD_REFUSED)
        logger.warning(
            f"slackbot.achievement.award_refused status={api_error.status_code} {summary} "
            f"org_id={settings.org_id} achievement_id={achievement_id}"
        )
        send_error_response(body, client, message)
        return
    if current is None or result is None:
        update_local_region_records()
        send_error_response(body, client, WORKSPACE_CHANGED)
        return

    already_awarded = [pax for pax in achievement_slack_user_list if pax.user_id in result["alreadyAwardedUserIds"]]
    achievement_slack_user_list = [
        pax for pax in achievement_slack_user_list if pax.user_id in result["awardedUserIds"]
    ]

    announcements: List[tuple[str, str, List[SlackUser]]] = []  # (channel, text, the PAX it covers)
    if current.send_achievements and achievement_slack_user_list:
        achievement_description = escape_mrkdwn(achievement_info.description) if achievement_info.description else None
        achievement_image_url = achievement_info.image_url

        if current.achievement_channel and current.achievement_send_option == "post_individually":
            for pax in achievement_slack_user_list:
                user_tag = f"<@{pax.slack_id}>"
                msg = f"🏆 *{achievement_name}*"
                if achievement_description:
                    msg += f"\n_{achievement_description}_"
                msg += f"\n\nEarned by {user_tag}!"
                if achievement_image_url:
                    msg += f"\n{achievement_image_url}"
                announcements.append((current.achievement_channel, msg, [pax]))
        elif current.achievement_channel and current.achievement_send_option == "post_summary":
            earners = ", ".join(f"<@{pax.slack_id}>" for pax in achievement_slack_user_list)
            desc = f": {achievement_description}" if achievement_description else ""
            msg = f"🏆 *{achievement_name}*{desc}\nEarned by {earners}"
            if achievement_image_url:
                msg += f"\n{achievement_image_url}"
            announcements.append((current.achievement_channel, msg, achievement_slack_user_list))
        elif current.achievement_send_option == "send_in_dms_only":
            for pax in achievement_slack_user_list:
                msg = f"🎉 Congratulations! You've earned an achievement!\n\n🏆 *{achievement_name}*"
                if achievement_description:
                    msg += f"\n_{achievement_description}_"
                if achievement_image_url:
                    msg += f"\n{achievement_image_url}"
                announcements.append((pax.slack_id, msg, [pax]))

    # The awards are already saved, so a failed post must not read as a failed award: submitting again
    # would find everyone already awarded and announce nobody.
    unannounced: List[SlackUser] = []
    for channel, text, covered in announcements:
        try:
            client.chat_postMessage(channel=channel, text=text)
        except Exception as error:
            unannounced.extend(covered)
            log_error_event(
                logger,
                "slackbot.achievement.announce_failed",
                error,
                user_ids=",".join(str(pax.user_id) for pax in covered),
                org_id=settings.org_id,
                achievement_id=achievement_id,
            )

    notices = []
    if unannounced:
        missed = ", ".join(f"<@{pax.slack_id}>" for pax in unannounced)
        notices.append(
            f"The *{achievement_name}* awards were saved, but the announcement couldn't be sent "
            f"for: {missed}. There's no need to award them again."
        )
    if already_awarded:
        holders = ", ".join(f"<@{pax.slack_id}>" for pax in already_awarded)
        notices.append(
            f"*{achievement_name}* wasn't awarded again to PAX who already had it for that period: {holders}"
        )
    if notices:
        try:
            client.chat_postMessage(channel=safe_get(body, "user", "id"), text="\n\n".join(notices))
        except Exception as error:
            log_error_event(
                logger,
                "slackbot.achievement.notice_failed",
                error,
                org_id=settings.org_id,
                achievement_id=achievement_id,
            )
