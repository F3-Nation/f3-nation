import os
import sys
from datetime import date
from types import SimpleNamespace

from sqlalchemy import create_engine, select, text

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from scripts import update_special_events


def test_update_special_events_leaves_out_closed_events(monkeypatch):
    # Run the real filters against a minimal SQLite copy of the tables they touch.
    monkeypatch.setattr(update_special_events, "current_date_cst", lambda: date(2026, 9, 30))
    region = SimpleNamespace(
        id=1,
        name="Region 1",
        slack_space=SimpleNamespace(settings={"team_id": "T1", "special_events_enabled": True}),
    )
    captured = {}

    def find_records(cls, filters, joinedloads=None):
        if cls is update_special_events.Org:
            return [region]
        captured["filters"] = filters
        return []

    monkeypatch.setattr(update_special_events.DbManager, "find_records", find_records)
    update_special_events.update_special_events()

    engine = create_engine("sqlite://")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE orgs (id integer PRIMARY KEY, parent_id integer)"))
        connection.execute(
            text(
                "CREATE TABLE event_instances (id integer PRIMARY KEY, org_id integer, start_date date, "
                "is_active boolean, highlight boolean, series_exception text)"
            )
        )
        connection.execute(text("INSERT INTO orgs (id, parent_id) VALUES (1, NULL), (11, 1)"))
        connection.execute(
            text(
                "INSERT INTO event_instances (id, org_id, start_date, is_active, highlight, series_exception) VALUES "
                "(1, 11, '2026-10-01', 1, 1, NULL), (2, 11, '2026-10-02', 1, 1, 'closed'), "
                "(3, 11, '2026-10-03', 1, 1, 'different-time')"
            )
        )
        rows = connection.execute(
            select(update_special_events.EventInstance.id)
            .where(*captured["filters"])
            .order_by(update_special_events.EventInstance.id)
        )
        listed = [row[0] for row in rows]

    assert listed == [1, 3]
