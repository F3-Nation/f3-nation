import hashlib
import os
from contextlib import contextmanager

from f3_data_models.models import Org, Org_Type, Org_x_SlackSpace, SlackSpace
from f3_data_models.utils import session_scope
from sqlalchemy import cast, func, select
from sqlalchemy.dialects.postgresql import JSONB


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
