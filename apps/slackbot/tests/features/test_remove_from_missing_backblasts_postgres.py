from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from features import backblast
from tests import postgres_fixture
from tests.attendance_type_db import PAX_USER, REGION_ID, TEAM_ID, create_schema, seed_event
from utilities.slack import actions

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres


@pytest.fixture
def postgres_schema():
    return create_schema


@pytest.mark.parametrize(
    "region_id, event_id, change, removed",
    [
        (REGION_ID, 100, None, True),
        (REGION_ID, 100, f"UPDATE event_instances SET org_id = {REGION_ID}", True),
        (REGION_ID, 100, "UPDATE event_instances SET is_active = false", True),
        (REGION_ID + 500, 100, None, False),
        (REGION_ID, 101, None, False),
    ],
    ids=["in the region", "owned by the region itself", "canceled", "in another region", "deleted"],
)
def test_only_a_workout_still_in_the_region_is_removed(
    isolated_postgres, monkeypatch, region_id, event_id, change, removed
):
    seed_event(isolated_postgres, start_date=date(2026, 3, 7))
    if change:
        with isolated_postgres.begin() as connection:
            connection.exec_driver_sql(change)
    dismiss, redraw = MagicMock(), MagicMock()
    monkeypatch.setattr(backblast, "dismiss_backblast", dismiss)
    monkeypatch.setattr(backblast, "build_missing_backblasts_form", redraw)
    monkeypatch.setattr(backblast, "get_user", lambda *args: SimpleNamespace(user_id=PAX_USER))
    monkeypatch.setattr(backblast, "_is_region_admin_or_site_q", lambda *args: True)
    body = {
        "user": {"id": "U12"},
        "view": {"id": "V1"},
        "actions": [
            {
                "action_id": f"{actions.MISSING_BACKBLASTS_EVENT}_{event_id}",
                "selected_option": {"value": "Remove from List"},
            }
        ],
    }

    backblast.handle_missing_backblasts_overflow(
        body, MagicMock(), MagicMock(), {}, SimpleNamespace(team_id=TEAM_ID, org_id=region_id)
    )

    assert [call.args for call in dismiss.call_args_list] == ([(event_id, "removed_from_list")] if removed else [])
    notice = redraw.call_args.kwargs.get("notice")
    assert notice == (None if removed else "That workout is no longer in this region, so nothing was removed.")
