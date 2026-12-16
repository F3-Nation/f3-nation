import os
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from features import canvas


def _region(region_id, team_id):
    settings = {"team_id": team_id, "canvas_channel": "C_CANVAS", "special_events_enabled": True}
    return SimpleNamespace(id=region_id, name=f"Region {region_id}", slack_space=SimpleNamespace(settings=settings))


def test_update_all_canvases_continues_after_a_client_lookup_error(monkeypatch):
    monkeypatch.setattr(
        canvas.DbManager, "find_records", lambda *args, **kwargs: [_region(1, "T_FIRST"), _region(2, "T_SECOND")]
    )
    second_client = MagicMock()

    def client_for_team(team_id):
        if team_id == "T_FIRST":
            raise RuntimeError("lookup failed")
        return second_client

    monkeypatch.setattr(canvas, "slack_client_for_team", client_for_team)
    update_canvas = MagicMock()
    monkeypatch.setattr(canvas, "update_canvas", update_canvas)

    canvas.update_all_canvases()

    update_canvas.assert_called_once()
    assert update_canvas.call_args.args[1] is second_client


def test_update_canvas_leaves_out_closed_special_events(monkeypatch):
    # Run the real filters against a minimal SQLite copy of the tables they touch.
    from datetime import date

    from sqlalchemy import create_engine, select, text

    monkeypatch.setattr(canvas, "current_date_cst", lambda: date(2026, 9, 30))
    monkeypatch.setattr(canvas, "get_position_users", lambda *args, **kwargs: [])
    captured = {}

    def find_records(cls, filters, joinedloads=None):
        captured["filters"] = filters
        return []

    monkeypatch.setattr(canvas.DbManager, "find_records", find_records)
    region_record = SimpleNamespace(
        org_id=1, team_id="T1", calendar_image_current=None, special_events_post_days=7, canvas_channel=None
    )
    canvas.update_canvas({}, MagicMock(), MagicMock(), {}, region_record)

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
                "(3, 11, '2026-10-03', 1, 1, 'different-time'), (4, 1, '2026-10-04', 1, 1, 'closed')"
            )
        )
        rows = connection.execute(
            select(canvas.EventInstance.id).where(*captured["filters"]).order_by(canvas.EventInstance.id)
        )
        listed = [row[0] for row in rows]

    assert listed == [1, 3]
