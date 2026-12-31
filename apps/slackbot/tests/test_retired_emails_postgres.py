"""The Slackbot writes users through the SQLAlchemy models, so the database's
retired-email trigger has to refuse those writes too (AC-21 in
docs/specs/account-merge.md), and creating members has to carry on past a
refusal (AC-22). The tables come from the models; the trigger
comes from its migration file, run as written."""

import logging
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from f3_data_models.models import Base, RetiredEmail, SlackUser, User
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from tests import postgres_fixture
from utilities import helper_functions
from utilities.constants import RETIRED_EMAIL_SQLSTATE

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

TRIGGER_MIGRATION = Path(__file__).resolve().parents[3] / "packages/db/drizzle/0057_refuse_retired_emails.sql"
PADDED_EMAIL = " Padded@example.invalid "


@pytest.fixture
def postgres_schema():
    def create(engine):
        with engine.begin() as connection:
            connection.execute(text("CREATE EXTENSION citext"))
            # users.home_region_id references orgs; only the key is needed.
            connection.execute(text("CREATE TABLE orgs (id integer PRIMARY KEY)"))
        Base.metadata.create_all(
            engine, tables=[Base.metadata.tables[name] for name in ("users", "retired_emails", "slack_users")]
        )
        with Session(engine) as session:
            # Stored before the migration, so nothing has trimmed it.
            session.add(User(email=PADDED_EMAIL))
            session.commit()
        with engine.begin() as connection:
            for statement in TRIGGER_MIGRATION.read_text().split("--> statement-breakpoint"):
                # The driver reads a bare % as a parameter.
                connection.exec_driver_sql(statement.replace("%", "%%"))

    return create


def retire(session, email, kept_user_id, lifted=False):
    session.add(
        RetiredEmail(
            email=email,
            retired_into_user_id=kept_user_id,
            lifted_at=datetime.now(timezone.utc).replace(tzinfo=None) if lifted else None,
            lift_reason="The PAX asked to use it again" if lifted else None,
            lifted_by_user_id=kept_user_id if lifted else None,
        )
    )
    session.commit()


def count_users(session, email):
    return session.scalar(select(func.count()).select_from(User).where(User.email == email))


def test_insert_with_a_retired_email_is_refused(isolated_postgres):
    with Session(isolated_postgres) as session:
        kept = User(email="kept@example.invalid")
        session.add(kept)
        session.commit()
        retire(session, "old@example.invalid", kept.id)

        session.add(User(email="OLD@example.invalid"))
        with pytest.raises(DBAPIError) as error:
            session.commit()
        session.rollback()

        assert error.value.orig.pgcode == RETIRED_EMAIL_SQLSTATE
        assert "old@example.invalid" not in str(error.value.orig).lower()
        assert count_users(session, "old@example.invalid") == 0


def test_changing_an_email_to_a_retired_one_is_refused(isolated_postgres):
    with Session(isolated_postgres) as session:
        kept = User(email="kept@example.invalid")
        other = User(email="other@example.invalid")
        session.add_all([kept, other])
        session.commit()
        retire(session, "old@example.invalid", kept.id)

        with pytest.raises(DBAPIError) as error:
            session.execute(update(User).where(User.id == other.id).values(email="old@example.invalid"))
        session.rollback()

        assert error.value.orig.pgcode == RETIRED_EMAIL_SQLSTATE
        assert session.scalar(select(User.email).where(User.id == other.id)) == "other@example.invalid"


def test_a_lifted_email_can_be_used_again(isolated_postgres):
    with Session(isolated_postgres) as session:
        kept = User(email="kept@example.invalid")
        session.add(kept)
        session.commit()
        retire(session, "old@example.invalid", kept.id, lifted=True)

        session.add(User(email="old@example.invalid"))
        session.commit()

        assert count_users(session, "old@example.invalid") == 1


def test_an_older_padded_email_survives_an_unrelated_edit(isolated_postgres):
    with isolated_postgres.begin() as connection:
        user_id = connection.scalar(text("SELECT id FROM users WHERE email = :email"), {"email": PADDED_EMAIL})
        connection.execute(
            text("UPDATE users SET f3_name = 'Renamed', email = email WHERE id = :id"),
            {"id": user_id},
        )
        row = connection.execute(
            text("SELECT f3_name, email::text FROM users WHERE id = :id"),
            {"id": user_id},
        ).one()

    assert tuple(row) == ("Renamed", PADDED_EMAIL)


def member(slack_id, email):
    profile = {"display_name": slack_id, "real_name": slack_id, "email": email, "image_192": "avatar"}
    return {"id": slack_id, "updated": 1, "is_bot": False, "profile": profile}


@pytest.fixture
def production(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    helper_functions.SLACK_USERS.clear()
    yield
    helper_functions.SLACK_USERS.clear()


def links(session):
    """Each stored Slack identity's F3 email, or None if it is unlinked."""
    query = select(SlackUser.slack_id, User.email).outerjoin(User, User.id == SlackUser.user_id)
    return {row.slack_id: row.email for row in session.execute(query)}


def skipped(caplog):
    return [
        record.json_fields
        for record in caplog.records
        if getattr(record, "json_fields", {}).get("event") == "slack.identity.retired_email_skipped"
    ]


def test_a_member_with_a_retired_email_is_stored_unlinked(isolated_postgres, production, caplog):
    caplog.set_level(logging.INFO)
    slack_member = member("U_RETIRED", "Old@example.invalid")
    with Session(isolated_postgres) as session:
        kept = User(email="kept@example.invalid")
        session.add(kept)
        session.commit()
        retire(session, "old@example.invalid", kept.id)

        for _ in range(2):  # Each hourly sync meets the unlinked identity again.
            assert helper_functions.create_user(slack_member, team_id="T_RETIRED").user_id is None
        assert links(session) == {"U_RETIRED": None}
        assert count_users(session, "old@example.invalid") == 0
        assert (
            skipped(caplog)
            == [{"event": "slack.identity.retired_email_skipped", "team_id": "T_RETIRED", "slack_id": "U_RETIRED"}] * 2
        )
        assert "old@example.invalid" not in caplog.text.lower()

        # Once an admin lifts the retirement, the same identity gets its account.
        session.rollback()
        session.execute(
            update(RetiredEmail).values(
                lifted_at=datetime.now(timezone.utc).replace(tzinfo=None),
                lift_reason="The PAX asked to use it again",
                lifted_by_user_id=kept.id,
            )
        )
        session.commit()
        helper_functions.create_user(slack_member, team_id="T_RETIRED")
        assert links(session) == {"U_RETIRED": "old@example.invalid"}


def test_a_first_import_continues_past_a_retired_email(isolated_postgres, production, caplog):
    caplog.set_level(logging.INFO)
    members = [
        member("U_A", "first@example.invalid"),
        member("U_B", "old@example.invalid"),
        member("U_C", "last@example.invalid"),
    ]
    with Session(isolated_postgres) as session:
        kept = User(email="kept@example.invalid")
        session.add(kept)
        session.commit()
        retire(session, "old@example.invalid", kept.id)

        helper_functions.populate_users(SimpleNamespace(users_list=lambda: {"members": members}), "T_IMPORT")

        assert links(session) == {"U_A": "first@example.invalid", "U_B": None, "U_C": "last@example.invalid"}
        assert count_users(session, "old@example.invalid") == 0
        assert [fields["slack_id"] for fields in skipped(caplog)] == ["U_B"]


def test_a_first_import_still_fails_on_any_other_database_error(isolated_postgres, production):
    with isolated_postgres.begin() as connection:
        connection.execute(text("ALTER TABLE users ADD CHECK (email <> 'bad@example.invalid')"))
    members = [member("U_A", "first@example.invalid"), member("U_B", "bad@example.invalid")]

    with pytest.raises(IntegrityError):
        helper_functions.populate_users(SimpleNamespace(users_list=lambda: {"members": members}), "T_IMPORT")

    with Session(isolated_postgres) as session:
        assert links(session) == {}
        assert count_users(session, "first@example.invalid") == 0
