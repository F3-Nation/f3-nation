"""The lookup of a channel's imported events, against the real schema."""

from datetime import date

import pytest
from f3_data_models import utils as data_model_utils
from f3_data_models.models import EventInstance, Org, Org_Type
from sqlalchemy.orm import Session

from features import paxminer_mapping
from tests import postgres_fixture
from tests.attendance_type_db import create_schema

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres


@pytest.fixture
def postgres_schema():
    return create_schema


def test_every_event_from_the_channel_is_found_whatever_its_org_or_status(isolated_postgres, monkeypatch):
    monkeypatch.setattr(paxminer_mapping, "get_session", data_model_utils.get_session)

    def event(event_id, org_id, meta, is_active=True):
        return EventInstance(
            id=event_id, org_id=org_id, meta=meta, is_active=is_active, start_date=date(2020, 3, 7), name="Imported"
        )

    with Session(isolated_postgres) as session:
        session.add(Org(id=1, org_type=Org_Type.region, name="Region", is_active=True))
        session.add(Org(id=2, org_type=Org_Type.region, name="Other region", is_active=True))
        session.flush()
        session.add_all(
            [
                event(14, 2, {"og_channel": "C1"}),
                event(11, 1, {"source": "paxminer_import", "og_channel": "C1"}),
                event(12, 1, {"og_channel": "C1"}, is_active=False),
                event(13, 1, {"og_channel": "C2"}),
                event(15, 1, {"source": "paxminer_import"}),
                event(16, 1, None),
            ]
        )
        session.commit()

    assert paxminer_mapping._imported_event_instance_ids("C1") == [11, 12, 14]
