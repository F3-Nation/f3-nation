import hashlib
import os
from contextlib import contextmanager

from f3_data_models.models import SlackSpace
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
def calendar_settings_lock(region_id):
    # Coordinate settings commits with dispatch without holding a row lock across Slack calls.
    with session_scope() as session:
        session.execute(select(func.pg_advisory_xact_lock(calendar_region_lock_key(region_id))))
        yield
