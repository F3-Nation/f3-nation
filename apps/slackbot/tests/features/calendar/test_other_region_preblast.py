import json
import os
import re
import sys
from datetime import date

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from types import SimpleNamespace
from unittest.mock import ANY, MagicMock

import pytest

from application.event_instance import EventInstanceData
from features.calendar import event_preblast
from features.calendar import other_region_preblast as orp
from features.calendar.preblast_views import PreblastViews
from utilities import helper_functions
from utilities.slack import actions
from utilities.slack_tokens.refresh import BotLookupError

HOME_REGION = SimpleNamespace(org_id=1, team_id="T_HOME")


def _event(**overrides) -> EventInstanceData:
    data = {
        "id": 7,
        "name": "The Grind",
        "org_id": 210,
        "event_type_ids": [5],
        "event_tag_ids": [3],
        "location_id": 4,
        "start_date": date(2026, 7, 1),
        "start_time": "0600",
        "end_time": "0700",
        "series_id": 100,
        "highlight": False,
        "is_private": False,
        "meta": {},
    }
    data.update(overrides)
    return EventInstanceData(**data)


def _block_ids(form) -> list[str]:
    return [block.block_id for block in form.blocks if getattr(block, "block_id", None)]


def _form_json(form) -> str:
    return json.dumps(form.to_dict_list())


# ── The simplified form ─────────────────────────────────────────────────────


def test_other_region_form_offers_only_inputs_that_work_from_another_workspace():
    form = PreblastViews.build_other_region_preblast_form(_event(), region_name="Brook", can_post=True)

    ids = _block_ids(form)
    assert actions.EVENT_PREBLAST_TITLE in ids
    assert actions.EVENT_PREBLAST_MOLESKINE_EDIT in ids
    assert actions.EVENT_PREBLAST_IMAGE in ids
    for left_out in (
        actions.EVENT_PREBLAST_LOCATION,
        actions.EVENT_PREBLAST_TAG,
        actions.EVENT_PREBLAST_START_TIME,
        actions.EVENT_PREBLAST_COQS,
        "preblast_channel_selector",
    ):
        assert left_out not in ids
    text = _form_json(form)
    assert actions.OTHER_REGION_PREBLAST_REMOVE_Q in text
    assert actions.EVENT_PREBLAST_REMOVE_Q not in text
    assert "Brook" in text


def test_other_region_form_offers_send_options_before_the_preblast_is_posted():
    form = PreblastViews.build_other_region_preblast_form(_event(), region_name="Brook", can_post=True)

    ids = _block_ids(form)
    assert actions.EVENT_PREBLAST_SEND_OPTIONS in ids
    assert actions.EVENT_PREBLAST_UPDATE_MODE not in ids


def test_other_region_form_offers_update_or_repost_once_posted():
    form = PreblastViews.build_other_region_preblast_form(
        _event(preblast_ts=1700000000.0001), region_name="Brook", can_post=True
    )

    ids = _block_ids(form)
    assert actions.EVENT_PREBLAST_UPDATE_MODE in ids
    assert actions.EVENT_PREBLAST_SEND_OPTIONS not in ids


def test_other_region_form_says_the_preblast_is_not_posted_when_it_cannot_be():
    form = PreblastViews.build_other_region_preblast_form(_event(), region_name="Brook", can_post=False)

    ids = _block_ids(form)
    assert actions.EVENT_PREBLAST_SEND_OPTIONS not in ids
    assert actions.EVENT_PREBLAST_UPDATE_MODE not in ids
    assert "will not be posted" in _form_json(form)


@pytest.mark.parametrize(
    ("preblast_rich", "template", "expected"),
    [
        ({"type": "rich_text", "elements": ["written"]}, {"type": "rich_text", "elements": ["template"]}, "written"),
        (None, {"type": "rich_text", "elements": ["template"]}, "template"),
    ],
)
def test_other_region_form_prefills_the_written_preblast_or_the_template(preblast_rich, template, expected):
    form = PreblastViews.build_other_region_preblast_form(
        _event(preblast_rich=preblast_rich), region_name="Brook", can_post=True, preblast_moleskin_template=template
    )

    text = _form_json(form)
    assert expected in text
    assert '"The Grind"' in text


# ── Opening the form ────────────────────────────────────────────────────────


def _brook_settings(**settings):
    return SimpleNamespace(
        **{
            "org_id": 200,
            "team_id": "T_200",
            "default_preblast_destination": "specified_channel",
            "preblast_destination_channel": "C_BROOK",
            "preblast_moleskin_template": {"type": "rich_text", "elements": ["brook template"]},
            **settings,
        }
    )


@pytest.fixture
def brook(monkeypatch):
    """Event 7 belongs to Brook (region 200); the viewer (user 42) is in region 1's workspace and is its Q."""
    state = SimpleNamespace(
        settings=_brook_settings(),
        target_client=MagicMock(),
        event=_event(),
        is_q=True,
        is_open=True,
        region_id=200,
    )
    monkeypatch.setattr(orp, "get_event_region_id", lambda _id: state.region_id)
    monkeypatch.setattr(orp, "is_event_open_to_other_regions", lambda _id: state.is_open)
    monkeypatch.setattr(orp, "_user_is_q", lambda _id, user_id: state.is_q and user_id == 42)
    monkeypatch.setattr(orp, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))
    monkeypatch.setattr(orp, "get_target_settings", lambda org_id, stored=False: state.settings)
    monkeypatch.setattr(
        orp, "slack_client_for_team", lambda team_id: state.target_client if team_id == "T_200" else None
    )
    state.event_service = MagicMock()
    state.event_service.get_by_id.side_effect = lambda _id: state.event
    monkeypatch.setattr(orp, "_build_event_instance_service", lambda: state.event_service)
    state.database = MagicMock()
    state.database.get.return_value = SimpleNamespace(name="Brook")
    state.database.find_join_records2.return_value = []
    monkeypatch.setattr(orp, "DbManager", state.database)
    return state


def _open_body() -> dict:
    return {"user": {"id": "U_ACTOR"}, "trigger_id": "TRIGGER", "view": {"id": "V_HOME"}}


def _loading_client() -> MagicMock:
    client = MagicMock()
    client.views_push.return_value = {"ok": True, "view": {"id": "V_FORM"}}
    return client


def test_the_q_gets_an_editable_form_with_that_regions_template(brook):
    client = _loading_client()

    orp.open_other_region_preblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7)

    # The modal opens on a loading view before anything is fetched, since Slack's trigger expires within seconds.
    assert "Loading" in json.dumps(client.views_push.call_args.kwargs["view"])
    update = client.views_update.call_args.kwargs
    assert update["view_id"] == "V_FORM"
    view = update["view"]
    assert view["callback_id"] == actions.OTHER_REGION_PREBLAST_CALLBACK_ID
    assert json.loads(view["private_metadata"]) == {"event_instance_id": 7}
    assert view["submit"]["text"] == "Update"
    assert "brook template" in json.dumps(view["blocks"])
    assert actions.EVENT_PREBLAST_SEND_OPTIONS in [b.get("block_id") for b in view["blocks"]]
    brook.target_client.assert_not_called()


def test_a_form_opened_in_place_replaces_the_given_view(brook):
    client = MagicMock()

    orp.open_other_region_preblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7, update_view_id="V_SELECT")

    client.views_push.assert_not_called()
    assert client.views_update.call_args.kwargs["view_id"] == "V_SELECT"


@pytest.mark.parametrize("settings", [None, _brook_settings(default_preblast_destination=None)])
def test_a_region_with_nowhere_to_post_gets_a_form_that_only_saves(brook, settings):
    brook.settings = settings
    client = _loading_client()

    orp.open_other_region_preblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7)

    blocks = client.views_update.call_args.kwargs["view"]["blocks"]
    assert actions.EVENT_PREBLAST_SEND_OPTIONS not in [b.get("block_id") for b in blocks]
    assert "will not be posted" in json.dumps(blocks)


@pytest.mark.parametrize(
    ("change", "says"),
    [
        ({"is_q": False}, "Only the event's Q"),
        ({"is_open": False}, "no longer open"),
        ({"region_id": 1}, "isn't in another region"),
        ({"region_id": None}, "no longer exists"),
    ],
)
def test_the_form_is_refused_to_anyone_but_the_q_of_an_open_event_of_another_region(brook, change, says):
    for key, value in change.items():
        setattr(brook, key, value)
    client = _loading_client()
    logger = MagicMock()

    orp.open_other_region_preblast_form(_open_body(), client, logger, HOME_REGION, 7)

    view = client.views_update.call_args.kwargs["view"]
    assert says in json.dumps(view["blocks"])
    assert "submit" not in view
    assert logger.warning.call_args.args[0].endswith("event instance 7")


def test_a_form_that_fails_to_load_says_so(brook):
    brook.event_service.get_by_id.side_effect = RuntimeError("api down")
    client = _loading_client()
    logger = MagicMock()

    orp.open_other_region_preblast_form(_open_body(), client, logger, HOME_REGION, 7)

    update = client.views_update.call_args.kwargs
    assert update["view_id"] == "V_FORM"
    assert "couldn't load" in json.dumps(update["view"]["blocks"])
    assert "event instance 7" in logger.exception.call_args.args[0]


# ── Posting through the event region's workspace ────────────────────────────


def _send_across(*, q_slack_id: str | None, mode=None, preblast_ts=None, name="The Grind"):
    from application.preblast import PreblastPostDecision
    from application.preblast.service import PostMode
    from features.calendar import event_preblast

    mode = mode or PostMode.POST_NEW
    viewer_client, target_client = MagicMock(), MagicMock()
    target_client.chat_postMessage.return_value = {"ts": "1761800000.000100"}
    info = event_preblast.PreblastInfo(
        event_record=_event(preblast_ts=preblast_ts, name=name),
        attendance_records=[{"user_id": 42, "attendance_type": event_preblast.Attendance_Type.q}],
        preblast_blocks=[{"type": "section", "text": {"type": "mrkdwn", "text": "*Preblast: The Grind*"}}],
        action_blocks=[],
        attendance_slack_dict={42: q_slack_id} if q_slack_id else {},
    )
    svc = MagicMock()
    svc.persist_posted_preblast.return_value.previous_preblast_ts = None
    svc.decide_post_mode.return_value = PreblastPostDecision(
        mode=mode, desired_channel_id="C_BROOK", posted_channel_id="C_BROOK", existing_preblast_ts=preblast_ts
    )
    calls = SimpleNamespace(build_preblast_info=MagicMock(return_value=info))
    with (
        pytest.MonkeyPatch.context() as mp,
    ):
        mp.setattr(event_preblast, "build_preblast_info", calls.build_preblast_info)
        mp.setattr(event_preblast, "_build_preblast_service", lambda: svc)
        mp.setattr(
            event_preblast,
            "_build_event_instance_service",
            lambda: MagicMock(get_by_id=MagicMock(return_value=info.event_record)),
        )
        mp.setattr(event_preblast, "get_preblast_channel", lambda settings, _info: f"C_{settings.team_id}")
        calls.get_user_names = MagicMock(return_value=(["Pickle"], ["https://img/pickle.png"]))
        mp.setattr(event_preblast, "get_user_names", calls.get_user_names)
        calls.post_bot_log = MagicMock()
        mp.setattr(event_preblast, "post_bot_log", calls.post_bot_log)
        calls.wait_view = MagicMock()
        mp.setattr(event_preblast, "update_submission_wait_view", calls.wait_view)
        event_preblast.send_preblast(
            body={"user": {"id": "U_ACTOR"}, "view": {"id": "V_SUBMIT"}},
            client=viewer_client,
            logger=MagicMock(),
            region_record=HOME_REGION,
            event_instance_id=7,
            post_client=target_client,
            post_settings=_brook_settings(),
            poster_label="Pickle",
        )
    return viewer_client, target_client, calls


def test_a_preblast_from_another_workspace_posts_through_the_event_regions_bot():
    viewer_client, target_client, calls = _send_across(q_slack_id="U_THERE")

    # Mentions in the preblast resolve against the workspace it posts in, without looking the submitter up there.
    args = calls.build_preblast_info.call_args.args
    assert (args[0], args[1], args[4].team_id) == (None, target_client, "T_200")
    post = target_client.chat_postMessage.call_args.kwargs
    assert post["channel"] == "C_T_200"
    assert post["username"] == "Pickle (via F3 Nation)"
    viewer_client.chat_postMessage.assert_not_called()
    # The Q's account in that workspace names the post.
    assert calls.get_user_names.call_args.args[:3] == (["U_THERE"], ANY, target_client)
    assert calls.get_user_names.call_args.kwargs["team_id"] == "T_200"
    # The bot log is the event region's, naming the submitter there; the result goes to the submitter's workspace.
    log = calls.post_bot_log.call_args.kwargs
    assert (log["client"], log["region_record"].team_id) == (target_client, "T_200")
    assert "Pickle" in log["text"] and "U_ACTOR" not in log["text"]
    result = calls.wait_view.call_args.kwargs
    assert result["client"] is viewer_client
    assert result["title"] == "Complete!"
    assert "slack://" not in result["text"]


def test_a_q_with_no_account_in_that_workspace_names_the_post_from_their_own():
    viewer_client, _target_client, calls = _send_across(q_slack_id=None)

    assert calls.get_user_names.call_args.args[:3] == (["U_ACTOR"], ANY, viewer_client)
    assert calls.get_user_names.call_args.kwargs["team_id"] == "T_HOME"


def test_an_update_from_another_workspace_edits_the_post_there():
    from application.preblast.service import PostMode

    viewer_client, target_client, calls = _send_across(
        q_slack_id="U_THERE", mode=PostMode.UPDATE_EXISTING, preblast_ts=1700000000.0001
    )

    assert calls.wait_view.call_args.kwargs["title"] == "Complete!"
    update = target_client.chat_update.call_args.kwargs
    assert (update["channel"], update["ts"]) == ("C_BROOK", "1700000000.000100")
    viewer_client.chat_update.assert_not_called()


# ── Saving the form ─────────────────────────────────────────────────────────

WRITTEN = {
    "type": "rich_text",
    "elements": [
        {
            "type": "rich_text_section",
            "elements": [
                {"type": "text", "text": "Bring a coupon, "},
                {"type": "user", "user_id": "U_HOME_PAX"},
                {"type": "text", "text": " and "},
                {"type": "user", "user_id": "U_NO_F3_NAME"},
                {"type": "text", "text": ". See "},
                {"type": "channel", "channel_id": "C_HOME"},
                {"type": "text", "text": " "},
                {"type": "broadcast", "range": "channel"},
                {"type": "usergroup", "usergroup_id": "S_HOME"},
            ],
        }
    ],
}


def _submit_body(*, send=None, update_mode=None, files=None, rich=WRITTEN, title="Coupon Carnage") -> dict:
    values = {
        actions.EVENT_PREBLAST_TITLE: {actions.EVENT_PREBLAST_TITLE: {"type": "plain_text_input", "value": title}},
        actions.EVENT_PREBLAST_MOLESKINE_EDIT: {
            actions.EVENT_PREBLAST_MOLESKINE_EDIT: {"type": "rich_text_input", "rich_text_value": rich}
        },
        actions.EVENT_PREBLAST_IMAGE: {actions.EVENT_PREBLAST_IMAGE: {"type": "file_input", "files": files or []}},
    }
    if send:
        values[actions.EVENT_PREBLAST_SEND_OPTIONS] = {
            actions.EVENT_PREBLAST_SEND_OPTIONS: {"type": "radio_buttons", "selected_option": {"value": send}}
        }
    if update_mode:
        values[actions.EVENT_PREBLAST_UPDATE_MODE] = {
            actions.EVENT_PREBLAST_UPDATE_MODE: {"type": "radio_buttons", "selected_option": {"value": update_mode}}
        }
    return {
        "user": {"id": "U_ACTOR"},
        "view": {
            "id": "V_FORM",
            "callback_id": actions.OTHER_REGION_PREBLAST_CALLBACK_ID,
            "private_metadata": json.dumps({"event_instance_id": 7}),
            "state": {"values": values},
        },
    }


@pytest.fixture
def saving(brook, monkeypatch):
    brook.preblast_service = MagicMock()
    brook.preblast_service.build_update_command.side_effect = lambda event, **fields: fields
    monkeypatch.setattr(orp, "_build_preblast_service", lambda: brook.preblast_service)
    brook.send_preblast = MagicMock()
    monkeypatch.setattr(orp, "send_preblast", brook.send_preblast)
    brook.wait_view = MagicMock()
    monkeypatch.setattr(orp, "update_submission_wait_view", brook.wait_view)
    brook.upload = MagicMock(return_value={"preblast_image_url": "https://storage/7_F1_preblast.png"})
    monkeypatch.setattr(orp, "_upload_preblast_image", brook.upload)
    # U_HOME_PAX has an F3 name among the viewer's workspace members; the submitter has none in Brook's.
    brook.database.find_join_records2.return_value = [
        (SimpleNamespace(slack_id="U_HOME_PAX"), SimpleNamespace(f3_name="Pickle"))
    ]
    brook.database.find_first_record.return_value = None
    brook.database.get.side_effect = lambda model, _id: SimpleNamespace(name="Brook", f3_name="Moneyball")
    return brook


def _saved(state) -> dict:
    command = state.preblast_service.save_event_update.call_args.args[0]
    assert state.preblast_service.save_event_update.call_args.kwargs == {"existing_event": state.event}
    return command


def test_saving_stores_the_preblast_with_mentions_as_text_and_posts_it_through_that_regions_bot(saving):
    client = MagicMock()
    body = _submit_body(send="Send now")

    orp.handle_other_region_preblast_edit(body, client, MagicMock(), {}, HOME_REGION)

    saved = _saved(saving)
    assert saved["name"] == "Coupon Carnage"
    assert saved["preblast_rich"]["elements"][0]["elements"] == [
        {"type": "text", "text": "Bring a coupon, "},
        {"type": "text", "text": "Pickle"},
        {"type": "text", "text": " and "},
        {"type": "text", "text": "a PAX"},
        {"type": "text", "text": ". See "},
        {"type": "text", "text": "a channel in another region's Slack"},
        {"type": "text", "text": " "},
        {"type": "text", "text": "@channel"},
        {"type": "text", "text": "a group in another region's Slack"},
    ]
    assert "Pickle" in saved["preblast"] and "U_HOME_PAX" not in saved["preblast"]
    # Location, event tag, start time, Co-Qs and channel stay as the event's region set them.
    assert set(saved) == {"name", "preblast_rich", "preblast", "meta_updates"}
    assert saved["meta_updates"] is None
    # Names among the viewer's workspace members.
    filters = saving.database.find_join_records2.call_args.args[2]
    assert "T_HOME" in str(filters[2].compile(compile_kwargs={"literal_binds": True}))
    send = saving.send_preblast.call_args
    assert send.args == (body, client, ANY, {}, HOME_REGION, 7)
    assert send.kwargs == {
        "repost": False,
        "warning": None,
        "post_client": saving.target_client,
        "post_settings": saving.settings,
        "poster_label": "Moneyball",
    }


@pytest.mark.parametrize("send", ["Send now", "Send a day before the event"])
@pytest.mark.parametrize("typed", ["channel", "here", "everyone", "pickle"])
def test_a_typed_mention_in_the_title_is_saved_so_that_no_later_post_can_make_it_live(saving, send, typed):
    body = _submit_body(send=send, title=f"Coupons @{typed} & more")

    orp.handle_other_region_preblast_edit(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    assert _saved(saving)["name"] == f"Coupons @\u2060{typed} & more"


def test_a_typed_mention_code_is_saved_so_that_no_later_post_can_make_it_live(saving):
    written = {
        "type": "rich_text",
        "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": "Hi <!here>"}]}],
    }

    orp.handle_other_region_preblast_edit(
        _submit_body(title="Hills <!channel>", rich=written), MagicMock(), MagicMock(), {}, HOME_REGION
    )

    saved = _saved(saving)
    assert saved["name"] == "Hills <\u2060!channel>"
    assert saved["preblast_rich"]["elements"][0]["elements"] == [{"type": "text", "text": "Hi <\u2060!here>"}]
    assert saved["preblast"].strip() == "Hi <\u2060!here>"


def test_a_blank_title_leaves_the_events_title_alone(saving):
    orp.handle_other_region_preblast_edit(_submit_body(title=None), MagicMock(), MagicMock(), {}, HOME_REGION)

    assert _saved(saving)["name"] is None


@pytest.mark.parametrize(("update_mode", "repost"), [("Update preblast", False), ("Repost preblast", True)])
def test_a_posted_preblast_is_updated_or_reposted_there(saving, update_mode, repost):
    saving.event = _event(preblast_ts=1700000000.0001)

    orp.handle_other_region_preblast_edit(
        _submit_body(update_mode=update_mode), MagicMock(), MagicMock(), {}, HOME_REGION
    )

    assert saving.send_preblast.call_args.kwargs["repost"] is repost


def test_a_preblast_sent_later_is_saved_without_posting(saving):
    client = MagicMock()

    orp.handle_other_region_preblast_edit(
        _submit_body(send="Send a day before the event"), client, MagicMock(), {}, HOME_REGION
    )

    assert _saved(saving)["name"] == "Coupon Carnage"
    saving.send_preblast.assert_not_called()
    result = saving.wait_view.call_args.kwargs
    assert (result["client"], result["view_id"], result["title"]) == (client, "V_FORM", "Complete!")


def test_a_region_not_on_slack_saves_the_preblast_without_posting(saving):
    # Posted earlier, before the region left Slack: there is no workspace to update it in.
    saving.event = _event(preblast_ts=1700000000.0001)
    saving.settings = None

    orp.handle_other_region_preblast_edit(
        _submit_body(update_mode="Update preblast"), MagicMock(), MagicMock(), {}, HOME_REGION
    )

    assert _saved(saving)["name"] == "Coupon Carnage"
    saving.send_preblast.assert_not_called()
    result = saving.wait_view.call_args.kwargs
    assert result["title"] == "Not posted"
    assert "isn't on Slack" in result["text"]


def test_a_preblast_saved_for_later_in_a_region_not_on_slack_is_simply_saved(saving):
    saving.settings = None

    orp.handle_other_region_preblast_edit(_submit_body(), MagicMock(), MagicMock(), {}, HOME_REGION)

    assert _saved(saving)["name"] == "Coupon Carnage"
    assert saving.wait_view.call_args.kwargs["title"] == "Complete!"


def test_failed_app_lookup_reports_the_preblast_saved_in_the_other_region(saving, monkeypatch):
    monkeypatch.setattr(orp, "send_preblast", event_preblast.send_preblast)
    lookup = MagicMock(side_effect=BotLookupError)
    monkeypatch.setattr(event_preblast, "build_preblast_info", lookup)

    orp.handle_other_region_preblast_edit(_submit_body(send="Send now"), MagicMock(), MagicMock(), {}, HOME_REGION)

    assert _saved(saving)["name"] == "Coupon Carnage"
    lookup.assert_called_once()
    saving.target_client.chat_postMessage.assert_not_called()
    saving.target_client.chat_update.assert_not_called()
    assert (
        "Preblast saved, but it couldn't be posted in that region's Slack" in saving.wait_view.call_args.kwargs["text"]
    )


def test_a_workspace_without_a_bot_saves_and_says_the_preblast_was_not_posted(saving):
    saving.target_client = None
    logger = MagicMock()

    orp.handle_other_region_preblast_edit(_submit_body(send="Send now"), MagicMock(), logger, {}, HOME_REGION)

    assert _saved(saving)["name"] == "Coupon Carnage"
    saving.send_preblast.assert_not_called()
    result = saving.wait_view.call_args.kwargs
    assert result["title"] == "Not posted"
    assert "region 200" in logger.error.call_args.args[0]


@pytest.mark.parametrize("change", [{"is_q": False}, {"is_open": False}, {"region_id": 1}])
def test_a_submission_from_anyone_but_the_q_of_an_open_event_saves_nothing(saving, change):
    for key, value in change.items():
        setattr(saving, key, value)

    orp.handle_other_region_preblast_edit(_submit_body(send="Send now"), MagicMock(), MagicMock(), {}, HOME_REGION)

    saving.preblast_service.save_event_update.assert_not_called()
    saving.send_preblast.assert_not_called()
    saving.upload.assert_not_called()
    assert saving.wait_view.call_args.kwargs["title"] == "Preblast not saved"


def test_a_photo_is_copied_from_the_submitters_workspace_into_public_storage(saving):
    client = MagicMock()
    photo = {"id": "F1", "filetype": "png", "url_private_download": "https://files.slack.com/F1"}

    orp.handle_other_region_preblast_edit(
        _submit_body(send="Send now", files=[photo]), client, MagicMock(), {}, HOME_REGION
    )

    # The file is in the submitter's workspace, so their bot downloads it; the post links the stored copy.
    assert saving.upload.call_args.args == (photo, 7, client, ANY)
    assert _saved(saving)["meta_updates"] == {"preblast_image_url": "https://storage/7_F1_preblast.png"}


def test_a_failed_photo_upload_still_saves_and_warns(saving):
    saving.upload.return_value = None

    orp.handle_other_region_preblast_edit(
        _submit_body(send="Send now", files=[{"id": "F1"}]), MagicMock(), MagicMock(), {}, HOME_REGION
    )

    assert _saved(saving)["meta_updates"] is None
    assert saving.send_preblast.call_args.kwargs["warning"] == orp.PREBLAST_IMAGE_UPLOAD_FAILED_TEXT


# ── Taking myself off the Q ─────────────────────────────────────────────────


def _remove_q_body() -> dict:
    return {
        "user": {"id": "U_ACTOR"},
        "actions": [{"action_id": actions.OTHER_REGION_PREBLAST_REMOVE_Q, "value": "7"}],
        "view": {"id": "V_FORM", "private_metadata": json.dumps({"event_instance_id": 7})},
    }


@pytest.fixture
def removing(brook, monkeypatch):
    from features.calendar import home

    brook.preblast_service = MagicMock()
    monkeypatch.setattr(orp, "_build_preblast_service", lambda: brook.preblast_service)
    brook.update_post = MagicMock()
    monkeypatch.setattr(home, "update_other_region_preblast_post", brook.update_post)
    return brook


def test_the_q_comes_off_and_that_regions_post_is_updated_there(removing):
    client = MagicMock()
    logger = MagicMock()

    orp.handle_other_region_preblast_remove_q(_remove_q_body(), client, logger, {}, HOME_REGION)

    removing.preblast_service.remove_q.assert_called_once_with(7, 42)
    removing.update_post.assert_called_once_with(logger, {}, 7, 200, "U_ACTOR", 42, None)
    update = client.views_update.call_args.kwargs
    assert update["view_id"] == "V_FORM"
    assert "off the Q" in json.dumps(update["view"]["blocks"])
    assert "submit" not in update["view"]


@pytest.mark.parametrize("change", [{"is_q": False}, {"is_open": False}, {"region_id": 1}])
def test_taking_off_the_q_is_refused_outside_an_open_event_of_another_region_the_member_qs(removing, change):
    for key, value in change.items():
        setattr(removing, key, value)
    client = MagicMock()

    orp.handle_other_region_preblast_remove_q(_remove_q_body(), client, MagicMock(), {}, HOME_REGION)

    removing.preblast_service.remove_q.assert_not_called()
    removing.update_post.assert_not_called()
    assert "off the Q" not in json.dumps(client.views_update.call_args.kwargs["view"])


def test_a_failed_removal_says_so_and_leaves_the_post_alone(removing):
    removing.preblast_service.remove_q.side_effect = RuntimeError("api down")
    client = MagicMock()
    logger = MagicMock()

    orp.handle_other_region_preblast_remove_q(_remove_q_body(), client, logger, {}, HOME_REGION)

    removing.update_post.assert_not_called()
    assert "couldn't take you off" in json.dumps(client.views_update.call_args.kwargs["view"])
    assert "event instance 7" in logger.exception.call_args.args[0]


# ── The /preblast menu ──────────────────────────────────────────────────────


@pytest.mark.parametrize(("event_region_id", "other_region"), [(200, True), (1, False)])
def test_the_preblast_menu_opens_another_regions_event_in_the_form_its_q_can_submit(
    monkeypatch, event_region_id, other_region
):
    from features.calendar import event_preblast

    monkeypatch.setattr(event_preblast, "get_event_region_id", lambda _id: event_region_id)
    monkeypatch.setattr(orp, "open_other_region_preblast_form", MagicMock())
    monkeypatch.setattr(event_preblast, "build_event_preblast_form", MagicMock())
    body = {
        "user": {"id": "U_ACTOR"},
        "view": {"id": "V_SELECT"},
        "actions": [{"action_id": f"{actions.EVENT_PREBLAST_FILL_BUTTON}_7", "value": "7"}],
    }
    client = MagicMock()

    event_preblast.handle_event_preblast_select(body, client, MagicMock(), {}, HOME_REGION)

    if other_region:
        orp.open_other_region_preblast_form.assert_called_once_with(
            body, client, ANY, HOME_REGION, 7, update_view_id="V_SELECT"
        )
        event_preblast.build_event_preblast_form.assert_not_called()
    else:
        orp.open_other_region_preblast_form.assert_not_called()
        assert event_preblast.build_event_preblast_form.call_args.kwargs["event_instance_id"] == 7


def test_the_preblast_menu_lists_the_members_qs_in_every_region(monkeypatch):
    import datetime

    from features.calendar import event_preblast

    monkeypatch.setattr(event_preblast, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))
    monkeypatch.setattr(event_preblast, "current_date_cst", lambda: datetime.date(2026, 12, 3))
    events = [
        SimpleNamespace(
            id=21, start_date=datetime.date(2026, 12, 4), org=SimpleNamespace(name="Brook AO"), event_types=[]
        )
    ]
    query = MagicMock(return_value=events)
    monkeypatch.setattr(event_preblast, "upcoming_qs_awaiting_preblast", query)
    client = MagicMock()

    event_preblast.build_event_preblast_select_form(
        {"user": {"id": "U_ACTOR"}, "trigger_id": "T"}, client, MagicMock(), {}, HOME_REGION
    )

    query.assert_called_once_with(42, 1, datetime.date(2026, 12, 3))
    assert f"{actions.EVENT_PREBLAST_FILL_BUTTON}_21" in json.dumps(client.views_open.call_args.kwargs["view"])


def test_the_form_and_its_off_the_q_button_are_routed():
    from utilities.routing import MAIN_MAPPER

    assert MAIN_MAPPER["view_submission"][actions.OTHER_REGION_PREBLAST_CALLBACK_ID] == (
        orp.handle_other_region_preblast_edit,
        False,
        True,
    )
    assert MAIN_MAPPER["block_actions"][actions.OTHER_REGION_PREBLAST_REMOVE_Q] == (
        orp.handle_other_region_preblast_remove_q,
        False,
        False,
    )


# ── Review fixes ────────────────────────────────────────────────────────────


def test_the_regions_own_mentions_are_shown_as_text_so_a_save_keeps_them_readable(brook):
    """The stored preblast was written in Brook's workspace; its IDs mean nothing in the viewer's, where saving would
    otherwise turn every one of them into "a PAX"."""
    brook.event = _event(
        org_name="Brook AO",
        preblast_rich={
            "type": "rich_text",
            "elements": [
                {
                    "type": "rich_text_section",
                    "elements": [
                        {"type": "user", "user_id": "U_BROOK_Q"},
                        {"type": "channel", "channel_id": "C_BROOK_AO"},
                    ],
                }
            ],
        },
    )
    brook.database.find_join_records2.return_value = [
        (SimpleNamespace(slack_id="U_BROOK_Q"), SimpleNamespace(f3_name="Pickle"))
    ]
    client = _loading_client()

    orp.open_other_region_preblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7)

    blocks = json.dumps(client.views_update.call_args.kwargs["view"]["blocks"])
    assert '"text": "Pickle"' in blocks
    assert "U_BROOK_Q" not in blocks and "C_BROOK_AO" not in blocks
    # Names are looked up among Brook's workspace members.
    filters = brook.database.find_join_records2.call_args.args[2]
    assert "T_200" in str(filters[2].compile(compile_kwargs={"literal_binds": True}))


def test_brooks_template_is_shown_with_its_mentions_as_text(brook):
    brook.settings = _brook_settings(
        preblast_moleskin_template={
            "type": "rich_text",
            "elements": [{"type": "rich_text_section", "elements": [{"type": "user", "user_id": "U_BROOK_SITEQ"}]}],
        }
    )
    client = _loading_client()

    orp.open_other_region_preblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7)

    blocks = json.dumps(client.views_update.call_args.kwargs["view"]["blocks"])
    assert "U_BROOK_SITEQ" not in blocks
    assert '"text": "a PAX"' in blocks


def test_a_form_slack_rejects_says_it_could_not_load(brook):
    from slack_sdk.errors import SlackApiError

    client = _loading_client()
    client.views_update.side_effect = [SlackApiError("rejected", {"error": "invalid_blocks"}), {"ok": True}]
    logger = MagicMock()

    orp.open_other_region_preblast_form(_open_body(), client, logger, HOME_REGION, 7)

    last = client.views_update.call_args.kwargs
    assert last["view_id"] == "V_FORM"
    assert "couldn't load" in json.dumps(last["view"]["blocks"])
    assert "event instance 7" in logger.exception.call_args.args[0]


def test_a_title_cannot_mention_anyone_in_the_bot_log():
    _viewer, _target, calls = _send_across(q_slack_id="U_THERE", name="<!channel> <@U_SOMEONE>")

    log = calls.post_bot_log.call_args.kwargs["text"]
    assert "<!channel>" not in log and "<@U_SOMEONE>" not in log
    assert "&lt;!channel&gt;" in log


def test_taking_off_the_q_updates_the_post_even_when_the_notice_fails(removing):
    from slack_sdk.errors import SlackApiError

    client = MagicMock()
    client.views_update.side_effect = SlackApiError("gone", {"error": "not_found"})
    logger = MagicMock()

    orp.handle_other_region_preblast_remove_q(_remove_q_body(), client, logger, {}, HOME_REGION)

    removing.preblast_service.remove_q.assert_called_once_with(7, 42)
    removing.update_post.assert_called_once()
    assert "event instance 7" in logger.error.call_args.args[0]


def test_a_title_cannot_mention_anyone_in_the_post(monkeypatch):
    from features.calendar import event_preblast

    event_service = MagicMock()
    event_service.get_by_id.return_value = _event(name="<!channel> Coupons", preblast="Bring one.")
    attendance_service = MagicMock()
    attendance_service.get_planned_for_event_instance.return_value = []
    monkeypatch.setattr(event_preblast, "_build_event_instance_service", lambda: event_service)
    monkeypatch.setattr(event_preblast, "_build_attendance_service", lambda: attendance_service)

    info = event_preblast.build_preblast_info(None, MagicMock(), MagicMock(), {}, _brook_settings(), 7)

    summary = info.preblast_blocks[0]["text"]["text"]
    assert summary.startswith("*Preblast: &lt;!channel&gt; Coupons*")


def _q_lookup_fails(monkeypatch):
    def fail(*_a):
        raise RuntimeError("api down")

    monkeypatch.setattr(orp, "_user_is_q", fail)


def test_a_save_whose_checks_fail_says_so_and_saves_nothing(saving, monkeypatch):
    _q_lookup_fails(monkeypatch)
    logger = MagicMock()

    orp.handle_other_region_preblast_edit(_submit_body(send="Send now"), MagicMock(), logger, {}, HOME_REGION)

    saving.preblast_service.save_event_update.assert_not_called()
    saving.send_preblast.assert_not_called()
    assert saving.wait_view.call_args.kwargs["title"] == "Preblast not saved"
    assert "event instance 7" in logger.exception.call_args.args[0]


def test_a_save_of_an_event_deleted_after_its_checks_says_so(saving):
    saving.event = None

    orp.handle_other_region_preblast_edit(_submit_body(send="Send now"), MagicMock(), MagicMock(), {}, HOME_REGION)

    saving.preblast_service.save_event_update.assert_not_called()
    result = saving.wait_view.call_args.kwargs
    assert (result["title"], result["text"]) == ("Preblast not saved", orp.NOT_FOUND_TEXT)


def test_taking_off_the_q_when_its_checks_fail_says_so_and_changes_nothing(removing, monkeypatch):
    _q_lookup_fails(monkeypatch)
    client = MagicMock()
    logger = MagicMock()

    orp.handle_other_region_preblast_remove_q(_remove_q_body(), client, logger, {}, HOME_REGION)

    removing.preblast_service.remove_q.assert_not_called()
    removing.update_post.assert_not_called()
    assert "couldn't take you off" in json.dumps(client.views_update.call_args.kwargs["view"])
    assert "event instance 7" in logger.exception.call_args.args[0]


def test_the_preblast_menu_offers_at_most_slacks_100_options(monkeypatch):
    import datetime

    from features.calendar import event_preblast

    monkeypatch.setattr(event_preblast, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))
    events = [
        SimpleNamespace(
            id=i, start_date=datetime.date(2026, 12, 4), org=SimpleNamespace(name=f"AO {i}"), event_types=[]
        )
        for i in range(1, 131)
    ]
    monkeypatch.setattr(event_preblast, "upcoming_qs_awaiting_preblast", lambda *_a: events)
    client = MagicMock()

    event_preblast.build_event_preblast_select_form(
        {"user": {"id": "U_ACTOR"}, "trigger_id": "T"}, client, MagicMock(), {}, HOME_REGION
    )

    blocks = client.views_open.call_args.kwargs["view"]["blocks"]
    select = next(b for b in blocks if b.get("block_id") == actions.EVENT_PREBLAST_SELECT)
    options = select["element"]["options"]
    # Soonest first, so the 100 offered are the next ones due.
    assert [o["value"] for o in options] == [str(i) for i in range(1, 101)]


def _send_option_values(blocks) -> list[str]:
    block = next(b for b in blocks if b.get("block_id") == actions.EVENT_PREBLAST_SEND_OPTIONS)
    return [o["value"] for o in block["element"]["options"]]


@pytest.mark.parametrize(
    ("automated_option", "event_meta", "offered"),
    [
        ("all", {}, ["Send now", "Send a day before the event"]),
        ("q_only", {}, ["Send now", "Send a day before the event"]),
        ("disable", {}, ["Send now"]),
        (None, {}, ["Send now"]),
        ("all", {"do_not_send_auto_preblasts": True}, ["Send now"]),
    ],
)
def test_a_day_before_is_offered_only_when_that_regions_job_will_send_it(brook, automated_option, event_meta, offered):
    brook.settings = _brook_settings(automated_preblast_option=automated_option)
    brook.event = _event(meta=event_meta, start_date=date(2099, 7, 1))
    client = _loading_client()

    orp.open_other_region_preblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7)

    blocks = client.views_update.call_args.kwargs["view"]["blocks"]
    assert _send_option_values(blocks) == offered
    initial = next(b for b in blocks if b.get("block_id") == actions.EVENT_PREBLAST_SEND_OPTIONS)
    assert initial["element"]["initial_option"]["value"] == offered[-1]


def test_a_save_that_fails_says_so_and_posts_nothing(saving):
    saving.preblast_service.save_event_update.side_effect = RuntimeError("api down")
    logger = MagicMock()

    orp.handle_other_region_preblast_edit(_submit_body(send="Send now"), MagicMock(), logger, {}, HOME_REGION)

    saving.send_preblast.assert_not_called()
    assert saving.wait_view.call_args.kwargs["title"] == "Preblast not saved"
    assert "event instance 7" in logger.exception.call_args.args[0]


@pytest.mark.parametrize("failing", ["get_target_settings", "send_preblast"])
def test_a_saved_preblast_whose_post_fails_says_it_was_saved_but_not_posted(saving, monkeypatch, failing):
    def fail(*_a, **_k):
        raise RuntimeError("api down")

    monkeypatch.setattr(orp, failing, fail)
    logger = MagicMock()

    orp.handle_other_region_preblast_edit(_submit_body(send="Send now"), MagicMock(), logger, {}, HOME_REGION)

    assert _saved(saving)["name"] == "Coupon Carnage"
    result = saving.wait_view.call_args.kwargs
    assert result["title"] == "Not posted"
    assert "Preblast saved" in result["text"]
    assert "event instance 7" in logger.exception.call_args.args[0]


def test_a_plain_text_preblast_is_shown_instead_of_the_template(brook):
    brook.event = _event(preblast="Hill repeats", preblast_rich=None)
    client = _loading_client()

    orp.open_other_region_preblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7)

    blocks = json.dumps(client.views_update.call_args.kwargs["view"]["blocks"])
    assert "Hill repeats" in blocks
    assert "brook template" not in blocks


def test_a_post_in_the_submitters_own_workspace_keeps_its_link_whichever_settings_copy_is_passed():
    from application.preblast import PreblastPostDecision
    from application.preblast.service import PostMode
    from features.calendar import event_preblast

    client = MagicMock()
    client.chat_postMessage.return_value = {"ts": "1761800000.000100"}
    info = event_preblast.PreblastInfo(
        event_record=_event(), attendance_records=[], preblast_blocks=[], action_blocks=[], attendance_slack_dict={}
    )
    svc = MagicMock()
    svc.persist_posted_preblast.return_value.previous_preblast_ts = None
    svc.decide_post_mode.return_value = PreblastPostDecision(
        mode=PostMode.POST_NEW, desired_channel_id="C_HOME", posted_channel_id="C_HOME", existing_preblast_ts=None
    )
    wait_view = MagicMock()
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(event_preblast, "build_preblast_info", MagicMock(return_value=info))
        mp.setattr(event_preblast, "_build_preblast_service", lambda: svc)
        mp.setattr(event_preblast, "get_preblast_channel", lambda *_a: "C_HOME")
        mp.setattr(event_preblast, "get_user_names", MagicMock(return_value=(["Q"], [None])))
        mp.setattr(event_preblast, "post_bot_log", MagicMock())
        mp.setattr(event_preblast, "update_submission_wait_view", wait_view)
        event_preblast.send_preblast(
            body={"user": {"id": "U_ACTOR"}, "view": {"id": "V_SUBMIT"}},
            client=client,
            logger=MagicMock(),
            region_record=SimpleNamespace(org_id=1, team_id="T_HOME"),
            event_instance_id=7,
            post_client=client,
            # A second copy of the same workspace's settings, as a cache miss returns.
            post_settings=SimpleNamespace(org_id=1, team_id="T_HOME"),
        )

    text = wait_view.call_args.kwargs["text"]
    assert "successfully!" in text and "slack://channel?team=T_HOME" in text
    assert "that region's Slack" not in text


def test_the_post_goes_to_the_regions_saved_settings_over_this_instances_cache(saving, monkeypatch):
    stale, saved = _brook_settings(preblast_destination_channel="C_OLD"), _brook_settings()
    monkeypatch.setattr(orp, "get_target_settings", lambda org_id, stored=False: saved if stored else stale)

    orp.handle_other_region_preblast_edit(_submit_body(send="Send now"), MagicMock(), MagicMock(), {}, HOME_REGION)

    assert saving.send_preblast.call_args.kwargs["post_settings"] is saved


def test_taking_off_the_q_confirms_even_when_a_later_region_lookup_fails(removing, monkeypatch):
    def region_id(_id):
        if removing.preblast_service.remove_q.called:
            raise RuntimeError("db down")
        return 200

    monkeypatch.setattr(orp, "get_event_region_id", region_id)
    client = MagicMock()

    orp.handle_other_region_preblast_remove_q(_remove_q_body(), client, MagicMock(), {}, HOME_REGION)

    removing.preblast_service.remove_q.assert_called_once_with(7, 42)
    removing.update_post.assert_called_once()
    assert "off the Q" in json.dumps(client.views_update.call_args.kwargs["view"])


def test_a_region_can_still_mention_its_own_channel_in_its_own_title(monkeypatch):
    from features.calendar import event_preblast

    event_service = MagicMock()
    event_service.get_by_id.return_value = _event(name="Coupons @channel", preblast="Bring one.")
    attendance_service = MagicMock()
    attendance_service.get_planned_for_event_instance.return_value = []
    monkeypatch.setattr(event_preblast, "_build_event_instance_service", lambda: event_service)
    monkeypatch.setattr(event_preblast, "_build_attendance_service", lambda: attendance_service)

    info = event_preblast.build_preblast_info(None, MagicMock(), MagicMock(), {}, _brook_settings(), 7)

    assert info.preblast_blocks[0]["text"]["text"].startswith("*Preblast: Coupons @channel*")


@pytest.mark.parametrize(
    "nodes",
    [
        [{"type": "text", "text": "<!channel>"}],
        [{"type": "text", "text": "<", "style": {"bold": True}}, {"type": "text", "text": "!channel>"}],
        [{"type": "text", "text": "Hi <"}, {"type": "text", "text": "@U_SOMEONE>", "style": {"italic": True}}],
        [{"type": "text", "text": "<{}!channel>"}],
        [{"type": "text", "text": "<{"}, {"type": "text", "text": "}!channel>", "style": {"bold": True}}],
        [{"type": "link", "url": "https://example.com/<!channel>"}],
        [{"type": "user", "user_id": "U_TAGGED"}],
    ],
)
def test_no_mention_code_survives_in_the_text_that_region_later_posts(monkeypatch, nodes):
    tagged = SimpleNamespace(slack_id="U_TAGGED"), SimpleNamespace(f3_name="<!channel>")
    monkeypatch.setattr(orp.DbManager, "find_join_records2", lambda *a, **k: [tagged])
    monkeypatch.setattr(helper_functions, "get_user_names", lambda ids, *a, **k: ["Pickle" for _ in ids])
    monkeypatch.setattr(helper_functions, "get_channel_names", lambda ids, *a, **k: ["social" for _ in ids])
    block = {"type": "rich_text", "elements": [{"type": "rich_text_section", "elements": nodes}]}

    converted = orp.foreign_references_as_text([block], "T_HERE", None)[0]
    posted = helper_functions.replace_user_channel_ids(
        helper_functions.parse_rich_block(converted), SimpleNamespace(team_id="T_THERE"), MagicMock(), MagicMock()
    )

    assert posted.replace("\u2060", "") != posted
    assert not re.search("<[!@]", posted)
