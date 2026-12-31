from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import Attendance_Type

from application.event_instance import EventInstanceData
from features.calendar import nearby_events
from utilities.database.orm import SlackSettings


@pytest.fixture
def brook_space(monkeypatch):
    """Brook's saved settings turn Take Q off; this process still caches the older settings with it on."""
    database = MagicMock()
    database.find_first_record.return_value = SimpleNamespace(slack_space_id=5)
    database.get.return_value = SimpleNamespace(
        team_id="T_200", settings={"team_id": "T_200", "downrange_allow_take_q": False}
    )
    monkeypatch.setattr(nearby_events, "DbManager", database)
    cached = SlackSettings(team_id="T_200", downrange_allow_take_q=True)
    monkeypatch.setitem(nearby_events.REGION_RECORDS, "T_200", cached)
    return cached


def test_target_settings_prefer_this_processs_cache_by_default(brook_space):
    assert nearby_events.get_target_settings(200) is brook_space


def test_stored_target_settings_read_the_saved_row_over_the_cache(brook_space):
    assert nearby_events.get_target_settings(200, stored=True).downrange_allow_take_q is False


def test_unparseable_saved_settings_fall_back_to_the_cache_and_are_logged(brook_space, monkeypatch, caplog):
    nearby_events.DbManager.get.return_value = SimpleNamespace(team_id="T_200", settings="not json")

    with caplog.at_level("ERROR"):
        settings = nearby_events.get_target_settings(200, stored=True)

    assert settings is brook_space
    assert "slack.settings.invalid" in caplog.text


def _nearby_hc(
    monkeypatch,
    region_record,
    preblast_ts=1700000000.1,
    action_id=None,
    signed_up_as=None,
    event_record=None,
    event_org=None,
    event_region_id=400,
    redraw_error=None,
    region_error=None,
    target_on_slack=True,
    update_error=None,
):
    """HC (or `action_id`) on event 7 of region 400 from Nearby in `region_record`'s workspace; returns both bots'
    clients. Its preblast was posted in C_POSTED unless `event_record` is given; `event_org` is the event's org in the
    database and `event_region_id` its region at action time. `target_on_slack=False` leaves region 400 with no Slack
    workspace, and `update_error` fails the reader's workspace's preblast update."""
    from features.calendar import event_preblast, home

    database = MagicMock()
    database.get.return_value = SimpleNamespace(org=event_org)
    monkeypatch.setattr(nearby_events, "DbManager", database)
    monkeypatch.setattr(nearby_events, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))
    monkeypatch.setattr(
        nearby_events, "get_event_region_id", MagicMock(return_value=event_region_id, side_effect=region_error)
    )
    modal = MagicMock()
    monkeypatch.setattr(nearby_events, "build_nearby_events_modal", modal)
    target = SlackSettings(team_id=f"T_{event_region_id}", org_id=event_region_id)
    target_client = MagicMock()

    def target_settings(org_id, stored=False):
        return target if target_on_slack and org_id == event_region_id else None

    monkeypatch.setattr(home, "get_target_settings", target_settings)
    monkeypatch.setattr(nearby_events, "get_target_settings", target_settings)
    monkeypatch.setattr(
        home, "slack_client_for_team", lambda team_id: target_client if team_id == target.team_id else None
    )
    if event_record is None:
        monkeypatch.setattr(home, "get_preblast_channel", lambda _settings, _info: "C_PREBLAST")
    monkeypatch.setattr(home, "user_label_in_workspace", lambda user_id, team_id: f"label:{user_id}@{team_id}")
    preblast_info = SimpleNamespace(
        event_record=event_record
        or SimpleNamespace(preblast_ts=preblast_ts, meta={"preblast_post_channel_id": "C_POSTED"}),
        attendance_records=[{"user_id": 42, "attendance_type": Attendance_Type.pax}],
        preblast_blocks=[{"type": "section", "text": {"type": "mrkdwn", "text": "Preblast with the new HC"}}],
    )
    build_info = MagicMock(return_value=preblast_info, side_effect=redraw_error)
    # The live event still points at the same post.
    monkeypatch.setattr(
        home,
        "_build_event_instance_service",
        lambda: SimpleNamespace(get_by_id=lambda _event_instance_id: preblast_info.event_record),
    )
    monkeypatch.setattr(event_preblast, "build_preblast_info", build_info)
    monkeypatch.setattr(home, "build_preblast_info", build_info)
    reply = MagicMock()
    monkeypatch.setattr(home, "post_hc_thread_reply", reply)
    planned = [SimpleNamespace(user_id=42, attendance_type=signed_up_as)] if signed_up_as else []
    service = MagicMock()
    service.get_planned_for_event_instance.return_value = planned
    is_pax = signed_up_as == Attendance_Type.pax
    service.add_hc.return_value = SimpleNamespace(attendance_type=Attendance_Type.pax)
    service.remove_hc.side_effect = lambda *_ids: None if is_pax or not planned else planned[0]
    monkeypatch.setattr(home, "_build_attendance_service", lambda: service)
    body = {
        "user": {"id": "U_READER"},
        "actions": [
            {
                "action_id": action_id or nearby_events.actions.NEARBY_EVENTS_HC,
                "value": '{"event_instance_id": 7, "region_org_id": 400}',
            }
        ],
    }
    client = MagicMock()
    client.chat_update.side_effect = update_error
    logger = MagicMock()

    nearby_events.handle_nearby_events_hc_action(body, client, logger, {}, region_record)

    return SimpleNamespace(
        client=client, target_client=target_client, target=target, reply=reply, modal=modal, logger=logger
    )


def test_a_nearby_hc_on_the_readers_own_regions_event_redraws_its_preblast(monkeypatch):
    sent = _nearby_hc(monkeypatch, SlackSettings(team_id="T_400", org_id=400))

    update = sent.client.chat_update.call_args.kwargs
    assert (update["channel"], update["ts"]) == ("C_POSTED", "1700000000.100000")
    assert "Preblast with the new HC" in str(update["blocks"])
    assert update["metadata"]["event_payload"]["attendees"] == [42]
    # One thread reply, in the reader's own workspace, mentioning them.
    sent.reply.assert_called_once()
    assert sent.reply.call_args.args[3:6] == ("C_POSTED", "1700000000.100000", "U_READER")
    assert sent.reply.call_args.kwargs == {"is_hc": True, "event_instance_id": 7, "user_label": None}


def test_a_nearby_hc_on_another_regions_event_redraws_its_preblast_through_that_regions_bot(monkeypatch):
    sent = _nearby_hc(monkeypatch, SlackSettings(team_id="T_HOME", org_id=1))

    sent.client.chat_update.assert_not_called()
    update = sent.target_client.chat_update.call_args.kwargs
    assert (update["channel"], update["ts"]) == ("C_POSTED", "1700000000.100000")
    sent.reply.assert_called_once()
    assert sent.reply.call_args.args[0] is sent.target_client
    assert sent.reply.call_args.args[2] is sent.target
    assert sent.reply.call_args.args[3:5] == ("C_POSTED", "1700000000.100000")
    assert sent.reply.call_args.kwargs["user_label"] == "label:42@T_400"


def test_a_nearby_hc_uses_the_events_current_region_over_the_one_in_the_button(monkeypatch):
    # The button was drawn when the event was in region 400; its AO has since moved to region 500.
    sent = _nearby_hc(monkeypatch, SlackSettings(team_id="T_400", org_id=400), event_region_id=500)

    sent.client.chat_update.assert_not_called()
    sent.client.chat_postMessage.assert_not_called()
    assert sent.target.org_id == 500
    assert sent.target_client.chat_update.call_args.kwargs["channel"] == "C_POSTED"
    assert sent.reply.call_args.args[0] is sent.target_client


@pytest.mark.parametrize("failure", [{"redraw_error": RuntimeError("boom")}, {"region_error": RuntimeError("boom")}])
def test_a_failed_preblast_redraw_from_nearby_is_logged_and_the_modal_still_refreshes(monkeypatch, failure):
    sent = _nearby_hc(monkeypatch, SlackSettings(team_id="T_400", org_id=400), **failure)

    sent.modal.assert_called_once()
    sent.client.chat_update.assert_not_called()
    sent.reply.assert_not_called()
    sent.logger.error.assert_called_once()
    assert "Error updating the preblast of nearby event 7" in sent.logger.error.call_args.args[0]
    assert "RuntimeError: boom" in sent.logger.error.call_args.args[0]


@pytest.mark.parametrize(
    "region_record", [SlackSettings(team_id="T_400", org_id=400), SlackSettings(team_id="T_HOME", org_id=1)]
)
def test_a_nearby_hc_on_a_region_level_event_finds_its_preblast_in_the_regions_channel(monkeypatch, region_record):
    # The API returns no org for an event whose org isn't an AO; the channel is only in the region org's meta.
    event_record = EventInstanceData(id=7, org_id=400, meta={}, preblast_ts=1700000000.1)
    region_org = SimpleNamespace(org_type=nearby_events.Org_Type.region, meta={"slack_channel_id": "C_REGION"})

    sent = _nearby_hc(monkeypatch, region_record, event_record=event_record, event_org=region_org)

    client = sent.client if region_record.org_id == 400 else sent.target_client
    assert client.chat_update.call_args.kwargs["channel"] == "C_REGION"
    assert sent.reply.call_args.args[3:5] == ("C_REGION", "1700000000.100000")


@pytest.mark.parametrize("update_error", [None, RuntimeError("message_not_found")])
def test_a_nearby_hc_on_an_area_level_event_redraws_its_preblast_in_the_readers_workspace(monkeypatch, update_error):
    # Area 400 has no Slack workspace; the area's channel is only in its org's meta.
    event_record = EventInstanceData(id=7, org_id=400, meta={}, preblast_ts=1700000000.1)
    area_org = SimpleNamespace(org_type=nearby_events.Org_Type.area, meta={"slack_channel_id": "C_AREA"})
    region_record = SlackSettings(team_id="T_HOME", org_id=1)

    sent = _nearby_hc(
        monkeypatch,
        region_record,
        event_record=event_record,
        event_org=area_org,
        target_on_slack=False,
        update_error=update_error,
    )

    sent.target_client.chat_update.assert_not_called()
    update = sent.client.chat_update.call_args.kwargs
    assert (update["channel"], update["ts"]) == ("C_AREA", "1700000000.100000")
    # It is never posted again there when the update fails.
    sent.client.chat_postMessage.assert_not_called()
    sent.modal.assert_called_once()
    if update_error:
        sent.reply.assert_not_called()
    else:
        sent.reply.assert_called_once()
        assert sent.reply.call_args.args[0] is sent.client
        assert sent.reply.call_args.args[2] is region_record
        assert sent.reply.call_args.args[3:6] == ("C_AREA", "1700000000.100000", "U_READER")


@pytest.mark.parametrize(
    "change",
    [
        {"signed_up_as": Attendance_Type.pax},
        {"action_id": nearby_events.actions.NEARBY_EVENTS_UN_HC, "signed_up_as": Attendance_Type.q},
        {"preblast_ts": None},
    ],
    ids=["already_signed_up", "leaders_un_hc", "no_posted_preblast"],
)
def test_a_nearby_attendance_change_that_changes_nothing_leaves_the_preblast_alone(monkeypatch, change):
    sent = _nearby_hc(monkeypatch, SlackSettings(team_id="T_400", org_id=400), **change)

    sent.client.chat_postMessage.assert_not_called()
    sent.client.chat_update.assert_not_called()
    sent.reply.assert_not_called()


def test_a_nearby_un_hc_by_a_pax_redraws_the_preblast_and_announces_it(monkeypatch):
    sent = _nearby_hc(
        monkeypatch,
        SlackSettings(team_id="T_400", org_id=400),
        action_id=nearby_events.actions.NEARBY_EVENTS_UN_HC,
        signed_up_as=Attendance_Type.pax,
    )

    sent.client.chat_update.assert_called_once()
    assert sent.reply.call_args.kwargs["is_hc"] is False


@pytest.mark.parametrize(("view", "opened_with"), [({"id": "V_IMAGES"}, "views_push"), (None, "views_open")])
def test_nearby_opens_a_loading_view_before_its_lookups(monkeypatch, view, opened_with):
    client = MagicMock()
    getattr(client, opened_with).return_value = {"view": {"id": "V_NEARBY"}}

    def lookup(*_args, **_kwargs):
        # Slack's trigger is spent first, so slow lookups can't expire it.
        getattr(client, opened_with).assert_called_once()
        return None

    monkeypatch.setattr(nearby_events, "get_user", lookup)
    monkeypatch.setattr(nearby_events, "get_region_midpoint", lookup)
    body = {
        "trigger_id": "TRIGGER",
        "user": {"id": "U1"},
        "actions": [{"action_id": nearby_events.actions.NEARBY_EVENTS_OPEN}],
    }
    if view:
        body["view"] = view

    nearby_events.build_nearby_events_modal(body, client, MagicMock(), {}, SlackSettings(team_id="T_1", org_id=1))

    assert getattr(client, opened_with).call_args.kwargs["trigger_id"] == "TRIGGER"
    updated = client.views_update.call_args.kwargs
    assert updated["view_id"] == "V_NEARBY"
    assert updated["view"]["title"]["text"] == "Nearby Special Events"


def _open_nearby(monkeypatch, client, body=None):
    body = body or {
        "trigger_id": "TRIGGER",
        "user": {"id": "U1"},
        "view": {"id": "V_IMAGES"},
        "actions": [{"action_id": nearby_events.actions.NEARBY_EVENTS_OPEN}],
    }
    client.views_push.return_value = {"view": {"id": "V_NEARBY"}}
    nearby_events.build_nearby_events_modal(body, client, MagicMock(), {}, SlackSettings(team_id="T_1", org_id=1))
    return body


def test_nearby_leaves_its_loading_view_for_the_dispatchers_error_view(monkeypatch):
    def failing_user_lookup(*_args, **_kwargs):
        raise RuntimeError("profile lookup failed")

    monkeypatch.setattr(nearby_events, "get_user", failing_user_lookup)
    body = {
        "trigger_id": "TRIGGER",
        "user": {"id": "U1"},
        "view": {"id": "V_IMAGES"},
        "actions": [{"action_id": nearby_events.actions.NEARBY_EVENTS_OPEN}],
    }

    with pytest.raises(RuntimeError):
        _open_nearby(monkeypatch, MagicMock(), body)

    assert body[nearby_events.actions.LOADING_ID] == "V_NEARBY"


@pytest.mark.parametrize(("slack_error", "raised"), [("invalid_blocks", True), ("not_found", False)])
def test_a_rejected_nearby_update_reaches_the_dispatcher_unless_the_view_was_closed(monkeypatch, slack_error, raised):
    from slack_sdk.errors import SlackApiError

    monkeypatch.setattr(nearby_events, "get_user", lambda *_a, **_k: None)
    monkeypatch.setattr(nearby_events, "get_region_midpoint", lambda *_a, **_k: None)
    client = MagicMock()
    client.views_update.side_effect = SlackApiError("update failed", {"ok": False, "error": slack_error})

    if raised:
        with pytest.raises(SlackApiError):
            _open_nearby(monkeypatch, client)
    else:
        _open_nearby(monkeypatch, client)
