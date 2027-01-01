"""Manual awards and workspace reassignment must serialize on the workspace row."""

from datetime import date

import pytest
from f3_data_models.models import SlackSpace
from sqlalchemy import text, update
from sqlalchemy.exc import OperationalError

from features.achievements import AchievementService
from tests import postgres_fixture
from tests.attendance_type_db import REGION_ID, TEAM_ID, create_schema, seed_event
from utilities.database.orm import SlackSettings

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres


@pytest.fixture
def postgres_schema():
    return create_schema


def test_workspace_cannot_be_reassigned_while_it_is_held(isolated_postgres):
    engine = isolated_postgres
    seed_event(engine, start_date=date(2026, 1, 12))
    settings = SlackSettings(team_id=TEAM_ID, org_id=REGION_ID)
    reassign = (
        update(SlackSpace).where(SlackSpace.team_id == TEAM_ID).values(settings={"team_id": TEAM_ID, "org_id": 99})
    )

    with AchievementService.workspace_held(settings) as current:
        assert current is not None and current.org_id == REGION_ID
        with engine.begin() as other, pytest.raises(OperationalError) as error:
            other.execute(text("SET LOCAL lock_timeout = '100ms'"))
            other.execute(reassign)
        assert error.value.orig.pgcode == "55P03"

    with engine.begin() as connection:
        assert connection.execute(reassign).rowcount == 1
    with AchievementService.workspace_held(settings) as current:
        assert current is None
