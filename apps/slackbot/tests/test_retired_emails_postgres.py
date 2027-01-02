"""The Slackbot writes users through the SQLAlchemy models, so the database's
retired-email trigger has to refuse those writes too (AC-21 in
docs/specs/account-merge.md). The tables come from the models; the trigger
comes from its migration file, run as written."""

from datetime import datetime, timezone
from pathlib import Path

import pytest
from f3_data_models.models import Base, RetiredEmail, User
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from tests import postgres_fixture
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
