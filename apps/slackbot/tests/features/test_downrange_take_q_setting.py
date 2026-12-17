import json
import os
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from features import downrange
from utilities.database.orm import SlackSettings
from utilities.slack import actions


def _take_q_radio(client):
    blocks = client.views_update.call_args.kwargs["view"]["blocks"]
    return next(b for b in blocks if b.get("block_id") == actions.DOWNRANGE_ALLOW_TAKE_Q)["element"]


@pytest.mark.parametrize(("saved", "shown"), [(None, "on"), (True, "on"), (False, "off")])
def test_admin_form_shows_whether_other_regions_may_take_q(monkeypatch, saved, shown):
    monkeypatch.setattr(downrange, "_is_admin", MagicMock(return_value=True))
    client = MagicMock()

    downrange.build_downrange_menu(
        {actions.LOADING_ID: "V_LOADING"},
        client,
        MagicMock(),
        {},
        SlackSettings(team_id="T1", downrange_allow_take_q=saved),
    )

    assert _take_q_radio(client)["initial_option"]["value"] == shown


@pytest.mark.parametrize(("submitted", "stored"), [("off", False), ("on", True)])
def test_saving_settings_stores_whether_other_regions_may_take_q(monkeypatch, submitted, stored):
    update = MagicMock()
    monkeypatch.setattr(downrange.DbManager, "update_records", update)
    monkeypatch.setattr(downrange, "update_local_region_records", MagicMock())
    radio = {"type": "radio_buttons", "selected_option": {"value": submitted}}
    body = {
        "view": {
            "private_metadata": json.dumps({"is_admin": True}),
            "blocks": [],
            "state": {"values": {actions.DOWNRANGE_ALLOW_TAKE_Q: {actions.DOWNRANGE_ALLOW_TAKE_Q: radio}}},
        }
    }
    record = SlackSettings(team_id="T1")

    downrange.handle_downrange_settings(body, MagicMock(), MagicMock(), {}, record)

    assert record.downrange_allow_take_q is stored
    saved_settings = update.call_args.kwargs["fields"]
    assert next(iter(saved_settings.values())).right.clause.value["downrange_allow_take_q"] is stored


def test_region_select_keeps_the_admins_unsaved_take_q_choice(monkeypatch):
    monkeypatch.setattr(
        downrange, "get_user", MagicMock(return_value=SimpleNamespace(user_id=None, user_name="Admin", email=None))
    )
    monkeypatch.setattr(downrange, "_get_target_region_info", lambda *_a: (None, None))
    monkeypatch.setattr(
        downrange.DbManager,
        "get",
        lambda *_a, **_k: SimpleNamespace(
            name="Region", website=None, email=None, twitter=None, facebook=None, instagram=None
        ),
    )
    client = MagicMock()
    radio = {"type": "radio_buttons", "selected_option": {"value": "off"}}

    downrange.handle_region_select(
        {
            "user": {"id": "U_ADMIN"},
            "actions": [{"selected_option": {"value": "8", "text": {"text": "Target"}}}],
            "view": {
                "id": "V_TEST",
                "private_metadata": json.dumps({"is_admin": True}),
                "state": {"values": {actions.DOWNRANGE_ALLOW_TAKE_Q: {actions.DOWNRANGE_ALLOW_TAKE_Q: radio}}},
            },
        },
        client,
        MagicMock(),
        {},
        SlackSettings(team_id="T1", org_id=7),
    )

    assert _take_q_radio(client)["initial_option"]["value"] == "off"


def test_saving_a_form_without_the_take_q_choice_keeps_the_saved_value(monkeypatch):
    # A Downrange form opened before the setting existed has no Take Q choice.
    monkeypatch.setattr(downrange.DbManager, "update_records", MagicMock())
    monkeypatch.setattr(downrange, "update_local_region_records", MagicMock())
    body = {"view": {"private_metadata": json.dumps({"is_admin": True}), "blocks": [], "state": {"values": {}}}}
    record = SlackSettings(team_id="T1", downrange_allow_take_q=False)

    downrange.handle_downrange_settings(body, MagicMock(), MagicMock(), {}, record)

    assert record.downrange_allow_take_q is False
