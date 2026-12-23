import pytest
from sqlalchemy.dialects import postgresql

from f3_data_models.models import Event, Location, Org


@pytest.mark.parametrize("model", [Org, Location, Event])
def test_last_annual_review_defaults_to_the_utc_date(model):
    column = model.__table__.c.last_annual_review
    assert column.nullable
    assert column.server_default is not None
    compiled = str(column.server_default.arg.compile(dialect=postgresql.dialect()))
    # Matches the Drizzle schema, so a row the Slack bot creates is reviewed today.
    assert compiled == "(timezone('utc'::text, now()))::date"
