"""A failure caught inside a scheduled job or one of its buttons is logged as a fixed event with IDs only.

Each test makes the job's Slack or database call raise an error whose message, request and response carry
synthetic sensitive markers, then checks that none of them reached the output and that the job carried on
as before.
"""

import json
import logging
from datetime import datetime
from http.client import IncompleteRead
from types import SimpleNamespace
from unittest.mock import MagicMock, call
from urllib.error import URLError

import pytest
import requests

from infrastructure.api_client.exceptions import F3ApiError
from scripts import auto_preblast_send, backblast_reminders, home_region_nudge, preblast_reminders, q_lineups
from tests import log_privacy
from utilities.database.orm import SlackSettings
from utilities.helper_functions import current_date_cst

ERRORS = [log_privacy.slack_error, log_privacy.database_error, lambda: RuntimeError(log_privacy.SENSITIVE_TEXT)]


def _reminder(event_id: int, slack_user_id: str):
    return SimpleNamespace(
        event=SimpleNamespace(id=event_id, start_date=current_date_cst(), meta={}, series_exception=None),
        event_type=SimpleNamespace(name="Bootcamp"),
        org=SimpleNamespace(name="AO"),
        parent_org=SimpleNamespace(name="Region"),
        q_name="Synthetic Member Name",
        q_avatar_url=None,
        slack_avatar_url=None,
        slack_user_id=slack_user_id,
        slack_settings=SlackSettings(team_id="T123"),
    )


@pytest.mark.parametrize("make_error", ERRORS)
@pytest.mark.parametrize(
    "module,list_class,send,event",
    [
        (
            backblast_reminders,
            "BackblastList",
            backblast_reminders.send_backblast_reminders,
            "slack.backblast_reminders.dm_failed",
        ),
        (
            preblast_reminders,
            "PreblastList",
            preblast_reminders.send_preblast_reminders,
            "slack.preblast_reminders.dm_failed",
        ),
    ],
)
def test_failed_reminder_dm_logs_privately_and_reminds_the_next_q(
    monkeypatch, caplog, capsys, module, list_class, send, event, make_error
):
    items = [_reminder(11, "U_SYNTHETIC_FIRST"), _reminder(12, "U_SYNTHETIC_NEXT")]

    def pull_data(self, *args, **kwargs):
        self.items = items

    monkeypatch.setattr(getattr(module, list_class), "pull_data", pull_data)
    monkeypatch.setattr(module, "datetime", SimpleNamespace(now=lambda tz: datetime(2026, 9, 1, 10)))
    client = MagicMock()
    client.chat_postMessage.side_effect = [make_error(), {"ok": True}]
    monkeypatch.setattr(module, "slack_client_for_team", lambda *args, **kwargs: client)

    send(force=True)

    output = log_privacy.assert_private(caplog, capsys)
    assert "U_SYNTHETIC_FIRST" not in output
    (record,) = log_privacy.error_events(caplog, event)
    assert record.json_fields["team_id"] == "T123"
    assert record.json_fields["event_id"] == 11
    assert [call.kwargs["channel"] for call in client.chat_postMessage.call_args_list] == [
        "U_SYNTHETIC_FIRST",
        "U_SYNTHETIC_NEXT",
    ]


def _dismiss_body():
    return {"actions": [{"value": "55"}], "channel": {"id": "D123"}, "message": {"ts": "1700000000.000100"}}


def test_failed_backblast_dismiss_lookup_logs_privately_and_changes_nothing(monkeypatch, caplog, capsys):
    db = backblast_reminders.DbManager
    monkeypatch.setattr(db, "get", MagicMock(side_effect=log_privacy.database_error()))
    update = MagicMock()
    monkeypatch.setattr(db, "update_record", update)
    client = MagicMock()

    backblast_reminders.handle_backblast_reminder_dismiss(
        _dismiss_body(), client, logging.getLogger("tests.dismiss"), {}, SlackSettings(team_id="T123")
    )

    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.backblast_reminders.event_lookup_failed")
    assert record.json_fields["event_id"] == "55"
    update.assert_not_called()
    client.chat_update.assert_not_called()


def test_failed_backblast_dismiss_message_update_logs_privately_and_keeps_dismissal(monkeypatch, caplog, capsys):
    db = backblast_reminders.DbManager
    monkeypatch.setattr(db, "get", lambda cls, event_id: SimpleNamespace(meta={"other": 1}))
    update = MagicMock()
    monkeypatch.setattr(db, "update_record", update)
    client = MagicMock()
    client.chat_update.side_effect = log_privacy.slack_error("message_not_found")

    backblast_reminders.handle_backblast_reminder_dismiss(
        _dismiss_body(), client, logging.getLogger("tests.dismiss"), {}, SlackSettings(team_id="T123")
    )

    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.backblast_reminders.dismiss_update_failed")
    assert record.json_fields["event_id"] == "55"
    assert record.json_fields["slack_error"] == "message_not_found"
    update.assert_called_once()
    assert update.call_args.args[2] == {
        backblast_reminders.EventInstance.meta: {"other": 1, "backblast_reminder_dismissed": True}
    }


@pytest.fixture
def lineup(monkeypatch):
    """`send_q_lineup_message` for one region posting to C123, returning (client, org, record_post, send)."""
    client = MagicMock()
    monkeypatch.setattr(q_lineups, "slack_client_for_team", lambda *args, **kwargs: client)
    record_post = MagicMock()
    monkeypatch.setattr(q_lineups, "_record_lineup_post", record_post)
    org = SimpleNamespace(id=21, name="Region", meta={})
    settings = SlackSettings(team_id="T123", send_q_lineups_method="yes_for_all", send_q_lineups_channel="C123")
    return client, org, record_post, lambda: q_lineups.send_q_lineup_message(org, [], settings)


@pytest.mark.parametrize("code", ["not_in_channel", "channel_not_found"])
def test_failed_lineup_send_logs_privately_then_joins_and_resends(lineup, caplog, capsys, code):
    client, org, record_post, send = lineup
    client.chat_postMessage.side_effect = [log_privacy.slack_error(code), {"ts": "1700000000.000200"}]

    assert send() is True

    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed_retrying", level=logging.WARNING)
    assert (record.json_fields["team_id"], record.json_fields["org_id"]) == ("T123", 21)
    assert not log_privacy.error_events(caplog, "slack.q_lineups.send_failed_retrying")
    assert not log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    client.conversations_join.assert_called_once_with(channel="C123")
    record_post.assert_called_once()
    (org_id, settings, channel_id, slack_ts) = record_post.call_args.args[:4]
    assert (org_id, settings.team_id, channel_id, slack_ts) == (21, "T123", "C123", "1700000000.000200")


@pytest.mark.parametrize(
    "make_error",
    [
        lambda: TimeoutError("timed out"),
        lambda: ConnectionError("reset"),
        lambda: URLError("reset"),
        lambda: IncompleteRead(b"partial"),
        lambda: requests.Timeout("timed out"),
        lambda: requests.ConnectionError("reset"),
    ],
)
def test_lineup_post_whose_reply_is_lost_is_not_sent_again(lineup, caplog, capsys, make_error):
    """Sending the new post a second time after a lost reply leaves this red."""
    client, org, record_post, send = lineup
    client.chat_postMessage.side_effect = [make_error(), {"ts": "1700000000.000200"}]

    assert send() is False

    log_privacy.assert_private(caplog, capsys)
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    assert (failed.json_fields["team_id"], failed.json_fields["org_id"]) == ("T123", 21)
    assert failed.json_fields["error_type"] == type(make_error()).__name__
    assert not log_privacy.error_events(caplog, "slack.q_lineups.send_failed_retrying")
    client.conversations_join.assert_not_called()
    assert client.chat_postMessage.call_count == 1
    record_post.assert_not_called()


@pytest.mark.parametrize("make_error", [lambda: TimeoutError("timed out"), lambda: IncompleteRead(b"partial")])
def test_lineup_update_whose_reply_is_lost_is_retried_once(lineup, caplog, capsys, make_error):
    """An update targets a message that already exists, so one retry still delivers that lineup."""
    client, org, record_post, _send = lineup
    client.chat_update.side_effect = [make_error(), {"ok": True}]
    settings = SlackSettings(team_id="T123", send_q_lineups_method="yes_for_all", send_q_lineups_channel="C123")

    assert (
        q_lineups.send_q_lineup_message(org, [], settings, update_channel_id="C123", update_ts="1700000000.000100")
        is True
    )

    log_privacy.assert_private(caplog, capsys)
    assert client.chat_update.call_count == 2
    client.chat_postMessage.assert_not_called()
    record_post.assert_not_called()


@pytest.mark.parametrize("make_error", [log_privacy.database_error, lambda: RuntimeError(log_privacy.SENSITIVE_TEXT)])
def test_lineup_send_error_that_is_not_from_slack_raises_without_a_resend(lineup, make_error):
    client, org, record_post, send = lineup
    client.chat_postMessage.side_effect = make_error()

    with pytest.raises(type(client.chat_postMessage.side_effect)):
        send()

    assert client.chat_postMessage.call_count == 1
    client.conversations_join.assert_not_called()
    record_post.assert_not_called()


def test_failed_lineup_resend_logs_privately_and_stops(lineup, caplog, capsys):
    client, org, record_post, send = lineup
    client.chat_postMessage.side_effect = [
        log_privacy.slack_error("not_in_channel"),
        log_privacy.slack_error("channel_not_found"),
    ]

    assert send() is False

    log_privacy.assert_private(caplog, capsys)
    (retrying,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed_retrying", level=logging.WARNING)
    assert retrying.json_fields["slack_error"] == "not_in_channel"
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    assert (failed.json_fields["org_id"], failed.json_fields["slack_error"]) == (21, "channel_not_found")
    assert client.chat_postMessage.call_count == 2
    record_post.assert_not_called()


def test_lineup_whose_ts_cannot_be_saved_is_posted_once_and_logged(lineup, caplog, capsys):
    client, org, record_post, send = lineup
    client.chat_postMessage.return_value = {"ts": "1700000000.000200"}
    record_post.side_effect = log_privacy.database_error()

    send()

    log_privacy.assert_private(caplog, capsys)
    client.chat_postMessage.assert_called_once()
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.record_ts_failed")
    assert (failed.json_fields["org_id"], failed.json_fields["error_type"]) == (21, "StatementError")
    assert not log_privacy.error_events(caplog, "slack.q_lineups.send_failed_retrying", level=logging.WARNING)


JOIN_REFUSED = "method_not_supported_for_channel_type"


def test_failed_lineup_channel_join_logs_slack_error_and_stops(lineup, caplog, capsys):
    client, org, record_post, send = lineup
    client.chat_postMessage.side_effect = log_privacy.slack_error("not_in_channel")
    client.conversations_join.side_effect = log_privacy.slack_error(JOIN_REFUSED)

    assert send() is False

    log_privacy.assert_private(caplog, capsys)
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    assert failed.json_fields["slack_error"] == JOIN_REFUSED
    assert failed.json_fields["slack_method"] == "conversations.join"
    assert failed.json_fields["channel_id"] == "C123"
    assert (failed.json_fields["team_id"], failed.json_fields["org_id"]) == ("T123", 21)
    assert client.chat_postMessage.call_count == 1
    record_post.assert_not_called()


def test_lineup_run_records_a_region_whose_channel_cannot_be_joined_and_sends_the_next(monkeypatch, caplog, capsys):
    spaces = [
        SimpleNamespace(
            settings={
                "team_id": team_id,
                "org_id": org_id,
                "send_q_lineups": True,
                "send_q_lineups_method": "yes_for_all",
                "send_q_lineups_channel": f"C{org_id}",
            }
        )
        for team_id, org_id in (("T1", 1), ("T2", 2))
    ]
    db = q_lineups.DbManager
    monkeypatch.setattr(db, "find_records", lambda *args, **kwargs: spaces)
    monkeypatch.setattr(db, "get", lambda cls, org_id: SimpleNamespace(id=org_id, name="Region", meta={}))
    monkeypatch.setattr(db, "update_record", MagicMock())
    monkeypatch.setattr(q_lineups.PreblastList, "pull_data", lambda self, *args, **kwargs: None)
    monkeypatch.setattr(q_lineups, "_record_lineup_post", MagicMock())
    client = MagicMock()

    def post(channel, **kwargs):
        if channel == "C1":
            raise log_privacy.slack_error("not_in_channel")
        return {"ts": "1700000000.000300"}

    client.chat_postMessage.side_effect = post
    client.conversations_join.side_effect = log_privacy.slack_error(JOIN_REFUSED)
    monkeypatch.setattr(q_lineups, "slack_client_for_team", lambda *args, **kwargs: client)

    with pytest.raises(RuntimeError, match="skipped for 1 workspace"):
        q_lineups.send_lineups(force=True)

    log_privacy.assert_private(caplog, capsys)
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    assert (failed.json_fields["team_id"], failed.json_fields["org_id"]) == ("T1", 1)
    assert failed.json_fields["slack_error"] == JOIN_REFUSED
    assert [call.kwargs["channel"] for call in client.chat_postMessage.call_args_list] == ["C1", "C2"]


def test_lineup_run_records_a_region_whose_post_times_out_and_sends_the_next(monkeypatch, caplog, capsys):
    """A lost reply on a new post is logged with the region ids and does not stop the next region."""
    spaces = [
        SimpleNamespace(
            settings={
                "team_id": team_id,
                "org_id": org_id,
                "send_q_lineups": True,
                "send_q_lineups_method": "yes_for_all",
                "send_q_lineups_channel": f"C{org_id}",
            }
        )
        for team_id, org_id in (("T1", 1), ("T2", 2))
    ]
    db = q_lineups.DbManager
    monkeypatch.setattr(db, "find_records", lambda *args, **kwargs: spaces)
    monkeypatch.setattr(db, "get", lambda cls, org_id: SimpleNamespace(id=org_id, name="Region", meta={}))
    monkeypatch.setattr(db, "update_record", MagicMock())
    monkeypatch.setattr(q_lineups.PreblastList, "pull_data", lambda self, *args, **kwargs: None)
    monkeypatch.setattr(q_lineups, "_record_lineup_post", MagicMock())
    client = MagicMock()

    def post(channel, **kwargs):
        if channel == "C1":
            raise TimeoutError("timed out")
        return {"ts": "1700000000.000300"}

    client.chat_postMessage.side_effect = post
    monkeypatch.setattr(q_lineups, "slack_client_for_team", lambda *args, **kwargs: client)

    with pytest.raises(RuntimeError, match="skipped for 1 workspace"):
        q_lineups.send_lineups(force=True)

    log_privacy.assert_private(caplog, capsys)
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    assert (failed.json_fields["team_id"], failed.json_fields["org_id"]) == ("T1", 1)
    assert failed.json_fields["error_type"] == "TimeoutError"
    assert not log_privacy.error_events(caplog, "slack.q_lineups.region_send_failed")
    assert [call.kwargs["channel"] for call in client.chat_postMessage.call_args_list] == ["C1", "C2"]
    client.conversations_join.assert_not_called()


def test_lineup_send_does_not_let_the_sdk_retry_a_lost_reply(monkeypatch):
    """The SDK's connection retry would post a second lineup after a lost reply."""
    seen = {}

    def capture(team_id, **kwargs):
        seen["kwargs"] = kwargs
        client = MagicMock()
        client.chat_postMessage.return_value = {"ts": "1700000000.000200"}
        return client

    monkeypatch.setattr(q_lineups, "slack_client_for_team", capture)
    monkeypatch.setattr(q_lineups, "_record_lineup_post", MagicMock())
    org = SimpleNamespace(id=21, name="Region", meta={})
    settings = SlackSettings(team_id="T123", send_q_lineups_method="yes_for_all", send_q_lineups_channel="C123")

    assert q_lineups.send_q_lineup_message(org, [], settings) is True
    assert seen["kwargs"]["retry_handlers"] == []


def _lineup_against_the_real_slack_client(monkeypatch, bodies):
    """`send_q_lineup_message` with the pinned SDK, whose HTTP call returns `bodies` in order."""
    from slack_sdk import WebClient

    calls = []
    remaining = iter(bodies)

    def fake_http(self, url, req):
        calls.append(url)
        return {"status": 200, "headers": {}, "body": next(remaining)}

    monkeypatch.setattr(WebClient, "_perform_urllib_http_request_internal", fake_http)

    def client_for_team(team_id, **kwargs):
        return WebClient(token="xoxb-synthetic-token", **kwargs)

    monkeypatch.setattr(q_lineups, "slack_client_for_team", client_for_team)
    monkeypatch.setattr(q_lineups, "_record_lineup_post", MagicMock())
    org = SimpleNamespace(id=21, name="Region", meta={})
    settings = SlackSettings(team_id="T123", send_q_lineups_method="yes_for_all", send_q_lineups_channel="C123")
    return calls, org, settings


@pytest.mark.parametrize("body", ['{"ok":true,"ts":', "<html>not json"])
def test_malformed_http_200_does_not_post_a_second_lineup(monkeypatch, caplog, capsys, body):
    """Reading a garbled HTTP 200 as a refusal, then joining and posting again, leaves this red."""
    calls, org, settings = _lineup_against_the_real_slack_client(monkeypatch, [body, '{"ok":true,"ts":"1.2"}'])

    assert q_lineups.send_q_lineup_message(org, [], settings) is False

    log_privacy.assert_private(caplog, capsys)
    assert calls == ["https://slack.com/api/chat.postMessage"]
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    assert failed.json_fields["slack_error"] == "unclassified"
    assert (failed.json_fields["team_id"], failed.json_fields["org_id"]) == ("T123", 21)
    assert not log_privacy.error_events(caplog, "slack.q_lineups.send_failed_retrying")


def test_malformed_http_200_on_an_update_is_retried_once(monkeypatch, caplog, capsys):
    """An update still targets the same message, so one retry after a garbled reply can finish it."""
    calls, org, settings = _lineup_against_the_real_slack_client(monkeypatch, ['{"ok":true,"ts":', '{"ok":true}'])

    assert (
        q_lineups.send_q_lineup_message(org, [], settings, update_channel_id="C123", update_ts="1700000000.000100")
        is True
    )

    log_privacy.assert_private(caplog, capsys)
    assert calls == ["https://slack.com/api/chat.update", "https://slack.com/api/chat.update"]


@pytest.mark.parametrize("code", ["internal_error", "fatal_error"])
def test_slack_server_error_does_not_post_a_second_lineup(monkeypatch, caplog, capsys, code):
    """Joining and posting again after internal_error or fatal_error leaves this red."""
    calls, org, settings = _lineup_against_the_real_slack_client(
        monkeypatch, [json.dumps({"ok": False, "error": code}), '{"ok":true,"ts":"1.2"}']
    )

    assert q_lineups.send_q_lineup_message(org, [], settings) is False

    log_privacy.assert_private(caplog, capsys)
    assert calls == ["https://slack.com/api/chat.postMessage"]
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    assert failed.json_fields["slack_error"] == code
    assert not log_privacy.error_events(caplog, "slack.q_lineups.send_failed_retrying")


@pytest.mark.parametrize("code", ["internal_error", "fatal_error"])
def test_slack_server_error_on_an_update_is_retried_once(monkeypatch, caplog, capsys, code):
    """An update of the same message is retried once, without joining the channel."""
    calls, org, settings = _lineup_against_the_real_slack_client(
        monkeypatch, [json.dumps({"ok": False, "error": code}), '{"ok":true}']
    )

    assert (
        q_lineups.send_q_lineup_message(org, [], settings, update_channel_id="C123", update_ts="1700000000.000100")
        is True
    )

    log_privacy.assert_private(caplog, capsys)
    assert calls == ["https://slack.com/api/chat.update", "https://slack.com/api/chat.update"]


def _lineup_against_raw_slack_bytes(monkeypatch, payloads):
    """The pinned SDK reads these response bodies itself, so a bad encoding fails inside the client."""
    from email.message import EmailMessage

    from slack_sdk import WebClient

    calls = []
    remaining = iter(payloads)

    def fake_urlopen(req, context=None, timeout=None):
        calls.append(req.full_url)
        headers = EmailMessage()
        headers["Content-Type"] = "application/json; charset=utf-8"

        class Response:
            code = 200

            def read(self):
                return next(remaining)

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        response = Response()
        response.headers = headers
        return response

    monkeypatch.setattr("slack_sdk.web.base_client.load_http_proxy_from_env", lambda logger: None)
    monkeypatch.setattr("slack_sdk.web.base_client.urlopen", fake_urlopen)

    def client_for_team(team_id, **kwargs):
        return WebClient(token="xoxb-synthetic-token", **kwargs)

    monkeypatch.setattr(q_lineups, "slack_client_for_team", client_for_team)
    monkeypatch.setattr(q_lineups, "_record_lineup_post", MagicMock())
    org = SimpleNamespace(id=21, name="Region", meta={})
    settings = SlackSettings(team_id="T123", send_q_lineups_method="yes_for_all", send_q_lineups_channel="C123")
    return calls, org, settings


# A truncated emoji: the last code unit is missing, so UTF-8 decoding fails.
_TRUNCATED_UTF8 = b'{"ok":true,"text":\xf0\x9f'


def test_truncated_utf8_reply_does_not_post_a_second_lineup(monkeypatch, caplog, capsys):
    """A decode failure on a new post is not a confirmed refusal and is not sent again."""
    calls, org, settings = _lineup_against_raw_slack_bytes(monkeypatch, [_TRUNCATED_UTF8, b'{"ok":true,"ts":"1.2"}'])

    assert q_lineups.send_q_lineup_message(org, [], settings) is False

    log_privacy.assert_private(caplog, capsys)
    assert calls == ["https://slack.com/api/chat.postMessage"]
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    assert failed.json_fields["error_type"] == "UnicodeDecodeError"
    assert "slack_error" not in failed.json_fields


def test_truncated_utf8_reply_on_an_update_is_retried_once(monkeypatch, caplog, capsys):
    """A decode failure while updating the same message is retried once."""
    calls, org, settings = _lineup_against_raw_slack_bytes(monkeypatch, [_TRUNCATED_UTF8, b'{"ok":true}'])

    assert (
        q_lineups.send_q_lineup_message(org, [], settings, update_channel_id="C123", update_ts="1700000000.000100")
        is True
    )

    log_privacy.assert_private(caplog, capsys)
    assert calls == ["https://slack.com/api/chat.update", "https://slack.com/api/chat.update"]


@pytest.fixture
def unjoinable_lineup_signup(monkeypatch):
    """A lineup signup whose refresh hits a channel the bot can't join; returns (client, create_record, click)."""
    org = MagicMock(id=21, parent_id=1, meta={})  # hashable, as the handler groups events by org in a set
    org.name = "AO"
    item = SimpleNamespace(
        event=SimpleNamespace(id=100, start_date=current_date_cst(), start_time="0530", series_exception=None),
        event_type=SimpleNamespace(name="Bootcamp"),
        org=org,
        q_name=None,
        q_user_id=None,
        slack_avatar_url=None,
        q_avatar_url=None,
    )

    def pull_data(self, *args, **kwargs):
        self.items = [item]

    monkeypatch.setattr(q_lineups.PreblastList, "pull_data", pull_data)
    monkeypatch.setattr(q_lineups, "get_user", lambda *args, **kwargs: SimpleNamespace(user_id=7))
    take_q = MagicMock()
    monkeypatch.setattr(q_lineups, "get_api_attendance_repository", lambda: SimpleNamespace(take_q=take_q))
    client = MagicMock()
    client.chat_update.side_effect = log_privacy.slack_error("not_in_channel")
    client.conversations_join.side_effect = log_privacy.slack_error(JOIN_REFUSED)
    monkeypatch.setattr(q_lineups, "slack_client_for_team", lambda *args, **kwargs: client)
    body = {
        "actions": [{"value": "100"}],
        "user": {"id": "U_SYNTHETIC_Q"},
        "channel": {"id": "C123"},
        "message": {
            "ts": "1700000000.000100",
            "metadata": {"event_payload": {"send_q_lineups_method": "yes_for_all"}},
        },
    }
    settings = SlackSettings(team_id="T123", send_q_lineups_method="yes_for_all", send_q_lineups_channel="C123")
    return (
        client,
        take_q,
        lambda: q_lineups.handle_lineup_signup(body, client, logging.getLogger("tests.signup"), {}, settings),
    )


def test_lineup_signup_is_kept_and_the_member_is_told_by_dm_when_the_lineup_channel_cannot_be_joined(
    unjoinable_lineup_signup, caplog, capsys
):
    client, take_q, click = unjoinable_lineup_signup

    click()

    log_privacy.assert_private(caplog, capsys)
    take_q.assert_called_once_with(100, 7)
    client.chat_update.assert_called_once()
    client.chat_postEphemeral.assert_not_called()
    client.chat_postMessage.assert_called_once_with(channel="U_SYNTHETIC_Q", text=q_lineups.LINEUP_NOT_REFRESHED_TEXT)
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    assert failed.json_fields["slack_error"] == JOIN_REFUSED
    assert failed.json_fields["team_id"] == "T123"


def test_yes_per_ao_lineup_failure_still_dms_and_keeps_the_signup(monkeypatch, caplog, capsys):
    """Removing the yes_per_ao `refreshed = send_q_lineup_message(...)` assignment leaves this red."""
    client, take_q, click = _signup(monkeypatch, method="yes_per_ao", q_name=None)

    click()

    log_privacy.assert_private(caplog, capsys)
    take_q.assert_called_once_with(100, 7)
    client.chat_postMessage.assert_called_once_with(channel="U_SYNTHETIC_Q", text=q_lineups.LINEUP_NOT_REFRESHED_TEXT)
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    assert failed.json_fields["slack_error"] == JOIN_REFUSED


def test_filled_event_refresh_failure_does_not_sign_up_or_send_the_success_dm(monkeypatch, caplog, capsys):
    """Dropping the `signed_up` guard would DM a member who was not signed up."""
    client, take_q, click = _signup(monkeypatch, method="yes_for_all", q_name="Synthetic Q")

    click()

    log_privacy.assert_private(caplog, capsys)
    take_q.assert_not_called()
    client.chat_postMessage.assert_not_called()
    client.chat_postEphemeral.assert_called_once()
    assert "already signed up" in client.chat_postEphemeral.call_args.kwargs["text"]


def test_failed_ao_lineup_send_counts_as_a_workspace_failure(monkeypatch, caplog, capsys):
    """A per-AO send that returns False has to land in failed_team_ids."""
    ao = SimpleNamespace(id=11, parent_id=1, name="AO", meta={"slack_channel_id": "C_AO"}, is_active=True)
    item = SimpleNamespace(
        event=SimpleNamespace(id=100, start_date=current_date_cst(), start_time="0530", series_exception=None),
        event_type=SimpleNamespace(name="Bootcamp"),
        org=ao,
        q_name=None,
        q_user_id=None,
        slack_avatar_url=None,
        q_avatar_url=None,
    )
    spaces = [
        SimpleNamespace(
            settings={
                "team_id": "T1",
                "org_id": 1,
                "send_q_lineups": True,
                "send_q_lineups_method": "yes_per_ao",
            }
        )
    ]

    def find_records(cls, filters):
        if cls is q_lineups.SlackSpace:
            return spaces
        if cls is q_lineups.Org:
            return [ao]
        raise AssertionError(cls)

    monkeypatch.setattr(q_lineups.DbManager, "find_records", find_records)

    def pull_data(self, *args, **kwargs):
        self.items = [item]

    monkeypatch.setattr(q_lineups.PreblastList, "pull_data", pull_data)
    client = MagicMock()
    client.chat_postMessage.side_effect = log_privacy.slack_error("not_in_channel")
    client.conversations_join.side_effect = log_privacy.slack_error(JOIN_REFUSED)
    monkeypatch.setattr(q_lineups, "slack_client_for_team", lambda *args, **kwargs: client)

    with pytest.raises(RuntimeError, match="skipped for 1 workspace"):
        q_lineups.send_lineups(force=True)

    log_privacy.assert_private(caplog, capsys)
    (failed,) = log_privacy.error_events(caplog, "slack.q_lineups.send_failed")
    assert (failed.json_fields["team_id"], failed.json_fields["org_id"]) == ("T1", 11)


def _signup(monkeypatch, method, q_name, *, refresh_fails=True):
    org = MagicMock(id=21, parent_id=1, meta={"slack_channel_id": "C_AO"} if method == "yes_per_ao" else {})
    org.name = "AO"
    item = SimpleNamespace(
        event=SimpleNamespace(id=100, start_date=current_date_cst(), start_time="0530", series_exception=None),
        event_type=SimpleNamespace(name="Bootcamp"),
        org=org,
        q_name=q_name,
        q_user_id=7 if q_name else None,
        slack_avatar_url=None,
        q_avatar_url=None,
    )

    def pull_data(self, *args, **kwargs):
        self.items = [item]

    monkeypatch.setattr(q_lineups.PreblastList, "pull_data", pull_data)
    monkeypatch.setattr(q_lineups, "get_user", lambda *args, **kwargs: SimpleNamespace(user_id=7))
    take_q = MagicMock()
    monkeypatch.setattr(q_lineups, "get_api_attendance_repository", lambda: SimpleNamespace(take_q=take_q))
    client = MagicMock()
    if refresh_fails:
        client.chat_update.side_effect = log_privacy.slack_error("not_in_channel")
        client.conversations_join.side_effect = log_privacy.slack_error(JOIN_REFUSED)
    else:
        client.chat_update.return_value = {"ok": True}
    monkeypatch.setattr(q_lineups, "slack_client_for_team", lambda *args, **kwargs: client)
    body = {
        "actions": [{"value": "100"}],
        "user": {"id": "U_SYNTHETIC_Q"},
        "channel": {"id": "C123"},
        "message": {
            "ts": "1700000000.000100",
            "metadata": {"event_payload": {"send_q_lineups_method": method}},
        },
    }
    settings = SlackSettings(team_id="T123", send_q_lineups_method=method, send_q_lineups_channel="C123")
    return (
        client,
        take_q,
        lambda: q_lineups.handle_lineup_signup(body, client, logging.getLogger("tests.signup"), {}, settings),
    )


@pytest.mark.parametrize("method", ["yes_per_ao", "yes_for_all"])
def test_lineup_signup_whose_refresh_succeeds_does_not_dm(monkeypatch, caplog, capsys, method):
    """A signup whose refresh succeeds keeps the write, sends no DM, and does not rewrite the message ts."""
    record_post = MagicMock()
    monkeypatch.setattr(q_lineups, "_record_lineup_post", record_post)
    update = MagicMock()
    monkeypatch.setattr(q_lineups.DbManager, "update_record", update)
    client, take_q, click = _signup(monkeypatch, method=method, q_name=None, refresh_fails=False)

    click()

    log_privacy.assert_private(caplog, capsys)
    take_q.assert_called_once()
    client.chat_update.assert_called_once()
    client.conversations_join.assert_not_called()
    client.chat_postMessage.assert_not_called()
    client.chat_postEphemeral.assert_not_called()
    record_post.assert_not_called()
    update.assert_not_called()


@pytest.mark.parametrize("method", ["yes_per_ao", "yes_for_all"])
def test_truncated_lineup_update_tells_the_member_their_signup_was_saved(monkeypatch, caplog, capsys, method):
    """Both update attempts cut off: the signup stands and the member gets the notice, not an error."""
    client, take_q, click = _signup(monkeypatch, method=method, q_name=None, refresh_fails=False)
    client.chat_update.side_effect = IncompleteRead(b"partial")

    click()

    log_privacy.assert_private(caplog, capsys)
    take_q.assert_called_once()
    assert client.chat_update.call_count == 2
    client.chat_postEphemeral.assert_not_called()
    client.chat_postMessage.assert_called_once_with(channel="U_SYNTHETIC_Q", text=q_lineups.LINEUP_NOT_REFRESHED_TEXT)


def test_losing_the_planned_q_race_is_not_told_they_are_signed_up(monkeypatch, caplog, capsys):
    """signed_up = True before the write DMs the loser when the refresh then fails."""
    client, take_q, click = _signup(monkeypatch, method="yes_for_all", q_name=None)
    take_q.side_effect = F3ApiError(409, "Event already has a Q assigned")

    click()

    log_privacy.assert_private(caplog, capsys)
    client.chat_postMessage.assert_not_called()
    assert client.chat_postEphemeral.call_args.kwargs["text"] == (
        "Sorry, someone else already signed up for this event."
    )


def test_failed_lineup_signup_dm_is_logged_and_the_signup_kept(unjoinable_lineup_signup, caplog, capsys):
    client, take_q, click = unjoinable_lineup_signup
    client.chat_postMessage.side_effect = log_privacy.slack_error("cannot_dm_bot")

    click()

    log_privacy.assert_private(caplog, capsys)
    take_q.assert_called_once()
    (notice,) = log_privacy.error_events(caplog, "slack.q_lineups.signup_notice_failed")
    assert (notice.json_fields["team_id"], notice.json_fields["event_id"]) == ("T123", 100)
    assert notice.json_fields["slack_error"] == "cannot_dm_bot"


@pytest.mark.parametrize("make_error", ERRORS)
def test_failed_automated_preblast_logs_privately_and_sends_the_next(monkeypatch, caplog, capsys, make_error):
    items = [
        SimpleNamespace(
            event=SimpleNamespace(id=event_id, meta={}, preblast=None, preblast_rich=None, series_exception=None),
            q_name="Synthetic Member Name",
            slack_settings=SlackSettings(team_id="T123", automated_preblast_option="all"),
        )
        for event_id in (31, 32)
    ]

    def pull_data(self, *args, **kwargs):
        self.items = items

    monkeypatch.setattr(auto_preblast_send.PreblastList, "pull_data", pull_data)
    monkeypatch.setattr(auto_preblast_send, "slack_client_for_team", lambda *args, **kwargs: MagicMock())
    sent = []

    def send_preblast(event_instance_id, **kwargs):
        sent.append(event_instance_id)
        if event_instance_id == 31:
            raise make_error()

    monkeypatch.setattr(auto_preblast_send.event_preblast, "send_preblast", send_preblast)

    auto_preblast_send.send_automated_preblasts(force=True)

    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.auto_preblast.send_failed")
    assert (record.json_fields["team_id"], record.json_fields["event_id"]) == ("T123", 31)
    assert sent == [31, 32]


@pytest.mark.parametrize(
    "handler,event,expected_save,expected_put",
    [
        (
            home_region_nudge.handle_home_region_switch,
            "slack.home_region_nudge.switch_update_failed",
            {"homeRegionId": 300},
            None,
        ),
        (home_region_nudge.handle_home_region_dismiss, "slack.home_region_nudge.dismiss_update_failed", None, None),
        (
            home_region_nudge.handle_home_region_opt_out,
            "slack.home_region_nudge.opt_out_update_failed",
            None,
            call("/v1/me/preferences/home_region_nudge", json={"value": False}, acting_user_id=41),
        ),
    ],
)
def test_failed_home_region_message_update_logs_privately_and_keeps_the_choice(
    monkeypatch, caplog, capsys, handler, event, expected_save, expected_put
):
    db = home_region_nudge.DbManager
    monkeypatch.setattr(
        db, "find_first_record", lambda *args, **kwargs: SimpleNamespace(user_id=41, slack_id="U_SYNTHETIC_MEMBER")
    )
    monkeypatch.setattr(
        db,
        "get",
        lambda cls, record_id: SimpleNamespace(id=record_id, meta=None, name="Synthetic Member Name"),
    )
    monkeypatch.setattr(db, "update_record", MagicMock(side_effect=AssertionError("wrote to the database")))
    api = MagicMock()
    api.put.return_value = {"preferences": {"home_region_nudge": False}}
    monkeypatch.setattr(home_region_nudge, "get_f3_api_client", lambda: api)
    save = MagicMock(return_value={"user": {"id": 41, "homeRegionId": 300}})
    monkeypatch.setattr(home_region_nudge, "save_profile", save)
    client = MagicMock()
    client.chat_update.side_effect = log_privacy.slack_error("message_not_found")
    body = {
        "actions": [{"value": "300"}],
        "user": {"id": "U_SYNTHETIC_MEMBER", "team_id": "T123"},
        "team": {"id": "T123"},
        "channel": {"id": "D123"},
        "message": {"ts": "1700000000.000300"},
    }

    handler(body, client, logging.getLogger("tests.home_region"), {}, None)

    output = log_privacy.assert_private(caplog, capsys)
    assert "U_SYNTHETIC_MEMBER" not in output
    (record,) = log_privacy.error_events(caplog, event)
    assert record.json_fields["team_id"] == "T123"
    assert record.json_fields["slack_error"] == "message_not_found"
    if expected_save is None:
        save.assert_not_called()
    else:
        save.assert_called_once_with(41, expected_save)
        assert record.json_fields["user_id"] == 41
    assert api.put.call_args_list == ([] if expected_put is None else [expected_put])
    if expected_put is not None:
        assert record.json_fields["user_id"] == 41


def test_failed_home_region_nudge_dm_logs_ids_privately_and_nudges_the_next_member(monkeypatch, caplog, capsys):
    from contextlib import contextmanager

    rows = [
        SimpleNamespace(user_id=user_id, home_region_id=100, region_id=200, posts_30=10, posts_90=10)
        for user_id in (51, 52)
    ]

    class _Query:
        def __getattr__(self, name):
            return lambda *args, **kwargs: self

        def all(self):
            return rows

    @contextmanager
    def session():
        yield SimpleNamespace(query=lambda *args: _Query())

    db = home_region_nudge.DbManager
    monkeypatch.setattr(home_region_nudge, "get_session", session)
    monkeypatch.setattr(
        db,
        "find_join_records2",
        lambda *args, **kwargs: [(SimpleNamespace(team_id="T123"), SimpleNamespace(org_id=100))],
    )
    monkeypatch.setattr(db, "find_records", lambda *args, **kwargs: [])
    monkeypatch.setattr(
        home_region_nudge,
        "get_f3_api_client",
        lambda: MagicMock(
            get=MagicMock(
                return_value={"orgs": [{"id": 200, "name": "Region"}], "preferences": {"home_region_nudge": True}}
            )
        ),
    )
    monkeypatch.setattr(home_region_nudge, "fetch_all_pages", lambda *args, **kwargs: [{"id": 200, "name": "Region"}])
    monkeypatch.setattr(db, "get", lambda cls, record_id: SimpleNamespace(meta={}, f3_name="Synthetic Member Name"))
    monkeypatch.setattr(
        db,
        "find_first_record",
        lambda cls, filters: SimpleNamespace(slack_id=f"U_SYNTHETIC_{len(client.chat_postMessage.call_args_list)}"),
    )
    client = MagicMock()
    client.chat_postMessage.side_effect = [log_privacy.slack_error("user_not_found"), {"ok": True}]
    monkeypatch.setattr(home_region_nudge, "slack_client_for_team", lambda *args, **kwargs: client)

    home_region_nudge.send_home_region_nudges(force=True)

    output = log_privacy.assert_private(caplog, capsys)
    assert "U_SYNTHETIC_" not in output
    (record,) = log_privacy.error_events(caplog, "slack.home_region_nudge.dm_failed")
    assert (record.json_fields["team_id"], record.json_fields["user_id"]) == ("T123", 51)
    assert record.json_fields["slack_error"] == "user_not_found"
    assert client.chat_postMessage.call_count == 2
