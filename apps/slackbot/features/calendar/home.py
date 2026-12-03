import copy
import datetime
import hashlib
import json
import re
import time
from dataclasses import dataclass
from logging import Logger
from typing import List

import pytz
import requests
from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    Attendance_x_AttendanceType,
    EventInstance,
    EventType,
    Location,
    Org,
    Org_Type,
    Series_Exception,
    SlackUser,
    User,
)
from f3_data_models.utils import DbManager
from slack_sdk.web import WebClient
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError

from application.preblast.service import PreblastService
from features.backblast import build_backblast_form
from features.calendar import event_instance, get_preblast_action_blocks
from features.calendar.event_preblast import (
    _build_attendance_service,
    _build_preblast_service,
    _insert_preblast_image,
    _send_preblast_blocks,
    build_event_preblast_form,
    build_preblast_info,
    get_preblast_channel,
    post_hc_thread_reply,
)
from features.calendar.nearby_events import get_nearby_regions, get_target_settings
from utilities import constants, storage
from utilities.constants import (
    LEADER_ATTENDANCE_TYPES,
    MAX_CALENDAR_WEEKS,
    WEEK_LABELS,
    WEEK_SCHEDULE_LABELS,
)
from utilities.database.orm import SlackSettings
from utilities.database.special_queries import (
    CalendarHomeQuery,
    calendar_scope_filter,
    clear_calendar_home_view,
    get_active_regions,
    get_admin_users,
    get_aoq_users,
    get_calendar_home_view,
    get_event_region_id,
    has_other_planned_q,
    home_schedule_query,
    is_event_open_to_other_regions,
    save_calendar_home_view,
    selections_in_scope,
)
from utilities.helper_functions import (
    _parse_view_private_metadata,
    current_date_cst,
    escape_mrkdwn,
    get_location_display_name,
    get_user,
    safe_convert,
    safe_get,
    sort_by_name,
)
from utilities.slack import actions, orm
from utilities.slack_tokens.client import slack_client_for_team

SLACK_MODAL_BLOCK_LIMIT = 100
# Events requested per page. A page renders fewer when they and their date headers would pass the modal limit.
HOME_PAGE_SIZE = 90
# Metadata key under which a modal opened from the calendar carries the calendar's filter state.
HOME_STATE_KEY = "home_state"
FILTER_ACTIONS = {
    actions.CALENDAR_HOME_NEARBY_REGIONS,
    actions.CALENDAR_HOME_REGION_SEARCH,
    actions.CALENDAR_HOME_AO_FILTER,
    actions.CALENDAR_HOME_EVENT_TYPE_FILTER,
    actions.CALENDAR_HOME_DATE_FILTER,
    actions.CALENDAR_HOME_Q_FILTER,
}
# Calendar controls that only redraw the calendar: paging, the Filters button and the filter inputs. Event-menu
# actions also redraw in place but go on to update the preblast post, so they don't raise on a rejected redraw.
IN_PLACE_ACTIONS = FILTER_ACTIONS | {
    actions.CALENDAR_HOME_SHOW_MORE,
    actions.CALENDAR_HOME_SHOW_FIRST,
    actions.CALENDAR_HOME_FILTERS,
    actions.CALENDAR_HOME_SAVE_VIEW,
    actions.CALENDAR_HOME_RESET_VIEW,
}
# The filters a saved view keeps. The start date is left out: a fixed date would soon hide every upcoming event.
SAVED_VIEW_FILTERS = (
    actions.CALENDAR_HOME_NEARBY_REGIONS,
    actions.CALENDAR_HOME_REGION_SEARCH,
    actions.CALENDAR_HOME_AO_FILTER,
    actions.CALENDAR_HOME_EVENT_TYPE_FILTER,
    actions.CALENDAR_HOME_Q_FILTER,
)
# Metadata key holding a fingerprint of the member's saved view, absent when they have none.
SAVED_VIEW_DIGEST_KEY = "saved_view"
OPTION_LABELS = {
    actions.FILTER_OPEN_Q: "Show only open Q slots",
    actions.FILTER_MY_EVENTS: "Show only my events",
    actions.FILTER_SPECIAL_EVENTS: "Special events only",
}
OPTION_SUMMARIES = {
    actions.FILTER_OPEN_Q: "Open Q only",
    actions.FILTER_MY_EVENTS: "My events only",
    actions.FILTER_SPECIAL_EVENTS: "Special events only",
}
SAVED_VIEW_NOTES = {
    "saved": ":white_check_mark: Saved as your default view.",
    "reset": ":leftwards_arrow_with_hook: Your default view is cleared.",
    "save_failed": ":warning: Couldn't save your view. Try again.",
    "reset_failed": ":warning: Couldn't reset your view. Try again.",
    "nothing_to_save": ":information_source: Set a filter to save a view.",
}
LEGEND = ":muscle: you're Q · :white_check_mark: you're going · :pencil: preblast · :star: special event"


# Slack's limit on the options in one static select.
SLACK_SELECT_OPTION_LIMIT = 100
DEFAULT_GROUP_BY = "ao"


@dataclass
class _Visiting:
    """How the calendar treats an event from a region other than this workspace's."""

    name: str
    allow_take_q: bool


def take_q_allowed(settings: SlackSettings | None) -> bool:
    """Whether a region lets PAX from other regions take a Q from Calendar Home: on unless it turned it off."""
    return settings is None or getattr(settings, "downrange_allow_take_q", None) is not False


def _event_region_id(event: CalendarHomeQuery) -> int | None:
    org = event.org
    return org.id if org.org_type == Org_Type.region else org.parent_id


class _Regions:
    """Names and Slack settings of the regions one calendar render touches, each looked up once."""

    def __init__(self, region_record: SlackSettings):
        self.home_id: int = region_record.org_id
        self._orgs: dict[int, Org] = {}
        self._settings: dict[int, SlackSettings | None] = {self.home_id: region_record}

    def load(self, org_ids: list[int | None]) -> list[Org]:
        """The active regions among `org_ids`, in the order given."""
        ids = [i for i in dict.fromkeys(org_ids) if i is not None]
        missing = [i for i in ids if i not in self._orgs]
        if missing:
            self._orgs.update((org.id, org) for org in get_active_regions(missing))
        return [self._orgs[i] for i in ids if i in self._orgs]

    def name(self, org_id: int | None) -> str:
        org = self._orgs.get(org_id) if org_id is not None else None
        return org.name if org else "Another region"

    def settings(self, org_id: int) -> SlackSettings | None:
        if org_id not in self._settings:
            # Saved settings, so a change another region made through any instance shows on this calendar.
            self._settings[org_id] = get_target_settings(org_id, stored=True)
        return self._settings[org_id]

    def group_by(self, org_id: int) -> str:
        return getattr(self.settings(org_id), "calendar_group_by_option", None) or DEFAULT_GROUP_BY

    def visiting(self, org_id: int | None) -> _Visiting | None:
        if org_id == self.home_id:
            return None
        settings = self.settings(org_id) if org_id is not None else None
        return _Visiting(name=self.name(org_id), allow_take_q=take_q_allowed(settings))


def _filter_input_blocks() -> list[orm.InputBlock]:
    """The filter inputs, without the options that depend on the regions in scope."""
    return [
        orm.InputBlock(
            label="Nearby regions",
            action=actions.CALENDAR_HOME_NEARBY_REGIONS,
            element=orm.MultiStaticSelectElement(placeholder="Add regions near you"),
            dispatch_action=True,
        ),
        orm.InputBlock(
            label="Other regions",
            action=actions.CALENDAR_HOME_REGION_SEARCH,
            element=orm.MultiExternalSelectElement(placeholder="Type to search for a region...", min_query_length=2),
            dispatch_action=True,
        ),
        orm.InputBlock(
            label="Filter AOs",
            action=actions.CALENDAR_HOME_AO_FILTER,
            element=orm.MultiStaticSelectElement(placeholder="Filter AOs"),
            dispatch_action=True,
        ),
        orm.InputBlock(
            label="Filter Event Types",
            action=actions.CALENDAR_HOME_EVENT_TYPE_FILTER,
            element=orm.MultiStaticSelectElement(placeholder="Filter Event Types"),
            dispatch_action=True,
        ),
        orm.InputBlock(
            label="Start Search Date",
            action=actions.CALENDAR_HOME_DATE_FILTER,
            element=orm.DatepickerElement(placeholder="Start Search Date"),
            dispatch_action=True,
        ),
        orm.InputBlock(
            label="Other options",
            action=actions.CALENDAR_HOME_Q_FILTER,
            element=orm.CheckboxInputElement(
                options=orm.as_selector_options(names=list(OPTION_LABELS.values()), values=list(OPTION_LABELS)),
            ),
            dispatch_action=True,
        ),
    ]


def _input(blocks: list[orm.InputBlock], action: str) -> orm.InputBlock:
    return next(b for b in blocks if b.action == action)


def _int_values(filter_data: dict, key: str) -> list[int]:
    return [v for v in (safe_convert(x, int) for x in (safe_get(filter_data, key) or [])) if v is not None]


def _group_selections(values: list[str], home_group_by: str) -> tuple[list[int], list[int]]:
    """Split AO / location filter values (`ao:<id>`, `loc:<id>`) into AO ids and location ids. A bare id carries no
    kind, so it is read with this region's grouping, which is what a single-region filter lists."""
    ao_ids: list[int] = []
    location_ids: list[int] = []
    for value in values:
        kind, _, raw_id = str(value).rpartition(":")
        kind = kind or ("ao" if home_group_by == "ao" else "loc")
        group_id = safe_convert(raw_id, int)
        if group_id is None or kind not in ("ao", "loc"):
            continue
        (ao_ids if kind == "ao" else location_ids).append(group_id)
    return ao_ids, location_ids


def _cap_options(
    options: list[orm.SelectorOption], selected: set[str], limit: int = SLACK_SELECT_OPTION_LIMIT
) -> list[orm.SelectorOption]:
    """At most `limit` options, earliest first, always keeping the selected ones: an option left out can't be shown
    as selected, and the next filter change would drop its selection."""
    room = limit - sum(1 for o in options if o.value in selected)
    kept = []
    for option in options:
        if option.value in selected:
            kept.append(option)
        elif room > 0:
            kept.append(option)
            room -= 1
    return kept[:limit]


def _fill_filter_options(
    filter_inputs: list[orm.InputBlock],
    regions: _Regions,
    scope_ids: list[int],
    logger: Logger,
    selected: dict | None = None,
) -> list[orm.InputBlock]:
    """Fill in the options that depend on the regions in scope, and return the inputs to show. `selected` maps a
    filter's action id to its selected values, which are kept when a list is cut to Slack's limit. A selected nearby
    region that is no longer offered as nearby is moved to the other regions in `selected`, so it stays selected."""

    def chosen(action: str) -> set[str]:
        return {str(v) for v in (safe_get(selected, action) or [])}

    try:
        nearby = get_nearby_regions(regions.home_id)
    except Exception as e:
        logger.error(f"Error finding regions near region {regions.home_id}: {e}")
        nearby = []
    if selected is not None:
        offered = {str(r.org_id) for r in nearby}
        picked = [str(v) for v in safe_get(selected, actions.CALENDAR_HOME_NEARBY_REGIONS) or []]
        moved = [v for v in picked if v not in offered]
        if moved:
            selected[actions.CALENDAR_HOME_NEARBY_REGIONS] = [v for v in picked if v in offered]
            searched = [str(v) for v in safe_get(selected, actions.CALENDAR_HOME_REGION_SEARCH) or []]
            selected[actions.CALENDAR_HOME_REGION_SEARCH] = list(dict.fromkeys(searched + moved))
    _input(filter_inputs, actions.CALENDAR_HOME_NEARBY_REGIONS).element.options = _cap_options(
        orm.as_selector_options(
            names=[f"{r.name} ({r.distance_miles:.0f} mi)" for r in nearby], values=[str(r.org_id) for r in nearby]
        ),
        chosen(actions.CALENDAR_HOME_NEARBY_REGIONS),
    )

    regions.load(scope_ids)
    group_by = {region_id: regions.group_by(region_id) for region_id in scope_ids}
    ao_region_ids = [r for r in scope_ids if group_by[r] == "ao"]
    location_region_ids = [r for r in scope_ids if group_by[r] != "ao"]
    groups: dict[int, list[orm.SelectorOption]] = {r: [] for r in scope_ids}
    if ao_region_ids:
        aos = DbManager.find_records(
            Org, filters=[Org.parent_id.in_(ao_region_ids), Org.org_type == Org_Type.ao, Org.is_active.is_(True)]
        )
        for ao in sorted(aos, key=sort_by_name(lambda org: org.name)):
            if ao.parent_id in ao_region_ids:
                groups[ao.parent_id].extend(orm.as_selector_options([ao.name], [f"ao:{ao.id}"]))
    if location_region_ids:
        located = [
            (location.org_id, location)
            for location in DbManager.find_records(
                Location, [Location.org_id.in_(location_region_ids), Location.is_active]
            )
        ]
        located.extend(
            (record[1].parent_id, record[0])
            for record in DbManager.find_join_records2(
                Location,
                Org,
                [Location.org_id == Org.id, Org.parent_id.in_(location_region_ids), Location.is_active],
            )
        )
        for region_id, location in sorted(located, key=lambda r: sort_by_name(get_location_display_name)(r[1])):
            if region_id in location_region_ids:
                groups[region_id].extend(
                    orm.as_selector_options([get_location_display_name(location)], [f"loc:{location.id}"])
                )

    # Slack takes at most 100 options, so earlier regions (this one first) keep theirs, after the selected ones.
    all_groups = [o for r in scope_ids for o in groups[r]]
    kept = {id(o) for o in _cap_options(all_groups, chosen(actions.CALENDAR_HOME_AO_FILTER))}
    for region_id in scope_ids:
        groups[region_id] = [o for o in groups[region_id] if id(o) in kept]
    group_input = _input(filter_inputs, actions.CALENDAR_HOME_AO_FILTER)
    kinds = set(group_by.values())
    label = "Filter AOs / Locations" if len(kinds) > 1 else ("Filter AOs" if kinds == {"ao"} else "Filter Locations")
    group_input.label = label
    group_input.element.placeholder = label
    if len(scope_ids) > 1:
        group_input.element.option_groups = [
            orm.OptionGroup(label=regions.name(r), options=groups[r]) for r in scope_ids if groups[r]
        ]
    else:
        group_input.element.options = groups[scope_ids[0]]

    event_types: List[EventType] = DbManager.find_records(
        EventType,
        filters=[or_(EventType.specific_org_id.in_(scope_ids), EventType.specific_org_id.is_(None))],
    )
    _input(filter_inputs, actions.CALENDAR_HOME_EVENT_TYPE_FILTER).element.options = _cap_options(
        orm.as_selector_options(names=[t.name for t in event_types], values=[str(t.id) for t in event_types]),
        chosen(actions.CALENDAR_HOME_EVENT_TYPE_FILTER),
    )
    # Slack rejects a static select with no options, so the nearby picker shows only when there is a region to pick.
    return [b for b in filter_inputs if b.action != actions.CALENDAR_HOME_NEARBY_REGIONS or nearby]


def _append_calendar_event_group(
    blocks: list[orm.BaseBlock],
    event_blocks: list[orm.BaseBlock],
    event_date: datetime.date,
    active_date: datetime.date | None,
    block_limit: int,
) -> tuple[datetime.date | None, bool]:
    """Append an event's blocks, with a date header when the date changes, only if all of them fit."""
    candidate_blocks: list[orm.BaseBlock] = []
    if event_date != active_date:
        candidate_blocks.append(orm.HeaderBlock(label=f":calendar: {event_date.strftime('%A, %B %d')}"))
    candidate_blocks.extend(event_blocks)

    if len(blocks) + len(candidate_blocks) > block_limit:
        return active_date, False

    blocks.extend(candidate_blocks)
    return event_date, True


def _event_types(event: CalendarHomeQuery) -> str:
    return " / ".join(escape_mrkdwn(t.name) for t in event.event_types)


def _event_title(event: CalendarHomeQuery) -> str:
    """The start time as a code span, so times line up down a day, then the bold name and what it is."""
    start_time = f"`{event.event.start_time or 'TBD'}`"
    ao_name = escape_mrkdwn(event.org.name)
    if event.event.series_exception == Series_Exception.closed:
        return f"{start_time} *{ao_name}* — {_event_types(event)}"
    if event.event.highlight:
        return f"{start_time} :star: *{escape_mrkdwn(event.event.name)}* — {ao_name}"
    if event.series and event.series.name and event.org.name not in event.series.name:
        return f"{start_time} *{escape_mrkdwn(event.series.name)}* — {ao_name}"
    return f"{start_time} *{ao_name}* — {_event_types(event)}"


def _event_option_names(event: CalendarHomeQuery, user_is_admin: bool, visiting: _Visiting | None) -> list[str]:
    """Every action the viewer can take on an open event, most common first: Take Q and HC lead the menu. Another
    region's event never offers admin actions, and offers Take Q only when that region allows it."""
    option_names: list[str] = []
    if visiting:
        if not event.planned_qs and visiting.allow_take_q:
            option_names.append("Take Q")
        option_names.append("Un-HC" if event.user_attending else "HC")
        option_names.append("Edit Preblast" if event.user_q else "View Preblast")
        return option_names
    if not event.planned_qs:
        option_names.append("Take Q")
    option_names.append("Un-HC" if event.user_attending else "HC")
    if not user_is_admin:
        option_names.append("Edit Preblast" if event.user_q else "View Preblast")
    if user_is_admin:
        option_names.extend(["Assign Q", "Close Event"])
        option_names.append("Edit Preblast" if event.event.start_date > current_date_cst() else "Edit Backblast")
    return option_names


def _event_blocks(
    event: CalendarHomeQuery, user_is_admin: bool, visiting: _Visiting | None = None
) -> list[orm.BaseBlock]:
    """One section per event: the title line, a detail line led by the region's name when the event is in another
    region, and every action in its overflow menu."""
    if event.event.series_exception == Series_Exception.closed:
        details = ":no_entry: Closed"
        option_names = ["Reopen Event" if user_is_admin and not visiting else "Event Closed"]
    else:
        parts = [
            f"Q: {escape_mrkdwn(event.planned_qs)}" if event.planned_qs else "Q: *Open!*",
            f"{event.hc_count or 0} HC",
        ]
        icons = " ".join(
            icon
            for icon, shown in [
                (":muscle:", event.user_q),
                (":white_check_mark:", event.user_attending),
                (":pencil:", event.event.preblast_rich),
            ]
            if shown
        )
        if icons:
            parts.append(icons)
        details = " · ".join(parts)
        option_names = _event_option_names(event, user_is_admin, visiting)
    if visiting:
        details = f"{escape_mrkdwn(visiting.name)} · {details}"
    return [
        orm.SectionBlock(
            label=f"{_event_title(event)}\n{details}",
            element=orm.OverflowElement(
                action=f"{actions.CALENDAR_HOME_EVENT}_{event.event.id}",
                options=orm.as_selector_options(option_names),
            ),
        )
    ]


def _filter_summary(
    filter_data: dict,
    other_region_count: int,
    ao_count: int,
    location_count: int,
    start_date_selected: datetime.date | None,
) -> list[str]:
    """One short phrase per active filter, in display order."""
    parts = []
    for count, noun in [(other_region_count, "more region"), (ao_count, "AO"), (location_count, "location")]:
        if count:
            parts.append(f"{count} {noun}{'s' if count > 1 else ''}")
    type_count = len(safe_get(filter_data, actions.CALENDAR_HOME_EVENT_TYPE_FILTER) or [])
    if type_count:
        parts.append(f"{type_count} event type{'s' if type_count > 1 else ''}")
    selected_options = safe_get(filter_data, actions.CALENDAR_HOME_Q_FILTER) or []
    parts.extend(OPTION_SUMMARIES[o] for o in OPTION_SUMMARIES if o in selected_options)
    if start_date_selected:
        parts.append(f"from {start_date_selected.strftime('%a, %b %d')}")
    return parts


def _page_offset(body: dict, action_id: str | None, view_id: str | None) -> int:
    """Which page to show: Show more carries its offset, a filter change or Back to start returns to the first page,
    and an action taken directly on the calendar (HC, Take Q, Reopen) keeps the page it was on. A refresh from a
    modal stacked on top (Assign Q, Close Event) arrives from that modal's view, so it returns to the first page."""
    if action_id == actions.CALENDAR_HOME_SHOW_MORE:
        return max(safe_convert(safe_get(body, "actions", 0, "value"), int) or 0, 0)
    if action_id in FILTER_ACTIONS or action_id == actions.CALENDAR_HOME_SHOW_FIRST:
        return 0
    if view_id and safe_get(body, "view", "id") == view_id:
        return max(safe_convert(safe_get(_parse_view_private_metadata(body), "offset"), int) or 0, 0)
    return 0


def _filter_inputs_were_shown(body: dict, action_id: str | None, stored: dict) -> bool:
    """Whether the view the user acted in had the filter inputs on screen, so its state holds their current values."""
    if safe_get(stored, "filters_open") or action_id in FILTER_ACTIONS:
        return True
    state_values = safe_get(body, "view", "state", "values") or {}
    return any(block_id in state_values for block_id in FILTER_ACTIONS)


def _filters_open(action_id: str | None, were_shown: bool) -> bool:
    """Whether the filter inputs show: the Filters button flips them, a filter change keeps them showing, any other
    refresh of the same view keeps them as they were, and a newly opened calendar starts with them hidden."""
    if action_id == actions.CALENDAR_HOME_FILTERS:
        return not were_shown
    if action_id in FILTER_ACTIONS:
        return True
    return were_shown


def _home_state(body: dict) -> dict:
    """The calendar's filters, filter visibility and saved-view fingerprint, for a modal opened on top of it to hand
    back when it redraws the calendar."""
    stored = _parse_view_private_metadata(body)
    state = {"filters": safe_get(stored, "filters") or {}, "filters_open": bool(safe_get(stored, "filters_open"))}
    if safe_get(stored, SAVED_VIEW_DIGEST_KEY):
        state[SAVED_VIEW_DIGEST_KEY] = stored[SAVED_VIEW_DIGEST_KEY]
    return state


def _saveable_filters(filter_data: dict | None) -> dict[str, list[str]]:
    """The filters a saved view keeps, as lists of strings, leaving out empty ones and unknown options."""
    view = {}
    for key in SAVED_VIEW_FILTERS:
        values = safe_get(filter_data, key)
        if not isinstance(values, list):
            continue
        values = [str(v) for v in values if isinstance(v, (str, int))]
        if key == actions.CALENDAR_HOME_Q_FILTER:
            values = [v for v in values if v in OPTION_LABELS]
        if values:
            view[key] = values
    return view


def _view_digest(view: dict[str, list[str]]) -> str:
    """A short fingerprint of a saved view that ignores the order of its selections, and whether a region was picked
    as nearby or searched for, since a nearby region no longer offered moves to the other regions."""
    view = dict(view)
    regions = view.pop(actions.CALENDAR_HOME_NEARBY_REGIONS, []) + view.pop(actions.CALENDAR_HOME_REGION_SEARCH, [])
    if regions:
        view["regions"] = list(set(regions))
    canonical = json.dumps({k: sorted(v) for k, v in view.items()}, sort_keys=True)
    return hashlib.sha256(canonical.encode()).hexdigest()[:16]


def _filters_button_label(filters_open: bool, active_count: int) -> str:
    if filters_open:
        return ":gear: Hide filters"
    return f":gear: Filters ({active_count} active)" if active_count else ":gear: Filters"


def handle_event_preblast_select_button(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    action = safe_get(body, "actions", 0, "action_id")
    view_id = safe_get(body, "view", "id")
    if action == actions.EVENT_PREBLAST_NEW_BUTTON:
        event_instance.build_event_instance_add_form(
            body, client, logger, context, region_record, new_preblast=True, loading_form=True
        )
    elif action == actions.OPEN_CALENDAR_BUTTON:
        build_home_form(body, client, logger, context, region_record, update_view_id=view_id)


def _load_saved_view(slack_user_pk: int, logger: Logger) -> dict | None:
    """The member's saved view, or None when they have none or it can't be read: the calendar then opens unfiltered."""
    try:
        return get_calendar_home_view(slack_user_pk)
    except Exception as e:
        # The exception's type only: a database error's text can carry the saved filters.
        logger.error(f"Error reading the saved Calendar Home view of slack user {slack_user_pk}: {type(e).__name__}")
        return None


def _write_saved_view(write, slack_user_pk: int, logger: Logger, *args) -> bool:
    """Save or clear the member's saved view; False, after logging, when the write fails or finds no row."""
    try:
        if write(slack_user_pk, *args):
            return True
        logger.error(f"No slack user {slack_user_pk} to write a saved Calendar Home view to")
    except Exception as e:
        # The exception's type only: a database error's text can carry the filters being saved.
        logger.error(f"Error writing the saved Calendar Home view of slack user {slack_user_pk}: {type(e).__name__}")
    return False


def build_home_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    update_view_id: str = None,
):
    action_id = safe_get(body, "actions", 0, "action_id")
    if action_id == actions.CALENDAR_HOME_DATE_FILTER and not safe_get(body, "actions", 0, "selected_date"):
        return
    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")
    slack_user = get_user(slack_user_id, region_record, client, logger, require_link=False)
    user_id = slack_user.user_id

    metadata = safe_convert(safe_get(body, "view", "metadata", "event_payload"), json.loads) or {}
    user_is_admin = safe_get(metadata, "user_is_admin")
    if user_is_admin is None:
        admin_users = get_admin_users(region_record.org_id, region_record.team_id)
        aoq_users = get_aoq_users(region_record.org_id)
        if constants.ALL_USERS_ARE_ADMINS:
            user_is_admin = True
        else:
            user_is_admin = any(u[0].id == user_id for u in admin_users) or any(u.id == user_id for u in aoq_users)
        metadata["user_is_admin"] = user_is_admin

    view_id = update_view_id or safe_get(body, actions.LOADING_ID) or safe_get(body, "view", "id")
    offset = _page_offset(body, action_id, view_id)
    metadata["offset"] = offset
    # Filter values and visibility live in private_metadata so they survive while the inputs are hidden.
    same_view = bool(view_id) and safe_get(body, "view", "id") == view_id
    if same_view:
        stored = _parse_view_private_metadata(body)
    else:
        # A modal stacked on the calendar (Assign Q, Close Event) carries the calendar's filter state in its own
        # metadata, since its view holds none of the calendar's.
        stored = safe_get(_parse_view_private_metadata(body), HOME_STATE_KEY) or {}
    filter_inputs_were_shown = same_view and _filter_inputs_were_shown(body, action_id, stored)
    filters_open = _filters_open(
        action_id, filter_inputs_were_shown if same_view else bool(safe_get(stored, "filters_open"))
    )

    start_time = time.time()
    regions = _Regions(region_record)
    filter_inputs = _filter_input_blocks()
    if filter_inputs_were_shown:
        existing_filter_data = orm.BlockView(blocks=filter_inputs).get_selected_values(body)
    else:
        existing_filter_data = dict(safe_get(stored, "filters") or {})

    # Every calendar this module draws stores `filters_open`, so state without it means the calendar was just opened.
    newly_opened = "filters_open" not in (stored or {})
    saved_digest = None if newly_opened else safe_get(stored, SAVED_VIEW_DIGEST_KEY)
    note = None
    saved_view = None
    if newly_opened:
        saved_view = _load_saved_view(slack_user.id, logger)
        if saved_view is not None:
            existing_filter_data = _saveable_filters(saved_view)
    elif action_id == actions.CALENDAR_HOME_RESET_VIEW:
        if _write_saved_view(clear_calendar_home_view, slack_user.id, logger):
            existing_filter_data, saved_digest, note = {}, None, "reset"
            # Back to the first page, and the inputs hidden: Slack keeps what was entered in an input redrawn under
            # the same block id, so redrawn inputs would still show the cleared selections.
            metadata["offset"] = offset = 0
            filters_open = False
        else:
            note = "reset_failed"

    # Regions in scope: this region, then the selected regions that are still active, by name.
    nearby_ids = _int_values(existing_filter_data, actions.CALENDAR_HOME_NEARBY_REGIONS)
    search_ids = _int_values(existing_filter_data, actions.CALENDAR_HOME_REGION_SEARCH)
    other_regions = regions.load([i for i in dict.fromkeys(nearby_ids + search_ids) if i != regions.home_id])
    other_regions.sort(key=lambda org: (org.name, org.id))
    valid_ids = {org.id for org in other_regions}
    existing_filter_data[actions.CALENDAR_HOME_NEARBY_REGIONS] = [str(i) for i in nearby_ids if i in valid_ids]
    existing_filter_data[actions.CALENDAR_HOME_REGION_SEARCH] = [str(i) for i in search_ids if i in valid_ids]
    scope_ids = [regions.home_id, *(org.id for org in other_regions)]

    home_group_by = regions.group_by(regions.home_id)
    ao_ids, location_ids = _group_selections(
        safe_get(existing_filter_data, actions.CALENDAR_HOME_AO_FILTER) or [], home_group_by
    )
    event_type_ids = _int_values(existing_filter_data, actions.CALENDAR_HOME_EVENT_TYPE_FILTER)
    if ao_ids or location_ids or event_type_ids:
        # Drop selections the filter no longer offers (their region left the scope, they were deactivated, or their
        # region changed its grouping), since nothing would show them.
        location_grouped_ids = [r for r in scope_ids if regions.group_by(r) != "ao"]
        ao_ids, location_ids, event_type_ids = selections_in_scope(
            scope_ids, ao_ids, location_ids, event_type_ids, location_grouped_ids
        )
    existing_filter_data[actions.CALENDAR_HOME_AO_FILTER] = [
        *(f"ao:{i}" for i in ao_ids),
        *(f"loc:{i}" for i in location_ids),
    ]
    existing_filter_data[actions.CALENDAR_HOME_EVENT_TYPE_FILTER] = [str(i) for i in event_type_ids]
    metadata["filters_open"] = filters_open

    current_view = _saveable_filters(existing_filter_data)
    if newly_opened and saved_view is not None:
        # Fingerprint the view as it applies now, so ids dropped since it was saved don't offer Save view again.
        saved_digest = _view_digest(current_view)
    elif action_id == actions.CALENDAR_HOME_SAVE_VIEW:
        if not current_view:
            note = "nothing_to_save"
        elif _write_saved_view(save_calendar_home_view, slack_user.id, logger, current_view):
            saved_digest, note = _view_digest(current_view), "saved"
        else:
            note = "save_failed"
    if saved_digest:
        metadata[SAVED_VIEW_DIGEST_KEY] = saved_digest
    else:
        metadata.pop(SAVED_VIEW_DIGEST_KEY, None)
    show_save = bool(current_view) and _view_digest(current_view) != saved_digest

    if filters_open:
        filter_inputs = _fill_filter_options(filter_inputs, regions, scope_ids, logger, existing_filter_data)
        _input(filter_inputs, actions.CALENDAR_HOME_REGION_SEARCH).element.initial_value = [
            {"text": regions.name(i), "value": str(i)}
            for i in _int_values(existing_filter_data, actions.CALENDAR_HOME_REGION_SEARCH)
        ] or None
    metadata["filters"] = {k: v for k, v in existing_filter_data.items() if v}
    split_time = time.time()
    logger.debug(f"Region, AO and Event Type query time: {split_time - start_time:.2f} seconds")
    start_time = time.time()

    # Build the filter
    start_date_selected = safe_convert(
        safe_get(existing_filter_data, actions.CALENDAR_HOME_DATE_FILTER), datetime.datetime.strptime, ["%Y-%m-%d"]
    )
    if start_date_selected:
        start_date_selected = start_date_selected.date()
    start_date = start_date_selected or datetime.datetime.now(tz=pytz.timezone("US/Central")).date()

    selected_options = safe_get(existing_filter_data, actions.CALENDAR_HOME_Q_FILTER) or []
    open_q_only = actions.FILTER_OPEN_Q in selected_options
    only_users_events = actions.FILTER_MY_EVENTS in selected_options

    filter = [
        EventInstance.start_date >= start_date,
        EventInstance.is_active,
        # The user's own HCs and Qs count in every region, whatever regions are selected.
        *calendar_scope_filter(
            None if only_users_events else scope_ids, ao_ids, location_ids, home_region_id=regions.home_id
        ),
    ]

    if only_users_events:
        # Bounds the attendance summary, which no longer has a region scope to bound it, to the user's own events.
        filter.append(
            EventInstance.id.in_(
                select(Attendance.event_instance_id).where(Attendance.user_id == user_id, Attendance.is_planned)
            )
        )

    if event_type_ids:
        filter.append(EventInstance.event_types.any(EventType.id.in_(event_type_ids)))

    if actions.FILTER_SPECIAL_EVENTS in selected_options:
        filter.append(EventInstance.highlight.is_(True))

    # "Show only my events" covers every region, so the selected regions don't narrow the list then.
    summary_parts = _filter_summary(existing_filter_data, 0 if only_users_events else len(other_regions),
                                    len(ao_ids), len(location_ids),
                                    start_date_selected)  # fmt: skip
    showing = f"Showing: {' · '.join(summary_parts)}" if summary_parts else "Showing: all upcoming events"
    blocks: list[orm.BaseBlock] = [
        orm.ActionsBlock(
            elements=[
                orm.ButtonElement(
                    ":calendar: Calendar Images", value="calendar", action=actions.OPEN_CALENDAR_IMAGE_BUTTON
                ),
                # Slack's collapsible container block isn't allowed in modals, so a button shows and hides the inputs.
                orm.ButtonElement(
                    _filters_button_label(filters_open, len(summary_parts)),
                    value="hide" if filters_open else "show",
                    action=actions.CALENDAR_HOME_FILTERS,
                ),
                *(
                    [orm.ButtonElement(":pushpin: Save view", value="save", action=actions.CALENDAR_HOME_SAVE_VIEW)]
                    if show_save
                    else []
                ),
                *(
                    [
                        orm.ButtonElement(
                            ":leftwards_arrow_with_hook: Reset to default",
                            value="reset",
                            action=actions.CALENDAR_HOME_RESET_VIEW,
                        )
                    ]
                    if saved_digest
                    else []
                ),
            ]
        ),
        *(filter_inputs if filters_open else []),
        orm.ContextBlock(
            element=orm.ContextElement(
                initial_value="\n".join([showing, *([SAVED_VIEW_NOTES[note]] if note else []), LEGEND])
            )
        ),
    ]

    # Run the query
    split_time = time.time()
    logger.debug(f"Block building time: {split_time - start_time:.2f} seconds")
    start_time = time.time()
    events: list[CalendarHomeQuery] = home_schedule_query(
        user_id,
        filter,
        limit=HOME_PAGE_SIZE,
        offset=offset,
        open_q_only=open_q_only,
        only_users_events=only_users_events,
    )

    split_time = time.time()
    logger.debug(f"Home schedule query: {split_time - start_time:.2f} seconds")
    start_time = time.time()

    # Build the event list, keeping one block free for the paging buttons.
    regions.load([r for r in (_event_region_id(event) for event in events) if r != regions.home_id])
    active_date: datetime.date | None = None
    rendered = 0
    for event in events:
        active_date, appended = _append_calendar_event_group(
            blocks=blocks,
            event_blocks=_event_blocks(event, user_is_admin, regions.visiting(_event_region_id(event))),
            event_date=event.event.start_date,
            active_date=active_date,
            block_limit=SLACK_MODAL_BLOCK_LIMIT - 1,
        )
        if not appended:
            break
        rendered += 1

    if not events:
        empty_text = (
            "No more events. Use Back to start to see the first page."
            if offset > 0
            else "No upcoming events match these filters."
        )
        blocks.append(orm.SectionBlock(label=empty_text))

    paging_buttons = []
    if offset > 0:
        paging_buttons.append(
            orm.ButtonElement(label=":rewind: Back to start", action=actions.CALENDAR_HOME_SHOW_FIRST, value="0")
        )
    if rendered < len(events) or len(events) == HOME_PAGE_SIZE:
        paging_buttons.append(
            orm.ButtonElement(label="Show more", action=actions.CALENDAR_HOME_SHOW_MORE, value=str(offset + rendered))
        )
    if paging_buttons:
        blocks.append(orm.ActionsBlock(elements=paging_buttons))

    form = orm.BlockView(blocks=blocks)
    # The region search's initial options carry names, so they were set above.
    form.set_initial_values({k: v for k, v in existing_filter_data.items() if k != actions.CALENDAR_HOME_REGION_SEARCH})
    split_time = time.time()
    logger.debug(f"Block build 2 time: {split_time - start_time:.2f} seconds")
    start_time = time.time()
    if view_id:
        form.update_modal(
            client=client,
            view_id=view_id,
            title_text="Calendar Home",
            callback_id=actions.CALENDAR_HOME_CALLBACK_ID,
            submit_button_text="None",
            parent_metadata=metadata,
            # A rejected redraw from paging, the Filters button or a filter change must reach the dispatcher.
            raise_on_error=view_id == safe_get(body, actions.LOADING_ID) or action_id in IN_PLACE_ACTIONS,
        )
    else:
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text="Calendar Home",
            callback_id=actions.CALENDAR_HOME_CALLBACK_ID,
            new_or_add="new",
            parent_metadata=metadata,
        )
    split_time = time.time()
    logger.debug(f"Sending: {split_time - start_time:.2f} seconds")
    start_time = time.time()


def build_calendar_image_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
):
    num_weeks = safe_convert(region_record.calendar_weeks_shown, int) or 2
    num_weeks = max(1, min(num_weeks, MAX_CALENDAR_WEEKS))
    weeks = WEEK_LABELS[:num_weeks]

    valid_weeks: List[str] = []
    image_urls: dict[str, str] = {}
    for week in weeks:
        image_name = getattr(region_record, f"calendar_image_{week}", None)
        if not image_name:
            # No image generated yet - skip the (guaranteed to fail) HEAD request so we stay well
            # inside the few seconds a Slack trigger_id stays valid.
            continue
        image_url = storage.public_url(storage.CALENDAR_IMAGES, image_name)
        try:
            valid = requests.head(image_url, timeout=2).status_code == 200
        except Exception as e:
            logger.error(f"Error checking calendar image URL for {week} week: {e}")
            valid = False
        if valid:
            valid_weeks.append(week)
            image_urls[week] = image_url

    if valid_weeks:
        blocks = [
            orm.image_or_link_block(
                label=WEEK_SCHEDULE_LABELS[week], alt_text=WEEK_SCHEDULE_LABELS[week], image_url=image_urls[week]
            )
            for week in valid_weeks
        ]
        if len(valid_weeks) < len(weeks):
            blocks.append(orm.SectionBlock(label="Some weeks are still generating and will appear here shortly."))
    else:
        blocks = [orm.SectionBlock(label="No calendar images available. Please wait for them to generate.")]
    form = orm.BlockView(blocks=blocks)
    form.post_modal(
        client=client,
        trigger_id=safe_get(body, "trigger_id"),
        title_text="Calendar Images",
        callback_id=actions.CALENDAR_HOME_CALLBACK_ID,
        new_or_add="add",
        submit_button_text="None",
    )


ASSIGN_Q_FORM = orm.BlockView(
    blocks=[
        orm.SectionBlock(label="Assign Q to this event"),
        orm.InputBlock(
            label="Select User",
            action=actions.CALENDAR_HOME_ASSIGN_Q_USER,
            element=orm.MultiUsersSelectElement(
                placeholder="Select a user to assign to the Q",
                initial_value=None,
                max_selected_items=1,
            ),
        ),
        orm.InputBlock(
            label="Select Co-Qs (optional)",
            action=actions.CALENDAR_HOME_ASSIGN_Q_CO_QS,
            element=orm.MultiUsersSelectElement(
                placeholder="Select users to assign as Co-Qs",
                initial_value=None,
            ),
            optional=True,
        ),
    ]
)


def build_assign_q_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    event_instance_id: int,
    update_view_id: str = None,
):
    event_instance = DbManager.get(EventInstance, event_instance_id, joinedloads=[EventInstance.org])
    attendance = DbManager.find_records(
        Attendance,
        filters=[Attendance.event_instance_id == event_instance_id],
        joinedloads=[Attendance.slack_users],
    )

    form = copy.deepcopy(ASSIGN_Q_FORM)
    form.blocks[0].label = (
        f"*AO:* {event_instance.org.name}\n"
        + f"*Event:* {event_instance.name}\n"
        + f"*Date:* {event_instance.start_date.strftime('%A, %B %d')}\n"
        + f"*Start Time:* {event_instance.start_time or 'TBD'}\n"
    )

    existing_q_slack_users = [a.slack_users for a in attendance if a.attendance_type == Attendance_Type.q]
    if existing_q_slack_users:
        slack_user_id = [su.slack_id for su in existing_q_slack_users[0] if su.slack_team_id == region_record.team_id]
        form.set_initial_values({actions.CALENDAR_HOME_ASSIGN_Q_USER: slack_user_id[:1] if slack_user_id else None})
    existing_co_q_slack_users = [a.slack_users for a in attendance if a.attendance_type == Attendance_Type.co_q]
    if existing_co_q_slack_users:
        slack_user_ids = []
        for slack_user in existing_co_q_slack_users:
            slack_user_id = [su.slack_id for su in slack_user if su.slack_team_id == region_record.team_id]
            slack_user_ids.append(safe_get(slack_user_id, 0))
        form.set_initial_values({actions.CALENDAR_HOME_ASSIGN_Q_CO_QS: slack_user_ids})

    metadata = {
        "event_instance_id": event_instance_id,
        "update_view_id": update_view_id,
        "event_instance_name": event_instance.name,
        "event_instance_date": event_instance.start_date.strftime("%A, %B %d"),
        HOME_STATE_KEY: _home_state(body),
    }
    form.post_modal(
        client=client,
        trigger_id=safe_get(body, "trigger_id"),
        title_text="Assign Q",
        callback_id=actions.HOME_ASSIGN_Q_CALLBACK_ID,
        submit_button_text="Assign Q",
        parent_metadata=metadata,
        new_or_add="add",
    )


def handle_assign_q_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
):
    user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")
    form_data = ASSIGN_Q_FORM.get_selected_values(body)
    metadata = safe_convert(safe_get(body, "view", "private_metadata"), json.loads) or {}
    event_instance_id = safe_convert(safe_get(metadata, "event_instance_id"), int)
    event_instance_name = safe_get(metadata, "event_instance_name")
    event_instance_date = safe_get(metadata, "event_instance_date")

    # Get the selected user and co-Qs
    q_slack_user_ids = safe_get(form_data, actions.CALENDAR_HOME_ASSIGN_Q_USER) or []
    q_slack_user_id = safe_get(q_slack_user_ids, 0)
    q_user_id = get_user(q_slack_user_id, region_record, client, logger).user_id if q_slack_user_id else None
    co_qs_slack_ids = safe_get(form_data, actions.CALENDAR_HOME_ASSIGN_Q_CO_QS) or []
    co_qs_user_ids = [get_user(co_q, region_record, client, logger).user_id for co_q in co_qs_slack_ids]

    # Existing attendance records
    existing_attendance_records = DbManager.find_records(
        Attendance,
        filters=[Attendance.event_instance_id == event_instance_id],
    )

    # Delete existing Q / Co-Q attendance records entirely
    q_changed = False
    for ea in existing_attendance_records:
        if ea.attendance_type in LEADER_ATTENDANCE_TYPES:
            q_changed = True
            DbManager.delete_records(
                cls=Attendance_x_AttendanceType,
                filters=[Attendance_x_AttendanceType.attendance_id == ea.id],
            )
            DbManager.delete_records(
                cls=Attendance,
                filters=[Attendance.id == ea.id],
            )

    # Touch EventInstance.updated so calendar images are regenerated when Q changes
    if q_changed or q_user_id or co_qs_user_ids:
        DbManager.update_record(
            EventInstance, event_instance_id, fields={"updated": datetime.datetime.now(datetime.timezone.utc)}
        )

    # Existing attendance records again (probably a better way to do this)
    existing_attendance_records = DbManager.find_records(
        Attendance,
        filters=[Attendance.event_instance_id == event_instance_id],
    )

    if q_user_id:
        if q_user_id in [ea.user_id for ea in existing_attendance_records]:
            attendance_record = next((ea for ea in existing_attendance_records if ea.user_id == q_user_id), None)
            if attendance_record and attendance_record.attendance_type != Attendance_Type.q:
                DbManager.create_record(
                    Attendance_x_AttendanceType(attendance_id=attendance_record.id, attendance_type_id=2)
                )
        else:
            DbManager.create_record(
                Attendance(
                    event_instance_id=event_instance_id,
                    user_id=q_user_id,
                    is_planned=True,
                    attendance_x_attendance_types=[
                        Attendance_x_AttendanceType(attendance_type_id=2)  # Q
                    ],
                )
            )

    if co_qs_user_ids:
        for co_q_user_id in co_qs_user_ids:
            if co_q_user_id in [ea.user_id for ea in existing_attendance_records]:
                attendance_record = next((ea for ea in existing_attendance_records if ea.user_id == co_q_user_id), None)
                if attendance_record and attendance_record.attendance_type != Attendance_Type.co_q:
                    DbManager.create_record(
                        Attendance_x_AttendanceType(attendance_id=attendance_record.id, attendance_type_id=3)
                    )
            else:
                DbManager.create_record(
                    Attendance(
                        event_instance_id=event_instance_id,
                        user_id=co_q_user_id,
                        is_planned=True,
                        attendance_x_attendance_types=[
                            Attendance_x_AttendanceType(attendance_type_id=3)  # Co-Q
                        ],
                    )
                )

    # Update the home view if needed
    update_view_id = safe_get(metadata, "update_view_id")
    if update_view_id:
        build_home_form(body, client, logger, context, region_record, update_view_id=update_view_id)

    # Send messages to the assigned users
    if q_slack_user_id and q_slack_user_id != user_id:
        msg = f"<@{user_id}> has assigned you to Q {event_instance_name} on {event_instance_date}. Use the button below to set the preblast."  # noqa
        blocks: List[orm.BaseBlock] = [
            orm.SectionBlock(label=msg),
            orm.ActionsBlock(
                elements=[
                    orm.ButtonElement(
                        label="Fill Out Preblast",
                        value=str(event_instance_id),
                        style="primary",
                        action=actions.MSG_EVENT_PREBLAST_BUTTON,
                    ),
                ],
            ),
        ]
        client.chat_postMessage(
            channel=q_slack_user_id,
            text=msg,
            blocks=[b.as_form_field() for b in blocks],
        )
    for co_q_slack_id in co_qs_slack_ids:
        if co_q_slack_id != user_id:
            client.chat_postMessage(
                channel=co_q_slack_id,
                text=f"<@{user_id}> has assigned you to Co-Q {event_instance_name} on {event_instance_date}.",  # noqa
            )


# What the viewer may do to another region's event; everything else is that region's admins' to do.
OTHER_REGION_ACTIONS = {"HC", "Un-HC", "Take Q", "View Preblast", "Edit Preblast"}
Q_TAKEN_TEXT = "Someone has already taken this Q."
TAKE_Q_OFF_TEXT = "That region asks PAX from other regions to take a Q in its own Slack, so this Q is still open."


def _take_q(event_instance_id: int, user_id: int) -> None:
    attendance_record = DbManager.find_records(
        Attendance,
        filters=[
            Attendance.event_instance_id == event_instance_id,
            Attendance.user_id == user_id,
            Attendance.is_planned,
        ],
    )
    if attendance_record:
        if attendance_record[0].attendance_type != Attendance_Type.q:
            DbManager.create_record(
                Attendance_x_AttendanceType(attendance_id=attendance_record[0].id, attendance_type_id=2)
            )
    else:
        DbManager.create_record(
            Attendance(
                event_instance_id=event_instance_id,
                user_id=user_id,
                attendance_x_attendance_types=[Attendance_x_AttendanceType(attendance_type_id=2)],
                is_planned=True,
            )
        )


def _hc(event_instance_id: int, user_id: int, logger: Logger) -> bool:
    """Record the user's HC; False when they already have an attendance record for the event."""
    try:
        DbManager.create_record(
            Attendance(
                event_instance_id=event_instance_id,
                user_id=user_id,
                attendance_x_attendance_types=[Attendance_x_AttendanceType(attendance_type_id=1)],
                is_planned=True,
            )
        )
        return True
    except IntegrityError as e:
        logger.warning(
            f"User {user_id} already has an attendance record for event instance {event_instance_id}, ignoring HC: {e}"  # noqa
        )
        return False


def _un_hc(event_instance_id: int, user_id: int) -> None:
    """Remove the user's HC. A planned attendance that also makes them Q or Co-Q keeps those roles."""
    _build_attendance_service().remove_hc(event_instance_id, user_id)


def _update_preblast_post(
    client: WebClient,
    logger: Logger,
    region_record: SlackSettings,
    preblast_info,
    event_instance_id: int,
    slack_user_id: str,
    hc_action: bool | None,
    user_label: str | None = None,
    repost: bool = True,
) -> None:
    """Redraw a posted preblast after its attendance changed, and announce an HC or Un-HC in its thread.

    `client` and `region_record` are those of the workspace the preblast is posted in. When the post can't be updated
    it is posted again and, best effort, saved as the event's preblast, unless `repost` is False: an action on
    another region's event must never post a new copy in that region's channel.
    """
    if not preblast_info.event_record.preblast_ts:
        return
    # build_preblast_info returns attendance records as dicts.
    q_list = [r["user_id"] for r in preblast_info.attendance_records if r["attendance_type"] in LEADER_ATTENDANCE_TYPES]
    # preblast_blocks are already Slack block dicts; only the buttons need converting.
    blocks = list(preblast_info.preblast_blocks) + [
        b.as_form_field()
        for b in get_preblast_action_blocks(has_q=len(q_list) > 0, event_instance_id=event_instance_id)
    ]
    _insert_preblast_image(blocks, preblast_info.event_record.meta)
    metadata = {
        "event_instance_id": event_instance_id,
        "attendees": [r["user_id"] for r in preblast_info.attendance_records],
        "qs": q_list,
    }
    # Stored as a number; Slack needs its timestamp back with all six decimals.
    preblast_ts = f"{float(preblast_info.event_record.preblast_ts):.6f}"
    # The post may sit in a different channel from the one now configured.
    posted_channel = PreblastService().resolve_posted_channel(
        preblast_info.event_record, get_preblast_channel(region_record, preblast_info)
    )
    thread_channel, thread_ts = posted_channel, preblast_ts
    try:
        _send_preblast_blocks(
            client.chat_update,
            blocks,
            logger,
            channel=posted_channel,
            ts=preblast_ts,
            text="Event Preblast",
            metadata={"event_type": "preblast", "event_payload": metadata},
        )
    except Exception as e:
        where = f"event instance {event_instance_id} in the workspace of region {region_record.org_id}"
        if not repost:
            logger.error(f"Error updating the preblast of {where}: {e}")
            return
        logger.error(f"Error updating the preblast of {where}, posting a new one: {e}")
        new_channel = get_preblast_channel(region_record, preblast_info)
        response, _ = _send_preblast_blocks(
            client.chat_postMessage,
            blocks,
            logger,
            channel=new_channel,
            text="Event Preblast",
            metadata={"event_type": "preblast", "event_payload": metadata},
        )
        # The HC announcement belongs in the new post's thread, since the old one is gone.
        thread_channel, thread_ts = safe_get(response, "channel") or new_channel, safe_get(response, "ts")
        try:
            # No existing_event: the repository reads the event again, so edits made since it was loaded survive.
            _build_preblast_service().persist_posted_preblast(
                instance_id=event_instance_id,
                preblast_ts=float(thread_ts),
                channel_id=thread_channel,
            )
        except Exception as persist_error:
            logger.error(
                f"Error persisting the replacement preblast {thread_channel}/{thread_ts} of event instance "
                f"{event_instance_id}: {type(persist_error).__name__}: {persist_error}",
                exc_info=True,
            )
            try:
                client.chat_postEphemeral(
                    channel=thread_channel,
                    user=slack_user_id,
                    text=(
                        "The preblast was posted again but couldn't be linked to the event, "
                        "so a later update may post another copy."
                    ),
                )
            except Exception as notice_error:
                logger.error(f"Error telling {slack_user_id} the replacement preblast wasn't saved: {notice_error}")
    if hc_action is not None:
        post_hc_thread_reply(
            client,
            logger,
            region_record,
            thread_channel,
            thread_ts,
            slack_user_id,
            is_hc=hc_action,
            # Lets the reply skip an HC or Un-HC it already announced, such as a repeated tap.
            event_instance_id=event_instance_id,
            user_label=user_label,
        )


def handle_home_event(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    event_instance_id = safe_convert(safe_get(body, "actions", 0, "action_id").split("_")[1], int)
    action = safe_get(body, "actions", 0, "selected_option", "value")
    # The calendar may list another region's event; which region it is in decides what the viewer may do to it.
    event_region_id = get_event_region_id(event_instance_id)
    if event_region_id is None:
        logger.warning(f"Calendar Home action on event instance {event_instance_id}, which no longer exists")
        # Redraw so the stale row disappears.
        build_home_form(body, client, logger, context, region_record, update_view_id=safe_get(body, "view", "id"))
        return
    if event_region_id != region_record.org_id:
        _handle_other_region_event(
            body, client, logger, context, region_record, event_instance_id, action, event_region_id
        )
        return

    user_id = get_user(
        safe_get(body, "user", "id"), region_record, client, logger, require_link=action != "View Preblast"
    ).user_id
    view_id = safe_get(body, "view", "id")
    update_post = False
    hc_action: bool | None = None  # True = HC, False = Un-HC, None = not an HC action

    if action in ["View Preblast", "Edit Preblast"]:
        build_event_preblast_form(body, client, logger, context, region_record, event_instance_id=event_instance_id)
    elif action == "Edit Backblast":
        build_backblast_form(body, client, logger, context, region_record, event_instance_id=event_instance_id)
    elif action == "Take Q":
        if has_other_planned_q(event_instance_id, user_id):
            _refuse_taken_q(body, client, logger, context, region_record, event_instance_id)
            return
        _take_q(event_instance_id, user_id)
        update_post = True
        build_home_form(body, client, logger, context, region_record, update_view_id=view_id)
    elif action == "HC":
        if _hc(event_instance_id, user_id, logger):
            update_post = True
            hc_action = True
            build_home_form(body, client, logger, context, region_record, update_view_id=view_id)
    elif action == "Un-HC":
        _un_hc(event_instance_id, user_id)
        update_post = True
        hc_action = False
        build_home_form(body, client, logger, context, region_record, update_view_id=view_id)
    elif action == "Assign Q":
        build_assign_q_form(
            body, client, logger, context, region_record, event_instance_id=event_instance_id, update_view_id=view_id
        )
    elif action == "Close Event":
        form = copy.deepcopy(event_instance.EVENT_CLOSE_FORM)
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            callback_id=actions.EVENT_CLOSE_HOME_CALLBACK_ID,
            title_text="Close Event",
            submit_button_text="Close Event",
            parent_metadata={"event_instance_id": event_instance_id, HOME_STATE_KEY: _home_state(body)},
            new_or_add="add",
            close_button_text="Cancel",
        )
    elif action == "Reopen Event":
        DbManager.update_record(EventInstance, event_instance_id, fields={EventInstance.series_exception: None})
        update_post = True
        build_home_form(body, client, logger, context, region_record, update_view_id=view_id)

    if update_post:
        preblast_info = build_preblast_info(body, client, logger, context, region_record, event_instance_id)
        _update_preblast_post(
            client, logger, region_record, preblast_info, event_instance_id, safe_get(body, "user", "id"), hc_action
        )


def _user_label_in_workspace(user_id: int, team_id: str) -> str:
    """How to name a user in another workspace's thread: a mention of their account there if they have one,
    otherwise their F3 name, since the viewer's own Slack ID doesn't resolve in that workspace."""
    slack_user = DbManager.find_first_record(
        SlackUser, [SlackUser.user_id == user_id, SlackUser.slack_team_id == team_id]
    )
    if slack_user:
        return f"<@{slack_user.slack_id}>"
    user = DbManager.get(User, user_id)
    return escape_mrkdwn(user.f3_name) if user and user.f3_name else "A PAX from another region"


def _notice_view(title: str, blocks: list[dict]) -> dict:
    return {
        "type": "modal",
        "title": {"type": "plain_text", "text": title},
        "close": {"type": "plain_text", "text": "Close"},
        "blocks": blocks,
    }


def _push_notice(client: WebClient, body: dict, title: str, blocks: list[dict]) -> None:
    client.views_push(trigger_id=safe_get(body, "trigger_id"), view=_notice_view(title, blocks))


_CHANNEL_LINK = re.compile(r"<#[^|>]+(?:\|([^>]*))?>")
_FOREIGN_CHANNEL_TEXT = "a channel in that region's Slack"


def _foreign_references_as_text(blocks: list[dict], team_id: str | None, ao_name: str | None) -> list[dict]:
    """A copy of another workspace's preblast blocks fit to show in this one: its user mentions become F3 names and
    its channel links plain text, since their IDs don't resolve outside the workspace they came from."""
    user_ids: set[str] = set()

    def collect(node):
        if isinstance(node, dict):
            if node.get("type") == "user" and node.get("user_id"):
                user_ids.add(node["user_id"])
            for value in node.values():
                collect(value)
        elif isinstance(node, list):
            for value in node:
                collect(value)

    collect(blocks)
    names: dict[str, str] = {}
    if user_ids and team_id:
        for slack_user, user in DbManager.find_join_records2(
            SlackUser,
            User,
            [SlackUser.user_id == User.id, SlackUser.slack_id.in_(user_ids), SlackUser.slack_team_id == team_id],
        ):
            if user.f3_name:
                names[slack_user.slack_id] = user.f3_name

    def convert(node):
        if isinstance(node, list):
            return [convert(value) for value in node]
        if not isinstance(node, dict):
            return node
        kind = node.get("type")
        if kind == "user":
            return {"type": "text", "text": names.get(node.get("user_id"), "a PAX")}
        if kind == "channel":
            return {"type": "text", "text": _FOREIGN_CHANNEL_TEXT}
        if kind == "usergroup":
            return {"type": "text", "text": "a group in that region's Slack"}
        if kind == "mrkdwn" and isinstance(node.get("text"), str):
            text = _CHANNEL_LINK.sub(
                lambda m: escape_mrkdwn(m.group(1) or ao_name or _FOREIGN_CHANNEL_TEXT), node["text"]
            )
            return {**node, "text": text}
        return {key: convert(value) for key, value in node.items()}

    return convert(blocks)


def _refuse_taken_q(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings, event_instance_id: int
) -> None:
    """Someone took the Q after the calendar was drawn: say so, write nothing, and redraw."""
    logger.warning(f"Calendar Home refused Take Q on event instance {event_instance_id}: Q already taken")
    _push_notice(client, body, "Take Q", [{"type": "section", "text": {"type": "mrkdwn", "text": Q_TAKEN_TEXT}}])
    build_home_form(body, client, logger, context, region_record, update_view_id=safe_get(body, "view", "id"))


def _handle_other_region_event(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    event_instance_id: int,
    action: str,
    event_region_id: int,
):
    """HC, Un-HC, Take Q or read the preblast of another region's event, updating its post in that region's Slack."""
    if action == "Event Closed":
        return  # The menu item a closed event shows; it does nothing.
    if action not in OTHER_REGION_ACTIONS:
        logger.warning(f"Calendar Home refused an admin action on event instance {event_instance_id} of another region")
        return
    if not is_event_open_to_other_regions(event_instance_id):
        logger.warning(f"Calendar Home refused an action on event instance {event_instance_id}: private or inactive")
        # Redraw so the stale row disappears.
        build_home_form(body, client, logger, context, region_record, update_view_id=safe_get(body, "view", "id"))
        return
    target_settings = get_target_settings(event_region_id)

    if action in ("View Preblast", "Edit Preblast"):
        # Shown read-only: the preblast form and its posting belong to the event's own workspace. Q and HC mentions
        # resolve against the viewer's workspace, where the modal shows; a preblast not yet written falls back to the
        # event region's template, not the viewer's.
        # Slack's trigger expires within seconds, so the modal opens before the preblast is fetched.
        loading = client.views_push(
            trigger_id=safe_get(body, "trigger_id"),
            view=_notice_view("Preblast", [{"type": "section", "text": {"type": "mrkdwn", "text": "Loading..."}}]),
        )
        preblast_view_id = safe_get(loading, "view", "id")
        try:
            view_settings = copy.copy(region_record)
            view_settings.preblast_moleskin_template = getattr(target_settings, "preblast_moleskin_template", None)
            preblast_info = build_preblast_info(None, client, logger, context, view_settings, event_instance_id)
            preblast_blocks = _foreign_references_as_text(
                preblast_info.preblast_blocks,
                getattr(target_settings, "team_id", None),
                getattr(preblast_info.event_record, "org_name", None),
            )
            note = "This event is in another region."
            if action == "Edit Preblast":
                note += " To edit its preblast, open it in that region's Slack."
            note_block = {"type": "context", "elements": [{"type": "mrkdwn", "text": note}]}
            client.views_update(view_id=preblast_view_id, view=_notice_view("Preblast", [*preblast_blocks, note_block]))
        except Exception as e:
            # Covers Slack rejecting the preblast view too, so the modal never stays on "Loading...".
            logger.error(f"Error loading the preblast of event instance {event_instance_id} of another region: {e}")
            error = {"type": "section", "text": {"type": "mrkdwn", "text": ":warning: This preblast couldn't load."}}
            client.views_update(view_id=preblast_view_id, view=_notice_view("Preblast", [error]))
        return

    slack_user_id = safe_get(body, "user", "id")
    user_id = get_user(slack_user_id, region_record, client, logger).user_id
    view_id = safe_get(body, "view", "id")
    hc_action: bool | None = None
    if action == "Take Q":
        # Re-checked here from the saved settings: the region may have turned Take Q off since the calendar was drawn,
        # possibly through another instance whose cache this one doesn't share.
        if not take_q_allowed(get_target_settings(event_region_id, stored=True)):
            logger.warning(f"Calendar Home refused Take Q on event instance {event_instance_id}: region turned it off")
            _push_notice(
                client, body, "Take Q", [{"type": "section", "text": {"type": "mrkdwn", "text": TAKE_Q_OFF_TEXT}}]
            )
            build_home_form(body, client, logger, context, region_record, update_view_id=view_id)
            return
        if has_other_planned_q(event_instance_id, user_id):
            _refuse_taken_q(body, client, logger, context, region_record, event_instance_id)
            return
        _take_q(event_instance_id, user_id)
    elif action == "HC":
        if not _hc(event_instance_id, user_id, logger):
            return
        hc_action = True
    else:
        _un_hc(event_instance_id, user_id)
        hc_action = False
    build_home_form(body, client, logger, context, region_record, update_view_id=view_id)

    if target_settings is None:
        return  # The region isn't on Slack, so it has no preblast post to update.
    # The attendance is saved and the calendar redrawn, so a failure in the other workspace is logged, not raised:
    # raising would tell the member their action failed.
    try:
        target_client = slack_client_for_team(target_settings.team_id)
        if target_client is None:
            logger.error(f"No Slack client for the workspace of region {event_region_id}; its preblast was not updated")
            return
        preblast_info = build_preblast_info(None, target_client, logger, context, target_settings, event_instance_id)
        _update_preblast_post(
            target_client,
            logger,
            target_settings,
            preblast_info,
            event_instance_id,
            slack_user_id,
            hc_action,
            user_label=_user_label_in_workspace(user_id, target_settings.team_id) if hc_action is not None else None,
            repost=False,
        )
    except Exception as e:
        logger.error(
            f"Error updating the preblast of event instance {event_instance_id} in the workspace of region "
            f"{event_region_id}: {e}"
        )


def handle_event_instance_close(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    metadata = _parse_view_private_metadata(body)
    event_instance_id = safe_get(metadata, "event_instance_id")
    close_reason = event_instance.EVENT_CLOSE_FORM.get_selected_values(body).get(event_instance.EVENT_CLOSE_REASON)
    event_instance_meta = safe_get(DbManager.get(EventInstance, event_instance_id), "meta") or {}
    event_instance_meta["series_exception_reason"] = close_reason
    prior_view_id = safe_get(body, "view", "previous_view_id")

    DbManager.update_record(
        EventInstance,
        event_instance_id,
        fields={
            EventInstance.series_exception: Series_Exception.closed,
            EventInstance.meta: event_instance_meta,
        },
    )
    build_home_form(body, client, logger, context, region_record, update_view_id=prior_view_id)
