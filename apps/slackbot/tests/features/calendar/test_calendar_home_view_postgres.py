import pytest
from f3_data_models.models import Base, SlackUser
from sqlalchemy import null, text
from sqlalchemy.orm import Session, sessionmaker

from tests import postgres_fixture
from utilities.database import special_queries

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

VIEW = {"calendar-home-type-filter": ["3"], "calendar-home-q-filter": ["open_q"]}


@pytest.fixture
def postgres_schema():
    def create(engine):
        with engine.begin() as connection:
            connection.execute(text("CREATE EXTENSION IF NOT EXISTS citext"))
            for schema in {t.schema for t in Base.metadata.tables.values() if t.schema}:
                connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        Base.metadata.create_all(engine)

    return create


@pytest.fixture
def slack_users(monkeypatch, isolated_postgres):
    """The same Slack member in two workspaces (rows 1 and 2), a row whose meta is JSON null (row 3) and one whose
    meta is SQL NULL (row 4)."""
    session_factory = sessionmaker(bind=isolated_postgres)
    monkeypatch.setattr(special_queries, "get_session", lambda backend=None: session_factory())
    with Session(isolated_postgres) as session:
        for pk, team, meta in [
            (1, "T_HOME", {"strava_oauth_state": {"hash": "h"}}),
            (2, "T_OTHER", {"calendar_home_view": {"calendar-home-q-filter": ["my_events"]}}),
            (3, "T_HOME", None),
            (4, "T_HOME", null()),
        ]:
            session.add(
                SlackUser(
                    id=pk,
                    slack_id=f"U{pk}" if pk != 2 else "U1",
                    user_name=f"user{pk}",
                    email=f"user{pk}@example.com",
                    is_admin=False,
                    is_owner=False,
                    is_bot=False,
                    slack_team_id=team,
                    meta=meta,
                )
            )
        session.commit()

    def meta(pk):
        with Session(isolated_postgres) as session:
            return session.execute(text("SELECT meta FROM slack_users WHERE id = :id"), {"id": pk}).scalar_one()

    return meta


def test_save_keeps_other_meta_keys_and_leaves_other_workspace_alone(slack_users):
    assert special_queries.save_calendar_home_view(1, VIEW) is True

    assert slack_users(1) == {"strava_oauth_state": {"hash": "h"}, "calendar_home_view": VIEW}
    assert slack_users(2) == {"calendar_home_view": {"calendar-home-q-filter": ["my_events"]}}
    assert special_queries.get_calendar_home_view(1) == VIEW


def test_save_replaces_an_earlier_view_and_works_on_null_meta(slack_users):
    special_queries.save_calendar_home_view(3, {"calendar-home-q-filter": ["my_events"]})
    assert special_queries.save_calendar_home_view(3, VIEW) is True

    assert slack_users(3) == {"calendar_home_view": VIEW}


def test_save_works_on_sql_null_meta(slack_users, isolated_postgres):
    with Session(isolated_postgres) as session:
        assert session.execute(text("SELECT meta IS NULL FROM slack_users WHERE id = 4")).scalar_one() is True

    assert special_queries.save_calendar_home_view(4, VIEW) is True

    assert slack_users(4) == {"calendar_home_view": VIEW}


def test_save_reports_a_missing_row(slack_users):
    assert special_queries.save_calendar_home_view(99, VIEW) is False


def test_clear_removes_only_the_view(slack_users):
    special_queries.save_calendar_home_view(1, VIEW)

    assert special_queries.clear_calendar_home_view(1) is True

    assert slack_users(1) == {"strava_oauth_state": {"hash": "h"}}
    assert special_queries.get_calendar_home_view(1) is None
    assert special_queries.get_calendar_home_view(2) == {"calendar-home-q-filter": ["my_events"]}


def test_get_returns_none_without_a_saved_view(slack_users):
    assert special_queries.get_calendar_home_view(3) is None
    assert special_queries.get_calendar_home_view(99) is None
