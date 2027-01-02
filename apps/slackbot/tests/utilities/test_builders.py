import os
import sys
from unittest.mock import MagicMock

from slack_sdk.errors import SlackApiError

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from utilities.builders import send_error_response, update_submission_wait_view
from utilities.slack import actions


def test_send_error_response_replaces_loading_modal():
    client = MagicMock()
    client.views_update.return_value = {"ok": True}

    send_error_response(
        body={actions.LOADING_ID: "V_LOADING", "user_id": "U_TEST"},
        client=client,
        error="Something went wrong.",
    )

    client.views_update.assert_called_once()
    assert client.views_update.call_args.kwargs["view_id"] == "V_LOADING"
    error_view = client.views_update.call_args.kwargs["view"]
    assert error_view["title"]["text"] == "F3 Nation Error"
    assert "Something went wrong." in str(error_view["blocks"])
    client.chat_postMessage.assert_not_called()


def test_send_error_response_falls_back_to_dm_when_loading_modal_update_fails():
    client = MagicMock()
    client.views_update.side_effect = SlackApiError(
        "Slack rejected modal",
        {"error": "invalid_arguments"},
    )

    send_error_response(
        body={actions.LOADING_ID: "V_LOADING", "user": {"id": "U_TEST"}},
        client=client,
        error="Something went wrong.",
    )

    client.chat_postMessage.assert_called_once()
    assert client.chat_postMessage.call_args.kwargs["channel"] == "U_TEST"
    assert client.chat_postMessage.call_args.kwargs["text"] == "Something went wrong."
    assert client.chat_postMessage.call_args.kwargs["blocks"]


def test_send_error_response_also_dms_when_loading_view_may_be_behind_another_modal():
    client = MagicMock()
    client.views_update.return_value = {"ok": True}

    send_error_response(
        body={
            actions.LOADING_ID: "V_LOADING",
            "view": {"id": "V_OTHER"},
            "user": {"id": "U_TEST"},
        },
        client=client,
        error="Something went wrong.",
    )

    client.views_update.assert_called_once()
    client.chat_postMessage.assert_called_once()


def test_send_error_response_does_not_dm_when_loading_modal_is_current():
    client = MagicMock()
    client.views_update.return_value = {"ok": True}

    send_error_response(
        body={
            actions.LOADING_ID: "V_LOADING",
            "view": {"id": "V_LOADING"},
            "user": {"id": "U_TEST"},
        },
        client=client,
        error="Something went wrong.",
    )

    client.views_update.assert_called_once()
    client.chat_postMessage.assert_not_called()


def test_send_error_response_renders_detail_outside_error_block_in_loading_modal():
    client = MagicMock()
    client.views_update.return_value = {"ok": True}

    send_error_response(
        body={actions.LOADING_ID: "V_LOADING", "view": {"id": "V_LOADING"}, "user": {"id": "U_TEST"}},
        client=client,
        error="Something went wrong.",
        detail="You can find it in <#C_TEST> (<slack://channel?team=T_TEST&id=C_TEST&ts=1.2|open the message>).",
    )

    view = client.views_update.call_args.kwargs["view"]
    error_block, detail_block = view["blocks"]
    assert "```Something went wrong.```" in error_block["text"]["text"]
    assert "<#C_TEST>" not in error_block["text"]["text"]
    assert detail_block == {
        "type": "section",
        "text": {
            "type": "mrkdwn",
            "text": "You can find it in <#C_TEST> (<slack://channel?team=T_TEST&id=C_TEST&ts=1.2|open the message>).",
        },
    }
    client.chat_postMessage.assert_not_called()


def test_send_error_response_renders_detail_outside_error_block_in_dm():
    client = MagicMock()

    send_error_response(
        body={"user": {"id": "U_TEST"}},
        client=client,
        error="Something went wrong.",
        detail="You can find it in <#C_TEST> (<slack://channel?team=T_TEST&id=C_TEST&ts=1.2|open the message>).",
    )

    message = client.chat_postMessage.call_args.kwargs
    error_block, detail_block = message["blocks"]
    assert "```Something went wrong.```" in error_block["text"]["text"]
    assert "<#C_TEST>" not in error_block["text"]["text"]
    assert detail_block["type"] == "section"
    assert detail_block["text"]["type"] == "mrkdwn"
    assert "<#C_TEST>" in detail_block["text"]["text"]
    assert "slack://channel?team=T_TEST" in detail_block["text"]["text"]
    assert message["text"] == (
        "Something went wrong.\n\n"
        "You can find it in <#C_TEST> (<slack://channel?team=T_TEST&id=C_TEST&ts=1.2|open the message>)."
    )


def test_send_error_response_targets_app_mention_user():
    client = MagicMock()
    send_error_response(
        {"event": {"type": "app_mention", "user": "U_MENTION", "channel": "C_TEST"}},
        client,
        "Account link required.",
    )
    assert client.chat_postMessage.call_args.kwargs["channel"] == "U_MENTION"


def test_submission_wait_view_default_keeps_short_alert_and_no_detail_blocks():
    from utilities import constants

    for length in (199, 201):
        client = MagicMock()
        update_submission_wait_view(
            client=client,
            logger=MagicMock(),
            title="Error",
            level=constants.AlertLevel.ERROR,
            text="x" * length,
            view_id="V_WAIT",
        )
        view = client.views_update.call_args.kwargs["view"].to_dict()
        assert [block["type"] for block in view["blocks"]] == ["alert", "divider", "context"]
        assert view["blocks"][0]["text"]["text"] == ("x" * 199 if length == 199 else "x" * 197 + "...")
