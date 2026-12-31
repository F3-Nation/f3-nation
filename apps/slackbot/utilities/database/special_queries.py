from dataclasses import dataclass
from datetime import date
from typing import Any, List

from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    Event,
    EventInstance,
    EventTag,
    EventType,
    EventType_x_EventInstance,
    Location,
    Org,
    Org_Type,
    Org_x_SlackSpace,
    Permission,
    Position,
    Position_x_Org_x_User,
    Role,
    Role_x_Permission,
    Role_x_User_x_Org,
    Series_Exception,
    SlackSpace,
    SlackUser,
    User,
)
from f3_data_models.utils import _joinedloads, get_session
from sqlalchemy import and_, case, cast, exists, func, literal, nulls_last, or_, select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import aliased, joinedload

from utilities.constants import ALL_PERMISSIONS, LEADER_ATTENDANCE_TYPES, PERMISSIONS
from utilities.slack_tokens.refresh import installed_bot_match


@dataclass
class CalendarHomeQuery:
    event: EventInstance
    org: Org
    event_types: List[EventType]
    planned_qs: str = None
    user_attending: int = None
    user_q: int = None
    series: Event = None
    hc_count: int = None


def _calendar_attendance():
    """Exclude only the host app from the HC count. Keep its row for leadership and viewer flags."""
    apps = (
        select(Org_x_SlackSpace.org_id, SlackUser.user_id)
        .join(SlackSpace, SlackSpace.id == Org_x_SlackSpace.slack_space_id)
        .join(SlackUser, installed_bot_match())
        .distinct()
        .subquery()
    )
    host_id = case((Org.org_type == Org_Type.ao, Org.parent_id), else_=Org.id)
    return (
        select(
            Attendance.event_instance_id,
            func.count(func.distinct(Attendance.user_id))
            .filter(Attendance.is_planned, apps.c.user_id.is_(None))
            .label("hc_count"),
        )
        .select_from(Attendance)
        .join(EventInstance, EventInstance.id == Attendance.event_instance_id)
        .join(Org, Org.id == EventInstance.org_id)
        .outerjoin(apps, and_(apps.c.org_id == host_id, apps.c.user_id == Attendance.user_id))
        .group_by(Attendance.event_instance_id)
    )


def nearby_attendance(event_ids: list[int], user_id: int | None) -> dict[int, tuple[int, bool]]:
    """Planned headcount and the viewer's HC for each nearby event with planned attendance."""
    summary = (
        _calendar_attendance()
        .add_columns(func.bool_or(Attendance.user_id == user_id).label("user_attending"))
        .where(Attendance.event_instance_id.in_(event_ids), Attendance.is_planned)
        .subquery()
    )
    with get_session() as session:
        return {event_id: (count, attending) for event_id, count, attending in session.execute(select(summary))}


def _home_attendance_summary(user_id: int, event_ids_stmt):
    """Per-event planned Qs, planned headcount and the viewer's HC / Q flags, for the event ids selected.
    `planned_qs` lists only Qs that have an F3 name, so it is NULL for an event whose Q has none; `has_planned_q` is 1
    when the event has any planned Q or Co-Q."""
    return (
        _calendar_attendance()
        .add_columns(
            func.string_agg(
                case(
                    (
                        and_(
                            Attendance.is_planned,
                            Attendance.attendance_type.in_(LEADER_ATTENDANCE_TYPES),
                        ),
                        User.f3_name,
                    ),
                    else_=None,
                ),
                ",",
            ).label("planned_qs"),
            func.max(
                case(
                    (
                        and_(
                            Attendance.is_planned,
                            Attendance.attendance_type.in_(LEADER_ATTENDANCE_TYPES),
                        ),
                        1,
                    ),
                    else_=0,
                )
            ).label("has_planned_q"),
            func.max(case((Attendance.user_id == user_id, 1), else_=0)).label("user_attending"),
            func.max(
                case(
                    (
                        and_(
                            Attendance.user_id == user_id,
                            Attendance.attendance_type.in_(LEADER_ATTENDANCE_TYPES),
                        ),
                        1,
                    ),
                    else_=0,
                )
            ).label("user_q"),
        )
        .join(User, User.id == Attendance.user_id)
        .where(Attendance.event_instance_id.in_(event_ids_stmt))
        .subquery()
    )


def public_event():
    """Neither the event nor its series is private. Private events are hidden from everyone outside their region."""
    return and_(
        EventInstance.is_private.is_(False),
        ~exists().where(Event.id == EventInstance.series_id, Event.is_private.is_(True)).correlate(EventInstance),
    )


def _orgs_at_or_under(org_ids: list[int]):
    """Ids of the given orgs and their direct children. Matching events with `EventInstance.org_id.in_(...)` lets
    Postgres find them through the org_id index; an OR across `event_instances` and `orgs` can't use an index and reads
    every future event in the nation."""
    org = aliased(Org)
    return select(org.id).where(or_(org.id.in_(org_ids), org.parent_id.in_(org_ids)))


def calendar_scope_filter(
    region_ids: list[int] | None,
    ao_ids: list[int] | None = None,
    location_ids: list[int] | None = None,
    *,
    home_region_id: int | None = None,
) -> list:
    """`home_schedule_query` filters for the calendar's scope: events of the given regions and their AOs (any region
    when `region_ids` is None), narrowed, when any AOs or locations are selected, to events at one of them. With
    `home_region_id`, other regions' private events are left out."""
    filters = []
    if region_ids is not None:
        filters.append(EventInstance.org_id.in_(_orgs_at_or_under(region_ids)))
    if home_region_id is not None:
        filters.append(or_(EventInstance.org_id == home_region_id, Org.parent_id == home_region_id, public_event()))
    selections = []
    if ao_ids:
        selections.append(EventInstance.org_id.in_(_orgs_at_or_under(ao_ids)))
    if location_ids:
        selections.append(EventInstance.location_id.in_(location_ids))
    if selections:
        filters.append(or_(*selections))
    return filters


def home_schedule_query(
    user_id: int,
    filters: list,
    limit: int = 45,
    open_q_only: bool = False,
    only_users_events: bool = False,
    offset: int = 0,
) -> list[CalendarHomeQuery]:
    """Return one entry per event instance matching `filters`, in schedule order, one page at a time.

    `filters` may reference `EventInstance` and its `Org`. Filter event types with
    `EventInstance.event_types.any(...)`: joining event types directly would repeat an event once per type.
    """
    # Each day runs latest start first, then by AO name; the id keeps ties in a fixed order so pages never overlap.
    order_by = (EventInstance.start_date, nulls_last(EventInstance.start_time.desc()), Org.name, EventInstance.id)
    # Events with no event type are left off the schedule (spec AC-12).
    base_filters = [*filters, EventInstance.event_types.any()]
    filtered_ids = select(EventInstance.id).join(Org, Org.id == EventInstance.org_id).filter(*base_filters)
    summary_columns = ("planned_qs", "user_attending", "user_q", "hc_count")

    if open_q_only or only_users_events:
        # The page depends on the attendance summary, so summarize every matching event before paging, and carry
        # the summary through the page so it is computed once.
        summary = _home_attendance_summary(user_id, filtered_ids)
        page_stmt = (
            select(EventInstance.id, *(summary.c[c] for c in summary_columns))
            .join(Org, Org.id == EventInstance.org_id)
            .outerjoin(summary, summary.c.event_instance_id == EventInstance.id)
            .filter(*base_filters)
        )
        if open_q_only:
            # An event with no attendance rows has no summary row, so its flag is NULL.
            page_stmt = page_stmt.filter(func.coalesce(summary.c.has_planned_q, 0) == 0)
        if only_users_events:
            page_stmt = page_stmt.filter(summary.c.user_attending == 1)
        page = page_stmt.order_by(*order_by).limit(limit).offset(offset).cte("home_page")
        page_summary = page.c
        summary_join = None
    else:
        # Page first, then summarize attendance only for the events on the page.
        page = filtered_ids.order_by(*order_by).limit(limit).offset(offset).cte("home_page")
        summary = _home_attendance_summary(user_id, select(page.c.id))
        page_summary = summary.c
        summary_join = summary

    query = (
        select(
            EventInstance,
            Org,
            page_summary.planned_qs,
            page_summary.user_attending,
            page_summary.user_q,
            Event,
            page_summary.hc_count,
        )
        .select_from(page)
        .join(EventInstance, EventInstance.id == page.c.id)
        .join(Org, Org.id == EventInstance.org_id)
    )
    if summary_join is not None:
        query = query.outerjoin(summary_join, summary_join.c.event_instance_id == EventInstance.id)
    query = query.outerjoin(Event, Event.id == EventInstance.series_id).order_by(*order_by)

    with get_session() as session:
        results = session.execute(query).all()
        event_ids = [r[0].id for r in results]
        event_types: dict[int, list[EventType]] = {}
        if event_ids:
            type_rows = session.execute(
                select(EventType_x_EventInstance.event_instance_id, EventType)
                .join(EventType, EventType.id == EventType_x_EventInstance.event_type_id)
                .where(EventType_x_EventInstance.event_instance_id.in_(event_ids))
                .order_by(EventType.name, EventType.id)
            ).all()
            for event_id, event_type in type_rows:
                event_types.setdefault(event_id, []).append(event_type)

    return [
        CalendarHomeQuery(
            event=r[0],
            org=r[1],
            event_types=event_types.get(r[0].id, []),
            planned_qs=r[2],
            user_attending=r[3],
            user_q=r[4],
            series=r[5],
            hc_count=r[6],
        )
        for r in results
    ]


def get_event_region_id(event_instance_id: int) -> int | None:
    """The org an event is listed under: its AO's parent region, otherwise its own org, a region or an area. None
    when there is no such event."""
    with get_session() as session:
        row = session.execute(
            select(Org.id, Org.org_type, Org.parent_id)
            .join(EventInstance, EventInstance.org_id == Org.id)
            .where(EventInstance.id == event_instance_id)
        ).first()
    if row is None:
        return None
    return row[2] if row[1] == Org_Type.ao else row[0]


def open_to_other_regions():
    """The event, its org and its org's parent (when there is one) are active, it is not closed, and neither it nor
    its series is private."""
    org = aliased(Org)
    parent = aliased(Org)
    return and_(
        EventInstance.is_active.is_(True),
        or_(EventInstance.series_exception.is_(None), EventInstance.series_exception != Series_Exception.closed),
        public_event(),
        exists()
        .where(
            org.id == EventInstance.org_id,
            org.is_active.is_(True),
            or_(
                org.parent_id.is_(None),
                exists().where(parent.id == org.parent_id, parent.is_active.is_(True)),
            ),
        )
        .correlate(EventInstance),
    )


def is_event_open_to_other_regions(event_instance_id: int) -> bool:
    """Whether members of other regions may act on an event: see `open_to_other_regions`."""
    with get_session() as session:
        return (
            session.scalar(
                select(EventInstance.id).where(EventInstance.id == event_instance_id, open_to_other_regions())
            )
            is not None
        )


def upcoming_qs_awaiting_preblast(user_id: int, home_region_id: int, from_date: date) -> List[EventInstance]:
    """The active events from `from_date` on that the user is planned to Q or Co-Q and whose preblast isn't posted,
    soonest first: those of the home region and its AOs, and other regions' events open to other regions."""
    return event_attendance_query(
        attendance_filter=[
            Attendance.user_id == user_id,
            Attendance.is_planned,
            Attendance.attendance_type.in_(LEADER_ATTENDANCE_TYPES),
        ],
        event_filter=[
            EventInstance.start_date >= from_date,
            EventInstance.preblast_ts.is_(None),
            EventInstance.is_active,
            or_(
                EventInstance.org_id == home_region_id,
                EventInstance.org.has(Org.parent_id == home_region_id),
                open_to_other_regions(),
            ),
        ],
    )


def past_qs_awaiting_backblast(user_id: int, home_region_id: int, through_date: date) -> List[EventInstance]:
    """The active events up to `through_date` that the user is planned to Q or Co-Q, whose backblast isn't posted and
    whose backblast reminder wasn't dismissed: those of the home region and its AOs, and other regions' events open to
    other regions."""
    return event_attendance_query(
        attendance_filter=[
            Attendance.user_id == user_id,
            Attendance.is_planned,
            Attendance.attendance_type.in_(LEADER_ATTENDANCE_TYPES),
        ],
        event_filter=[
            EventInstance.start_date <= through_date,
            EventInstance.backblast_ts.is_(None),
            EventInstance.is_active,
            or_(
                EventInstance.org_id == home_region_id,
                EventInstance.org.has(Org.parent_id == home_region_id),
                open_to_other_regions(),
            ),
            or_(
                EventInstance.meta.is_(None),
                func.coalesce(EventInstance.meta["backblast_reminder_dismissed"].as_boolean(), False).is_(False),
            ),
        ],
    )


def has_other_planned_q(event_instance_id: int, user_id: int) -> bool:
    """Whether someone other than `user_id` is a planned Q or Co-Q of the event."""
    with get_session() as session:
        return (
            session.scalar(
                select(Attendance.id)
                .where(
                    Attendance.event_instance_id == event_instance_id,
                    Attendance.user_id != user_id,
                    Attendance.is_planned.is_(True),
                    Attendance.attendance_type.in_(LEADER_ATTENDANCE_TYPES),
                )
                .limit(1)
            )
            is not None
        )


def selections_in_scope(
    scope_ids: list[int],
    ao_ids: list[int],
    location_ids: list[int],
    event_type_ids: list[int],
    location_grouped_ids: list[int] | None = None,
) -> tuple[list[int], list[int], list[int]]:
    """The AO, location and event-type selections the filter still offers, each in the order given: active AOs of a
    region in scope that lists AOs, active locations of a region in scope that lists locations
    (`location_grouped_ids`), and active event types of a region in scope or nation-wide. Any other selection would keep
    filtering the calendar with nothing on screen to clear it."""
    location_grouped = set(location_grouped_ids or [])
    ao_scope = [i for i in scope_ids if i not in location_grouped]
    location_scope = [i for i in scope_ids if i in location_grouped]
    kept_aos: set[int] = set()
    kept_locations: set[int] = set()
    kept_types: set[int] = set()
    with get_session() as session:
        if ao_ids:
            kept_aos = set(
                session.scalars(
                    select(Org.id).where(
                        Org.id.in_(ao_ids),
                        Org.parent_id.in_(ao_scope),
                        Org.org_type == Org_Type.ao,
                        Org.is_active.is_(True),
                    )
                )
            )
        if location_ids:
            location_region = case((Org.org_type == Org_Type.region, Org.id), else_=Org.parent_id)
            kept_locations = set(
                session.scalars(
                    select(Location.id)
                    .join(Org, Org.id == Location.org_id)
                    .where(
                        Location.id.in_(location_ids),
                        Location.is_active.is_(True),
                        location_region.in_(location_scope),
                    )
                )
            )
        if event_type_ids:
            kept_types = set(
                session.scalars(
                    select(EventType.id).where(
                        EventType.id.in_(event_type_ids),
                        or_(EventType.specific_org_id.in_(scope_ids), EventType.specific_org_id.is_(None)),
                        EventType.is_active.is_(True),
                    )
                )
            )
    return (
        [i for i in ao_ids if i in kept_aos],
        [i for i in location_ids if i in kept_locations],
        [i for i in event_type_ids if i in kept_types],
    )


def get_active_regions(org_ids: list[int]) -> list[Org]:
    """The active regions among `org_ids`, in no particular order; other ids are left out."""
    if not org_ids:
        return []
    with get_session() as session:
        return list(
            session.scalars(
                select(Org).where(Org.id.in_(org_ids), Org.org_type == Org_Type.region, Org.is_active)
            ).all()
        )


# Key in `slack_users.meta` holding a member's saved Calendar Home filters, per Slack workspace.
CALENDAR_HOME_VIEW_META_KEY = "calendar_home_view"


def get_calendar_home_view(slack_user_pk: int) -> dict | None:
    """The Calendar Home filters this Slack user saved, read from the database rather than the Slack user cache."""
    with get_session() as session:
        view = session.scalar(select(SlackUser.meta[CALENDAR_HOME_VIEW_META_KEY]).where(SlackUser.id == slack_user_pk))
    return view if isinstance(view, dict) else None


def _update_slack_user_meta(slack_user_pk: int, meta) -> bool:
    with get_session() as session:
        result = session.execute(update(SlackUser).where(SlackUser.id == slack_user_pk).values(meta=meta))
        if result.rowcount != 1:
            session.rollback()
            return False
        session.commit()
        return True


def save_calendar_home_view(slack_user_pk: int, view: dict) -> bool:
    """Store `view` as this Slack user's Calendar Home default, changing no other `meta` key. False if no row."""
    meta = func.coalesce(func.nullif(SlackUser.meta, cast(literal("null"), JSONB)), cast({}, JSONB))
    return _update_slack_user_meta(slack_user_pk, meta.op("||")(cast({CALENDAR_HOME_VIEW_META_KEY: view}, JSONB)))


def clear_calendar_home_view(slack_user_pk: int) -> bool:
    """Remove this Slack user's saved Calendar Home view, changing no other `meta` key. False if no row."""
    return _update_slack_user_meta(slack_user_pk, SlackUser.meta.op("-")(CALENDAR_HOME_VIEW_META_KEY))


@dataclass
class RegionMidpoint:
    org_id: int
    name: str
    latitude: float
    longitude: float


def region_midpoints() -> list[RegionMidpoint]:
    """Every active region's centre: the average position of the active, mapped locations on the region and its AOs.

    A location at latitude or longitude 0 counts as unmapped, since a zero there marks a coordinate never set rather
    than a real place. Regions with no mapped location are left out.
    """
    region = aliased(Org)
    region_id = case((Org.org_type == Org_Type.region, Org.id), else_=Org.parent_id)
    located = (
        select(
            region_id.label("region_id"),
            Location.latitude,
            Location.longitude,
        )
        .join(Org, Org.id == Location.org_id)
        .where(
            Location.is_active,
            Location.latitude.is_not(None),
            Location.longitude.is_not(None),
            Location.latitude != 0,
            Location.longitude != 0,
        )
        .subquery()
    )
    query = (
        select(region.id, region.name, func.avg(located.c.latitude), func.avg(located.c.longitude))
        .join(located, located.c.region_id == region.id)
        .where(region.org_type == Org_Type.region, region.is_active)
        .group_by(region.id, region.name)
    )
    with get_session() as session:
        rows = session.execute(query).all()
    return [RegionMidpoint(org_id=r[0], name=r[1], latitude=float(r[2]), longitude=float(r[3])) for r in rows]


@dataclass
class EventExtended:
    event: EventInstance
    org: Org
    event_types: List[EventType]
    location: Location
    event_tags: List[EventTag]
    org_slack_id: str


@dataclass
class AttendanceExtended:
    attendance: Attendance
    user: User
    slack_user: SlackUser


def event_attendance_query(attendance_filter: List[Any] = None, event_filter: List[Any] = None) -> List[EventInstance]:
    with get_session() as session:
        attendance_subquery = (
            select(Attendance.event_instance_id.distinct().label("event_instance_id"))
            .filter(*(attendance_filter or []))
            .alias()
        )
        query = (
            select(EventInstance)
            .join(attendance_subquery, attendance_subquery.c.event_instance_id == EventInstance.id)
            .filter(*(event_filter or []))
            .order_by(EventInstance.start_date, EventInstance.start_time)
        )
        query = _joinedloads(EventInstance, query, "all")
        event_records = session.scalars(query).unique().all()
        return event_records


def event_instances_without_attendance_types(
    *,
    excluded_attendance_types: list[Attendance_Type],
    event_filter: List[Any] = None,
    limit: int = 20,
) -> List[EventInstance]:
    """
    Returns EventInstances where there are NO Attendance records with any of the given attendance types.
    This includes events with zero Attendance rows.
    """
    with get_session() as session:
        # Correlated subquery: TRUE if the event has any of the excluded attendance types
        has_excluded_type = (
            select(Attendance.id)
            .where(
                Attendance.attendance_type.in_(excluded_attendance_types),
                Attendance.event_instance_id == EventInstance.id,
            )
            .correlate(EventInstance)
            .exists()
        )

        # NOT EXISTS: keep only events without those attendance types
        query = (
            select(EventInstance)
            .filter(~has_excluded_type)
            .filter(*(event_filter or []))
            .order_by(EventInstance.start_date, EventInstance.start_time)
            .limit(limit)
            .options(joinedload(EventInstance.org), joinedload(EventInstance.event_types))
        )
        return session.scalars(query).unique().all()


def get_user_permission_list(user_id: int, org_id: int) -> list[Permission]:
    with get_session() as session:
        query = (
            session.query(Permission)
            .join(Role_x_Permission, Role_x_Permission.permission_id == Permission.id)
            .join(Role, Role.id == Role_x_Permission.role_id)
            .join(Role_x_User_x_Org, Role_x_User_x_Org.role_id == Role.id)
            .filter(Role_x_User_x_Org.user_id == user_id, Role_x_User_x_Org.org_id == org_id)
        )
        return query.all()


def get_admin_users_list(org_id: int, slack_team_id: str) -> list[SlackUser]:
    with get_session() as session:
        query = (
            session.query(SlackUser)
            .join(Role_x_User_x_Org, Role_x_User_x_Org.user_id == SlackUser.user_id)
            .join(Role, Role.id == Role_x_User_x_Org.role_id)
            .join(Role_x_Permission, Role_x_Permission.role_id == Role.id)
            .join(Permission, Permission.id == Role_x_Permission.permission_id)
            .filter(
                Permission.name == PERMISSIONS[ALL_PERMISSIONS],
                Role_x_User_x_Org.org_id == org_id,
                SlackUser.slack_team_id == slack_team_id,
            )
        )
        return query.all()


@dataclass
class PositionExtended:
    position: Position
    slack_users: List[SlackUser]


def get_position_users(org_id: int, region_org_id: int, slack_team_id: str) -> List[PositionExtended]:
    org_type_level = Org_Type.region if region_org_id == org_id else Org_Type.ao
    with get_session() as session:
        query = (
            session.query(Position, SlackUser)
            .select_from(Position)
            .join(
                Position_x_Org_x_User,
                and_(Position_x_Org_x_User.position_id == Position.id, Position_x_Org_x_User.org_id == org_id),
                isouter=True,
            )
            .join(User, User.id == Position_x_Org_x_User.user_id, isouter=True)
            .join(SlackUser, and_(SlackUser.user_id == User.id, SlackUser.slack_team_id == slack_team_id), isouter=True)
            .filter(
                and_(
                    or_(Position.org_type == org_type_level, Position.org_type.is_(None)),
                    or_(Position.org_id == region_org_id, Position.org_id.is_(None)),
                    Position.is_active,
                )
            )
            .order_by(Position.id)
        )
        positions = {}
        for position, slack_user in query.all():
            positions.setdefault(position, []).append(slack_user)

        output = []
        for position, slack_users in positions.items():
            output.append(PositionExtended(position=position, slack_users=slack_users))

        return output


def get_aoq_users(region_org_id: int) -> List[User]:
    with get_session() as session:
        query = (
            session.query(User)
            .join(Position_x_Org_x_User, Position_x_Org_x_User.user_id == User.id)
            .join(Position, Position.id == Position_x_Org_x_User.position_id)
            .join(Org, Org.id == Position_x_Org_x_User.org_id)
            .filter(
                Position.name == "Site Q",
                Org.parent_id == region_org_id,
            )
        )
        return query.all()


def get_admin_users(org_id: int, slack_team_id: str) -> List[tuple[User, SlackUser]]:
    with get_session() as session:
        query = (
            session.query(User, SlackUser)
            .join(Role_x_User_x_Org, and_(Role_x_User_x_Org.user_id == User.id, Role_x_User_x_Org.org_id == org_id))
            .join(Role, and_(Role.id == Role_x_User_x_Org.role_id, Role.name == "admin"))
            .join(SlackUser, and_(SlackUser.user_id == User.id, SlackUser.slack_team_id == slack_team_id), isouter=True)
        )
        return query.all()


def make_user_admin(org_id: int, user_id: int) -> None:
    with get_session() as session:
        # Check if the user is already an admin
        existing_admin = (
            session.query(Role_x_User_x_Org)
            .filter(Role_x_User_x_Org.user_id == user_id, Role_x_User_x_Org.org_id == org_id)
            .join(Role, Role.id == Role_x_User_x_Org.role_id)
            .filter(Role.name == "admin")
            .first()
        )
        if existing_admin:
            return  # User is already an admin

        # Create a new admin role if it doesn't exist
        admin_role = session.query(Role).filter(Role.name == "admin").first()
        if not admin_role:
            admin_role = Role(name="admin")
            session.add(admin_role)
            session.commit()

        # Assign the admin role to the user
        new_admin = Role_x_User_x_Org(user_id=user_id, org_id=org_id, role_id=admin_role.id)
        session.add(new_admin)
        session.commit()


@dataclass
class MissingBackblastQuery:
    event: EventInstance
    org: Org
    event_types: List[EventType]
    q_slack_ids: List[str]
    site_q_slack_ids: List[str]


def get_site_q_slack_ids_by_ao(ao_org_ids: List[int], slack_team_id: str) -> dict:
    """Returns a dict mapping org_id -> list of site Q Slack IDs for the given AO org IDs."""
    if not ao_org_ids:
        return {}
    with get_session() as session:
        rows = (
            session.query(Position_x_Org_x_User.org_id, SlackUser.slack_id)
            .join(Position, Position.id == Position_x_Org_x_User.position_id)
            .join(User, User.id == Position_x_Org_x_User.user_id)
            .join(SlackUser, and_(SlackUser.user_id == User.id, SlackUser.slack_team_id == slack_team_id))
            .filter(
                Position.name == "Site Q",
                Position_x_Org_x_User.org_id.in_(ao_org_ids),
            )
            .all()
        )
    result: dict = {}
    for org_id, slack_id in rows:
        result.setdefault(org_id, []).append(slack_id)
    return result


def missing_backblasts_query(
    region_org_id: int,
    slack_team_id: str,
    org_ids: List[int] = None,
    limit: int = 50,
) -> List[MissingBackblastQuery]:
    """Returns EventInstances from the last 60 days that are active, not closed, have no pax recorded,
    and have not been admin-dismissed."""
    import datetime

    sixty_days_ago = datetime.date.today() - datetime.timedelta(days=60)
    today = datetime.date.today()

    with get_session() as session:
        filters = [
            EventInstance.is_active,
            # A closed event has no backblast to chase. NULL means "not an exception".
            or_(
                EventInstance.series_exception.is_(None),
                EventInstance.series_exception != Series_Exception.closed,
            ),
            EventInstance.pax_count.is_(None),
            EventInstance.start_date >= sixty_days_ago,
            EventInstance.start_date <= today,
            or_(
                EventInstance.org_id == region_org_id,
                Org.parent_id == region_org_id,
            ),
            or_(
                EventInstance.meta.is_(None),
                func.coalesce(
                    EventInstance.meta["backblast_admin_dismissed"].as_boolean(),
                    False,
                ).is_(False),
            ),
        ]
        if org_ids:
            filters.append(EventInstance.org_id.in_(org_ids))

        query = (
            select(EventInstance, Org, EventType)
            .join(Org, Org.id == EventInstance.org_id)
            .join(EventType_x_EventInstance, EventType_x_EventInstance.event_instance_id == EventInstance.id)
            .join(EventType, EventType.id == EventType_x_EventInstance.event_type_id)
            .filter(*filters)
            .order_by(EventInstance.start_date, EventInstance.id)
            .limit(limit)
        )
        results = session.execute(query).all()

    # Group event types by event id
    event_types_map: dict = {}
    for r in results:
        event_types_map.setdefault(r[0].id, []).append(r[2])

    # Collect unique (event, org) pairs preserving order
    seen = set()
    events_orgs = []
    for r in results:
        if r[0].id not in seen:
            seen.add(r[0].id)
            events_orgs.append((r[0], r[1]))

    if not events_orgs:
        return []

    # Fetch planned Q attendance + slack IDs for these events in one query
    event_ids = [e.id for e, _ in events_orgs]
    with get_session() as session:
        q_rows = (
            session.query(Attendance.event_instance_id, SlackUser.slack_id)
            .join(User, User.id == Attendance.user_id)
            .join(SlackUser, and_(SlackUser.user_id == User.id, SlackUser.slack_team_id == slack_team_id))
            .filter(
                Attendance.event_instance_id.in_(event_ids),
                Attendance.is_planned,
                Attendance.attendance_type.in_(LEADER_ATTENDANCE_TYPES),
            )
            .all()
        )
    q_slack_map: dict = {}
    for event_id, slack_id in q_rows:
        q_slack_map.setdefault(event_id, []).append(slack_id)

    ao_org_ids = list({e.org_id for e, _ in events_orgs})
    site_q_map = get_site_q_slack_ids_by_ao(ao_org_ids, slack_team_id)

    output = []
    for event, org in events_orgs:
        output.append(
            MissingBackblastQuery(
                event=event,
                org=org,
                event_types=event_types_map.get(event.id, []),
                q_slack_ids=q_slack_map.get(event.id, []),
                site_q_slack_ids=site_q_map.get(event.org_id, []),
            )
        )
    return output


def planned_leader_exists(attendance_model: Any, event_instance_model: Any):
    """A select column: whether the event row has a planned Q or Co-Q, the leaders its posted preblast lists.

    Takes the models so a caller's own (possibly substituted) classes are correlated with its query.
    """
    return (
        select(attendance_model.id)
        .where(
            attendance_model.event_instance_id == event_instance_model.id,
            attendance_model.is_planned.is_(True),
            attendance_model.attendance_type.in_(LEADER_ATTENDANCE_TYPES),
        )
        .exists()
        .label("has_planned_leader")
    )
