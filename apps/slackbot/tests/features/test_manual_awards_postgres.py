"""Manual awards and workspace reassignment must serialize on the workspace row."""

from datetime import date

import pytest
from f3_data_models.models import Achievement, Achievement_x_User, SlackSpace
from sqlalchemy import event, select, text, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from features import achievements
from features.achievements import AchievementService
from tests import postgres_fixture
from tests.attendance_type_db import PAX_USER, Q_USER, REGION_ID, TEAM_ID, create_schema, seed_event
from utilities.database.orm import SlackSettings

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres


@pytest.fixture
def postgres_schema():
    return create_schema


def test_workspace_cannot_be_reassigned_during_award_insert(isolated_postgres):
    engine = isolated_postgres
    seed_event(engine, start_date=date(2026, 1, 12))
    with Session(engine) as session:
        session.add(Achievement(id=5, name="Badge"))
        session.commit()

    settings = SlackSettings(team_id=TEAM_ID, org_id=REGION_ID)
    reassign = (
        update(SlackSpace).where(SlackSpace.team_id == TEAM_ID).values(settings={"team_id": TEAM_ID, "org_id": 99})
    )
    blocked = []

    def attempt_reassignment(mapper, connection, target):
        with engine.begin() as other, pytest.raises(OperationalError) as error:
            other.execute(text("SET LOCAL lock_timeout = '100ms'"))
            other.execute(reassign)
        assert error.value.orig.pgcode == "55P03"
        blocked.append(target.user_id)

    event.listen(Achievement_x_User, "before_insert", attempt_reassignment)
    try:
        awards = [Achievement_x_User(achievement_id=5, user_id=user) for user in (PAX_USER, Q_USER)]
        assert AchievementService.tag_achievements(settings, awards) is not None
    finally:
        event.remove(Achievement_x_User, "before_insert", attempt_reassignment)
    assert sorted(blocked) == sorted([PAX_USER, Q_USER])

    with engine.begin() as connection:
        assert connection.execute(reassign).rowcount == 1
    stale = Achievement_x_User(achievement_id=5, user_id=PAX_USER, award_year=2026)
    assert AchievementService.tag_achievements(settings, [stale]) is None
    with Session(engine) as session:
        assert sorted(session.scalars(select(Achievement_x_User.user_id))) == sorted([PAX_USER, Q_USER])


@pytest.mark.parametrize("concurrent", [False, True])
@pytest.mark.parametrize(("period", "stored_period"), [(3, 3), (None, -1)])
def test_duplicate_refuses_entire_batch_and_identifies_holder(isolated_postgres, concurrent, period, stored_period):
    engine = isolated_postgres
    seed_event(engine, start_date=date(2026, 1, 12))
    with Session(engine) as session:
        session.add(Achievement(id=5, name="Badge"))
        session.commit()

    def save_holder(*args):
        with engine.begin() as other:
            other.execute(
                Achievement_x_User.__table__.insert().values(
                    achievement_id=5, user_id=Q_USER, award_year=2026, award_period=stored_period
                )
            )

    if concurrent:
        event.listen(Achievement_x_User, "before_insert", save_holder, once=True)
    else:
        save_holder()
    try:
        awards = [
            Achievement_x_User(achievement_id=5, user_id=user, award_year=2026, award_period=period)
            for user in (PAX_USER, Q_USER)
        ]
        with pytest.raises(achievements.AlreadyAwarded) as error:
            AchievementService.tag_achievements(SlackSettings(team_id=TEAM_ID, org_id=REGION_ID), awards)
        assert error.value.user_ids == {Q_USER}
    finally:
        if concurrent:
            event.remove(Achievement_x_User, "before_insert", save_holder)
    with Session(engine) as session:
        assert list(session.scalars(select(Achievement_x_User.user_id))) == [Q_USER]
    next_period = Achievement_x_User(achievement_id=5, user_id=Q_USER, award_year=2026, award_period=4)
    assert AchievementService.tag_achievements(SlackSettings(team_id=TEAM_ID, org_id=REGION_ID), [next_period])
    with Session(engine) as session:
        assert sorted(session.scalars(select(Achievement_x_User.award_period))) == [stored_period, 4]
