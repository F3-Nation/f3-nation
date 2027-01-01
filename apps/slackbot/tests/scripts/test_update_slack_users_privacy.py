import io
import json
import logging
import os
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from google.cloud.logging_v2.handlers import StructuredLogHandler
from slack_sdk.errors import SlackApiError
from slack_sdk.web import SlackResponse

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from infrastructure.api_client.exceptions import F3ApiError
from scripts import update_slack_users


@pytest.mark.parametrize("force", [False, True])
def test_nonproduction_sync_returns_before_database_or_slack_calls(monkeypatch, force):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: False)
    find_records = Mock(side_effect=AssertionError("database should not be read"))
    find_join_records2 = Mock(side_effect=AssertionError("database should not be read"))
    update_record = Mock(side_effect=AssertionError("database should not be written"))
    web_client = Mock(side_effect=AssertionError("Slack API should not be called"))
    monkeypatch.setattr(update_slack_users.DbManager, "find_records", find_records)
    monkeypatch.setattr(update_slack_users.DbManager, "find_join_records2", find_join_records2)
    monkeypatch.setattr(update_slack_users.DbManager, "update_record", update_record)
    monkeypatch.setattr(update_slack_users, "slack_client_for_team", web_client)

    update_slack_users.update_slack_users(force=force)

    find_records.assert_not_called()
    find_join_records2.assert_not_called()
    update_record.assert_not_called()
    web_client.assert_not_called()


def test_nonproduction_sync_logs_safe_skip_message(monkeypatch, caplog):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: False)
    caplog.set_level("INFO")

    update_slack_users.update_slack_users()

    assert "Skipping Slack user profile sync outside production." in caplog.text


def test_script_skips_home_region_refresh_outside_production(monkeypatch, caplog):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: False)
    caplog.set_level("INFO")
    sync = Mock()
    home_regions = Mock(side_effect=AssertionError("home regions should not be updated"))
    monkeypatch.setattr(update_slack_users, "update_slack_users", sync)
    monkeypatch.setattr(update_slack_users, "update_home_regions", home_regions)

    update_slack_users.main()

    sync.assert_called_once_with()
    home_regions.assert_not_called()
    assert "Skipping home-region refresh outside production." in caplog.text


def test_script_refreshes_home_regions_when_user_sync_fails(monkeypatch):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: True)
    sync = Mock(side_effect=RuntimeError("Slack user sync failed for 1 workspace(s)"))
    home_regions = Mock()
    monkeypatch.setattr(update_slack_users, "update_slack_users", sync)
    monkeypatch.setattr(update_slack_users, "update_home_regions", home_regions)

    with pytest.raises(RuntimeError, match="Slack user sync failed"):
        update_slack_users.main()

    home_regions.assert_called_once_with()


def test_script_raises_sync_error_and_logs_home_region_error_when_both_fail(monkeypatch, caplog):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: True)
    caplog.set_level("ERROR")
    sync = Mock(side_effect=RuntimeError("Slack user sync failed for 1 workspace(s)"))
    home_regions = Mock(side_effect=ValueError("secret query detail"))
    monkeypatch.setattr(update_slack_users, "update_slack_users", sync)
    monkeypatch.setattr(update_slack_users, "update_home_regions", home_regions)

    with pytest.raises(RuntimeError, match="Slack user sync failed"):
        update_slack_users.main()

    home_regions.assert_called_once_with()
    assert "slack.home_region.refresh_failed error_type=ValueError" in caplog.text
    assert "secret query detail" not in caplog.text


def test_script_raises_home_region_error_when_sync_succeeds(monkeypatch):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: True)
    monkeypatch.setattr(update_slack_users, "update_slack_users", Mock())
    monkeypatch.setattr(update_slack_users, "update_home_regions", Mock(side_effect=ValueError("boom")))

    with pytest.raises(ValueError, match="boom"):
        update_slack_users.main()


def test_script_validates_environment_before_running_jobs(monkeypatch):
    monkeypatch.setenv("SLACKBOT_ENV", "invalid")
    sync = Mock(side_effect=AssertionError("sync should not run"))
    monkeypatch.setattr(update_slack_users, "update_slack_users", sync)

    with pytest.raises(ValueError, match="SLACKBOT_ENV"):
        update_slack_users.main()

    sync.assert_not_called()


@pytest.mark.parametrize("initial_user_id,resolved_user_id", [(42, 42), (None, None), (None, 42)])
def test_production_sync_imports_slack_name_and_avatar(monkeypatch, caplog, initial_user_id, resolved_user_id):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: True)
    slack_user = SimpleNamespace(
        id=17, slack_id="UFAKE001", slack_team_id="T_ACTIVE", user_id=initial_user_id, slack_updated=1
    )

    def resolve(*_a, **_k):
        slack_user.user_id = resolved_user_id
        return slack_user

    monkeypatch.setattr(update_slack_users, "create_user", resolve)
    caplog.set_level("INFO")
    slack_space = SimpleNamespace(team_id="T_ACTIVE", settings={"bot_token": "fabricated-token"})
    org_space = SimpleNamespace(org_id=3)
    monkeypatch.setattr(update_slack_users.DbManager, "find_records", Mock(return_value=[slack_user]))
    monkeypatch.setattr(
        update_slack_users.DbManager,
        "find_join_records2",
        Mock(return_value=[(slack_space, org_space)]),
    )
    update_record = Mock()
    monkeypatch.setattr(update_slack_users.DbManager, "update_record", update_record)

    client = Mock()
    client.users_list.return_value = {
        "members": [
            {
                "id": "UFAKE001",
                "is_bot": False,
                "updated": 2,
                "name": "Fabricated Member",
                "profile": {
                    "display_name": "Fabricated Display",
                    "real_name": "Fabricated Member",
                    "image_512": "https://example.invalid/fabricated-avatar.png",
                },
            }
        ]
    }
    monkeypatch.setattr(update_slack_users, "slack_client_for_team", Mock(return_value=client))

    update_slack_users.update_slack_users()

    summaries = [
        r.json_fields
        for r in caplog.records
        if getattr(r, "json_fields", {}).get("event") == "slack.identity.sync_summary"
    ]
    assert summaries[0]["created"] == int(initial_user_id is None and resolved_user_id is not None)
    client.users_list.assert_called_once_with()
    update_record.assert_called_once()
    model, record_id, fields = update_record.call_args.args
    assert model is update_slack_users.SlackUser
    assert record_id == slack_user.id
    fields_by_name = {column.key: value for column, value in fields.items()}
    assert fields_by_name["user_name"] == "Fabricated Display"
    assert fields_by_name["avatar_url"] == "https://example.invalid/fabricated-avatar.png"


@pytest.mark.parametrize("linked", [True, False])
def test_sync_scopes_updates_and_creation_to_active_workspace(monkeypatch, caplog, capsys, linked):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: True)
    rows = [
        SimpleNamespace(id=10, slack_id="USHARED", slack_team_id="T_FIRST", user_id=1, slack_updated=1),
        SimpleNamespace(id=20, slack_id="USHARED", slack_team_id="T_SECOND", user_id=2, slack_updated=1),
    ]
    monkeypatch.setattr(update_slack_users.DbManager, "find_records", lambda **_k: rows)
    spaces = [
        (SimpleNamespace(team_id=team, settings={"bot_token": "fabricated-token"}), SimpleNamespace(org_id=org))
        for team, org in [("T_FIRST", 1), ("T_SECOND", 2), ("T_THIRD", 3), ("T_THIRD", 3)]
    ]
    monkeypatch.setattr(update_slack_users.DbManager, "find_join_records2", lambda *_a, **_k: spaces)
    member = {
        "id": "USHARED",
        "is_bot": False,
        "updated": 2,
        "name": "Fabricated Name",
        "profile": {"display_name": "Updated Name", "image_512": "updated-avatar"},
    }
    monkeypatch.setattr(
        update_slack_users,
        "slack_client_for_team",
        lambda *_a, **_k: SimpleNamespace(users_list=lambda: {"members": [member, member]}),
    )
    updates = []
    monkeypatch.setattr(update_slack_users.DbManager, "update_record", lambda *a: updates.append(a))
    creations = []

    def create(info, org_id, *, team_id):
        creations.append((info, org_id, team_id))
        return SimpleNamespace(
            id=30, slack_id="USHARED", slack_team_id=team_id, user_id=3 if linked else None, slack_updated=2
        )

    monkeypatch.setattr(update_slack_users, "create_user", create)
    caplog.set_level("INFO")
    update_slack_users.update_slack_users()
    assert {args[1] for args in updates} == {10, 20}
    assert creations == [(member, 3, "T_THIRD")] * (1 if linked else 4)
    summaries = [
        record
        for record in caplog.records
        if getattr(record, "json_fields", {}).get("event") == "slack.identity.sync_summary"
    ]
    assert [record.json_fields for record in summaries] == [
        {"event": "slack.identity.sync_summary", "team_id": team, "created": count}
        for team, count in [("T_FIRST", 0), ("T_SECOND", 0), ("T_THIRD", 1), ("T_THIRD", 0)]
    ]
    assert all(f"created={record.json_fields['created']}" in record.getMessage() for record in summaries)
    output = capsys.readouterr().out + caplog.text
    assert "USHARED" not in output and "Fabricated Name" not in output and "fabricated-token" not in output


@pytest.mark.parametrize(
    "error_code,expected_code",
    [
        ({"error": "missing_scope"}, "missing_scope"),
        ({"error": "private-member@f3local.dev fabricated-token"}, "other"),
        ({"error": {"private": "U_PRIVATE"}}, "other"),
        (b"fabricated-token", "other"),
        ([], "other"),
        ("fabricated-token", "other"),
        (123, "other"),
        (None, "other"),
    ],
    ids=["known", "private", "malformed", "binary", "list", "string", "number", "null"],
)
@pytest.mark.parametrize("wrapped", [False, True], ids=["raw-response", "sdk-response"])
def test_sync_failure_logs_safe_context_and_continues(monkeypatch, caplog, error_code, expected_code, wrapped):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: True)
    monkeypatch.setattr(update_slack_users.DbManager, "find_records", lambda **_kwargs: [])
    spaces = [
        (SimpleNamespace(team_id=team, settings={"bot_token": "fabricated-token"}), SimpleNamespace(org_id=1))
        for team in ("T_DIAGNOSTIC", "T_NEXT")
    ]
    monkeypatch.setattr(update_slack_users.DbManager, "find_join_records2", lambda *_args, **_kwargs: spaces)

    def unexpected_boundary(*_args, **_kwargs):
        pytest.fail("unexpected database or Slack boundary")

    monkeypatch.setattr(update_slack_users, "get_session", unexpected_boundary)
    monkeypatch.setattr(update_slack_users, "create_user", unexpected_boundary)
    monkeypatch.setattr(update_slack_users.DbManager, "update_record", unexpected_boundary)
    completed = []

    def users_list():
        if not completed:
            completed.append("failed")
            error = SlackApiError("fabricated-token", response={})
            error.response = (
                SlackResponse(
                    client=None,
                    http_verb="GET",
                    api_url="https://slack.invalid",
                    req_args={},
                    data=error_code,
                    headers={},
                    status_code=500,
                )
                if wrapped
                else error_code
            )
            raise error
        completed.append("continued")
        return {"members": []}

    monkeypatch.setattr(
        update_slack_users, "slack_client_for_team", lambda *_a, **_kwargs: SimpleNamespace(users_list=users_list)
    )
    with caplog.at_level(logging.ERROR, logger=update_slack_users.__name__):
        assert update_slack_users.update_slack_users() is None
    assert completed == ["failed", "continued"]
    record = next(record for record in caplog.records if record.name == update_slack_users.__name__)
    assert record.json_fields == {
        "event": "slack.identity.sync_failed",
        "team_id": "T_DIAGNOSTIC",
        "error_type": "SlackApiError",
        "slack_error": expected_code,
    }
    expected_message = (
        f"slack.identity.sync_failed team_id=T_DIAGNOSTIC error_type=SlackApiError slack_error={expected_code}"
    )
    stream = io.StringIO()
    local_handler = logging.StreamHandler(stream)
    structured_handler = StructuredLogHandler()
    try:
        local_handler.handle(record)
        assert stream.getvalue().strip() == expected_message
        assert structured_handler.filter(record)
        serialized = structured_handler.format(record)
    finally:
        local_handler.close()
        structured_handler.close()
    payload = json.loads(serialized)
    assert payload["message"] == expected_message
    assert {key: payload[key] for key in record.json_fields} == record.json_fields
    assert record.exc_info is None and record.stack_info is None
    recorded = json.dumps(record.__dict__, default=str)
    for private in ("fabricated-token", "private-member@f3local.dev", "U_PRIVATE", "Private Member"):
        assert private not in stream.getvalue() + serialized + recorded + caplog.text


@pytest.mark.parametrize("failing_step", ["client_lookup", "users_list"])
def test_unexpected_failure_syncs_remaining_workspaces_then_raises(monkeypatch, caplog, failing_step):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: True)
    monkeypatch.setattr(update_slack_users.DbManager, "find_records", lambda **_kwargs: [])
    spaces = [
        (SimpleNamespace(team_id=team, settings={}), SimpleNamespace(org_id=1)) for team in ("T_BROKEN", "T_NEXT")
    ]
    monkeypatch.setattr(update_slack_users.DbManager, "find_join_records2", lambda *_args, **_kwargs: spaces)
    synced = []

    def users_list(team_id):
        if failing_step == "users_list" and team_id == "T_BROKEN":
            raise RuntimeError("fabricated-token database detail")
        synced.append(team_id)
        return {"members": []}

    def client_for_team(team_id):
        if failing_step == "client_lookup" and team_id == "T_BROKEN":
            raise RuntimeError("fabricated-token database detail")
        return SimpleNamespace(users_list=lambda: users_list(team_id))

    monkeypatch.setattr(update_slack_users, "slack_client_for_team", client_for_team)

    with caplog.at_level(logging.ERROR, logger=update_slack_users.__name__):
        with pytest.raises(RuntimeError, match=r"^Slack user sync failed for 1 workspace\(s\)$"):
            update_slack_users.update_slack_users()

    assert synced == ["T_NEXT"]
    failures = [
        record.json_fields
        for record in caplog.records
        if getattr(record, "json_fields", {}).get("event") == "slack.identity.sync_failed"
    ]
    assert failures == [{"event": "slack.identity.sync_failed", "team_id": "T_BROKEN", "error_type": "RuntimeError"}]
    assert "fabricated-token" not in caplog.text


def _sync_with_create_errors(monkeypatch, errors, members_each=3, no_email=()):
    """Sync two workspaces of new members, failing ``create_user`` for the members in ``errors``."""
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: True)
    monkeypatch.setattr(update_slack_users.DbManager, "find_records", lambda **_kwargs: [])
    spaces = [(SimpleNamespace(team_id=team), SimpleNamespace(org_id=1)) for team in ("T_FIRST", "T_SECOND")]
    monkeypatch.setattr(update_slack_users.DbManager, "find_join_records2", lambda *_a, **_k: spaces)
    members = [{"id": f"U_{i}", "is_bot": False, "updated": 1, "profile": {}} for i in range(members_each)]
    monkeypatch.setattr(
        update_slack_users,
        "slack_client_for_team",
        lambda _team: SimpleNamespace(users_list=lambda: {"members": members}),
    )
    monkeypatch.setattr(update_slack_users.DbManager, "update_record", Mock())
    attempts = []

    def create(member, _org_id, *, team_id):
        attempts.append((team_id, member["id"]))
        if error := errors.get((team_id, member["id"])):
            raise error
        return SimpleNamespace(id=1, user_id=None if member["id"] in no_email else 2, slack_updated=1)

    monkeypatch.setattr(update_slack_users, "create_user", create)
    return attempts


def _events(caplog, event):
    return [r.json_fields for r in caplog.records if getattr(r, "json_fields", {}).get("event") == event]


def test_member_with_a_passing_conflict_does_not_stop_the_sync(monkeypatch, caplog):
    attempts = _sync_with_create_errors(monkeypatch, {("T_FIRST", "U_1"): F3ApiError(409, "a@example.invalid")})
    caplog.set_level("INFO")

    update_slack_users.update_slack_users()

    assert attempts == [(team, f"U_{i}") for team in ("T_FIRST", "T_SECOND") for i in range(3)]
    [conflict] = _events(caplog, "slack.identity.member_skipped")
    assert {k: v for k, v in conflict.items() if k != "error_stack"} == {
        "event": "slack.identity.member_skipped",
        "team_id": "T_FIRST",
        "slack_user_id": "U_1",
        "status": "409",
        "error_type": "F3ApiError",
    }
    assert [summary["created"] for summary in _events(caplog, "slack.identity.sync_summary")] == [2, 3]
    assert "example.invalid" not in caplog.text


@pytest.mark.parametrize("status", [401, 403, 404, 429])
def test_api_failure_that_would_repeat_for_every_member_stops_the_workspace(monkeypatch, caplog, status):
    attempts = _sync_with_create_errors(monkeypatch, {("T_FIRST", "U_1"): F3ApiError(status, "a@example.invalid")})

    with pytest.raises(RuntimeError, match=r"failed for 1 workspace"):
        update_slack_users.update_slack_users()

    assert attempts == [("T_FIRST", "U_0"), ("T_FIRST", "U_1"), *(("T_SECOND", f"U_{i}") for i in range(3))]
    [failure] = _events(caplog, "slack.identity.sync_failed")
    assert (failure["team_id"], failure["status"]) == ("T_FIRST", str(status))
    assert "example.invalid" not in caplog.text


@pytest.mark.parametrize("status", [0, 408, 503])
def test_one_passing_api_failure_skips_only_that_member_and_fails_the_run(monkeypatch, caplog, status):
    attempts = _sync_with_create_errors(monkeypatch, {("T_FIRST", "U_1"): F3ApiError(status, "a@example.invalid")})
    caplog.set_level("INFO")

    with pytest.raises(RuntimeError, match=r"failed for 1 workspace"):
        update_slack_users.update_slack_users()

    assert attempts == [(team, f"U_{i}") for team in ("T_FIRST", "T_SECOND") for i in range(3)]
    [skipped] = _events(caplog, "slack.identity.member_skipped")
    assert (skipped["team_id"], skipped["status"]) == ("T_FIRST", str(status))
    assert [summary["created"] for summary in _events(caplog, "slack.identity.sync_summary")] == [2, 3]
    assert "example.invalid" not in caplog.text


def test_api_outage_stops_the_workspace_after_three_failures_in_a_row(monkeypatch, caplog):
    down = F3ApiError(503, "down")
    failing = [0, 1, 3, 4, 5]  # member 2 is saved in between, so the count starts again
    attempts = _sync_with_create_errors(monkeypatch, {("T_FIRST", f"U_{i}"): down for i in failing}, members_each=8)

    with pytest.raises(RuntimeError, match=r"failed for 1 workspace"):
        update_slack_users.update_slack_users()

    assert [member for team, member in attempts if team == "T_FIRST"] == [f"U_{i}" for i in range(6)]
    assert len([1 for team, _member in attempts if team == "T_SECOND"]) == 8
    assert [failure["team_id"] for failure in _events(caplog, "slack.identity.sync_failed")] == ["T_FIRST"]


@pytest.mark.parametrize(
    "conflicts, no_email, stopped_after",
    [
        # The API answered with a conflict, so it is up and the count starts again.
        ([2], [], 6),
        # A member with no email never reaches the API, so they say nothing about an outage.
        ([], [2], 4),
    ],
)
def test_only_an_answer_from_the_api_restarts_the_outage_count(monkeypatch, conflicts, no_email, stopped_after):
    errors = {("T_FIRST", f"U_{i}"): F3ApiError(409 if i in conflicts else 503, "x") for i in range(8)}
    for i in no_email:
        del errors[("T_FIRST", f"U_{i}")]
    attempts = _sync_with_create_errors(monkeypatch, errors, members_each=8, no_email=[f"U_{i}" for i in no_email])

    with pytest.raises(RuntimeError, match=r"failed for 1 workspace"):
        update_slack_users.update_slack_users()

    assert len([1 for team, _member in attempts if team == "T_FIRST"]) == stopped_after
