import json
import os
import re
import sys
from datetime import date

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import Attendance, Attendance_Type, EventInstance, Org, SlackUser, User
from slack_sdk.errors import SlackApiError

from features.calendar import other_region_backblast as orb
from features.calendar import other_region_preblast as orp
from infrastructure.api_client.exceptions import F3ApiError
from utilities.slack import actions

HOME_REGION = SimpleNamespace(org_id=1, team_id="T_HOME")
TODAY = date(2026, 7, 1)
TEMPLATE = {
    "type": "rich_text",
    "elements": [
        {
            "type": "rich_text_section",
            "elements": [{"type": "text", "text": "brook template "}, {"type": "user", "user_id": "U_BROOK_9"}],
        }
    ],
}


def _brook_settings(**settings):
    return SimpleNamespace(
        **{
            "org_id": 200,
            "team_id": "T_200",
            "default_backblast_destination": "specified_channel",
            "backblast_destination_channel": "C_BROOK_BB",
            "backblast_moleskin_template": TEMPLATE,
            "backblast_weather_enabled": None,
            "custom_fields": {"Coupons": {"name": "Coupons", "enabled": True}},
            "bot_log_channel": "C_LOG",
            **settings,
        }
    )


def _attendance(user_id, attendance_type, f3_name, is_planned=True):
    return SimpleNamespace(
        user_id=user_id,
        attendance_type=attendance_type,
        is_planned=is_planned,
        user=SimpleNamespace(id=user_id, f3_name=f3_name),
    )


USERS = {42: "Visitor", 43: "Co Visitor", 50: "Brook Pax", 51: "Far Pax"}


@pytest.fixture
def brook(monkeypatch):
    """Event 7 is at Brook (region 200); the viewer (user 42) is in region 1's workspace and is its Q."""
    state = SimpleNamespace(
        settings=_brook_settings(),
        target_client=MagicMock(),
        event=SimpleNamespace(
            id=7,
            name="The Grind",
            org_id=20,
            org=SimpleNamespace(id=20, name="Brook AO", meta={"slack_channel_id": "C_BROOK_AO"}),
            event_types=[SimpleNamespace(name="Bootcamp")],
            start_date=TODAY,
            location_id=4,
            backblast_ts=None,
            backblast_rich=None,
            backblast=None,
            pax_count=None,
            meta={"Coupons": "yes", "weather": {"status": "captured"}, "preblast_image": "x"},
        ),
        planned=[
            _attendance(42, Attendance_Type.q, "Visitor"),
            _attendance(43, Attendance_Type.co_q, "Co Visitor"),
            _attendance(50, Attendance_Type.pax, "Brook Pax"),
        ],
        actual=[],
        inactive=[],
        is_q=True,
        is_open=True,
        region_id=200,
        labels={42: "Visitor", 43: "<@U_BROOK_43>", 50: "<@U_BROOK_50>", 51: "Far Pax"},
    )
    state.target_client.chat_postMessage.return_value = {"channel": "C_BROOK_BB", "ts": "1700000000.000100"}
    monkeypatch.setattr(orb, "current_date_cst", lambda: TODAY)
    monkeypatch.setattr(orb, "get_event_region_id", lambda _id: state.region_id)
    monkeypatch.setattr(orb, "is_event_open_to_other_regions", lambda _id: state.is_open)
    monkeypatch.setattr(orb, "_user_is_q", lambda _id, user_id: state.is_q and user_id == 42)
    monkeypatch.setattr(orb, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))
    monkeypatch.setattr(orb, "get_target_settings", lambda org_id, stored=False: state.settings)
    monkeypatch.setattr(
        orb, "slack_client_for_team", lambda team_id: state.target_client if team_id == "T_200" else None
    )
    monkeypatch.setattr(orb, "user_label_in_workspace", lambda user_id, team_id: state.labels[user_id])
    state.save = MagicMock(return_value={"eventInstanceId": 7, "meta": {}})
    monkeypatch.setattr(orb, "save_backblast", state.save)
    monkeypatch.setattr(orb, "capture_backblast_weather", MagicMock(return_value=None))
    state.upload = MagicMock(return_value=(["https://img/full.png"], [], ["F1"], ["https://img/low.png"]))
    monkeypatch.setattr(orb, "upload_files_to_storage", state.upload)
    state.bot_log = MagicMock()
    monkeypatch.setattr(orb, "post_bot_log", state.bot_log)
    state.cross_post = MagicMock()
    monkeypatch.setattr(orb, "cross_post_downrange", state.cross_post)

    def get(model, record_id, **_kwargs):
        if model is EventInstance:
            return state.event
        if model is Org:
            return SimpleNamespace(id=record_id, name="Brook")
        if model is User:
            return SimpleNamespace(id=record_id, f3_name=USERS.get(record_id), avatar_url="https://avatar")
        return None

    def find_records(model, filters, **_kwargs):
        if model is SlackUser:
            return [SimpleNamespace(user_id=i, slack_id=f"U_BROOK_{i}") for i in (42, 43)]
        if model is Attendance:
            planned = "is_planned IS true" in str(filters[1].compile(compile_kwargs={"literal_binds": True}))
            return state.planned if planned else state.actual
        if model is User:
            if any("status" in str(f) for f in filters):
                ids = set(filters[0].right.value)
                return [u for u in state.inactive if u.id in ids]
            ids = filters[0].right.value
            return [SimpleNamespace(id=i, f3_name=USERS.get(i)) for i in ids]
        return []

    state.database = MagicMock()
    state.database.get.side_effect = get
    state.database.find_records.side_effect = find_records
    monkeypatch.setattr(orb, "DbManager", state.database)
    sessions = MagicMock()
    state.bot_query = sessions.return_value.__enter__.return_value.execute
    state.bot_query.return_value.one_or_none.return_value = None
    monkeypatch.setattr("utilities.slack_tokens.refresh.session_scope", sessions)
    # Mentions written in either workspace resolve to no F3 name here, so they read "a PAX".
    preblast_database = MagicMock()
    preblast_database.find_join_records2.return_value = []
    monkeypatch.setattr(orp, "DbManager", preblast_database)
    return state


def _open_body() -> dict:
    return {"user": {"id": "U_ACTOR"}, "trigger_id": "TRIGGER", "view": {"id": "V_HOME"}}


def _loading_client() -> MagicMock:
    client = MagicMock()
    client.views_push.return_value = {"ok": True, "view": {"id": "V_FORM"}}
    return client


def _opened_view(client) -> dict:
    return client.views_update.call_args.kwargs["view"]


def _block_ids(view) -> list[str]:
    return [b.get("block_id") for b in view["blocks"]]


# ── Opening the form ────────────────────────────────────────────────────────


def test_the_q_gets_a_form_without_the_inputs_that_belong_to_one_workspace(brook):
    client = _loading_client()

    orb.open_other_region_backblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7)

    assert "Loading" in json.dumps(client.views_push.call_args.kwargs["view"])
    assert client.views_update.call_args.kwargs["view_id"] == "V_FORM"
    view = _opened_view(client)
    assert view["callback_id"] == actions.OTHER_REGION_BACKBLAST_CALLBACK_ID
    assert json.loads(view["private_metadata"]) == {"event_instance_id": 7}
    ids = _block_ids(view)
    for kept in (
        actions.BACKBLAST_TITLE,
        actions.BACKBLAST_FILE,
        actions.USER_OPTION_LOAD,
        actions.BACKBLAST_NONSLACK_PAX,
        actions.BACKBLAST_FNGS,
        actions.BACKBLAST_COUNT,
        actions.BACKBLAST_MOLESKIN,
        actions.BACKBLAST_OPTIONS,
        actions.BACKBLAST_SEND_OPTIONS,
    ):
        assert kept in ids
    for left_out in (
        actions.BACKBLAST_Q,
        actions.BACKBLAST_COQ,
        actions.BACKBLAST_PAX,
        actions.BACKBLAST_EMAIL_SEND,
        actions.BACKBLAST_AO,
        actions.BACKBLAST_LOCATION,
        actions.BACKBLAST_EVENT_TYPE,
    ):
        assert left_out not in ids
    text = json.dumps(view)
    # The Q and Co-Q are named, not picked; the planned HC starts the PAX list, picked by F3 name.
    assert "*Q:* Visitor, Co Visitor" in text
    pax = next(b for b in view["blocks"] if b.get("block_id") == actions.USER_OPTION_LOAD)
    assert [o["value"] for o in pax["element"]["initial_options"]] == ["50"]
    # The region's template, with its mention as text, since Brook's IDs don't resolve in this workspace.
    assert "brook template " in text and "a PAX" in text and "U_BROOK_9" not in text
    assert '"The Grind"' in text
    brook.target_client.assert_not_called()


def test_a_saved_backblast_starts_from_its_saved_attendees_and_text(brook):
    brook.event.pax_count = 4
    brook.event.backblast_rich = [
        {"type": "section", "text": {"type": "mrkdwn", "text": "header"}},
        {
            "type": "rich_text",
            "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": "saved"}]}],
        },
    ]
    brook.actual = [_attendance(51, Attendance_Type.pax, "Far Pax", is_planned=False)]
    client = MagicMock()

    orb.open_other_region_backblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7, update_view_id="V_PICK")

    client.views_push.assert_not_called()
    assert client.views_update.call_args.kwargs["view_id"] == "V_PICK"
    view = _opened_view(client)
    pax = next(b for b in view["blocks"] if b.get("block_id") == actions.USER_OPTION_LOAD)
    assert [o["value"] for o in pax["element"]["initial_options"]] == ["51"]
    text = json.dumps(view)
    assert "saved" in text and "brook template" not in text
    count = next(b for b in view["blocks"] if b.get("block_id") == actions.BACKBLAST_COUNT)
    assert count["element"]["initial_value"] == "4"


@pytest.mark.parametrize("saved_count", [None, 0, 5])
def test_the_host_app_is_left_out_of_planned_and_saved_pax_without_guessing_the_total(brook, saved_count):
    brook.bot_query.return_value.one_or_none.return_value = ("U_BROOK_50", 50)
    brook.event.pax_count = saved_count
    brook.planned.append(_attendance(51, Attendance_Type.pax, "Far Pax"))
    brook.actual = [_attendance(i, Attendance_Type.pax, USERS[i], is_planned=False) for i in (50, 51)]
    client = _loading_client()

    orb.open_other_region_backblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7)

    view = _opened_view(client)
    assert "*Q:* Visitor, Co Visitor" in json.dumps(view)
    elements = {b.get("block_id"): b["element"] for b in view["blocks"] if "element" in b}
    assert [o["value"] for o in elements[actions.USER_OPTION_LOAD]["initial_options"]] == ["51"]
    assert elements[actions.BACKBLAST_COUNT].get("initial_value") == (None if saved_count is None else str(saved_count))
    assert "T_200" in brook.bot_query.call_args.args[0].compile().params.values()


def test_a_region_with_nowhere_to_post_gets_a_form_that_only_saves(brook):
    brook.settings = None
    client = MagicMock()

    orb.open_other_region_backblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7, update_view_id="V")

    view = _opened_view(client)
    assert actions.BACKBLAST_SEND_OPTIONS not in _block_ids(view)
    assert "saved but not posted" in json.dumps(view)


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (lambda s: setattr(s, "is_q", False), orb.NOT_Q_TEXT),
        (lambda s: setattr(s, "is_open", False), orb.NOT_OPEN_TEXT),
        (lambda s: setattr(s, "region_id", 1), orb.NOT_OTHER_REGION_TEXT),
        (lambda s: setattr(s, "region_id", None), orb.NOT_FOUND_TEXT),
        (lambda s: setattr(s.event, "backblast_ts", 1700000000.0001), orb.ALREADY_POSTED_TEXT),
        (lambda s: setattr(s.event, "start_date", date(2026, 7, 2)), orb.NOT_YET_TEXT),
    ],
    ids=["not_the_q", "private_or_closed", "own_region", "deleted", "already_posted", "not_yet"],
)
def test_a_member_who_may_not_write_it_is_told_why(brook, change, reason):
    change(brook)
    client = MagicMock()
    logger = MagicMock()

    orb.open_other_region_backblast_form(_open_body(), client, logger, HOME_REGION, 7, update_view_id="V")

    assert json.dumps(_opened_view(client)["blocks"]) == json.dumps([orb._section(reason)])
    logger.warning.assert_called_once_with("Refused another region's backblast on event instance 7")


# ── Submitting it ───────────────────────────────────────────────────────────


def _submit_body(send="Send now", pax=("50", "51"), moleskin=None, **extra_values) -> dict:
    values = {
        actions.BACKBLAST_TITLE: {"type": "plain_text_input", "value": "Hot & Heavy"},
        actions.USER_OPTION_LOAD: {
            "type": "multi_external_select",
            "selected_options": [{"value": v} for v in pax],
        },
        actions.BACKBLAST_FNGS: {"type": "plain_text_input", "value": "Newbie"},
        actions.BACKBLAST_NONSLACK_PAX: {"type": "plain_text_input", "value": None},
        actions.BACKBLAST_MOLESKIN: {
            "type": "rich_text_input",
            "rich_text_value": moleskin
            or {
                "type": "rich_text",
                "elements": [
                    {
                        "type": "rich_text_section",
                        "elements": [
                            {"type": "text", "text": "Great work "},
                            {"type": "user", "user_id": "U_HOME_5"},
                            {"type": "broadcast", "range": "channel"},
                        ],
                    }
                ],
            },
        },
        actions.BACKBLAST_SEND_OPTIONS: {"type": "radio_buttons", "selected_option": {"value": send}},
        **extra_values,
    }
    return {
        "user": {"id": "U_ACTOR"},
        "submission_view_id": "V_WAIT",
        "view": {
            "id": "V_FORM",
            "private_metadata": json.dumps({"event_instance_id": 7}),
            "blocks": [],
            "state": {"values": {k: {k: v} for k, v in values.items()}},
        },
    }


def _result(client) -> tuple[str, str]:
    view = client.views_update.call_args.kwargs["view"]
    view = view.to_dict() if hasattr(view, "to_dict") else view
    return view["title"]["text"], view["blocks"][0]["text"]["text"]


def test_send_now_posts_in_that_regions_channel_and_saves_the_attendees(brook):
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    post = brook.target_client.chat_postMessage.call_args.kwargs
    assert post["channel"] == "C_BROOK_BB"
    assert post["username"] == "Visitor (via F3 Nation)"
    header = post["blocks"][0]["text"]["text"]
    # People with an account in Brook's Slack are mentioned there; the others are named.
    assert "*Q*: Visitor, <@U_BROOK_43>" in header
    assert "*PAX*: <@U_BROOK_50>, Far Pax, Newbie" in header
    assert "*Backblast! Hot &amp; Heavy*" in header
    assert "*COUNT*: 5" in header
    # The region's own custom field value still shows.
    assert "*Coupons*: yes" in header
    posted_text = json.dumps(post["blocks"][1])
    assert "U_HOME_5" not in posted_text and "a PAX" in posted_text
    assert '"broadcast"' not in posted_text and "@channel" in posted_text
    # The Edit button carries only the event; its handler reads the rest from the message's metadata.
    assert json.loads(post["blocks"][-1]["elements"][0]["value"]) == {"event_instance_id": 7}
    edit = post["metadata"]["event_payload"]
    assert edit["event_instance_id"] == 7
    # When the region locks editing, the Edit button lets the Q, Co-Qs and poster with an account there edit it.
    assert edit[actions.BACKBLAST_Q] == "U_BROOK_42"
    assert edit[actions.BACKBLAST_COQ] == ["U_BROOK_43"]
    assert edit[actions.BACKBLAST_OP] == "U_BROOK_42"

    fields = brook.save.call_args.args[0]
    assert fields["eventInstanceId"] == 7
    assert fields["orgId"] == 20
    assert fields["qUserId"] == 42
    assert fields["coQUserIds"] == [43]
    assert fields["paxUserIds"] == [50, 51]
    assert fields["paxCount"] == 5 and fields["fngCount"] == 1
    assert fields["backblastTs"] == 1700000000.0001
    assert fields["locationId"] == 4
    # The stored meta is kept, all but the weather the API keeps itself.
    # The FNGs typed are kept too, so a saved draft reopens with them.
    assert fields["meta"] == {"Coupons": "yes", "preblast_image": "x", "backblast_fngs": "Newbie"}
    assert "Q: Visitor, Co Visitor" in fields["backblast"]

    assert brook.bot_log.call_args.kwargs["client"] is brook.target_client
    assert brook.bot_log.call_args.kwargs["region_record"] is brook.settings
    assert "by Visitor" in brook.bot_log.call_args.kwargs["text"]
    downrange = brook.cross_post.call_args.kwargs
    assert downrange["event_region_id"] == 200
    assert downrange["region_name"] == "Brook"
    assert downrange["user_ids"] == [42, 43, 50, 51]
    assert downrange["poster_name"] == "Visitor"
    assert downrange["custom_fields"] == {"Coupons": "yes"}
    assert downrange["moleskin"] == post["blocks"][1]
    assert _result(client)[0] == "Complete!"


@pytest.mark.parametrize(
    ("role", "typed", "exclude", "expected"),
    [
        (Attendance_Type.q, None, True, 4),
        (Attendance_Type.co_q, "", False, 4),
        (Attendance_Type.pax, None, False, 4),
        (Attendance_Type.q, "0", False, 0),
        (Attendance_Type.co_q, "8", True, 8),
    ],
)
def test_another_regions_post_counts_only_participants_but_keeps_the_host_app_as_leader(
    brook, monkeypatch, role, typed, exclude, expected
):
    monkeypatch.setitem(USERS, 43, "Placeholder")
    brook.bot_query.return_value.one_or_none.return_value = ("U_BROOK_43", 43)
    brook.planned[1] = _attendance(43, role, "Placeholder")
    if role == Attendance_Type.q:
        brook.planned[0].attendance_type = Attendance_Type.co_q
    vault = "exclude_from_pax_vault"
    body = _submit_body(
        pax=("43", "50", "51"),
        **{
            actions.BACKBLAST_COUNT: {"type": "number_input", "value": typed},
            actions.BACKBLAST_OPTIONS: {
                "type": "checkboxes",
                "selected_options": [{"value": vault}] if exclude else [],
            },
        },
    )

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    fields = brook.save.call_args.args[0]
    assert fields["paxCount"] == expected
    assert fields["paxUserIds"] == [50, 51]
    assert fields["qUserId"] == (43 if role == Attendance_Type.q else 42)
    assert fields["coQUserIds"] == {Attendance_Type.q: [42], Attendance_Type.co_q: [43], Attendance_Type.pax: []}[role]
    assert fields["meta"].get(vault) is (True if exclude else None)
    assert {
        Attendance_Type.q: "Q: Placeholder, Visitor",
        Attendance_Type.co_q: "Q: Visitor, Placeholder",
        Attendance_Type.pax: "Q: Visitor",
    }[role] in fields["backblast"].splitlines()
    assert "PAX: Brook Pax, Far Pax, Newbie" in fields["backblast"].splitlines()
    assert f"COUNT: {expected}" in fields["backblast"].splitlines()
    post = brook.target_client.chat_postMessage.call_args.kwargs
    lines = post["blocks"][0]["text"]["text"].splitlines()
    assert {
        Attendance_Type.q: "*Q*: <@U_BROOK_43>, Visitor",
        Attendance_Type.co_q: "*Q*: Visitor, <@U_BROOK_43>",
        Attendance_Type.pax: "*Q*: Visitor",
    }[role] in lines
    assert "*PAX*: <@U_BROOK_50>, Far Pax, Newbie" in lines
    assert f"*COUNT*: {expected}" in lines
    assert brook.cross_post.call_args.kwargs["user_ids"] == [42, 50, 51]
    assert "T_200" in brook.bot_query.call_args.args[0].compile().params.values()


def test_a_missing_host_workspace_never_substitutes_the_viewers_installation(brook):
    brook.settings = None
    brook.bot_query.return_value.one_or_none.return_value = ("U_HOME_43", 43)

    orb.handle_other_region_backblast_post(_submit_body(), MagicMock(), MagicMock(), {}, HOME_REGION)

    fields = brook.save.call_args.args[0]
    assert fields["paxCount"] == 5
    assert fields["coQUserIds"] == [43]
    assert "Q: Visitor, Co Visitor" in fields["backblast"].splitlines()
    brook.bot_query.assert_not_called()


def test_the_downrange_sender_name_is_not_escaped(brook, monkeypatch):
    monkeypatch.setitem(USERS, 42, "Salt & Pepper")

    orb.handle_other_region_backblast_post(_submit_body(), MagicMock(), MagicMock(), {}, HOME_REGION)

    downrange = brook.cross_post.call_args.kwargs
    assert downrange["poster_name"] == "Salt & Pepper"
    assert downrange["q_name"] == "Salt &amp; Pepper"


def test_save_and_send_later_saves_without_posting(brook):
    client = MagicMock()

    orb.handle_other_region_backblast_post(
        _submit_body(send="Save and send later"), client, MagicMock(), {}, HOME_REGION
    )

    brook.target_client.chat_postMessage.assert_not_called()
    assert brook.save.call_args.args[0]["backblastTs"] is None
    brook.cross_post.assert_not_called()
    brook.bot_log.assert_not_called()
    assert "post it later" in _result(client)[1]


def test_a_photo_is_copied_from_the_members_workspace_and_posted(brook):
    client = MagicMock()
    body = _submit_body(**{actions.BACKBLAST_FILE: {"type": "file_input", "files": [{"id": "F_UP"}]}})

    orb.handle_other_region_backblast_post(body, client, MagicMock(), {}, HOME_REGION)

    assert brook.upload.call_args.kwargs["client"] is client
    assert brook.save.call_args.args[0]["meta"]["files"] == ["https://img/full.png"]
    assert "https://img/low.png" in json.dumps(brook.target_client.chat_postMessage.call_args.kwargs["blocks"])


@pytest.mark.parametrize("settings", [None, "no_channel"])
def test_a_region_with_nowhere_to_post_saves_and_says_so(brook, settings):
    brook.settings = None if settings is None else _brook_settings(default_backblast_destination=None)
    brook.event.org.meta = {}
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    brook.save.assert_called_once()
    brook.target_client.chat_postMessage.assert_not_called()
    assert _result(client)[0] == "Not posted"


def test_without_a_bot_client_the_backblast_is_saved_and_not_posted(brook):
    brook.settings = _brook_settings(team_id="T_GONE")
    client = MagicMock()
    logger = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, logger, {}, HOME_REGION)

    brook.save.assert_called_once()
    assert _result(client)[0] == "Not posted"
    logger.error.assert_called_once()


@pytest.mark.parametrize("status, reason", [(400, "Every attendee must be active."), (409, "The workout moved.")])
def test_a_refused_save_takes_the_post_down_in_that_region(brook, status, reason):
    brook.save.side_effect = F3ApiError(status, json.dumps({"message": reason}))
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    brook.target_client.chat_delete.assert_called_once_with(channel="C_BROOK_BB", ts="1700000000.000100")
    title, text = _result(client)
    assert title == "Backblast not saved"
    assert "removed from Slack" in text
    brook.cross_post.assert_not_called()
    brook.bot_log.assert_not_called()


def test_failed_bot_lookup_stops_a_visiting_q_before_saving_or_posting(brook):
    brook.bot_query.side_effect = TimeoutError()
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    brook.save.assert_not_called()
    brook.target_client.chat_postMessage.assert_not_called()
    title, text = _result(client)
    assert title == "Backblast not saved"
    assert "try again" in text.lower()


def test_an_inactive_attendee_is_named_and_nothing_is_saved_or_posted(brook):
    brook.inactive = [SimpleNamespace(id=51, f3_name="Far Pax")]
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    brook.save.assert_not_called()
    brook.target_client.chat_postMessage.assert_not_called()
    text = _result(client)[1]
    assert "Far Pax" in text and "Remove them" in text and "change its Q" not in text


@pytest.mark.parametrize(
    "change",
    [
        lambda s: setattr(s, "is_q", False),
        lambda s: setattr(s, "is_open", False),
        lambda s: setattr(s.event, "backblast_ts", 1700000000.0001),
    ],
    ids=["no_longer_the_q", "closed_since", "posted_since"],
)
def test_a_submission_that_is_no_longer_allowed_saves_and_posts_nothing(brook, change):
    change(brook)
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    brook.save.assert_not_called()
    brook.target_client.chat_postMessage.assert_not_called()
    assert _result(client)[0] == "Backblast not saved"


def test_the_edit_button_keeps_the_posted_photo(brook):
    body = _submit_body(**{actions.BACKBLAST_FILE: {"type": "file_input", "files": [{"id": "F_UP"}]}})

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    post = brook.target_client.chat_postMessage.call_args.kwargs
    payload = post["metadata"]["event_payload"]
    assert payload[actions.BACKBLAST_FILE] == ["https://img/full.png"]
    assert payload[actions.BACKBLAST_FILE + "_low_rez"] == ["https://img/low.png"]


def test_a_failed_photo_copy_keeps_the_saved_photo_and_says_so(brook):
    brook.event.meta = {"files": ["https://img/old.png"], "file_ids": ["F_OLD"]}
    brook.upload.return_value = ([], [], [], [])
    client = MagicMock()
    body = _submit_body(**{actions.BACKBLAST_FILE: {"type": "file_input", "files": [{"id": "F_UP"}]}})

    orb.handle_other_region_backblast_post(body, client, MagicMock(), {}, HOME_REGION)

    meta = brook.save.call_args.args[0]["meta"]
    assert meta["files"] == ["https://img/old.png"] and meta["file_ids"] == ["F_OLD"]
    assert _result(client)[0] == "Photo not saved"


def test_an_unknown_save_outcome_leaves_the_post_up(brook):
    brook.save.side_effect = F3ApiError(503, "")
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    brook.target_client.chat_delete.assert_not_called()
    title, text = _result(client)
    assert title == "Backblast not saved"
    assert "couldn't confirm" in text
    brook.bot_log.assert_not_called()
    brook.cross_post.assert_not_called()


def test_a_post_slack_refuses_is_saved_to_post_later(brook):
    brook.target_client.chat_postMessage.side_effect = SlackApiError("refused", {"error": "channel_not_found"})
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    assert brook.target_client.chat_postMessage.call_count == 1
    assert brook.save.call_args.args[0]["backblastTs"] is None
    assert _result(client) == ("Not posted", orb.NOT_POSTED_TEXT)
    brook.cross_post.assert_not_called()


def test_blocks_slack_rejects_are_posted_as_text(brook):
    brook.target_client.chat_postMessage.side_effect = [
        SlackApiError("refused", {"error": "invalid_blocks"}),
        {"channel": "C_BROOK_BB", "ts": "1700000000.000100"},
    ]
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    retry = brook.target_client.chat_postMessage.call_args.kwargs
    # The backblast as text in a section, which readers see, with the buttons kept so it can still be edited.
    assert [b["type"] for b in retry["blocks"]] == ["section", "actions"]
    assert retry["blocks"][0]["text"]["text"].startswith("Backblast! Hot &amp; Heavy")
    assert retry["text"].startswith("Backblast! Hot &amp; Heavy")
    assert brook.save.call_args.args[0]["backblastTs"] == 1700000000.0001
    assert _result(client)[0] == "Complete!"


def test_a_failure_after_the_save_is_logged_not_reported(brook):
    brook.cross_post.side_effect = RuntimeError("downrange lookup failed")
    client = MagicMock()
    logger = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, logger, {}, HOME_REGION)

    brook.save.assert_called_once()
    assert _result(client)[0] == "Complete!"
    logger.exception.assert_called_once()


def test_a_region_without_a_backblast_channel_posts_in_the_ao_channel(brook):
    brook.settings = _brook_settings(default_backblast_destination="ao_channel")

    orb.handle_other_region_backblast_post(_submit_body(), MagicMock(), MagicMock(), {}, HOME_REGION)

    assert brook.target_client.chat_postMessage.call_args.kwargs["channel"] == "C_BROOK_AO"


def test_without_a_planned_q_the_co_q_who_writes_it_is_its_q(brook):
    brook.planned = [_attendance(42, Attendance_Type.co_q, "Visitor")]

    orb.handle_other_region_backblast_post(_submit_body(pax=("50",)), MagicMock(), MagicMock(), {}, HOME_REGION)

    fields = brook.save.call_args.args[0]
    assert fields["qUserId"] == 42
    assert fields["coQUserIds"] == []
    assert fields["paxUserIds"] == [50]


@pytest.mark.parametrize(("ticked", "expected"), [([], None), (["exclude_from_pax_vault"], True)])
def test_the_pax_vault_option_is_saved_as_ticked(brook, ticked, expected):
    brook.event.meta = {"exclude_from_pax_vault": True}
    body = _submit_body(
        **{
            actions.BACKBLAST_OPTIONS: {
                "type": "checkboxes",
                "selected_options": [{"value": v} for v in ticked],
            }
        }
    )

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    assert brook.save.call_args.args[0]["meta"].get("exclude_from_pax_vault") is expected


def test_downrange_copies_neutralize_mentions_typed_in_the_form(brook):
    body = _submit_body()
    body["view"]["state"]["values"][actions.BACKBLAST_TITLE][actions.BACKBLAST_TITLE]["value"] = "<!channel> run"

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    assert "<!channel>" not in brook.cross_post.call_args.kwargs["title"]


def test_the_form_submission_is_routed_to_its_handler():
    from utilities.routing import MAIN_MAPPER

    assert MAIN_MAPPER["view_submission"][actions.OTHER_REGION_BACKBLAST_CALLBACK_ID] == (
        orb.handle_other_region_backblast_post,
        False,
        True,
    )


def test_the_post_links_a_photo_slack_cannot_fetch_and_notes_the_pax_vault(monkeypatch):
    monkeypatch.setattr(orb.storage, "is_publicly_reachable", lambda url: url.startswith("https://"))
    header = {"type": "section", "text": {"type": "mrkdwn", "text": "header"}}
    moleskin = {"type": "rich_text", "elements": []}

    blocks = orb.build_backblast_post_blocks(
        header,
        moleskin,
        ["https://img/a.png", "http://localhost/b.png"],
        "Hot & Heavy",
        7,
        exclude_from_pax_vault=True,
    )

    assert blocks[:2] == [header, moleskin]
    assert blocks[2] == {"type": "image", "image_url": "https://img/a.png", "alt_text": "Hot & Heavy"}
    assert blocks[3]["text"]["text"] == "<http://localhost/b.png|Hot &amp; Heavy>"
    buttons = blocks[4]["elements"]
    assert [b["action_id"] for b in buttons] == [actions.BACKBLAST_EDIT_BUTTON, actions.BACKBLAST_NEW_BUTTON]
    assert json.loads(buttons[0]["value"]) == {"event_instance_id": 7}
    assert "PAX Vault" in blocks[5]["elements"][0]["text"]


def test_a_reopened_draft_keeps_its_fngs_and_untaggable_pax(brook):
    brook.event.pax_count = 5
    brook.event.meta = {"backblast_fngs": "Newbie", "backblast_untaggable_pax": "Guest"}
    client = MagicMock()

    orb.open_other_region_backblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7, update_view_id="V")

    blocks = {b.get("block_id"): b for b in _opened_view(client)["blocks"]}
    assert blocks[actions.BACKBLAST_FNGS]["element"]["initial_value"] == "Newbie"
    assert blocks[actions.BACKBLAST_NONSLACK_PAX]["element"]["initial_value"] == "Guest"


def test_clearing_the_fngs_removes_them_from_the_draft(brook):
    brook.event.meta = {"backblast_fngs": "Newbie"}
    body = _submit_body(send="Save and send later")
    body["view"]["state"]["values"][actions.BACKBLAST_FNGS][actions.BACKBLAST_FNGS]["value"] = None

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    fields = brook.save.call_args.args[0]
    assert "backblast_fngs" not in fields["meta"]
    assert fields["fngCount"] == 0


def test_a_long_f3_name_is_cut_to_slacks_option_label_limit(brook):
    brook.planned[2] = _attendance(50, Attendance_Type.pax, "x" * 120)
    client = MagicMock()

    orb.open_other_region_backblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7, update_view_id="V")

    pax = next(b for b in _opened_view(client)["blocks"] if b.get("block_id") == actions.USER_OPTION_LOAD)
    assert pax["element"]["initial_options"][0]["text"]["text"] == "x" * 75


def test_a_photo_is_copied_under_its_own_name(brook):
    body = _submit_body(**{actions.BACKBLAST_FILE: {"type": "file_input", "files": [{"id": "F_UP"}]}})

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    assert brook.upload.call_args.kwargs.get("file_name") is None


def test_a_typed_channel_mention_stays_literal_in_the_messages_text(brook):
    moleskin = {
        "type": "rich_text",
        "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": "<!channel> wake up"}]}],
    }

    orb.handle_other_region_backblast_post(_submit_body(moleskin=moleskin), MagicMock(), MagicMock(), {}, HOME_REGION)

    text = brook.target_client.chat_postMessage.call_args.kwargs["text"]
    assert "<!channel>" not in text and "&lt;\u2060!channel&gt;" in text


def test_a_header_past_slacks_section_limit_is_cut_and_saved_whole(brook):
    body = _submit_body()
    title = "&" * 700
    body["view"]["state"]["values"][actions.BACKBLAST_TITLE][actions.BACKBLAST_TITLE]["value"] = title

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    header = brook.target_client.chat_postMessage.call_args.kwargs["blocks"][0]["text"]["text"]
    assert 2990 < len(header) <= 3000 and header.endswith("&amp;…")
    assert title in brook.save.call_args.args[0]["backblast"]


def test_a_draft_reopened_and_submitted_unchanged_keeps_its_fngs_and_untaggable_pax(brook):
    first = _submit_body(send="Save and send later", pax=("50",))
    values = first["view"]["state"]["values"]
    values[actions.BACKBLAST_NONSLACK_PAX][actions.BACKBLAST_NONSLACK_PAX]["value"] = "Guest"
    orb.handle_other_region_backblast_post(first, MagicMock(), MagicMock(), {}, HOME_REGION)
    saved = brook.save.call_args.args[0]
    # The event as the save left it.
    brook.event.meta = saved["meta"]
    brook.event.pax_count = saved["paxCount"]
    brook.actual = [_attendance(50, Attendance_Type.pax, "Brook Pax", is_planned=False)]

    client = MagicMock()
    orb.open_other_region_backblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7, update_view_id="V")
    reopened = {b.get("block_id"): b for b in _opened_view(client)["blocks"]}
    again = _submit_body(
        send="Save and send later",
        pax=[o["value"] for o in reopened[actions.USER_OPTION_LOAD]["element"]["initial_options"]],
    )
    values = again["view"]["state"]["values"]
    for action in (actions.BACKBLAST_FNGS, actions.BACKBLAST_NONSLACK_PAX):
        values[action][action]["value"] = reopened[action]["element"]["initial_value"]
    values[actions.BACKBLAST_COUNT] = {
        actions.BACKBLAST_COUNT: {
            "type": "number_input",
            "value": reopened[actions.BACKBLAST_COUNT]["element"]["initial_value"],
        }
    }
    orb.handle_other_region_backblast_post(again, MagicMock(), MagicMock(), {}, HOME_REGION)

    resaved = brook.save.call_args.args[0]
    assert saved["fngCount"] == resaved["fngCount"] == 1
    assert saved["paxCount"] == resaved["paxCount"] == 5
    assert resaved["paxUserIds"] == [50]
    assert "PAX: Brook Pax, Guest, Newbie\nFNGs: 1 Newbie\n" in resaved["backblast"]
    assert resaved["backblast"] == saved["backblast"]


def test_the_text_fallback_keeps_a_typed_channel_mention_literal(brook):
    brook.target_client.chat_postMessage.side_effect = [
        SlackApiError("refused", {"error": "invalid_blocks"}),
        {"channel": "C_BROOK_BB", "ts": "1700000000.000100"},
    ]
    moleskin = {
        "type": "rich_text",
        "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": "<!channel> wake up"}]}],
    }

    orb.handle_other_region_backblast_post(_submit_body(moleskin=moleskin), MagicMock(), MagicMock(), {}, HOME_REGION)

    text = brook.target_client.chat_postMessage.call_args.kwargs["text"]
    assert "<!channel>" not in text and "&lt;\u2060!channel&gt; wake up" in text
    assert "<\u2060!channel> wake up" in brook.save.call_args.args[0]["backblast"]


def test_long_free_text_names_still_post_with_a_small_edit_button(brook):
    names = ", ".join(f"Guest{i:04d}" for i in range(200))
    body = _submit_body()
    body["view"]["state"]["values"][actions.BACKBLAST_NONSLACK_PAX][actions.BACKBLAST_NONSLACK_PAX]["value"] = names

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    post = brook.target_client.chat_postMessage.call_args.kwargs
    button = next(b for b in post["blocks"] if b["type"] == "actions")["elements"][0]
    assert len(button["value"]) < 2000
    assert post["metadata"]["event_payload"][actions.BACKBLAST_NONSLACK_PAX] == names
    assert brook.save.call_args.args[0]["backblastTs"] == 1700000000.0001


def test_blocks_slack_sdk_will_not_build_are_posted_as_text(brook, monkeypatch):
    def refuse(*_a, **_k):
        raise orb.SlackObjectFormationError("too long")

    monkeypatch.setattr(orb, "build_backblast_post_blocks", refuse)

    orb.handle_other_region_backblast_post(_submit_body(), MagicMock(), MagicMock(), {}, HOME_REGION)

    retry = brook.target_client.chat_postMessage.call_args.kwargs
    assert [b["type"] for b in retry["blocks"]] == ["section", "actions"]
    assert brook.save.call_args.args[0]["backblastTs"] == 1700000000.0001


def test_a_post_left_up_after_a_refused_save_is_reported_and_logged(brook):
    brook.save.side_effect = F3ApiError(400, '{"message": "Every attendee must be active."}')
    brook.target_client.chat_delete.side_effect = SlackApiError("refused", {"error": "cant_delete_message"})
    client = MagicMock()
    logger = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, logger, {}, HOME_REGION)

    text = _result(client)[1]
    assert "couldn't be removed" in text and not text.endswith("Please try again.")
    fields = logger.error.call_args.kwargs["extra"]["json_fields"]
    assert fields["channel"] == "C_BROOK_BB" and fields["ts"] == "1700000000.000100"


def test_the_form_names_the_events_region_and_its_ao(brook):
    brook.database.get.side_effect = lambda model, record_id, **_k: (
        brook.event
        if model is EventInstance
        else SimpleNamespace(id=record_id, name="Brook Region")
        if model is Org
        else SimpleNamespace(id=record_id, f3_name=USERS.get(record_id))
    )
    client = MagicMock()

    orb.open_other_region_backblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7, update_view_id="V")

    text = json.dumps(_opened_view(client))
    assert "*REGION:* Brook Region" in text and "*AO:* Brook AO" in text


def test_an_inactive_q_is_left_to_that_region_to_change(brook):
    brook.inactive = [SimpleNamespace(id=42, f3_name="Visitor")]
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    text = _result(client)[1]
    assert "Visitor" in text and "Ask that region to change its Q" in text
    brook.save.assert_not_called()


def test_a_bug_while_posting_is_logged_with_its_traceback_and_the_backblast_kept(brook):
    brook.target_client.chat_postMessage.side_effect = KeyError("ts")
    client = MagicMock()
    logger = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, logger, {}, HOME_REGION)

    assert logger.error.call_args.kwargs["exc_info"] is True
    assert brook.save.call_args.args[0]["backblastTs"] is None
    assert _result(client)[0] == "Not posted"


def test_a_dropped_photo_is_mentioned_when_the_backblast_is_not_posted(brook):
    brook.settings = _brook_settings(default_backblast_destination=None)
    brook.event.org.meta = {}
    brook.upload.return_value = ([], [], [], [])
    client = MagicMock()
    body = _submit_body(**{actions.BACKBLAST_FILE: {"type": "file_input", "files": [{"id": "F_UP"}]}})

    orb.handle_other_region_backblast_post(body, client, MagicMock(), {}, HOME_REGION)

    assert "photo couldn't be saved" in _result(client)[1]


def test_a_typed_count_replaces_the_computed_one(brook):
    body = _submit_body(**{actions.BACKBLAST_COUNT: {"type": "number_input", "value": "9"}})

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    assert brook.save.call_args.args[0]["paxCount"] == 9


def test_a_leader_also_picked_as_pax_is_counted_once(brook):
    orb.handle_other_region_backblast_post(_submit_body(pax=("42", "50")), MagicMock(), MagicMock(), {}, HOME_REGION)

    fields = brook.save.call_args.args[0]
    assert fields["paxUserIds"] == [50]
    # The Q, the Co-Q, one PAX and one FNG.
    assert fields["paxCount"] == 4


@pytest.mark.parametrize("index_on", [True, None])
def test_weather_follows_the_event_regions_settings(brook, monkeypatch, index_on):
    brook.settings = _brook_settings(backblast_gloom_index_enabled=index_on)
    reading = {"status": "captured", "temperature_f": 20.0, "description": "Clear"}
    monkeypatch.setattr(orb, "capture_backblast_weather", MagicMock(return_value=reading))

    orb.handle_other_region_backblast_post(_submit_body(), MagicMock(), MagicMock(), {}, HOME_REGION)

    header = brook.target_client.chat_postMessage.call_args.kwargs["blocks"][0]["text"]["text"]
    assert "*WEATHER*: " in header
    assert ("GLOOM MISERY INDEX" in header) is bool(index_on)
    assert ("GLOOM MISERY INDEX" in brook.save.call_args.args[0]["backblast"]) is bool(index_on)


def test_when_slack_refuses_even_the_text_section_the_backblast_posts_as_plain_text(brook):
    brook.target_client.chat_postMessage.side_effect = [
        SlackApiError("refused", {"error": "invalid_blocks"}),
        SlackApiError("refused", {"error": "invalid_blocks"}),
        {"channel": "C_BROOK_BB", "ts": "1700000000.000100"},
    ]
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    last = brook.target_client.chat_postMessage.call_args.kwargs
    assert "blocks" not in last and last["text"].startswith("Backblast! Hot &amp; Heavy")
    assert brook.save.call_args.args[0]["backblastTs"] == 1700000000.0001
    title, text = _result(client)
    assert (title, text) == (
        "Posted as text",
        "Backblast posted in that region's Slack, but the post has no Edit button.",
    )


def test_a_draft_saved_in_the_event_regions_slack_reopens_with_its_fngs(brook):
    brook.event.pax_count = 5
    brook.event.backblast = "Backblast! The Grind\nDate: 2026-07-01\nPAX: A, B\nFNGs: 2 Newbie, Rookie\nCOUNT: 5\n"
    client = MagicMock()

    orb.open_other_region_backblast_form(_open_body(), client, MagicMock(), HOME_REGION, 7, update_view_id="V")

    blocks = {b.get("block_id"): b for b in _opened_view(client)["blocks"]}
    assert blocks[actions.BACKBLAST_FNGS]["element"]["initial_value"] == "Newbie, Rookie"


@pytest.mark.parametrize(("typed", "expected"), [("0", 0), (None, 5)])
def test_a_typed_zero_count_is_kept_and_a_blank_one_worked_out(brook, typed, expected):
    body = _submit_body(**{actions.BACKBLAST_COUNT: {"type": "number_input", "value": typed}})

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    assert brook.save.call_args.args[0]["paxCount"] == expected


@pytest.mark.parametrize("typed", ["-3", "2147483648"])
def test_a_count_the_api_would_refuse_is_refused_before_anything_is_posted(brook, typed):
    body = _submit_body(
        **{
            actions.BACKBLAST_COUNT: {"type": "number_input", "value": typed},
            # With a photo, so the check is shown to run before the upload too.
            actions.BACKBLAST_FILE: {"type": "file_input", "files": [{"id": "F_UP"}]},
        }
    )
    client = MagicMock()

    orb.handle_other_region_backblast_post(body, client, MagicMock(), {}, HOME_REGION)

    brook.upload.assert_not_called()
    brook.target_client.chat_postMessage.assert_not_called()
    brook.save.assert_not_called()
    assert "between 0 and 2,147,483,647" in _result(client)[1]


def test_saved_custom_field_values_are_escaped_in_the_post(brook):
    brook.event.meta = {"Coupons": "<!channel> bring them"}

    orb.handle_other_region_backblast_post(_submit_body(), MagicMock(), MagicMock(), {}, HOME_REGION)

    header = brook.target_client.chat_postMessage.call_args.kwargs["blocks"][0]["text"]["text"]
    assert "<!channel>" not in header and "*Coupons*: &lt;!channel&gt; bring them" in header


def test_a_form_without_a_send_choice_only_saves(brook):
    body = _submit_body()
    del body["view"]["state"]["values"][actions.BACKBLAST_SEND_OPTIONS]
    client = MagicMock()

    orb.handle_other_region_backblast_post(body, client, MagicMock(), {}, HOME_REGION)

    brook.target_client.chat_postMessage.assert_not_called()
    assert brook.save.call_args.args[0]["backblastTs"] is None


def test_a_failed_client_lookup_saves_without_posting(brook, monkeypatch):
    def broken(_team_id):
        raise RuntimeError("token read failed")

    monkeypatch.setattr(orb, "slack_client_for_team", broken)
    client = MagicMock()

    orb.handle_other_region_backblast_post(_submit_body(), client, MagicMock(), {}, HOME_REGION)

    assert brook.save.call_args.args[0]["backblastTs"] is None
    assert _result(client)[0] == "Not posted"


def test_a_text_fallback_says_the_photo_is_not_on_the_post(brook):
    brook.target_client.chat_postMessage.side_effect = [
        SlackApiError("refused", {"error": "invalid_blocks"}),
        {"channel": "C_BROOK_BB", "ts": "1700000000.000100"},
    ]
    client = MagicMock()
    body = _submit_body(**{actions.BACKBLAST_FILE: {"type": "file_input", "files": [{"id": "F_UP"}]}})

    orb.handle_other_region_backblast_post(body, client, MagicMock(), {}, HOME_REGION)

    assert brook.save.call_args.args[0]["meta"]["files"] == ["https://img/full.png"]
    title, text = _result(client)
    assert (title, text) == (
        "Posted as text",
        "Backblast posted in that region's Slack, but its saved photo isn't on the post.",
    )


def test_a_plain_text_post_names_everything_it_left_off(brook):
    brook.target_client.chat_postMessage.side_effect = [
        SlackApiError("refused", {"error": "invalid_blocks"}),
        SlackApiError("refused", {"error": "invalid_blocks"}),
        {"channel": "C_BROOK_BB", "ts": "1700000000.000100"},
    ]
    client = MagicMock()
    body = _submit_body(**{actions.BACKBLAST_FILE: {"type": "file_input", "files": [{"id": "F_UP"}]}})

    orb.handle_other_region_backblast_post(body, client, MagicMock(), {}, HOME_REGION)

    assert _result(client) == (
        "Posted as text",
        "Backblast posted in that region's Slack, but its saved photo isn't on the post and the post has no "
        "Edit button.",
    )


def test_a_failed_new_photo_and_a_text_post_are_reported_together(brook):
    brook.event.meta = {"files": ["https://img/old.png"], "file_ids": ["F_OLD"]}
    brook.upload.return_value = ([], [], [], [])
    brook.target_client.chat_postMessage.side_effect = [
        SlackApiError("refused", {"error": "invalid_blocks"}),
        SlackApiError("refused", {"error": "invalid_blocks"}),
        {"channel": "C_BROOK_BB", "ts": "1700000000.000100"},
    ]
    client = MagicMock()
    body = _submit_body(**{actions.BACKBLAST_FILE: {"type": "file_input", "files": [{"id": "F_UP"}]}})

    orb.handle_other_region_backblast_post(body, client, MagicMock(), {}, HOME_REGION)

    assert _result(client) == (
        "Photo not saved",
        "Backblast posted in that region's Slack, but its new photo couldn't be saved and its saved photo isn't on "
        "the post and the post has no Edit button.",
    )


def _submit_with_typed_mentions(send="Send now") -> dict:
    return _submit_body(
        send=send,
        **{
            actions.BACKBLAST_TITLE: {"type": "plain_text_input", "value": "Hills @channel"},
            actions.BACKBLAST_NONSLACK_PAX: {"type": "plain_text_input", "value": "Bob @here"},
            actions.BACKBLAST_FNGS: {"type": "plain_text_input", "value": "Newbie @everyone"},
        },
    )


LIVE_MENTION = re.compile(r"@(?:channel|here|everyone)")


def test_mentions_typed_in_the_title_and_names_notify_no_one_in_the_post_and_bot_log(brook):
    orb.handle_other_region_backblast_post(_submit_with_typed_mentions(), MagicMock(), MagicMock(), {}, HOME_REGION)

    header = brook.target_client.chat_postMessage.call_args.kwargs["blocks"][0]["text"]["text"]
    assert "*Backblast! Hills @\u2060channel*" in header
    assert "Bob @\u2060here, Newbie @\u2060everyone\n" in header
    assert "*FNGs*: 1 Newbie @\u2060everyone" in header
    assert not LIVE_MENTION.search(header)
    assert "*Hills @\u2060channel*" in brook.bot_log.call_args.kwargs["text"]


@pytest.mark.parametrize("send", ["Send now", "Save and send later"])
def test_mentions_typed_in_the_title_and_names_are_saved_so_that_no_later_post_can_make_them_live(brook, send):
    orb.handle_other_region_backblast_post(_submit_with_typed_mentions(send), MagicMock(), MagicMock(), {}, HOME_REGION)

    fields = brook.save.call_args.args[0]
    assert fields["name"] == "Hills @\u2060channel"
    assert fields["meta"]["backblast_untaggable_pax"] == "Bob @\u2060here"
    assert fields["meta"]["backblast_fngs"] == "Newbie @\u2060everyone"
    if send == "Send now":
        # That region's own Edit button refills its form from this.
        edit = brook.target_client.chat_postMessage.call_args.kwargs["metadata"]["event_payload"]
        assert edit[actions.BACKBLAST_TITLE] == "Hills @\u2060channel"
        assert edit[actions.BACKBLAST_NONSLACK_PAX] == "Bob @\u2060here"
        assert edit[actions.BACKBLAST_FNGS] == "Newbie @\u2060everyone"


def test_the_text_fallback_keeps_mentions_typed_anywhere_in_the_form_plain(brook):
    brook.target_client.chat_postMessage.side_effect = [
        SlackApiError("refused", {"error": "invalid_blocks"}),
        {"channel": "C_BROOK_BB", "ts": "1700000000.000100"},
    ]

    body = _submit_with_typed_mentions()
    picked = {"type": "broadcast", "range": "channel"}
    moleskin = {
        "type": "rich_text",
        "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": "Great work "}, picked]}],
    }
    body["view"]["state"]["values"][actions.BACKBLAST_MOLESKIN][actions.BACKBLAST_MOLESKIN]["rich_text_value"] = (
        moleskin
    )

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    retry = brook.target_client.chat_postMessage.call_args.kwargs
    assert "Hills @\u2060channel" in retry["blocks"][0]["text"]["text"]
    assert "Great work @\u2060channel" in retry["blocks"][0]["text"]["text"]
    assert not LIVE_MENTION.search(retry["blocks"][0]["text"]["text"])
    assert not LIVE_MENTION.search(retry["text"])


def test_typed_mention_codes_are_saved_so_that_no_later_post_can_make_them_live(brook):
    moleskin = {
        "type": "rich_text",
        "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": "Great <!channel>"}]}],
    }
    body = _submit_body(
        send="Save and send later",
        moleskin=moleskin,
        **{
            actions.BACKBLAST_TITLE: {"type": "plain_text_input", "value": "Hills <!channel>"},
            actions.BACKBLAST_NONSLACK_PAX: {"type": "plain_text_input", "value": "Bob <!here>"},
            actions.BACKBLAST_FNGS: {"type": "plain_text_input", "value": "Newbie <!everyone>"},
        },
    )

    orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

    fields = brook.save.call_args.args[0]
    assert fields["name"] == "Hills <\u2060!channel>"
    assert fields["meta"]["backblast_untaggable_pax"] == "Bob <\u2060!here>"
    assert fields["meta"]["backblast_fngs"] == "Newbie <\u2060!everyone>"
    assert "<!" not in json.dumps(fields)


@pytest.mark.parametrize("refused", [False, True])
def test_a_cut_never_leaves_part_of_a_name_that_mentions_the_channel(brook, refused):
    """Slack doesn't link this address, so an `@here` at the end of the cut text would notify the channel."""
    for length in range(2850, 2990):
        brook.target_client.chat_postMessage.side_effect = [
            *([SlackApiError("refused", {"error": "invalid_blocks"})] if refused else []),
            {"channel": "C_BROOK_BB", "ts": "1700000000.000100"},
        ]
        body = _submit_body()
        title = body["view"]["state"]["values"][actions.BACKBLAST_TITLE][actions.BACKBLAST_TITLE]
        title["value"] = "x" * length + " www.example.zzz/@hereford"

        orb.handle_other_region_backblast_post(body, MagicMock(), MagicMock(), {}, HOME_REGION)

        section = brook.target_client.chat_postMessage.call_args.kwargs["blocks"][0]["text"]["text"]
        assert len(section) <= 3000
        assert not re.search(r"@here(?!ford)", section)


@pytest.mark.parametrize("refused", [False, True])
def test_a_cut_text_only_backblast_never_ends_in_part_of_an_escaped_character(refused):
    client = MagicMock()
    client.chat_postMessage.side_effect = [
        *([SlackApiError("refused", {"error": "invalid_blocks"})] if refused else []),
        {"ts": "1"},
    ]

    orb._post_as_text(client, {"channel": "C"}, "x" * 3998 + "&amp;", 7)

    assert client.chat_postMessage.call_args.kwargs["text"] == "x" * 3998
