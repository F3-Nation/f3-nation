"""The Edit AO form's Q lineup and monthly summary settings."""

import json
from dataclasses import replace
from unittest.mock import MagicMock, patch

import pytest

from application.ao import AoData
from application.ao.service import AoService
from features.calendar.ao import (
    INHERITED_METADATA_KEY,
    AoViews,
    ao_settings_inherited,
    build_ao_add_form,
    handle_ao_add,
)
from infrastructure.api_client.ao_repository import ApiAoRepository
from utilities.database.orm import SlackSettings
from utilities.slack import actions

PER_AO_REGION = SlackSettings(
    team_id="T1",
    org_id=10,
    send_q_lineups=True,
    send_q_lineups_method="yes_per_ao",
    send_q_lineups_day=5,
    send_q_lineups_hour_cst=17,
    send_q_lineups_weeks=2,
)


def _ao(meta):
    return AoData(id=7, name="Synthetic AO", parent_id=10, meta=meta)


def _initial(form, block_id):
    element = form.get_block(block_id).element
    if element.type == "timepicker":
        return element.initial_time
    if element.type == "checkboxes":
        return [option.value for option in element.initial_options or []]
    return element.initial_option.value if element.initial_option else None


def _form_text(form) -> str:
    return " ".join(str(block.to_dict()) for block in form.blocks)


NOT_PER_AO = "only take effect when the region's Calendar Settings send Q Lineups One Per AO"


@pytest.mark.parametrize(
    "region",
    [
        SlackSettings(team_id="T1", send_q_lineups=True, send_q_lineups_method="yes_for_all"),
        SlackSettings(team_id="T1", send_q_lineups=False, send_q_lineups_method="yes_per_ao"),
    ],
)
def test_edit_form_says_the_lineup_settings_wait_on_the_region_when_it_does_not_post_per_ao(region):
    form = AoViews.build_edit_ao_modal(_ao({}), [], region)

    assert NOT_PER_AO in _form_text(form)


def test_edit_form_has_no_waiting_note_when_the_region_posts_per_ao():
    form = AoViews.build_edit_ao_modal(_ao({}), [], PER_AO_REGION)

    assert NOT_PER_AO not in _form_text(form)


def test_edit_form_shows_the_aos_own_settings():
    own = {"send": False, "day": 0, "hour_cst": 5, "unfilled_only": True, "weeks": 1}
    form = AoViews.build_edit_ao_modal(_ao({"q_lineup": own, "skip_monthly_summary": True}), [], PER_AO_REGION)

    assert [
        _initial(form, block_id)
        for block_id in (
            actions.CALENDAR_ADD_AO_Q_LINEUP_MODE,
            actions.CALENDAR_ADD_AO_Q_LINEUP_SEND,
            actions.CALENDAR_ADD_AO_Q_LINEUP_DAY,
            actions.CALENDAR_ADD_AO_Q_LINEUP_TIME,
            actions.CALENDAR_ADD_AO_Q_LINEUP_UNFILLED_ONLY,
            actions.CALENDAR_ADD_AO_Q_LINEUP_WEEKS,
            actions.CALENDAR_ADD_AO_MONTHLY_SUMMARY,
        )
    ] == ["custom", "no", "0", "05:00", "yes", "1", ["skip"]]


def test_edit_form_for_an_ao_on_region_settings_starts_its_custom_fields_from_the_region():
    form = AoViews.build_edit_ao_modal(_ao({}), [], PER_AO_REGION)

    assert [
        _initial(form, block_id)
        for block_id in (
            actions.CALENDAR_ADD_AO_Q_LINEUP_MODE,
            actions.CALENDAR_ADD_AO_Q_LINEUP_SEND,
            actions.CALENDAR_ADD_AO_Q_LINEUP_DAY,
            actions.CALENDAR_ADD_AO_Q_LINEUP_TIME,
            actions.CALENDAR_ADD_AO_Q_LINEUP_UNFILLED_ONLY,
            actions.CALENDAR_ADD_AO_Q_LINEUP_WEEKS,
            actions.CALENDAR_ADD_AO_MONTHLY_SUMMARY,
        )
    ] == ["region", "yes", "5", "17:00", "no", "2", []]


def _submit(values: dict, current_meta: dict, private_metadata: dict | None = None, region=PER_AO_REGION) -> dict:
    """Submit the Edit AO form for AO 7 with `values` added; return the `meta` sent to the API."""
    client = MagicMock()
    client.get.return_value = {"org": {"id": 7, "name": "Synthetic AO", "meta": current_meta}}
    state = {
        actions.CALENDAR_ADD_AO_NAME: {
            actions.CALENDAR_ADD_AO_NAME: {"type": "plain_text_input", "value": "Synthetic AO"}
        },
        actions.CALENDAR_ADD_AO_CHANNEL: {
            actions.CALENDAR_ADD_AO_CHANNEL: {"type": "channels_select", "selected_channel": "C_AO"}
        },
    }
    for block_id, state_value in values.items():
        state[block_id] = {block_id: state_value}
    metadata = json.dumps(private_metadata or {"ao_id": 7})
    body = {"user": {"id": "U1"}, "view": {"private_metadata": metadata, "state": {"values": state}}}
    with (
        patch("features.calendar.ao._build_ao_service", return_value=AoService(ApiAoRepository(client))),
        patch("features.calendar.ao.trigger_map_revalidation"),
        patch("features.calendar.ao.post_bot_log"),
    ):
        handle_ao_add(body, MagicMock(), MagicMock(), {}, region)
    (call,) = client.post.call_args_list
    return call.kwargs["json"]["meta"]


def _radio(value):
    return {"type": "radio_buttons", "selected_option": {"value": value}}


def test_saving_custom_settings_stores_them_and_keeps_the_rest_of_meta():
    meta = _submit(
        {
            actions.CALENDAR_ADD_AO_Q_LINEUP_MODE: _radio("custom"),
            actions.CALENDAR_ADD_AO_Q_LINEUP_SEND: _radio("yes"),
            actions.CALENDAR_ADD_AO_Q_LINEUP_DAY: {"type": "static_select", "selected_option": {"value": "0"}},
            actions.CALENDAR_ADD_AO_Q_LINEUP_TIME: {"type": "timepicker", "selected_time": "05:30"},
            actions.CALENDAR_ADD_AO_Q_LINEUP_UNFILLED_ONLY: _radio("yes"),
            actions.CALENDAR_ADD_AO_Q_LINEUP_WEEKS: _radio("2"),
            actions.CALENDAR_ADD_AO_MONTHLY_SUMMARY: {"type": "checkboxes", "selected_options": [{"value": "skip"}]},
        },
        current_meta={"slack_channel_id": "C_OLD", "q_lineup_ts": "1.2"},
    )

    assert meta == {
        "slack_channel_id": "C_AO",
        "q_lineup_ts": "1.2",
        # Send and Weeks match the region, so they keep following it.
        "q_lineup": {"day": 0, "hour_cst": 5, "unfilled_only": True},
        "skip_monthly_summary": True,
    }


def test_own_settings_store_only_what_differs_from_the_region():
    meta = _submit(
        {
            actions.CALENDAR_ADD_AO_Q_LINEUP_MODE: _radio("custom"),
            actions.CALENDAR_ADD_AO_Q_LINEUP_SEND: _radio("yes"),
            actions.CALENDAR_ADD_AO_Q_LINEUP_DAY: {"type": "static_select", "selected_option": {"value": "5"}},
            actions.CALENDAR_ADD_AO_Q_LINEUP_TIME: {"type": "timepicker", "selected_time": "17:00"},
            actions.CALENDAR_ADD_AO_Q_LINEUP_UNFILLED_ONLY: _radio("no"),
            actions.CALENDAR_ADD_AO_Q_LINEUP_WEEKS: _radio("1"),
        },
        current_meta={"slack_channel_id": "C_AO"},
    )

    assert meta["q_lineup"] == {"weeks": 1}


def test_switching_back_to_region_settings_removes_the_aos_own():
    meta = _submit(
        {
            actions.CALENDAR_ADD_AO_Q_LINEUP_MODE: _radio("region"),
            actions.CALENDAR_ADD_AO_Q_LINEUP_SEND: _radio("no"),
            actions.CALENDAR_ADD_AO_MONTHLY_SUMMARY: {"type": "checkboxes", "selected_options": []},
        },
        current_meta={
            "slack_channel_id": "C_AO",
            "q_lineup": {"send": False},
            "skip_monthly_summary": True,
            "q_lineup_ts": "1.2",
        },
    )

    assert meta == {"slack_channel_id": "C_AO", "q_lineup_ts": "1.2"}


def _custom_as_shown(day="5", time="17:00", weeks="2"):
    return {
        actions.CALENDAR_ADD_AO_Q_LINEUP_MODE: _radio("custom"),
        actions.CALENDAR_ADD_AO_Q_LINEUP_SEND: _radio("yes"),
        actions.CALENDAR_ADD_AO_Q_LINEUP_DAY: {"type": "static_select", "selected_option": {"value": day}},
        actions.CALENDAR_ADD_AO_Q_LINEUP_TIME: {"type": "timepicker", "selected_time": time},
        actions.CALENDAR_ADD_AO_Q_LINEUP_UNFILLED_ONLY: _radio("no"),
        actions.CALENDAR_ADD_AO_Q_LINEUP_WEEKS: _radio(weeks),
    }


def test_an_aos_own_day_is_kept_when_it_matches_the_regions():
    current = {"slack_channel_id": "C_AO", "q_lineup": {"day": 5}}
    opened = {"ao_id": 7, INHERITED_METADATA_KEY: ao_settings_inherited(current, PER_AO_REGION)}

    meta = _submit(_custom_as_shown(), current, opened)

    assert meta["q_lineup"] == {"day": 5}


def test_a_field_left_as_shown_follows_the_region_even_if_it_changed_while_the_form_was_open():
    region_when_opened = replace(PER_AO_REGION, send_q_lineups_weeks=1)
    current = {"slack_channel_id": "C_AO", "q_lineup": {"day": 0}}
    opened = {"ao_id": 7, INHERITED_METADATA_KEY: ao_settings_inherited(current, region_when_opened)}

    meta = _submit(_custom_as_shown(day="0", weeks="1"), current, opened, region=PER_AO_REGION)

    assert meta["q_lineup"] == {"day": 0}


def test_editing_an_ao_saves_only_its_own_settings_when_left_as_the_form_shows_them():
    current = {"slack_channel_id": "C_AO", "q_lineup": {"day": 5}}
    slack = MagicMock()
    with patch("features.calendar.ao._build_location_service") as locations:
        locations.return_value.get_org_locations.return_value = []
        build_ao_add_form({"trigger_id": "TR"}, slack, MagicMock(), {}, PER_AO_REGION, edit_ao=_ao(current))
    (opened,) = [call.kwargs["view"] for call in slack.method_calls if "view" in call.kwargs]
    (weeks,) = [b for b in opened["blocks"] if b.get("block_id") == actions.CALENDAR_ADD_AO_Q_LINEUP_WEEKS]

    meta = _submit(_custom_as_shown(), current, json.loads(opened["private_metadata"]))

    assert weeks["element"]["initial_option"]["value"] == "2"
    assert meta["q_lineup"] == {"day": 5}
