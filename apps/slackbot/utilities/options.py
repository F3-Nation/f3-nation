from concurrent.futures import ThreadPoolExecutor
from logging import Logger
from threading import BoundedSemaphore
from typing import Optional

from f3_data_models.models import Org, Org_Type, User, User_Status
from f3_data_models.utils import DbManager
from slack_sdk import WebClient
from sqlalchemy import and_

from features import connect as connect_form
from features import paxminer_mapping
from features import user as user_form
from infrastructure.api_client.client import get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiError
from utilities.database.orm import SlackSettings
from utilities.helper_functions import safe_get
from utilities.slack import actions
from utilities.slack.orm import shorten_option_text

USER_SEARCH_LIMIT = 50
# Bound concurrent lookups that may outlive Slack's acknowledgement window.
_REGION_LOOKUP_LIMIT = 4
_region_lookups = ThreadPoolExecutor(max_workers=_REGION_LOOKUP_LIMIT)
_region_slots = BoundedSemaphore(_REGION_LOOKUP_LIMIT)


def _parse_search_value(value: str) -> tuple[str, Optional[str]]:
    """Split a search string like 'rabbit (capi' into ('rabbit', 'capi').

    Returns (name_query, region_query) where region_query is None if no '(' present.
    The closing ')' is stripped if present.
    """
    if "(" in value:
        name_part, region_part = value.split("(", 1)
        return name_part.strip(), region_part.rstrip(")").strip()
    return value.strip(), None


def _relevance_score(f3_name: str, search_term: str) -> tuple[int, str]:
    """Return (score, f3_name) for sorting: exact=0, starts-with=1, contains=2."""
    name_lower = f3_name.lower()
    term_lower = search_term.lower()
    if name_lower == term_lower:
        return (0, f3_name)
    if name_lower.startswith(term_lower):
        return (1, f3_name)
    return (2, f3_name)


def _search_users(value: str, limit: int = USER_SEARCH_LIMIT, active_only: bool = False) -> list[dict]:
    """Search users by f3_name with optional region filter via '(' syntax.

    `active_only` leaves out inactive users, for a picker whose save refuses them.

    Supports search terms like 'rabbit (capi' to filter by both name and home region.
    Results are sorted by relevance (exact > starts-with > contains), then alphabetically.
    """
    name_query, region_query = _parse_search_value(value)
    if not name_query:
        return []

    filters = [User.f3_name.ilike(f"%{name_query}%")]
    if active_only:
        filters.append(User.status == User_Status.active)
    user_records = DbManager.find_records(
        cls=User,
        filters=filters,
        joinedloads=[User.home_region_org],
    )

    if region_query:
        region_lower = region_query.lower()
        user_records = [u for u in user_records if u.home_region_org and region_lower in u.home_region_org.name.lower()]

    user_records.sort(key=lambda u: _relevance_score(u.f3_name or "", name_query))

    options = []
    for user in user_records[:limit]:
        display_name = user.f3_name or "Unknown"
        if user.home_region_org:
            display_name += f" ({user.home_region_org.name})"
        options.append(
            {
                "text": {"type": "plain_text", "text": shorten_option_text(display_name)},
                "value": str(user.id),
            }
        )
    return options


def handle_request(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
):
    action_id = safe_get(body, "action_id")
    value = safe_get(body, "value")

    if action_id == actions.USER_OPTION_LOAD:
        # The backblast's downrange PAX picker: the API refuses an inactive attendee.
        return _search_users(value, active_only=True)
    elif action_id == user_form.USER_FORM_BROUGHT_BY:
        return _search_users(value)
    elif action_id == user_form.USER_FORM_HOME_REGION:
        # The form supplies the saved region as its initial option, even when it can no longer be chosen.
        try:
            api = get_f3_api_client()
        except ValueError:
            logger.error("Home region lookup configuration error")
            return []
        if not _region_slots.acquire(blocking=False):
            logger.warning("Home region lookup at capacity")
            return []
        try:
            lookup = _region_lookups.submit(api.get_suggestion_json, "/v1/me/regions")
        except RuntimeError:
            _region_slots.release()
            logger.warning("Home region lookup unavailable")
            return []
        # A caller timing out does not stop a running request. Release its
        # slot only when the worker finishes, never queue behind a slow API.
        lookup.add_done_callback(lambda _: _region_slots.release())
        try:
            response = lookup.result(timeout=1.5)
        except TimeoutError:
            lookup.cancel()
            logger.warning("Home region lookup timed out")
            return []
        except F3ApiError as exc:
            transient = exc.status_code in (0, 408, 429) or exc.status_code >= 500
            log = logger.warning if transient else logger.error
            log("Home region lookup failed: status=%s", exc.status_code)
            return []
        regions = response.get("orgs") if isinstance(response, dict) else None
        if not isinstance(regions, list) or not all(
            isinstance(region, dict)
            and isinstance(region.get("isHomeRegionEligible"), bool)
            and isinstance(region.get("name"), str)
            and type(region.get("id")) is int
            for region in regions
        ):
            logger.error("Invalid home region response")
            return []
        search = (value or "").casefold()
        return [
            {
                "text": {"type": "plain_text", "text": shorten_option_text(region["name"])},
                "value": str(region["id"]),
            }
            for region in regions
            if region["isHomeRegionEligible"] and search in region["name"].casefold()
        ][:USER_SEARCH_LIMIT]
    elif action_id in [
        connect_form.SELECT_REGION,
        paxminer_mapping.PAXMINER_REGION,
        actions.DOWNRANGE_REGION_SELECT,
        actions.CALENDAR_HOME_REGION_SEARCH,
    ]:
        # These pickers don't assign a home region, so home region eligibility doesn't apply to them.
        filters = [Org.name.ilike(f"%{value}%"), Org.org_type == Org_Type.region]
        if action_id == actions.CALENDAR_HOME_REGION_SEARCH:
            # The calendar always shows the workspace's own region and drops an inactive one, so neither is offered.
            filters.extend([Org.is_active.is_(True), Org.id != region_record.org_id])
        org_records = DbManager.find_records(
            cls=Org,
            filters=[and_(*filters)],
            # TODO: add area / sector as description
        )
        options = []
        for org in org_records[:USER_SEARCH_LIMIT]:
            display_name = org.name
            options.append(
                {
                    "text": {"type": "plain_text", "text": shorten_option_text(display_name)},
                    "value": str(org.id),
                }
            )
        return options
    elif action_id == actions.EMERGENCY_DR_USER_SELECT:
        # Handle downrange emergency user search
        options = _search_users(value)
        # TODO: filter for users who have opted into DR sharing
        # options = [o for o in options if ...check meta for emergency.USER_EMERGENCY_INFO_DR_SHARING...]
        return options
