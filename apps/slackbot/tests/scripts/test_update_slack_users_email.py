import os
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from f3_data_models.models import SlackUser, User

from scripts import update_slack_users

OLD_EMAIL = "old-member@example.invalid"
NEW_EMAIL = "new-member@example.invalid"


@pytest.fixture(autouse=True)
def _production_sync(monkeypatch):
    monkeypatch.setattr(update_slack_users, "is_production_deployment", lambda: True)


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


def _updates_by_model(update_record):
    grouped = {}
    for model, record_id, fields in (call.args for call in update_record.call_args_list):
        grouped.setdefault(model, []).append((record_id, {column.key: value for column, value in fields.items()}))
    return grouped


def _sync_summaries(caplog):
    return [
        record
        for record in caplog.records
        if getattr(record, "json_fields", {}).get("event") == "slack.identity.sync_summary"
    ]


def test_sync_relinks_when_new_email_belongs_to_another_f3_user(monkeypatch, caplog):
    slack_user = _linked_slack_user()
    caplog.set_level("INFO")
    update_record = _run_sync(
        monkeypatch,
        slack_user,
        _member(updated=5),
        matched=SimpleNamespace(id=99, email=NEW_EMAIL),
    )

    updates = _updates_by_model(update_record)
    assert User not in updates
    assert updates[SlackUser] == [(17, {"email": NEW_EMAIL, "user_id": 99})]
    assert slack_user.user_id == 99
    assert slack_user.email == NEW_EMAIL
    summaries = _sync_summaries(caplog)
    assert [record.json_fields for record in summaries] == [
        {"event": "slack.identity.sync_summary", "team_id": "T_ACTIVE", "created": 0, "relinked": 1}
    ]
    assert "relinked=1" in summaries[0].getMessage()


def test_sync_leaves_link_when_new_email_belongs_to_no_f3_user(monkeypatch):
    slack_user = _linked_slack_user()
    update_record = _run_sync(monkeypatch, slack_user, _member(updated=5), matched=None)

    update_record.assert_not_called()
    assert slack_user.user_id == 42
    assert slack_user.email == OLD_EMAIL


def test_sync_leaves_link_when_new_email_already_belongs_to_current_f3_user(monkeypatch):
    slack_user = _linked_slack_user()
    update_record = _run_sync(
        monkeypatch,
        slack_user,
        _member(updated=5),
        matched=SimpleNamespace(id=42, email=NEW_EMAIL),
    )

    updates = _updates_by_model(update_record)
    assert User not in updates
    assert updates[SlackUser] == [(17, {"email": NEW_EMAIL})]
    assert slack_user.user_id == 42
    assert slack_user.email == NEW_EMAIL


def test_sync_skips_email_reconcile_when_stored_slack_email_is_current(monkeypatch):
    slack_user = _linked_slack_user(email=NEW_EMAIL)
    update_record = _run_sync(monkeypatch, slack_user, _member(updated=5))

    update_record.assert_not_called()
    update_slack_users.DbManager.find_first_record.assert_not_called()


def test_sync_skips_email_reconcile_when_slack_email_is_missing(monkeypatch):
    slack_user = _linked_slack_user()
    update_record = _run_sync(monkeypatch, slack_user, _member(email=None, updated=5))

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


def test_sync_relink_write_failure_fails_workspace_without_logging_email(monkeypatch, caplog):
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
    monkeypatch.setattr(
        update_slack_users.DbManager,
        "update_record",
        Mock(side_effect=RuntimeError("slack user update failed")),
    )
    monkeypatch.setattr(
        update_slack_users,
        "slack_client_for_team",
        Mock(return_value=SimpleNamespace(users_list=lambda: {"members": [_member(updated=5)]})),
    )
    caplog.set_level("ERROR")

    with pytest.raises(RuntimeError, match=r"^Slack user sync failed for 1 workspace\(s\)$"):
        update_slack_users.update_slack_users()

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
