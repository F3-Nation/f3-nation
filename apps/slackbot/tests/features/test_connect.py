import os
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from features import connect
from infrastructure.api_client.exceptions import F3ApiAuthError, F3ApiError
from utilities.database.orm import SlackSettings


def _org_42_named(name):
    """Stands in for `DbManager.find_first_record`: only a lookup of org 42 finds a row."""

    def find_first_record(cls, filters):
        assert cls is connect.Org
        [org_filter] = filters
        return SimpleNamespace(name=name) if org_filter.right.value == 42 else None

    return find_first_record


def test_connection_request_carries_the_full_region_name_and_no_bot_token(monkeypatch):
    # The picker shortens a long name, and the admins approve by the name they read.
    full_name = "R" * 76
    monkeypatch.setattr(connect.DbManager, "find_first_record", _org_42_named(full_name))
    sent = {}
    monkeypatch.setattr(connect, "LOCAL_DEVELOPMENT", False)

    admin_client = MagicMock(chat_postMessage=lambda **args: sent.update(args))
    monkeypatch.setattr(connect, "slack_client_for_team", lambda team_id: admin_client)
    monkeypatch.setenv("ADMIN_TEAM_ID", "T_ADMIN")
    monkeypatch.setenv("ADMIN_CHANNEL_ID", "C_ADMIN")
    client = MagicMock()
    client.users_info.return_value = {"user": {"profile": {"display_name": "Pax"}}}
    body = {
        "team": {"id": "TREQUESTER", "domain": "requester"},
        "user": {"id": "U_REQUESTER"},
        "view": {
            "id": "V_CURRENT",
            "previous_view_id": "V_PREVIOUS",
            "state": {
                "values": {
                    connect.SELECT_REGION: {
                        connect.SELECT_REGION: {
                            "type": "external_select",
                            "selected_option": {
                                "value": "42",
                                "text": {"type": "plain_text", "text": "R" * 74 + "…"},
                            },
                        }
                    },
                    connect.MIGRATION_DATE: {
                        connect.MIGRATION_DATE: {"type": "datepicker", "selected_date": "2026-10-23"}
                    },
                }
            },
        },
    }

    connect.handle_existing_region_selection(
        body,
        client,
        MagicMock(),
        {},
        SlackSettings(team_id="TREQUESTER", bot_token="requester-secret"),
    )

    metadata = sent["metadata"]
    assert metadata["event_payload"] == {
        "user_id": "U_REQUESTER",
        "region_id": "42",
        "region_name": full_name,
        "migration_date": "2026-10-23",
        "team_id": "TREQUESTER",
    }
    assert f"Region: {full_name}" in str([block.to_dict() for block in sent["blocks"]])
    assert "requestor_bot_token" not in str(metadata)
    buttons = sent["blocks"][-1].to_dict()
    assert "requester-secret" not in str(buttons)


def test_deny_uses_current_db_token_and_ignores_legacy_metadata_token(monkeypatch):
    requester_space = SimpleNamespace(bot_token="current-db-token")
    lookup = MagicMock(return_value=requester_space)
    client_factory = MagicMock()
    monkeypatch.setattr(connect, "_get_requester_slack_space", lookup)
    monkeypatch.setattr(connect, "slack_client_for_team", client_factory)
    body = {
        "message": {
            "metadata": {
                "event_payload": {
                    "team_id": "TREQUESTER",
                    "user_id": "U_REQUESTER",
                    "requestor_bot_token": "attacker-controlled-legacy-token",
                }
            }
        }
    }

    connect.handle_deny_connection(body, MagicMock(), MagicMock(), {}, SlackSettings(team_id="TREQUESTER"))

    lookup.assert_called_once_with("TREQUESTER")
    client_factory.assert_called_once_with("TREQUESTER")
    client_factory.return_value.chat_postMessage.assert_called_once()


def test_deny_rejects_missing_or_invalid_workspace_without_using_legacy_token(monkeypatch):
    lookup = MagicMock(return_value=None)
    client_factory = MagicMock()
    monkeypatch.setattr(connect, "_get_requester_slack_space", lookup)
    monkeypatch.setattr(connect, "slack_client_for_team", client_factory)
    body = {
        "message": {
            "metadata": {
                "event_payload": {
                    "team_id": "not-a-slack-team-id",
                    "user_id": "U_REQUESTER",
                    "requestor_bot_token": "legacy-secret",
                }
            }
        }
    }

    connect.handle_deny_connection(body, MagicMock(), MagicMock(), {}, SlackSettings(team_id="TREQUESTER"))

    lookup.assert_called_once_with("not-a-slack-team-id")
    client_factory.assert_not_called()


def test_workspace_lookup_validates_team_id_before_database_query(monkeypatch):
    database_lookup = MagicMock()
    monkeypatch.setattr(connect.DbManager, "find_first_record", database_lookup)

    assert connect._get_requester_slack_space("invalid") is None

    database_lookup.assert_not_called()


def test_workspace_lookup_fetches_token_from_slack_space_by_validated_team(monkeypatch):
    requester_space = SimpleNamespace(bot_token="current-db-token")
    database_lookup = MagicMock(return_value=requester_space)
    monkeypatch.setattr(connect.DbManager, "find_first_record", database_lookup)

    assert connect._get_requester_slack_space("TREQUESTER") is requester_space

    database_lookup.assert_called_once()
    assert database_lookup.call_args.args[0] is connect.SlackSpace


@pytest.mark.parametrize(
    "settings",
    [
        {"team_id": "TREQUESTER", "org_id": 7},
        {"team_id": "TREQUESTER", "org_id": 7, "some_future_setting": False},
    ],
)
def test_approve_uses_requester_workspace_client_without_admin_context(monkeypatch, settings):
    requester_space = SimpleNamespace(
        bot_token="current-db-token",
        settings=settings,
        id=12,
    )
    monkeypatch.setattr(
        connect.DbManager,
        "find_first_record",
        MagicMock(side_effect=[requester_space, SimpleNamespace(id=3)]),
    )
    monkeypatch.setattr(connect.DbManager, "get", MagicMock(return_value=SimpleNamespace(id=7)))
    monkeypatch.setattr(connect.DbManager, "create_or_ignore", MagicMock())
    monkeypatch.setattr(connect.DbManager, "update_records", MagicMock())
    monkeypatch.setattr(
        connect,
        "get_region_record",
        MagicMock(side_effect=AssertionError("must not load via callback context")),
    )
    get_user = MagicMock(return_value=SimpleNamespace(user_id=22))
    monkeypatch.setattr(connect, "get_user", get_user)
    monkeypatch.setattr(connect, "get_f3_api_client", MagicMock())
    monkeypatch.setattr(connect, "update_local_region_records", MagicMock())
    client_factory = MagicMock()
    monkeypatch.setattr(connect, "slack_client_for_team", client_factory)
    monkeypatch.delenv("ADMIN_TEAM_ID", raising=False)
    body = {
        "user": {"id": "U_ADMIN"},
        "message": {
            "metadata": {
                "event_payload": {
                    "team_id": "TREQUESTER",
                    "user_id": "U_REQUESTER",
                    "region_id": 7,
                    "region_name": "Region 7",
                    "migration_date": "2026-10-23",
                    "requestor_bot_token": "poisoned-legacy-token",
                }
            }
        },
    }

    connect.handle_approve_connection(
        body,
        MagicMock(),
        MagicMock(),
        {"bot_token": "admin-token"},
        SlackSettings(team_id="TADMIN"),
    )

    client_factory.assert_called_once_with("TREQUESTER")
    requester_lookup = next(call for call in get_user.call_args_list if call.args[0] == "U_REQUESTER")
    assert requester_lookup.args[2] is client_factory.return_value
    patch = connect.DbManager.update_records.call_args.kwargs["fields"][connect.SlackSpace.settings]
    assert patch.right.clause.value == {"migration_date": "2026-10-23", "org_id": 7}
    assert client_factory.return_value.chat_postMessage.call_args.kwargs["channel"] == "U_REQUESTER"


def test_approve_rejects_unparseable_workspace_settings_before_database_writes(monkeypatch):
    requester_space = SimpleNamespace(
        bot_token="current-db-token",
        settings={"team_id": "TREQUESTER"},
    )
    monkeypatch.setattr(connect.SlackSettings, "from_stored", MagicMock(side_effect=TypeError("bad settings")))
    find_first_record = MagicMock(return_value=requester_space)
    create_record = MagicMock()
    update_records = MagicMock()
    logger = MagicMock()
    monkeypatch.setattr(connect.DbManager, "find_first_record", find_first_record)
    monkeypatch.setattr(connect.DbManager, "create_record", create_record)
    monkeypatch.setattr(connect.DbManager, "update_records", update_records)
    client_factory = MagicMock()
    monkeypatch.setattr(connect, "slack_client_for_team", client_factory)
    body = {
        "message": {
            "metadata": {
                "event_payload": {
                    "team_id": "TREQUESTER",
                    "user_id": "U_REQUESTER",
                    "region_id": 7,
                    "requestor_bot_token": "poisoned-legacy-token",
                }
            }
        }
    }

    connect.handle_approve_connection(
        body,
        MagicMock(),
        logger,
        {"bot_token": "admin-token"},
        SlackSettings(team_id="TADMIN"),
    )

    create_record.assert_not_called()
    update_records.assert_not_called()
    client_factory.assert_not_called()
    logger.warning.assert_called_once_with("Unable to parse requester workspace settings for connection approval.")


@pytest.mark.parametrize(
    "space, warning",
    [
        (None, "Unable to resolve requester workspace credentials for connection approval."),
        (
            SimpleNamespace(bot_token="requester-token", settings={"team_id": "TOTHER"}),
            "Unable to resolve requester workspace settings for connection approval.",
        ),
    ],
)
def test_approve_failure_feedback_uses_admin_client_and_does_not_write(monkeypatch, space, warning):
    monkeypatch.setattr(connect, "_get_requester_slack_space", MagicMock(return_value=space))
    writes = [MagicMock(), MagicMock()]
    monkeypatch.setattr(connect.DbManager, "create_record", writes[0])
    monkeypatch.setattr(connect.DbManager, "update_records", writes[1])
    factory = MagicMock()
    monkeypatch.setattr(connect, "slack_client_for_team", factory)
    monkeypatch.setenv("ADMIN_TEAM_ID", "T_ADMIN")
    logger = MagicMock()
    body = {
        "user": {"id": "U_ADMIN"},
        "channel": {"id": "C_ADMIN"},
        "message": {"metadata": {"event_payload": {"team_id": "TREQUESTER"}}},
    }

    connect.handle_approve_connection(body, MagicMock(), logger, {}, SlackSettings(team_id="TADMIN"))

    logger.warning.assert_called_once_with(warning)
    factory.assert_called_once_with("T_ADMIN")
    factory.return_value.chat_postEphemeral.assert_called_once()
    assert factory.return_value.chat_postEphemeral.call_args.kwargs["channel"] == "C_ADMIN"
    assert factory.return_value.chat_postEphemeral.call_args.kwargs["user"] == "U_ADMIN"
    assert "requester-token" not in str(factory.return_value.chat_postEphemeral.call_args)
    for write in writes:
        write.assert_not_called()


def test_approve_failure_feedback_skips_missing_channel_or_user(monkeypatch):
    monkeypatch.setattr(connect, "_get_requester_slack_space", MagicMock(return_value=None))
    factory = MagicMock()
    monkeypatch.setattr(connect, "slack_client_for_team", factory)
    monkeypatch.setenv("ADMIN_TEAM_ID", "T_ADMIN")
    body = {"message": {"metadata": {"event_payload": {"team_id": "TREQUESTER"}}}}

    connect.handle_approve_connection(body, MagicMock(), MagicMock(), {}, SlackSettings(team_id="TADMIN"))

    factory.assert_not_called()


def test_approve_unlinked_requester_does_not_connect_workspace(monkeypatch):
    from utilities.helper_functions import UnlinkedSlackIdentityError

    requester_space = SimpleNamespace(bot_token="test-token", settings={"team_id": "TREQUESTER", "org_id": 1}, id=12)
    monkeypatch.setattr(connect, "_get_requester_slack_space", lambda team: requester_space)
    db_manager = MagicMock()
    db_manager.get.return_value = SimpleNamespace(id=7)
    monkeypatch.setattr(connect, "DbManager", db_manager)
    get_user = MagicMock(side_effect=UnlinkedSlackIdentityError())
    monkeypatch.setattr(connect, "get_user", get_user)
    client_factory = MagicMock()
    monkeypatch.setattr(connect, "slack_client_for_team", client_factory)
    body = {
        "message": {"metadata": {"event_payload": {"team_id": "TREQUESTER", "user_id": "U_REQUESTER", "region_id": 7}}}
    }

    with pytest.raises(UnlinkedSlackIdentityError):
        connect.handle_approve_connection(body, MagicMock(), MagicMock(), {}, SlackSettings(team_id="TADMIN"))

    assert get_user.call_args.args[0] == "U_REQUESTER"
    assert get_user.call_args.args[1].org_id == 7
    assert get_user.call_args.args[1].team_id == "TREQUESTER"
    assert get_user.call_args.args[2] is client_factory.return_value
    db_manager.create_or_ignore.assert_not_called()
    db_manager.update_records.assert_not_called()
    client_factory.return_value.chat_postMessage.assert_not_called()


def test_approve_without_installed_requester_client_notifies_admin_and_does_not_write(monkeypatch):
    requester_space = SimpleNamespace(settings={"team_id": "TREQUESTER", "org_id": 1}, id=12)
    monkeypatch.setattr(connect, "_get_requester_slack_space", MagicMock(return_value=requester_space))
    monkeypatch.setattr(connect, "slack_client_for_team", MagicMock(return_value=None))
    notify = MagicMock()
    monkeypatch.setattr(connect, "_notify_admin_request_unverified", notify)
    db_manager = MagicMock()
    monkeypatch.setattr(connect, "DbManager", db_manager)
    logger = MagicMock()
    body = {"message": {"metadata": {"event_payload": {"team_id": "TREQUESTER", "region_id": 7}}}}

    connect.handle_approve_connection(body, MagicMock(), logger, {}, SlackSettings(team_id="TADMIN"))

    notify.assert_called_once()
    logger.warning.assert_called_once_with("Unable to resolve requester workspace credentials for connection approval.")
    db_manager.create_or_ignore.assert_not_called()
    db_manager.update_records.assert_not_called()


def _approval_body():
    return {
        "user": {"id": "U_ADMIN"},
        "container": {"channel_id": "C_ADMIN", "message_ts": "123.456"},
        "message": {
            "metadata": {
                "event_payload": {
                    "team_id": "TREQUESTER",
                    "user_id": "U_REQUESTER",
                    "region_id": 7,
                    "region_name": "Region 7",
                    "migration_date": "2026-10-23",
                }
            }
        },
    }


F3_USER_IDS = {("TADMIN", "U_ADMIN"): 11, ("TREQUESTER", "U_REQUESTER"): 22}


def _get_user_by_workspace(slack_user_id, region_record, client, logger):
    """Each person is linked only in their own workspace, so a lookup in the wrong one fails."""
    return SimpleNamespace(
        user_id=F3_USER_IDS[(region_record.team_id, slack_user_id)], user_name=f"Synthetic {slack_user_id}"
    )


def _patch_approval_flow(monkeypatch, requester_client):
    requester_space = SimpleNamespace(settings={"team_id": "TREQUESTER", "org_id": 1}, id=12)
    monkeypatch.setattr(connect, "_get_requester_slack_space", lambda team: requester_space)
    monkeypatch.setattr(connect.DbManager, "get", MagicMock(return_value=SimpleNamespace(id=7)))
    monkeypatch.setattr(connect.DbManager, "create_or_ignore", MagicMock())
    monkeypatch.setattr(connect.DbManager, "update_records", MagicMock())
    monkeypatch.setattr(connect, "get_user", _get_user_by_workspace)
    monkeypatch.setattr(connect, "get_f3_api_client", MagicMock())
    monkeypatch.setattr(connect, "update_local_region_records", MagicMock())
    clients = {"TREQUESTER": requester_client}
    return clients


def test_admin_notification_uses_admin_team_client(monkeypatch):
    monkeypatch.setattr(connect.DbManager, "find_first_record", _org_42_named("Region 42"))
    monkeypatch.setattr(connect, "LOCAL_DEVELOPMENT", False)
    monkeypatch.setenv("ADMIN_TEAM_ID", "T_ADMIN")
    monkeypatch.setenv("ADMIN_CHANNEL_ID", "C_ADMIN_POSTS")
    admin_client = MagicMock()
    requester_client = MagicMock()
    clients = {"T_ADMIN": admin_client, "TREQUESTER": requester_client}
    monkeypatch.setattr(connect, "slack_client_for_team", lambda team_id, **kw: clients.get(team_id))
    client = MagicMock()
    client.users_info.return_value = {"user": {"profile": {"display_name": "Pax"}}}
    body = {
        "team": {"id": "TREQUESTER", "domain": "requester"},
        "user": {"id": "U_REQUESTER"},
        "view": {
            "id": "V_CURRENT",
            "previous_view_id": "V_PREVIOUS",
            "state": {
                "values": {
                    connect.SELECT_REGION: {
                        connect.SELECT_REGION: {
                            "type": "external_select",
                            "selected_option": {"value": "42", "text": {"type": "plain_text", "text": "Region 42"}},
                        }
                    },
                    connect.MIGRATION_DATE: {
                        connect.MIGRATION_DATE: {"type": "datepicker", "selected_date": "2026-10-23"}
                    },
                }
            },
        },
    }

    connect.handle_existing_region_selection(
        body, client, MagicMock(), {}, SlackSettings(team_id="TREQUESTER", bot_token="x")
    )

    admin_client.chat_postMessage.assert_called_once()
    assert admin_client.chat_postMessage.call_args.kwargs["channel"] == "C_ADMIN_POSTS"
    requester_client.chat_postMessage.assert_not_called()


def test_a_request_for_a_region_that_is_gone_still_reaches_the_admins(monkeypatch):
    monkeypatch.setattr(connect, "LOCAL_DEVELOPMENT", False)
    monkeypatch.setattr(connect.DbManager, "find_first_record", _org_42_named("Region 42"))
    monkeypatch.setenv("ADMIN_TEAM_ID", "T_ADMIN")
    monkeypatch.setenv("ADMIN_CHANNEL_ID", "C_ADMIN_POSTS")
    admin_client = MagicMock()
    monkeypatch.setattr(connect, "slack_client_for_team", lambda team_id: admin_client)
    client = MagicMock()
    client.users_info.return_value = {"user": {"profile": {"display_name": "Pax"}}}
    option = {"value": "41", "text": {"type": "plain_text", "text": "Gone region"}}
    values = {
        connect.SELECT_REGION: {connect.SELECT_REGION: {"type": "external_select", "selected_option": option}},
        connect.MIGRATION_DATE: {connect.MIGRATION_DATE: {"type": "datepicker", "selected_date": "2026-10-23"}},
    }
    body = {
        "team": {"id": "TREQUESTER", "domain": "requester"},
        "user": {"id": "U_REQUESTER"},
        "view": {"id": "V_CURRENT", "previous_view_id": "V_PREVIOUS", "state": {"values": values}},
    }

    connect.handle_existing_region_selection(
        body, client, MagicMock(), {}, SlackSettings(team_id="TREQUESTER", bot_token="x")
    )

    payload = admin_client.chat_postMessage.call_args.kwargs["metadata"]["event_payload"]
    assert (payload["region_id"], payload["region_name"]) == ("41", "Gone region")


def test_admin_team_unset_skips_and_logs(monkeypatch):
    monkeypatch.setattr(connect.DbManager, "find_first_record", _org_42_named("Region 42"))
    monkeypatch.setattr(connect, "LOCAL_DEVELOPMENT", False)
    monkeypatch.delenv("ADMIN_TEAM_ID", raising=False)
    monkeypatch.setenv("ADMIN_CHANNEL_ID", "C_ADMIN_POSTS")
    factory = MagicMock()
    monkeypatch.setattr(connect, "slack_client_for_team", factory)
    logger = MagicMock()
    client = MagicMock()
    client.users_info.return_value = {"user": {"profile": {"display_name": "Pax"}}}
    body = {
        "team": {"id": "TREQUESTER", "domain": "requester"},
        "user": {"id": "U_REQUESTER"},
        "view": {
            "id": "V_CURRENT",
            "previous_view_id": "V_PREVIOUS",
            "state": {
                "values": {
                    connect.SELECT_REGION: {
                        connect.SELECT_REGION: {
                            "type": "external_select",
                            "selected_option": {"value": "42", "text": {"type": "plain_text", "text": "Region 42"}},
                        }
                    },
                    connect.MIGRATION_DATE: {
                        connect.MIGRATION_DATE: {"type": "datepicker", "selected_date": "2026-10-23"}
                    },
                }
            },
        },
    }

    connect.handle_existing_region_selection(
        body, client, logger, {}, SlackSettings(team_id="TREQUESTER", bot_token="x")
    )

    factory.assert_not_called()
    logger.warning.assert_called_once_with(
        "slack.token.admin_team_missing",
        extra={"json_fields": {"event": "slack.token.admin_team_missing", "reason": "unset"}},
    )
    client.views_update.assert_called_once()


def test_admin_team_without_token_logs_no_token(monkeypatch):
    monkeypatch.setenv("ADMIN_TEAM_ID", "T_ADMIN")
    monkeypatch.setattr(connect, "slack_client_for_team", lambda team_id, **kw: None)
    logger = MagicMock()

    assert connect._admin_client(logger) is None

    logger.warning.assert_called_once_with(
        "slack.token.admin_team_missing",
        extra={"json_fields": {"event": "slack.token.admin_team_missing", "reason": "no_token", "team_id": "T_ADMIN"}},
    )


def test_approved_admin_message_update_uses_admin_team_client(monkeypatch):
    requester_client = MagicMock()
    _patch_approval_flow(monkeypatch, requester_client)
    admin_client = MagicMock()
    clients = {"T_ADMIN": admin_client, "TREQUESTER": requester_client}
    monkeypatch.setattr(connect, "slack_client_for_team", lambda team_id, **kw: clients.get(team_id))
    monkeypatch.setenv("ADMIN_TEAM_ID", "T_ADMIN")

    connect.handle_approve_connection(_approval_body(), MagicMock(), MagicMock(), {}, SlackSettings(team_id="TADMIN"))

    admin_client.chat_update.assert_called_once()
    assert admin_client.chat_update.call_args.kwargs["channel"] == "C_ADMIN"
    assert admin_client.chat_update.call_args.kwargs["ts"] == "123.456"
    requester_client.chat_update.assert_not_called()


def test_approved_admin_team_unset_skips_message_update(monkeypatch):
    requester_client = MagicMock()
    _patch_approval_flow(monkeypatch, requester_client)
    monkeypatch.setattr(
        connect, "slack_client_for_team", lambda team_id, **kw: requester_client if team_id == "TREQUESTER" else None
    )
    monkeypatch.delenv("ADMIN_TEAM_ID", raising=False)
    update_local = connect.update_local_region_records

    connect.handle_approve_connection(_approval_body(), MagicMock(), MagicMock(), {}, SlackSettings(team_id="TADMIN"))

    requester_client.chat_update.assert_not_called()
    update_local.assert_called_once()


def _approve(monkeypatch, *, api_error=None, acts_for_users=True):
    """Runs an approval and returns what each step was called with, plus one log of the order they ran in."""
    requester_client, admin_client, callback_client = MagicMock(), MagicMock(), MagicMock()
    _patch_approval_flow(monkeypatch, requester_client)
    clients = {"T_ADMIN": admin_client, "TREQUESTER": requester_client}
    monkeypatch.setattr(connect, "slack_client_for_team", lambda team_id, **kw: clients.get(team_id))
    monkeypatch.setenv("ADMIN_TEAM_ID", "T_ADMIN")
    api = MagicMock(acts_for_users=acts_for_users)
    api.patch.side_effect = api_error
    monkeypatch.setattr(connect, "get_f3_api_client", lambda: api)
    steps = MagicMock()
    steps.attach_mock(api.patch, "grant")
    steps.attach_mock(connect.DbManager.create_or_ignore, "connect")
    steps.attach_mock(connect.DbManager.update_records, "save_settings")
    run = SimpleNamespace(
        api=api,
        steps=steps,
        requester_client=requester_client,
        admin_client=admin_client,
        client=callback_client,
        logger=MagicMock(),
    )
    run.handle = lambda: connect.handle_approve_connection(
        _approval_body(), callback_client, run.logger, {}, SlackSettings(team_id="TADMIN")
    )
    return run


def _assert_nothing_connected(run):
    assert [name for name, *_ in run.steps.mock_calls] == ["grant"]
    run.requester_client.chat_postMessage.assert_not_called()
    run.admin_client.chat_update.assert_not_called()


def test_approval_makes_the_requester_an_admin_as_the_approver_then_connects(monkeypatch):
    run = _approve(monkeypatch)

    run.handle()

    assert [name for name, *_ in run.steps.mock_calls] == ["grant", "connect", "save_settings"]
    run.api.patch.assert_called_once_with(
        "/v1/org/region/7",
        json={"admins": {"managedUserIds": [22], "adminUserIds": [22]}},
        acting_user_id=11,
    )
    model, [link] = connect.DbManager.create_or_ignore.call_args.args
    assert model is connect.Org_x_SlackSpace
    assert (link.org_id, link.slack_space_id) == (7, 12)


@pytest.mark.parametrize(
    "error, inactive, expected",
    [
        (F3ApiAuthError(401, '{"code": "UNAUTHORIZED"}'), [], connect.APPROVER_NOT_ADMIN),
        (F3ApiAuthError(401, '{"code": "ACTING_USER_INVALID"}'), [], connect.APPROVER_INACTIVE),
        (F3ApiError(400, '{"code": "BAD_REQUEST"}'), ["Synthetic"], connect.REQUESTER_INACTIVE),
        (F3ApiError(409, '{"code": "CONFLICT"}'), [], connect.APPROVAL_CONFLICT),
    ],
)
def test_a_refused_grant_tells_the_approver_why_and_connects_nothing(monkeypatch, error, inactive, expected):
    run = _approve(monkeypatch, api_error=error)
    monkeypatch.setattr(connect, "inactive_user_names", lambda users: inactive)

    run.handle()

    _assert_nothing_connected(run)
    message = run.client.chat_postMessage.call_args.kwargs
    assert (message["channel"], message["text"]) == ("U_ADMIN", expected)
    [line] = [call.args[0] for call in run.logger.warning.call_args_list]
    assert line.startswith(f"slackbot.region_connection.approval_refused status={error.status_code} code=")
    assert line.endswith("region_id=7")


@pytest.mark.parametrize(
    "error, acts_for_users",
    [
        (F3ApiError(500, ""), True),
        (F3ApiError(0, "timed out"), True),
        (F3ApiError(400, '{"code": "BAD_REQUEST"}'), True),
        (F3ApiAuthError(401, '{"code": "ACTING_USER_NOT_ALLOWED"}'), True),
        (F3ApiAuthError(401, '{"code": "UNAUTHORIZED"}'), False),
    ],
)
def test_a_fault_while_granting_is_raised_and_connects_nothing(monkeypatch, error, acts_for_users):
    run = _approve(monkeypatch, api_error=error, acts_for_users=acts_for_users)
    monkeypatch.setattr(connect, "inactive_user_names", lambda users: [])

    with pytest.raises(F3ApiError) as raised:
        run.handle()

    assert raised.value is error
    _assert_nothing_connected(run)


def _select_region_locally(monkeypatch, api_error=None, admins=()):
    monkeypatch.setattr(connect, "LOCAL_DEVELOPMENT", True)
    client = MagicMock()
    _patch_approval_flow(monkeypatch, client)
    monkeypatch.setattr(connect, "slack_client_for_team", lambda team_id, **kw: client)
    monkeypatch.delenv("ADMIN_TEAM_ID", raising=False)
    monkeypatch.setattr(connect.DbManager, "find_first_record", _org_42_named("Region 42"))
    monkeypatch.setattr(connect.DbManager, "get", MagicMock(return_value=SimpleNamespace(id=42)))
    api = MagicMock()
    api.post.side_effect = api_error
    monkeypatch.setattr(connect, "get_admin_users", lambda org_id, team_id: list(admins))
    monkeypatch.setattr(connect, "get_f3_api_client", lambda: api)
    steps = MagicMock()
    steps.attach_mock(connect.DbManager.create_or_ignore, "connect")
    steps.attach_mock(connect.DbManager.update_records, "save_settings")
    steps.attach_mock(api.post, "claim")
    body = {
        "team": {"id": "TREQUESTER", "domain": "synthetic"},
        "user": {"id": "U_REQUESTER"},
        "view": {
            "id": "V2",
            "previous_view_id": "V1",
            "state": {
                "values": {
                    connect.SELECT_REGION: {
                        connect.SELECT_REGION: {
                            "type": "external_select",
                            "selected_option": {"text": {"type": "plain_text", "text": "Region 42"}, "value": "42"},
                        }
                    },
                    connect.MIGRATION_DATE: {
                        connect.MIGRATION_DATE: {"type": "datepicker", "selected_date": "2026-10-23"}
                    },
                }
            },
        },
    }
    connect.handle_existing_region_selection(body, client, MagicMock(), {}, SlackSettings(team_id="TREQUESTER"))
    return steps, api, client


def test_local_development_connects_then_makes_the_requester_the_first_admin(monkeypatch):
    steps, api, client = _select_region_locally(monkeypatch)

    assert [name for name, *_ in steps.mock_calls] == ["connect", "save_settings", "claim"]
    api.post.assert_called_once_with("/v1/org/region/42/first-admin", json={}, acting_user_id=22)
    api.patch.assert_not_called()
    assert "automatically approved" in str(client.views_update.call_args.kwargs["view"].to_dict())


def test_local_development_still_connects_a_region_that_has_an_admin(monkeypatch):
    _, _, client = _select_region_locally(
        monkeypatch, api_error=F3ApiError(409, '{"code": "CONFLICT"}'), admins=[MagicMock()]
    )

    assert "automatically approved" in str(client.views_update.call_args.kwargs["view"].to_dict())


@pytest.mark.parametrize(
    "error, admins",
    [(F3ApiError(409, '{"code": "CONFLICT"}'), []), (F3ApiError(500, ""), []), (F3ApiError(500, ""), ["someone"])],
)
def test_local_development_reports_a_failed_claim(monkeypatch, error, admins):
    with pytest.raises(F3ApiError) as raised:
        _select_region_locally(monkeypatch, api_error=error, admins=admins)
    assert raised.value is error
    connect.update_local_region_records.assert_called_once_with()
