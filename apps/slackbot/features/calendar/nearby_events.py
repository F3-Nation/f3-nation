import datetime
import json
import math
from dataclasses import dataclass
from logging import Logger
from typing import List, Optional

from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    EventInstance,
    Location,
    Org,
    Org_Type,
    Org_x_SlackSpace,
    Series_Exception,
    SlackSpace,
)
from f3_data_models.utils import DbManager
from slack_sdk.errors import SlackApiError
from slack_sdk.web import WebClient
from sqlalchemy import or_

from utilities.database.orm import SlackSettings
from utilities.database.special_queries import get_event_region_id, open_to_other_regions, region_midpoints
from utilities.helper_functions import (
    REGION_RECORDS,
    current_date_cst,
    get_user,
    listed_name,
    parse_stored_settings,
    safe_convert,
    safe_get,
)
from utilities.slack import actions, forms, orm

# ──────────────────────────────────────────────────────────────────────────────
# Constants
# ──────────────────────────────────────────────────────────────────────────────

DISTANCE_OPTIONS = ["25 miles", "50 miles", "100 miles", "200 miles"]
DISTANCE_VALUES = ["25", "50", "100", "200"]
SORT_OPTIONS = ["Sort by: Distance", "Sort by: Date"]
SORT_VALUES = ["distance", "date"]
DEFAULT_DISTANCE = "50"
DEFAULT_SORT = "distance"
DEFAULT_DAYS_AHEAD = 60
MAX_EVENTS_DISPLAYED = 20
# Longest event, region, AO or location name shown in full on an event's row.
ROW_NAME_LIMIT = 100
# How far from a region's centre another region's centre may be to be offered as a nearby region on Calendar Home.
NEARBY_REGION_MILES = 25


# ──────────────────────────────────────────────────────────────────────────────
# Helpers
# ──────────────────────────────────────────────────────────────────────────────


def haversine_miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Return the great-circle distance in miles between two lat/lon points."""
    R = 3958.8  # Earth radius in miles
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return R * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def get_target_settings(region_org_id: int, stored: bool = False) -> Optional[SlackSettings]:
    """Return SlackSettings for a region org, or None if not found or not on Slack.

    By default this process's cached settings come first. `stored=True` reads the saved settings first instead, for a
    check that must see a change saved through another instance, whose cache this process doesn't share."""
    ox = DbManager.find_first_record(Org_x_SlackSpace, [Org_x_SlackSpace.org_id == region_org_id])
    if not ox:
        return None
    slack_space = DbManager.get(SlackSpace, ox.slack_space_id)
    if not slack_space:
        return None
    # Unparseable saved settings are logged for an operator to repair.
    saved = parse_stored_settings(slack_space, slack_space.team_id)
    cached = REGION_RECORDS.get(slack_space.team_id)
    return (saved or cached) if stored else (cached or saved)


def _event_region_id(org: Optional[Org]) -> Optional[int]:
    """The id of the org an event is listed under: an AO event's parent region, otherwise the event's own org."""
    if org is None:
        return None
    return org.parent_id if org.org_type == Org_Type.ao else org.id


def _event_org(event_instance_id: int, logger: Logger) -> Optional[Org]:
    """Return a region- or area-level event's own org, whose Slack channel its preblast falls back to; None for an
    AO's event.

    The API returns an event's org meta only for an AO."""
    try:
        event: EventInstance = DbManager.get(EventInstance, event_instance_id, joinedloads=[EventInstance.org])
    except Exception as e:
        logger.error(f"Error reading the org of nearby event {event_instance_id}: {e}")
        return None
    org = event.org if event else None
    if org and org.org_type in (Org_Type.region, Org_Type.area):
        return org
    return None


# ──────────────────────────────────────────────────────────────────────────────
# Data classes
# ──────────────────────────────────────────────────────────────────────────────


@dataclass
class NearbyEventRow:
    event: EventInstance
    ao_org: Org
    region_org: Optional[Org]
    distance_miles: float
    hc_count: int
    user_attending: bool


# ──────────────────────────────────────────────────────────────────────────────
# Service
# ──────────────────────────────────────────────────────────────────────────────


def get_region_midpoint(org_id: int) -> Optional[tuple]:
    """
    Return (avg_lat, avg_lon) centroid of all geolocated locations for this region and its AOs.
    Returns None if no locations with lat/lon are found.
    """
    region_locations: List[Location] = DbManager.find_records(
        Location,
        filters=[Location.org_id == org_id, Location.is_active],
    )
    ao_location_rows = DbManager.find_join_records2(
        Location,
        Org,
        [Location.org_id == Org.id, Org.parent_id == org_id, Location.is_active],
    )
    ao_locations = [row[0] for row in ao_location_rows]

    all_locations = region_locations + ao_locations
    geolocated = [loc for loc in all_locations if loc.latitude and loc.longitude]

    if not geolocated:
        return None

    avg_lat = sum(loc.latitude for loc in geolocated) / len(geolocated)
    avg_lon = sum(loc.longitude for loc in geolocated) / len(geolocated)
    return avg_lat, avg_lon


@dataclass
class NearbyRegion:
    org_id: int
    name: str
    distance_miles: float


def get_nearby_regions(org_id: int, max_miles: float = NEARBY_REGION_MILES) -> List[NearbyRegion]:
    """Other active regions whose centre lies within `max_miles` of this region's centre, nearest first.

    Returns nothing when this region has no mapped location to measure from.
    """
    midpoints = region_midpoints()
    # Measured from this region's centre as region_midpoints computes it, so every distance uses one definition.
    center = next((m for m in midpoints if m.org_id == org_id), None)
    if center is None:
        return []
    nearby = []
    for midpoint in midpoints:
        if midpoint.org_id == org_id:
            continue
        distance = haversine_miles(center.latitude, center.longitude, midpoint.latitude, midpoint.longitude)
        if distance <= max_miles:
            nearby.append(NearbyRegion(org_id=midpoint.org_id, name=midpoint.name, distance_miles=distance))
    return sorted(nearby, key=lambda r: (r.distance_miles, r.name))


def get_nearby_special_events(
    org_id: int,
    center_lat: float,
    center_lon: float,
    max_miles: float,
    user_id: Optional[int],
    days_ahead: int = DEFAULT_DAYS_AHEAD,
) -> List[NearbyEventRow]:
    """
    Return upcoming special events (highlight=True) of any region, this one included,
    within max_miles of (center_lat, center_lon).
    """
    today = current_date_cst()
    end_date = today + datetime.timedelta(days=days_ahead)

    # Fetch all highlighted active upcoming events
    all_events: List[EventInstance] = DbManager.find_records(
        EventInstance,
        filters=[
            EventInstance.highlight,
            EventInstance.is_active,
            EventInstance.start_date >= today,
            EventInstance.start_date <= end_date,
            or_(EventInstance.series_exception.is_(None), EventInstance.series_exception != Series_Exception.closed),
            # Only another region's events must be open to other regions, so the reader's own private events appear.
            or_(
                EventInstance.org_id == org_id,
                EventInstance.org.has(Org.parent_id == org_id),
                open_to_other_regions(),
            ),
        ],
        joinedloads=[EventInstance.org, EventInstance.location],
    )

    # Events of every region, this one included, with a mapped location within range; each is paired with the id
    # of the region it belongs to.
    candidates: List[tuple] = []
    for event in all_events:
        region_id = _event_region_id(event.org)
        if region_id is None:
            continue

        loc = event.location
        if not loc or not loc.latitude or not loc.longitude:
            continue  # skip events without geolocated location

        dist = haversine_miles(center_lat, center_lon, loc.latitude, loc.longitude)
        if dist <= max_miles:
            candidates.append((event, region_id, dist))

    if not candidates:
        return []

    # Batch-fetch region orgs
    region_ids = list({region_id for _, region_id, _ in candidates})
    region_orgs: List[Org] = DbManager.find_records(Org, [Org.id.in_(region_ids)])
    region_org_dict = {org.id: org for org in region_orgs}

    # Batch-fetch all planned attendance for candidate events
    event_ids = [event.id for event, _, _ in candidates]
    attendances: List[Attendance] = DbManager.find_records(
        Attendance,
        filters=[
            Attendance.event_instance_id.in_(event_ids),
            Attendance.is_planned,
        ],
    )
    hc_count_dict: dict = {}
    user_attending_set: set = set()
    for att in attendances:
        hc_count_dict[att.event_instance_id] = hc_count_dict.get(att.event_instance_id, 0) + 1
        if user_id and att.user_id == user_id:
            user_attending_set.add(att.event_instance_id)

    rows = []
    for event, region_id, dist in candidates:
        rows.append(
            NearbyEventRow(
                event=event,
                ao_org=event.org,
                region_org=region_org_dict.get(region_id),
                distance_miles=dist,
                hc_count=hc_count_dict.get(event.id, 0),
                user_attending=event.id in user_attending_set,
            )
        )
    return rows


# ──────────────────────────────────────────────────────────────────────────────
# View builder
# ──────────────────────────────────────────────────────────────────────────────


def _build_nearby_events_blocks(
    rows: List[NearbyEventRow],
    max_miles: float,
    sort_by: str,
    center_found: bool,
) -> List[orm.BaseBlock]:
    """Build the block list for the nearby events modal."""
    blocks: List[orm.BaseBlock] = [
        orm.InputBlock(
            label="Max distance",
            action=actions.NEARBY_EVENTS_DISTANCE,
            element=orm.StaticSelectElement(
                placeholder="Select distance",
                options=orm.as_selector_options(names=DISTANCE_OPTIONS, values=DISTANCE_VALUES),
                initial_value=str(int(max_miles)),
            ),
            dispatch_action=True,
        ),
        orm.InputBlock(
            label="Sort by",
            action=actions.NEARBY_EVENTS_SORT,
            element=orm.StaticSelectElement(
                placeholder="Sort by",
                options=orm.as_selector_options(names=SORT_OPTIONS, values=SORT_VALUES),
                initial_value=sort_by,
            ),
            dispatch_action=True,
        ),
        orm.DividerBlock(),
    ]

    if not center_found:
        blocks.append(
            orm.SectionBlock(label=":warning: No location data found for your region. Distances cannot be calculated.")
        )

    if not rows:
        blocks.append(
            orm.SectionBlock(
                label=(
                    f":mag: No special events found within *{int(max_miles)} miles* "
                    f"in the next {DEFAULT_DAYS_AHEAD} days."
                )
            )
        )
        return blocks

    if sort_by == "date":
        rows = sorted(rows, key=lambda r: (r.event.start_date, r.event.start_time or ""))
    else:
        rows = sorted(rows, key=lambda r: r.distance_miles)

    rows = rows[:MAX_EVENTS_DISPLAYED]

    active_date = None
    for row in rows:
        if row.event.start_date != active_date:
            active_date = row.event.start_date
            blocks.append(orm.DividerBlock())
            blocks.append(orm.HeaderBlock(label=f":calendar: {active_date.strftime('%A, %B %d')}"))

        # A row holds four names, each capped so the row fits a Slack section once they are escaped.
        region_name = listed_name(row.region_org.name, ROW_NAME_LIMIT) if row.region_org else "Unknown Region"
        # A region-level event's org is the region itself, so it names no AO.
        if row.region_org and row.ao_org and row.ao_org.id == row.region_org.id:
            where = region_name
        else:
            where = f"{region_name} • {listed_name(row.ao_org.name, ROW_NAME_LIMIT) if row.ao_org else 'Unknown AO'}"
        dist_str = f"{row.distance_miles:.0f} mi"
        time_str = row.event.start_time or "TBD"
        hc_emoji = " :white_check_mark:" if row.user_attending else ""
        location_name = listed_name(row.event.location.name, ROW_NAME_LIMIT) if row.event.location else "Maps Link"
        location_link = f"<https://www.google.com/maps/search/?api=1&query={row.event.location.latitude},{row.event.location.longitude}|{location_name}>"

        label = (
            f":star: *{listed_name(row.event.name, ROW_NAME_LIMIT)}*\n"
            f":house: {where} ({dist_str})\n"
            f":round_pushpin: {location_link}\n"
            f":clock1: {time_str}   :muscle: {row.hc_count} HC(s){hc_emoji}"
        )

        action_value = json.dumps(
            {"event_instance_id": row.event.id, "region_org_id": row.region_org.id if row.region_org else None}
        )
        if row.user_attending:
            action_element = orm.ButtonElement(
                label="Un-HC",
                action=actions.NEARBY_EVENTS_UN_HC,
                value=action_value,
            )
        else:
            action_element = orm.ButtonElement(
                label="HC :raised_hands:",
                action=actions.NEARBY_EVENTS_HC,
                value=action_value,
            )

        blocks.append(orm.SectionBlock(label=label, element=action_element))

    return blocks


# ──────────────────────────────────────────────────────────────────────────────
# Handlers
# ──────────────────────────────────────────────────────────────────────────────


def build_nearby_events_modal(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
):
    """Open or refresh the Nearby Special Events modal."""
    existing_view_id = safe_get(body, "view", "id")
    loading_id = safe_get(body, actions.LOADING_ID)
    action_id = safe_get(body, "actions", 0, "action_id")

    if not loading_id and action_id == actions.NEARBY_EVENTS_OPEN:
        # The lookups below can outlast the few seconds the button's trigger stays valid, so a loading view uses it
        # first: stacked on the modal the button is in, so Back returns there, or opened from a message.
        opened = forms.LOADING_FORM.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text="Loading...",
            callback_id="loading-id",
            submit_button_text="None",
            new_or_add="add" if existing_view_id else "new",
        )
        loading_id = safe_get(opened, "view", "id")
        # If a lookup below fails, the dispatcher replaces this view with its error view.
        body[actions.LOADING_ID] = loading_id

    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")
    user = get_user(slack_user_id, region_record, client, logger, require_link=False)
    user_id = user.user_id if user else None

    # Read filter state from current view (if any)
    state_values = safe_get(body, "view", "state", "values") or {}
    max_miles_str = (
        safe_get(
            state_values,
            actions.NEARBY_EVENTS_DISTANCE,
            actions.NEARBY_EVENTS_DISTANCE,
            "selected_option",
            "value",
        )
        or DEFAULT_DISTANCE
    )
    sort_by = (
        safe_get(
            state_values,
            actions.NEARBY_EVENTS_SORT,
            actions.NEARBY_EVENTS_SORT,
            "selected_option",
            "value",
        )
        or DEFAULT_SORT
    )
    max_miles = safe_convert(max_miles_str, float) or float(DEFAULT_DISTANCE)

    # Compute region midpoint and fetch events
    center = None
    if region_record.org_id:
        try:
            center = get_region_midpoint(region_record.org_id)
        except Exception as e:
            logger.error(f"Error computing region midpoint for org_id {region_record.org_id}: {e}")

    rows: List[NearbyEventRow] = []
    if center:
        try:
            rows = get_nearby_special_events(
                org_id=region_record.org_id,
                center_lat=center[0],
                center_lon=center[1],
                max_miles=max_miles,
                user_id=user_id,
            )
        except Exception as e:
            logger.error(f"Error fetching nearby special events: {e}")

    blocks = _build_nearby_events_blocks(
        rows=rows,
        max_miles=max_miles,
        sort_by=sort_by,
        center_found=center is not None,
    )

    form = orm.BlockView(blocks=blocks)
    title = "Nearby Special Events"
    callback_id = actions.NEARBY_EVENTS_CALLBACK_ID

    if loading_id:
        # Replace the placeholder without adding another view to Slack's modal stack.
        try:
            form.update_modal(
                client=client,
                view_id=loading_id,
                title_text=title,
                callback_id=callback_id,
                submit_button_text="None",
                # A rejected update must reach the dispatcher, which tells the reader.
                raise_on_error=True,
            )
        except SlackApiError as e:
            # The reader closed the view before the results were ready: nothing went wrong.
            if safe_get(e.response, "error") != "not_found":
                raise
    elif existing_view_id:
        # Filter dispatch action or HC action from within the nearby events modal → update in place
        form.update_modal(
            client=client,
            view_id=existing_view_id,
            title_text=title,
            callback_id=callback_id,
            submit_button_text="None",
        )
    else:
        # Direct message button click with no existing modal → open new modal
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text=title,
            callback_id=callback_id,
            new_or_add="new",
            submit_button_text="None",
        )


def handle_nearby_events_hc_action(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
):
    """HC or Un-HC on a special event listed in Nearby Special Events, then refresh the modal."""
    from features.calendar.event_preblast import build_preblast_info

    action_id = safe_get(body, "actions", 0, "action_id")
    action_value = json.loads(safe_get(body, "actions", 0, "value") or "{}")
    event_instance_id = safe_convert(action_value.get("event_instance_id"), int)

    slack_user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")
    user = get_user(slack_user_id, region_record, client, logger)
    user_id = user.user_id if user else None

    is_hc = action_id == actions.NEARBY_EVENTS_HC
    announce = True

    if is_hc:
        try:
            DbManager.create_record(
                Attendance(
                    event_instance_id=event_instance_id,
                    user_id=user_id,
                    attendance_type=Attendance_Type.pax,
                    is_planned=True,
                )
            )
        except Exception as e:
            announce = False
            logger.error(f"Error creating HC attendance for nearby event {event_instance_id}: {e}")
    else:
        # Only a PAX record is removed. A Q or Co-Q steps down through Assign Q, so their Un-HC
        # changes nothing and posts no un-HC announcement.
        pax_filters = [
            Attendance.event_instance_id == event_instance_id,
            Attendance.user_id == user_id,
            Attendance.is_planned,
            Attendance.attendance_type == Attendance_Type.pax,
        ]
        try:
            announce = DbManager.find_first_record(Attendance, filters=pax_filters) is not None
            if announce:
                DbManager.delete_records(cls=Attendance, filters=pax_filters)
        except Exception as e:
            announce = False
            logger.error(f"Error deleting HC attendance for nearby event {event_instance_id}: {e}")

    # Redraw the event's posted preblast with its new HC count and roster, and announce the HC or Un-HC once in its
    # thread. A preblast not yet posted is left alone. A region- or area-level event with no other preblast channel
    # falls back to its own org's channel.
    # The event's region is read now, not from the button: its AO may have moved since the modal was drawn.
    event_region_id = None
    if announce:
        try:
            event_region_id = get_event_region_id(event_instance_id)
        except Exception as e:
            logger.error(
                f"Error updating the preblast of nearby event {event_instance_id}: {type(e).__name__}: {e}",
                exc_info=True,
            )
    if event_region_id:
        from features.calendar import home

        event_org = _event_org(event_instance_id, logger)
        org_meta = event_org.meta if event_org else None
        own_region = event_region_id == region_record.org_id
        try:
            # An area usually has no Slack workspace of its own, so its event's preblast is redrawn in the reader's,
            # never posted again there.
            if own_region or (
                event_org is not None
                and event_org.org_type == Org_Type.area
                and get_target_settings(event_region_id) is None
            ):
                preblast_info = build_preblast_info(None, client, logger, context, region_record, event_instance_id)
                if org_meta is not None and preblast_info.event_record.org_meta is None:
                    preblast_info.event_record.org_meta = org_meta
                home._update_preblast_post(
                    client,
                    logger,
                    region_record,
                    preblast_info,
                    event_instance_id,
                    slack_user_id,
                    is_hc,
                    repost=own_region,
                )
            else:
                home.update_other_region_preblast_post(
                    logger,
                    context,
                    event_instance_id,
                    event_region_id,
                    slack_user_id,
                    user_id,
                    is_hc,
                    org_meta=org_meta,
                )
        except Exception as e:
            logger.error(
                f"Error updating the preblast of nearby event {event_instance_id}: {type(e).__name__}: {e}",
                exc_info=True,
            )

    # Refresh the modal with updated HC state
    build_nearby_events_modal(body, client, logger, context, region_record)
