import os
import sys
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from scripts import update_slack_users

OLD_EMAIL = "old-member@example.invalid"
NEW_EMAIL = "new-member@example.invalid"


@pytest.fixture(autouse=True)
def _production_sync(monkeypatch):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: True)


@pytest.fixture(autouse=True)
def link_writes(monkeypatch):
    """Stands in for the conditional link write: keeps what it saves, or refuses when the stored row has changed."""
    writes = SimpleNamespace(saved=[], row_changed=False, error=None)

    def scalar(statement):
        if writes.error:
            raise writes.error
        if writes.row_changed:
            return None
        params = statement.compile().params
        writes.saved.append((statement.table.name, params["id_1"], params["email"], params["user_id"]))
        return params["id_1"]

    @contextmanager
    def session_scope():
        yield SimpleNamespace(scalar=scalar)

    monkeypatch.setattr(update_slack_users, "session_scope", session_scope)
    return writes


def _linked_slack_user(**overrides):
    values = {
        "id": 17,
        "slack_id": "UFAKE001",
        "slack_team_id": "T_ACTIVE",
        "user_id": 42,
        "email": OLD_EMAIL,
        "slack_updated": 5,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def _member(email=NEW_EMAIL, updated=5):
    profile = {"display_name": "Fabricated Display", "real_name": "Fabricated Member"}
    if email is not None:
        profile["email"] = email
    return {
        "id": "UFAKE001",
        "is_bot": False,
        "updated": updated,
        "name": "Fabricated Member",
        "profile": profile,
    }


def _run_sync(monkeypatch, slack_user, member, *, matched=None):
    monkeypatch.setattr(update_slack_users.DbManager, "find_records", Mock(return_value=[slack_user]))
    monkeypatch.setattr(
        update_slack_users.DbManager,
        "find_join_records2",
        Mock(
            return_value=[
                (
                    SimpleNamespace(team_id="T_ACTIVE", settings={"bot_token": "fabricated-token"}),
                    SimpleNamespace(org_id=3),
                )
            ]
        ),
    )
    monkeypatch.setattr(update_slack_users.DbManager, "find_first_record", Mock(return_value=matched))
    update_record = Mock()
    monkeypatch.setattr(update_slack_users.DbManager, "update_record", update_record)
    monkeypatch.setattr(
        update_slack_users,
        "slack_client_for_team",
        Mock(return_value=SimpleNamespace(users_list=lambda: {"members": [member]})),
    )
    update_slack_users.update_slack_users()
    return update_record


def _sync_summaries(caplog):
    return [
        record
        for record in caplog.records
        if getattr(record, "json_fields", {}).get("event") == "slack.identity.sync_summary"
    ]


def test_sync_relinks_when_new_email_belongs_to_another_f3_user(monkeypatch, caplog, link_writes):
    slack_user = _linked_slack_user()
    caplog.set_level("INFO")
    update_record = _run_sync(
        monkeypatch,
        slack_user,
        _member(updated=5),
        matched=SimpleNamespace(id=99, email=NEW_EMAIL),
    )

    assert link_writes.saved == [("slack_users", 17, NEW_EMAIL, 99)]
    update_record.assert_not_called()
    assert slack_user.user_id == 99
    assert slack_user.email == NEW_EMAIL
    summaries = _sync_summaries(caplog)
    assert [record.json_fields for record in summaries] == [
        {"event": "slack.identity.sync_summary", "team_id": "T_ACTIVE", "created": 0, "relinked": 1}
    ]
    assert "relinked=1" in summaries[0].getMessage()


def test_sync_does_not_count_a_relink_that_another_sync_got_ahead_of(monkeypatch, caplog, link_writes):
    slack_user = _linked_slack_user()
    link_writes.row_changed = True
    caplog.set_level("INFO")

    _run_sync(monkeypatch, slack_user, _member(updated=5), matched=SimpleNamespace(id=99, email=NEW_EMAIL))

    assert (slack_user.user_id, slack_user.email) == (42, OLD_EMAIL)
    assert [record.json_fields["relinked"] for record in _sync_summaries(caplog)] == [0]


def test_sync_leaves_link_when_new_email_belongs_to_no_f3_user(monkeypatch, link_writes):
    slack_user = _linked_slack_user()
    update_record = _run_sync(monkeypatch, slack_user, _member(updated=5), matched=None)

    assert link_writes.saved == []
    update_record.assert_not_called()
    assert slack_user.user_id == 42
    assert slack_user.email == OLD_EMAIL


def test_sync_leaves_link_when_new_email_already_belongs_to_current_f3_user(monkeypatch, link_writes):
    slack_user = _linked_slack_user()
    update_record = _run_sync(
        monkeypatch,
        slack_user,
        _member(updated=5),
        matched=SimpleNamespace(id=42, email=NEW_EMAIL),
    )

    assert link_writes.saved == [("slack_users", 17, NEW_EMAIL, 42)]
    update_record.assert_not_called()
    assert slack_user.user_id == 42
    assert slack_user.email == NEW_EMAIL


def test_sync_skips_email_reconcile_when_stored_slack_email_is_current(monkeypatch, link_writes):
    slack_user = _linked_slack_user(email=NEW_EMAIL)
    update_record = _run_sync(monkeypatch, slack_user, _member(updated=5))

    assert link_writes.saved == []
    update_record.assert_not_called()
    update_slack_users.DbManager.find_first_record.assert_not_called()


def test_sync_skips_email_reconcile_when_slack_email_is_missing(monkeypatch, link_writes):
    slack_user = _linked_slack_user()
    update_record = _run_sync(monkeypatch, slack_user, _member(email=None, updated=5))

    assert link_writes.saved == []
    update_record.assert_not_called()
    update_slack_users.DbManager.find_first_record.assert_not_called()


def test_sync_email_reconcile_does_not_log_email(monkeypatch, caplog):
    slack_user = _linked_slack_user()
    caplog.set_level("INFO")
    _run_sync(
        monkeypatch,
        slack_user,
        _member(updated=5),
        matched=SimpleNamespace(id=99, email=NEW_EMAIL),
    )

    summaries = _sync_summaries(caplog)
    assert len(summaries) == 1
    assert summaries[0].json_fields["relinked"] == 1
    assert OLD_EMAIL not in caplog.text
    assert NEW_EMAIL not in caplog.text


def test_sync_relink_write_failure_fails_workspace_without_logging_email(monkeypatch, caplog, link_writes):
    slack_user = _linked_slack_user()
    monkeypatch.setattr(update_slack_users.DbManager, "find_records", Mock(return_value=[slack_user]))
    monkeypatch.setattr(
        update_slack_users.DbManager,
        "find_join_records2",
        Mock(
            return_value=[
                (
                    SimpleNamespace(team_id="T_ACTIVE", settings={"bot_token": "fabricated-token"}),
                    SimpleNamespace(org_id=3),
                )
            ]
        ),
    )
    monkeypatch.setattr(
        update_slack_users.DbManager,
        "find_first_record",
        Mock(return_value=SimpleNamespace(id=99, email=NEW_EMAIL)),
    )
    link_writes.error = RuntimeError(f"slack user update failed for {NEW_EMAIL}")
    monkeypatch.setattr(
        update_slack_users,
        "slack_client_for_team",
        Mock(return_value=SimpleNamespace(users_list=lambda: {"members": [_member(updated=5)]})),
    )
    caplog.set_level("ERROR")

    with pytest.raises(RuntimeError, match=r"^Slack user sync failed for 1 workspace\(s\)$"):
        update_slack_users.update_slack_users()

    assert "error_type=RuntimeError" in caplog.text
    assert OLD_EMAIL not in caplog.text
    assert NEW_EMAIL not in caplog.text
    assert slack_user.user_id == 42
    assert slack_user.email == OLD_EMAIL


def test_sync_relinks_before_a_later_workspace_fails(monkeypatch):
    slack_user = _linked_slack_user()
    monkeypatch.setattr(update_slack_users.DbManager, "find_records", Mock(return_value=[slack_user]))
    monkeypatch.setattr(
        update_slack_users.DbManager,
        "find_join_records2",
        Mock(
            return_value=[
                (
                    SimpleNamespace(team_id="T_ACTIVE", settings={"bot_token": "fabricated-token"}),
                    SimpleNamespace(org_id=3),
                ),
                (
                    SimpleNamespace(team_id="T_BROKEN", settings={"bot_token": "fabricated-token"}),
                    SimpleNamespace(org_id=4),
                ),
            ]
        ),
    )
    monkeypatch.setattr(
        update_slack_users.DbManager,
        "find_first_record",
        Mock(return_value=SimpleNamespace(id=99, email=NEW_EMAIL)),
    )
    monkeypatch.setattr(update_slack_users.DbManager, "update_record", Mock())

    def client_for_team(team_id):
        if team_id == "T_BROKEN":
            raise RuntimeError("workspace lookup failed")
        return SimpleNamespace(users_list=lambda: {"members": [_member(updated=5)]})

    monkeypatch.setattr(update_slack_users, "slack_client_for_team", client_for_team)

    with pytest.raises(RuntimeError, match=r"^Slack user sync failed for 1 workspace\(s\)$"):
        update_slack_users.update_slack_users()

    assert slack_user.user_id == 99
