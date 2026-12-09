from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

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


@pytest.mark.parametrize(
    ("meta", "expected"),
    [
        # The channel the preblast was last posted in wins over one a Q has since asked to move it to.
        ({"preblast_post_channel_id": "C_POSTED", "preblast_channel_id": "C_PREBLAST"}, "C_POSTED"),
        ({"preblast_channel_id": "C_PREBLAST", "slack_channel_id": "C_EVENT"}, "C_PREBLAST"),
        ({"slack_channel_id": "C_EVENT"}, "C_EVENT"),
        (None, "C_ORG"),
    ],
)
def test_a_nearby_hc_announces_where_the_events_preblast_was_posted(meta, expected):
    # A region-level event's org is the region, which usually has no channel of its own.
    event = SimpleNamespace(meta=meta, org=SimpleNamespace(meta={"slack_channel_id": "C_ORG"}))
    target = SlackSettings(team_id="T_400", default_preblast_destination="ao_channel")

    assert nearby_events._get_event_preblast_channel(target, event) == expected


def _hc_on_nearby_event(monkeypatch, region_record, target_team_id, preblast_ts):
    """HC on event 7 listed under region 400 from a workspace in `region_record`; return the reply helper's kwargs."""
    from features.calendar import event_preblast, other_region_preblast

    database = MagicMock()
    database.find_first_record.return_value = None
    database.get.return_value = SimpleNamespace(
        preblast_ts=preblast_ts, meta={"preblast_post_channel_id": "C_POSTED"}, org=None
    )
    monkeypatch.setattr(nearby_events, "DbManager", database)
    monkeypatch.setattr(nearby_events, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))
    monkeypatch.setattr(nearby_events, "get_target_settings", lambda _org_id: SlackSettings(team_id=target_team_id))
    monkeypatch.setattr(nearby_events, "slack_client_for_team", lambda _team_id: MagicMock())
    monkeypatch.setattr(nearby_events, "build_nearby_events_modal", lambda *_a, **_k: None)
    monkeypatch.setattr(
        other_region_preblast, "user_label_in_workspace", lambda user_id, team_id: f"label:{user_id}@{team_id}"
    )
    reply = MagicMock()
    monkeypatch.setattr(event_preblast, "post_hc_thread_reply", reply)
    body = {
        "user": {"id": "U_VISITOR"},
        "actions": [
            {
                "action_id": nearby_events.actions.NEARBY_EVENTS_HC,
                "value": '{"event_instance_id": 7, "region_org_id": 400}',
            }
        ],
    }

    nearby_events.handle_nearby_events_hc_action(body, MagicMock(), MagicMock(), {}, region_record)

    return reply.call_args.kwargs


def test_a_nearby_hc_reply_keeps_the_thread_timestamps_trailing_zeros(monkeypatch):
    sent = _hc_on_nearby_event(monkeypatch, SlackSettings(team_id="T_400"), "T_400", 1700000000.1)

    assert sent["preblast_ts"] == "1700000000.100000"
    assert sent["preblast_channel"] == "C_POSTED"


def test_a_visitors_nearby_hc_reply_names_them_as_the_host_workspace_knows_them(monkeypatch):
    sent = _hc_on_nearby_event(monkeypatch, SlackSettings(team_id="T_HOME"), "T_400", 1700000000.1)

    assert sent["user_label"] == "label:42@T_400"


def test_a_nearby_hc_reply_in_the_readers_own_workspace_mentions_them(monkeypatch):
    sent = _hc_on_nearby_event(monkeypatch, SlackSettings(team_id="T_400"), "T_400", 1700000000.1)

    assert sent.get("user_label") is None


@pytest.mark.parametrize(("view", "opened_with"), [({"id": "V_IMAGES"}, "views_push"), (None, "views_open")])
def test_nearby_opens_a_loading_view_before_its_lookups(monkeypatch, view, opened_with):
    client = MagicMock()
    calls = []

    def open_view(*_args, **_kwargs):
        calls.append("opened")
        return {"view": {"id": "V_NEARBY"}}

    getattr(client, opened_with).side_effect = open_view

    # Each lookup only records itself: the view builder catches a midpoint lookup's errors, so an assertion raised
    # inside it would be swallowed. Slack's trigger must be spent first, so slow lookups can't expire it.
    def lookup(name):
        def record(*_args, **_kwargs):
            calls.append(name)

        return record

    monkeypatch.setattr(nearby_events, "get_user", lookup("user"))
    monkeypatch.setattr(nearby_events, "get_region_midpoint", lookup("midpoint"))
    body = {
        "trigger_id": "TRIGGER",
        "user": {"id": "U1"},
        "actions": [{"action_id": nearby_events.actions.NEARBY_EVENTS_OPEN}],
    }
    if view:
        body["view"] = view

    nearby_events.build_nearby_events_modal(body, client, MagicMock(), {}, SlackSettings(team_id="T_1", org_id=1))

    assert calls == ["opened", "user", "midpoint"]
    assert getattr(client, opened_with).call_args.kwargs["trigger_id"] == "TRIGGER"
    updated = client.views_update.call_args.kwargs
    assert updated["view_id"] == "V_NEARBY"
    assert updated["view"]["title"]["text"] == "Nearby Special Events"


def test_a_nearby_filter_change_updates_the_open_view_in_place(monkeypatch):
    monkeypatch.setattr(nearby_events, "get_user", lambda *_a, **_k: None)
    monkeypatch.setattr(nearby_events, "get_region_midpoint", lambda *_a, **_k: None)
    client = MagicMock()
    body = {
        "trigger_id": "TRIGGER",
        "user": {"id": "U1"},
        "view": {"id": "V_NEARBY", "state": {"values": {}}},
        "actions": [{"action_id": nearby_events.actions.NEARBY_EVENTS_DISTANCE}],
    }

    nearby_events.build_nearby_events_modal(body, client, MagicMock(), {}, SlackSettings(team_id="T_1", org_id=1))

    client.views_push.assert_not_called()
    client.views_open.assert_not_called()
    assert client.views_update.call_args.kwargs["view_id"] == "V_NEARBY"
    assert nearby_events.actions.LOADING_ID not in body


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
