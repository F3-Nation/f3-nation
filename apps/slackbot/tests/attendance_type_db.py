"""Seed data for tests of code that finds an event's Q and Co-Qs.

`create_schema` builds the full `f3_data_models` schema in the disposable Postgres
from `tests.postgres_fixture`. `seed_event` adds one event with a Q, a Co-Q and a PAX,
so a query that drops its type filter gets the wrong people back.
"""

from datetime import date, datetime, timedelta
from unittest.mock import MagicMock

from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    BackblastDismissal,
    Base,
    Event_Category,
    EventInstance,
    EventType,
    EventType_x_EventInstance,
    Org,
    Org_Type,
    Org_x_SlackSpace,
    SlackSpace,
    SlackUser,
    User,
)
from sqlalchemy import delete, select, text
from sqlalchemy.orm import Session

from infrastructure.api_client.exceptions import F3ApiError

TEAM_ID = "T1"
REGION_ID = 1
AO_ID = 2
Q_USER = 10
CO_Q_USER = 11
PAX_USER = 12
SLACK_IDS = {Q_USER: "U10", CO_Q_USER: "U11", PAX_USER: "U12"}
F3_NAMES = {Q_USER: "TheQ", CO_Q_USER: "TheCoQ", PAX_USER: "ThePax"}


def create_schema(engine) -> None:
    """The full `f3_data_models` schema."""
    with engine.begin() as connection:
        connection.execute(text("CREATE EXTENSION citext"))
        connection.execute(text("CREATE SCHEMA slackbot"))
    Base.metadata.create_all(engine)


def seed_event(
    engine,
    *,
    start_date: date,
    event_id: int = 100,
    leaders: bool = True,
    is_planned: bool = True,
    **event_fields,
) -> int:
    """One event at the AO with a PAX and, unless `leaders` is False, a Q and a Co-Q.

    The PAX signed up first, then the Co-Q, then the Q, so "the first record" is never the Q by accident.
    The region has a Slack space in TEAM_ID, and every user's home region is the region.
    """
    with Session(engine) as session:
        if session.get(Org, REGION_ID) is None:
            session.add(Org(id=REGION_ID, org_type=Org_Type.region, name="Region", is_active=True))
            session.add(Org(id=AO_ID, org_type=Org_Type.ao, name="AO", is_active=True, parent_id=REGION_ID))
            session.add(EventType(id=1, name="Bootcamp", event_category=Event_Category.first_f))
            session.add(SlackSpace(id=1, team_id=TEAM_ID, settings={"team_id": TEAM_ID, "org_id": REGION_ID}))
            session.flush()
            for user_id, name in F3_NAMES.items():
                session.add(
                    User(id=user_id, email=f"{name.lower()}@example.test", f3_name=name, home_region_id=REGION_ID)
                )
            session.flush()
            session.add(Org_x_SlackSpace(org_id=REGION_ID, slack_space_id=1))
            for user_id, name in F3_NAMES.items():
                session.add(
                    SlackUser(
                        slack_id=SLACK_IDS[user_id],
                        user_name=name,
                        email=f"{name.lower()}@example.test",
                        is_admin=False,
                        is_owner=False,
                        is_bot=False,
                        slack_team_id=TEAM_ID,
                        user_id=user_id,
                    )
                )
            session.flush()
        session.add(
            EventInstance(
                id=event_id,
                org_id=AO_ID,
                start_date=start_date,
                name=f"Event {event_id}",
                is_active=True,
                **event_fields,
            )
        )
        session.flush()
        session.add(EventType_x_EventInstance(event_instance_id=event_id, event_type_id=1))
        members = [(PAX_USER, Attendance_Type.pax)]
        if leaders:
            members += [(CO_Q_USER, Attendance_Type.co_q), (Q_USER, Attendance_Type.q)]
        for order, (user_id, attendance_type) in enumerate(members):
            session.add(
                Attendance(
                    event_instance_id=event_id,
                    user_id=user_id,
                    is_planned=is_planned,
                    created=datetime(2026, 1, 1) + timedelta(minutes=order),
                    attendance_type=attendance_type,
                )
            )
        session.commit()
    return event_id


def dismiss(engine, event_id: int, kind: str) -> None:
    """Save a missing-backblast dismissal of this kind, as the API does."""
    with Session(engine) as session:
        session.add(BackblastDismissal(event_instance_id=event_id, kind=kind))
        session.commit()


def planned_attendance(engine, event_id: int = 100) -> dict[int, Attendance_Type]:
    """The event's planned attendance as {user_id: attendance_type}."""
    with Session(engine) as session:
        rows = session.execute(
            select(Attendance.user_id, Attendance.attendance_type).where(
                Attendance.event_instance_id == event_id, Attendance.is_planned
            )
        ).all()
    return dict(rows)


def set_planned_type(engine, user_id: int, attendance_type: Attendance_Type, event_id: int = 100) -> None:
    """Give the user a planned record of this type, changing the one they have or adding one."""
    with Session(engine) as session:
        record = session.scalar(
            select(Attendance).where(
                Attendance.event_instance_id == event_id, Attendance.user_id == user_id, Attendance.is_planned
            )
        )
        if record is None:
            record = Attendance(event_instance_id=event_id, user_id=user_id, is_planned=True)
            session.add(record)
        record.attendance_type = attendance_type
        session.commit()


def attendance_api(engine) -> MagicMock:
    """An F3 API client whose planned-attendance endpoints read and write this database.

    It follows the API's rules the handlers depend on: a sign-up or Take Q changes the
    user's existing record unless it sends `keepExisting`, a second Q is refused with 409, and a delete naming an
    `expectedType` removes only a record still of that type.
    """
    api = MagicMock()

    def get(path, params=None):
        event_id = int(path.rsplit("/", 1)[1])
        return {
            "attendance": [
                {"id": user_id, "eventInstanceId": event_id, "userId": user_id, "attendanceType": type_.name}
                for user_id, type_ in planned_attendance(engine, event_id).items()
            ]
        }

    def post(path, json, acting_user_id=None):
        event_id, user_id = json["eventInstanceId"], json["userId"]
        attendance_type = Attendance_Type[json.get("attendanceType", "pax")]
        if path == "/v1/attendance/take-q":
            attendance_type = Attendance_Type.q
            others = planned_attendance(engine, event_id)
            if any(type_ == Attendance_Type.q and other != user_id for other, type_ in others.items()):
                raise F3ApiError(409, "Event already has a Q assigned")
        existing = planned_attendance(engine, event_id).get(user_id)
        if json.get("keepExisting") and existing is not None:
            attendance_type = existing
        set_planned_type(engine, user_id, attendance_type, event_id)
        return {"success": True, "attendanceId": 1, "attendanceType": attendance_type.name}

    def remove(path, json=None):
        _, event_id, _, user_id = path.rsplit("/", 3)
        conditions = [
            Attendance.event_instance_id == int(event_id),
            Attendance.user_id == int(user_id),
            Attendance.is_planned,
        ]
        if json and "expectedType" in json:
            conditions.append(Attendance.attendance_type == Attendance_Type[json["expectedType"]])
        with engine.begin() as connection:
            return {"success": True, "deletedCount": connection.execute(delete(Attendance).where(*conditions)).rowcount}

    api.get.side_effect = get
    api.post.side_effect = post
    api.delete.side_effect = remove
    return api
