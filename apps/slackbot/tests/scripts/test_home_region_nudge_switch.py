import json
import os
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from f3_data_models.models import Org, SlackUser, User

from infrastructure.api_client.exceptions import F3ApiAuthError, F3ApiError, F3ApiNotFoundError
from scripts import home_region_nudge
from utilities.helper_functions import UnlinkedSlackIdentityError
from utilities.slack import actions

MEMBER_ID = 42
NEW_REGION_ID = 200


def _switch_body(slack_id: str = "U_SYNTHETIC", team_id: str = "T_SYNTHETIC") -> dict:
    """A raw block_actions payload for a tap on the nudge DM's "Yes, switch!" button."""
    return {
        "type": "block_actions",
        "user": {"id": slack_id, "team_id": team_id},
        "team": {"id": team_id},
        "channel": {"id": "D_SYNTHETIC"},
        "message": {"ts": "1700000000.000100"},
        "actions": [
            {
                "action_id": actions.HOME_REGION_NUDGE_SWITCH_BUTTON,
                "type": "button",
                "value": str(NEW_REGION_ID),
            }
        ],
    }


class _FakeDb:
    """Serves the handler's reads: the tapping Slack account, its F3 user and the destination region."""

    def __init__(self, linked: bool = True):
        self.linked = linked
        self.slack_lookups = []

    def find_first_record(self, model, filters):
        assert model is SlackUser
        self.slack_lookups.append(filters)
        clauses = {str(f.left.key): f.right.value for f in filters}
        if not self.linked or clauses != {"slack_id": "U_SYNTHETIC", "slack_team_id": "T_SYNTHETIC"}:
            return None
        return SimpleNamespace(user_id=MEMBER_ID, slack_id="U_SYNTHETIC")

    def get(self, model, record_id):
        if model is User:
            return SimpleNamespace(id=record_id, meta={})
        if model is Org:
            return SimpleNamespace(id=record_id, name="Synthetic Region")
        raise AssertionError(f"unexpected read of {model}")

    def update_record(self, *args, **kwargs):
        raise AssertionError("the switch must not write to the database directly")


@pytest.fixture
def tap(monkeypatch):
    """Drives the real handler with a raw payload; only the API call, the database and Slack are faked."""
    db = _FakeDb()
    monkeypatch.setattr(home_region_nudge, "DbManager", db)
    save = MagicMock(return_value={"user": {"id": MEMBER_ID, "homeRegionId": NEW_REGION_ID}})
    monkeypatch.setattr(home_region_nudge, "save_profile", save)
    send_error = MagicMock()
    monkeypatch.setattr(home_region_nudge, "send_error_response", send_error)
    client = MagicMock()
    logger = MagicMock()
    state = SimpleNamespace(db=db, save=save, send_error=send_error, client=client, logger=logger)

    def run(body: dict | None = None):
        state.body = body or _switch_body()
        home_region_nudge.handle_home_region_switch(state.body, client, logger, {}, None)

    state.run = run
    return state


def test_switch_saves_the_buttons_region_as_the_member_who_tapped(tap):
    tap.run()

    tap.save.assert_called_once_with(MEMBER_ID, {"homeRegionId": NEW_REGION_ID})
    tap.client.chat_update.assert_called_once()
    update = tap.client.chat_update.call_args.kwargs
    assert update["channel"] == "D_SYNTHETIC"
    assert update["ts"] == "1700000000.000100"
    assert update["text"] == "Done! Your home region has been switched to *Synthetic Region*. Enjoy posting there!"
    tap.send_error.assert_not_called()


def test_switch_from_another_workspace_saves_nothing(tap):
    with pytest.raises(UnlinkedSlackIdentityError):
        tap.run(_switch_body(team_id="T_OTHER"))

    tap.save.assert_not_called()
    tap.client.chat_update.assert_not_called()


def test_switch_without_a_linked_member_is_not_silent(tap, monkeypatch):
    monkeypatch.setattr(home_region_nudge, "DbManager", _FakeDb(linked=False))

    with pytest.raises(UnlinkedSlackIdentityError):
        tap.run()

    tap.save.assert_not_called()
    tap.client.chat_update.assert_not_called()


@pytest.mark.parametrize(
    "error",
    [
        F3ApiError(400, json.dumps({"code": "BAD_REQUEST", "message": "Home region must be an active region"})),
        F3ApiNotFoundError(404, json.dumps({"code": "NOT_FOUND", "message": "Home region must be an active region"})),
        F3ApiError(409, json.dumps({"code": "CONFLICT", "message": "Home region must be an active region"})),
    ],
    ids=["400", "404", "409"],
)
def test_refused_switch_tells_the_member_why_and_keeps_the_dm(tap, error):
    tap.save.side_effect = error

    tap.run()

    tap.send_error.assert_called_once_with(tap.body, tap.client, "Home region must be an active region")
    tap.client.chat_update.assert_not_called()
    tap.logger.warning.assert_called_once()
    logged = tap.logger.warning.call_args.args[0]
    assert logged.startswith("slackbot.home_region_nudge.switch_refused")
    assert f"status={error.status_code}" in logged
    assert f"user_id={MEMBER_ID}" in logged
    assert "team_id=T_SYNTHETIC" in logged
    assert "active region" not in logged


def test_refusal_without_a_readable_reason_shows_a_generic_message(tap):
    tap.save.side_effect = F3ApiError(400, "not json")

    tap.run()

    tap.send_error.assert_called_once_with(tap.body, tap.client, home_region_nudge.SWITCH_FAILED)
    tap.client.chat_update.assert_not_called()


@pytest.mark.parametrize(
    "error",
    [
        F3ApiError(0, "network"),
        F3ApiAuthError(401, "{}"),
        F3ApiAuthError(403, "{}"),
        F3ApiNotFoundError(404, "<html>Not Found</html>"),
        F3ApiNotFoundError(404, json.dumps({"code": "NOT_FOUND_UPSTREAM", "message": "Synthetic upstream"})),
        F3ApiError(500, "{}"),
    ],
    ids=["network", "401", "403", "404-not-the-api", "404-other-code", "500"],
)
def test_other_api_failures_reach_the_shared_error_handler(tap, error):
    tap.save.side_effect = error

    with pytest.raises(F3ApiError) as raised:
        tap.run()

    assert raised.value is error
    tap.send_error.assert_not_called()
    tap.client.chat_update.assert_not_called()


@pytest.mark.parametrize(
    "response",
    [
        None,
        ["not", "a", "profile"],
        {"user": {"id": MEMBER_ID + 1, "homeRegionId": NEW_REGION_ID}},
        {"user": {"id": MEMBER_ID, "homeRegionId": NEW_REGION_ID + 1}},
    ],
    ids=["empty", "non-object", "other-member", "other-region"],
)
def test_a_save_that_does_not_return_the_switched_profile_is_not_reported_as_done(tap, response):
    tap.save.return_value = response

    with pytest.raises(F3ApiError) as raised:
        tap.run()

    assert raised.value.status_code == 0
    assert "other" not in str(raised.value.detail)
    tap.client.chat_update.assert_not_called()
    tap.send_error.assert_not_called()
