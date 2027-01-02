import hashlib
import os
from contextlib import contextmanager

from f3_data_models.models import (
    Org,
    Org_Type,
    Org_x_SlackSpace,
    Role,
    Role_x_User_x_Org,
    SlackSpace,
    SlackUser,
    User,
    User_Status,
)
from f3_data_models.utils import session_scope
from sqlalchemy import and_, cast, false, func, select
from sqlalchemy.dialects.postgresql import JSONB


def workspace_admin_scope(actor: str | None, team_id: str, org_id: int | None):
    """Check the form's region against the live workspace binding and role in the read or update itself."""
    if not actor or type(org_id) is not int or org_id <= 0:
        return false()
    admin = (
        select(1)
        .select_from(Org_x_SlackSpace)
        .join(Org, Org.id == Org_x_SlackSpace.org_id)
        .join(Role_x_User_x_Org, Role_x_User_x_Org.org_id == Org.id)
        .join(Role, Role.id == Role_x_User_x_Org.role_id)
        .join(User, User.id == Role_x_User_x_Org.user_id)
        .join(SlackUser, SlackUser.user_id == User.id)
        .where(
            Org_x_SlackSpace.slack_space_id == SlackSpace.id,
            Org.id == org_id,
            Org.org_type == Org_Type.region,
            Org.is_active,
            Role.name == "admin",
            User.status == User_Status.active,
            SlackUser.slack_team_id == team_id,
            SlackUser.slack_id == actor,
        )
        .exists()
    )
    return and_(SlackSpace.settings.contains({"team_id": team_id, "org_id": org_id}), admin)


def settings_patch(record, keys):
    return func.coalesce(SlackSpace.settings, cast({}, JSONB)).op("||")(
        cast({key: getattr(record, key) for key in keys}, JSONB)
    )


def calendar_region_lock_key(region_id):
    schema = os.getenv("DATABASE_SCHEMA", "f3_staging")
    return int.from_bytes(
        hashlib.sha256(f"calendar-images:{schema}:{region_id}".encode()).digest()[:8], "big", signed=True
    )


@contextmanager
def calendar_settings_lock(team_id):
    # Coordinate settings commits with dispatch without holding a row lock across Slack calls.
    with session_scope() as session:
        region_ids = session.scalars(
            select(Org.id)
            .join(Org_x_SlackSpace, Org_x_SlackSpace.org_id == Org.id)
            .join(SlackSpace, SlackSpace.id == Org_x_SlackSpace.slack_space_id)
            .where(SlackSpace.team_id == team_id, Org.org_type == Org_Type.region)
            .distinct()
            .order_by(Org.id)
        ).all()
        for region_id in region_ids:
            session.execute(select(func.pg_advisory_xact_lock(calendar_region_lock_key(region_id))))
        yield session
