"""Nudges use API-eligible destinations and ignore activity above a region."""

from contextlib import contextmanager
from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from infrastructure.api_client.exceptions import F3ApiAuthError, F3ApiError
from scripts import home_region_nudge as nudge


@pytest.fixture
def run_nudge(monkeypatch):
    engine = create_engine("sqlite://")
    with engine.begin() as connection:
        for statement in (
            "CREATE TABLE users (id INTEGER, home_region_id INTEGER, status TEXT)",
            "CREATE TABLE orgs (id INTEGER, parent_id INTEGER, org_type TEXT)",
            "CREATE TABLE event_instances (id INTEGER, org_id INTEGER, start_date DATE)",
            "CREATE TABLE attendance (id INTEGER, user_id INTEGER, event_instance_id INTEGER, is_planned BOOLEAN)",
            "INSERT INTO users VALUES (1, 100, 'active')",
        ):
            connection.execute(text(statement))

    @contextmanager
    def session():
        with Session(engine) as value:
            yield value

    monkeypatch.setattr(nudge, "get_session", session)
    monkeypatch.setattr(
        nudge.DbManager,
        "find_join_records2",
        lambda *a, **k: [(SimpleNamespace(team_id="T_TEST"), SimpleNamespace(org_id=100))],
    )
    monkeypatch.setattr(nudge.DbManager, "find_records", lambda *a, **k: [])
    monkeypatch.setattr(nudge.DbManager, "get", lambda *a: SimpleNamespace(meta={}, f3_name="Test PAX"))
    monkeypatch.setattr(nudge.DbManager, "find_first_record", lambda *a, **k: SimpleNamespace(slack_id="U_TEST"))
    client = MagicMock()
    monkeypatch.setattr(nudge, "slack_client_for_team", lambda *a: client)
    api = MagicMock()

    def api_response(path, params=None):
        if path == "/v1/reminder/preferences/1":
            return {"preferences": {"home_region_nudge": True}}
        if path == "/v1/me/regions" and params is None:
            return {
                "orgs": [
                    {"id": 100, "name": "Former home"},
                    {"id": 200, "name": "Eligible region"},
                    {"id": 300, "name": "Inactive region"},
                    {"id": 400, "name": "Active region under inactive ancestor"},
                ],
                "total": 4,
            }
        eligible_orgs = [{"id": 200, "name": "Eligible region"}]
        if params.get("activeAncestorsOnly") != "true":
            eligible_orgs.append({"id": 400, "name": "Active region under inactive ancestor"})
        return {"orgs": eligible_orgs, "total": len(eligible_orgs)}

    api.get.side_effect = api_response
    monkeypatch.setattr(nudge, "get_f3_api_client", lambda: api)

    def run(
        org_type="region",
        parent_id=None,
        org_id=200,
        eligible=True,
        pages=False,
        api_error=None,
        extra_posts_region=None,
    ):
        if pages:
            api.get.side_effect = [
                {"orgs": [{"id": 100, "name": "Former home"}, {"id": 200, "name": "Eligible region"}]},
                {"orgs": [{"id": i, "name": "Other region"} for i in range(1000, 1100)], "total": 101},
                {"orgs": [{"id": 200, "name": "Eligible region"}], "total": 101},
                {"preferences": {"home_region_nudge": True}},
            ]
        if api_error:

            def failed_destination_response(path, params=None):
                if path == "/v1/org":
                    raise api_error
                return api_response(path, params)

            api.get.side_effect = failed_destination_response
        if not eligible:
            api.get.side_effect = None
            api.get.return_value = {"orgs": [], "total": 0}
        with engine.begin() as connection:
            connection.execute(
                text("INSERT INTO orgs VALUES (:id, :parent, :type)"),
                {"id": org_id, "parent": parent_id, "type": org_type},
            )
            for index in range(4):
                connection.execute(
                    text("INSERT INTO event_instances VALUES (:id, :org, :date)"),
                    {"id": index, "org": org_id, "date": date.today().isoformat()},
                )
                connection.execute(text("INSERT INTO attendance VALUES (:id, 1, :id, 0)"), {"id": index})
        if extra_posts_region is not None:
            with engine.begin() as connection:
                connection.execute(text("INSERT INTO orgs VALUES (500, :parent, 'ao')"), {"parent": extra_posts_region})
                for index in range(4, 12):
                    connection.execute(
                        text("INSERT INTO event_instances VALUES (:id, 500, :date)"),
                        {"id": index, "date": date.today().isoformat()},
                    )
                    connection.execute(text("INSERT INTO attendance VALUES (:id, 1, :id, 0)"), {"id": index})
        nudge.send_home_region_nudges(force=True)
        return client, api

    yield run
    engine.dispose()


def test_eligible_region_is_offered_using_api_filter(run_nudge):
    client, api = run_nudge()
    client.chat_postMessage.assert_called_once()
    assert "Eligible region" in client.chat_postMessage.call_args.kwargs["text"]
    assert [c.args[0] for c in api.get.call_args_list] == ["/v1/me/regions", "/v1/org", "/v1/reminder/preferences/1"]
    assert api.get.call_args_list[0].args == ("/v1/me/regions",)
    api.get.assert_any_call("/v1/me/regions")
    api.get.assert_any_call(
        "/v1/org",
        params={
            "orgTypes": ["region"],
            "statuses": ["active"],
            "activeAncestorsOnly": "true",
            "pageSize": 100,
            "pageIndex": 0,
        },
    )


@pytest.mark.parametrize("org_type", ["area", "territory", "sector", "nation"])
def test_above_region_activity_is_not_attributed_to_parent(run_nudge, org_type):
    client, _ = run_nudge(org_type=org_type, parent_id=200, org_id=300)
    client.chat_postMessage.assert_not_called()


def test_ao_under_eligible_region_is_offered(run_nudge):
    client, _ = run_nudge(org_type="ao", parent_id=200, org_id=300)
    client.chat_postMessage.assert_called_once()
    assert "Eligible region" in client.chat_postMessage.call_args.kwargs["text"]


def test_destination_excluded_by_api_is_never_offered(run_nudge):
    client, _ = run_nudge(eligible=False)
    client.chat_postMessage.assert_not_called()


def test_eligible_destination_on_later_api_page_is_offered(run_nudge):
    client, api = run_nudge(pages=True)
    client.chat_postMessage.assert_called_once()
    assert "Eligible region" in client.chat_postMessage.call_args.kwargs["text"]
    assert "set to Former home" in client.chat_postMessage.call_args.kwargs["text"]
    assert [call.kwargs["params"]["pageIndex"] for call in api.get.call_args_list if call.args == ("/v1/org",)] == [
        0,
        1,
    ]


def test_api_failure_does_not_fall_back_to_database_destinations(run_nudge, monkeypatch):
    client = MagicMock()
    monkeypatch.setattr(nudge, "slack_client_for_team", lambda *a: client)
    with pytest.raises(F3ApiError, match="status 503"):
        run_nudge(api_error=F3ApiError(503, "Synthetic API failure"))
    client.chat_postMessage.assert_not_called()


def test_ineligible_current_home_keeps_its_name(run_nudge):
    client, _ = run_nudge()
    assert "set to Former home" in client.chat_postMessage.call_args.kwargs["text"]
    assert "post a lot in Eligible region" in client.chat_postMessage.call_args.kwargs["text"]


@pytest.mark.parametrize("region_id", [300, 400], ids=["inactive_region", "inactive_ancestor"])
def test_named_but_ineligible_region_is_not_offered(run_nudge, region_id):
    client, _ = run_nudge(org_id=region_id)
    client.chat_postMessage.assert_not_called()


@pytest.mark.parametrize("region_id", [100, 400])
def test_ineligible_region_activity_still_counts_in_attendance_totals(run_nudge, region_id):
    client, _ = run_nudge(extra_posts_region=region_id)
    client.chat_postMessage.assert_not_called()


def test_invalid_credentials_stop_before_public_lookup_or_slack(run_nudge, monkeypatch):
    api = MagicMock()
    api.get.side_effect = F3ApiAuthError(401, "Synthetic rejected credential")
    monkeypatch.setattr(nudge, "get_f3_api_client", lambda: api)
    slack = MagicMock()
    monkeypatch.setattr(nudge, "slack_client_for_team", slack)
    with pytest.raises(F3ApiAuthError, match="status 401"):
        run_nudge()
    api.get.assert_called_once_with("/v1/me/regions")
    slack.assert_not_called()
