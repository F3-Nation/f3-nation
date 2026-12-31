"""The preblast finds the Q and Co-Qs in the records `build_preblast_info` returns.

Those records are `AttendanceData.model_dump()` dicts, so each test builds them the same way:
a PAX, then a Co-Q, then a Q, so "the first record" is never the Q by accident.
"""

from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from f3_data_models.models import Attendance_Type
from sqlalchemy.exc import SQLAlchemyError

from application.attendance import AttendanceData
from application.event_instance import EventInstanceData
from application.preblast import PostMode, PreblastPostDecision
from application.preblast.service import PreblastService
from features.calendar import event_preblast
from utilities.slack import actions
from utilities.slack_tokens.refresh import BotLookupError

EVENT_ID = 42
Q_USER, CO_Q_USER, PAX_USER = 10, 11, 12
SLACK_IDS = {Q_USER: "U10", CO_Q_USER: "U11", PAX_USER: "U12"}
SENDER = "U_SENDER"


def _records(*members: tuple[int, Attendance_Type]) -> list[dict]:
    return [
        AttendanceData(id=n, event_instance_id=EVENT_ID, user_id=user_id, attendance_type=attendance_type).model_dump()
        for n, (user_id, attendance_type) in enumerate(members, start=1)
    ]


WITH_LEADERS = [(PAX_USER, Attendance_Type.pax), (CO_Q_USER, Attendance_Type.co_q), (Q_USER, Attendance_Type.q)]
PAX_ONLY = [(PAX_USER, Attendance_Type.pax)]


def _info(members, preblast_ts=None) -> event_preblast.PreblastInfo:
    return event_preblast.PreblastInfo(
        event_record=EventInstanceData(
            id=EVENT_ID,
            name="The Grind",
            org_id=10,
            start_date="2026-11-02",
            start_time="0530",
            end_time="0615",
            event_type_ids=[5],
            event_tag_ids=[],
            meta={},
            preblast_ts=preblast_ts,
        ),
        attendance_records=_records(*members),
        preblast_blocks=[{"type": "section", "text": {"type": "mrkdwn", "text": "Preblast"}}],
        action_blocks=[],
        attendance_slack_dict=SLACK_IDS,
    )


@pytest.mark.parametrize(
    ("members", "qs", "sent_as"),
    [(WITH_LEADERS, [CO_Q_USER, Q_USER], SLACK_IDS[Q_USER]), (PAX_ONLY, [], SENDER)],
)
def test_send_preblast_posts_as_the_q_and_records_the_leaders(members, qs, sent_as):
    client = MagicMock()
    client.chat_postMessage.return_value = {"ts": "1761800000.000100"}
    svc = MagicMock()
    svc.persist_posted_preblast.return_value.previous_preblast_ts = None
    svc.decide_post_mode.return_value = PreblastPostDecision(
        mode=PostMode.POST_NEW, desired_channel_id="C_AO", posted_channel_id="C_AO", existing_preblast_ts=None
    )

    with (
        patch.object(event_preblast, "build_preblast_info", return_value=_info(members)),
        patch.object(event_preblast, "_build_preblast_service", return_value=svc),
        patch.object(event_preblast, "get_preblast_channel", return_value="C_AO"),
        patch.object(event_preblast, "get_user_names", return_value=(["Q"], [None])) as names,
        patch.object(event_preblast, "get_preblast_action_blocks", return_value=[]) as buttons,
        patch.object(event_preblast, "post_bot_log"),
        patch.object(event_preblast, "update_submission_wait_view"),
    ):
        event_preblast.send_preblast(
            body={"user": {"id": SENDER}, "view": {"id": "V_SUBMIT"}},
            client=client,
            logger=MagicMock(),
            region_record=MagicMock(team_id="T1"),
            event_instance_id=EVENT_ID,
        )

    assert names.call_args.args[0] == [sent_as]
    assert buttons.call_args.kwargs["has_q"] is bool(qs)
    assert client.chat_postMessage.call_args.kwargs["metadata"]["event_payload"]["qs"] == qs


@pytest.fixture
def carpool():
    event = _info([]).event_record
    event.meta = {"preblast_channel_id": "C_AO", "exclude_from_pax_vault": True}
    with (
        patch.object(event_preblast, "_build_event_instance_service") as events,
        patch.object(event_preblast, "_build_attendance_service") as attendance,
        patch("f3_data_models.utils.DbManager.find_records") as accounts,
        patch("utilities.slack_tokens.refresh.session_scope") as sessions,
        patch.object(event_preblast, "post_bot_log"),
    ):
        events.return_value.get_by_id.return_value = event
        events.return_value.persist_posted_preblast.return_value.previous_preblast_ts = None
        service = PreblastService(events.return_value, attendance.return_value)
        roster = [
            AttendanceData(id=10, event_instance_id=EVENT_ID, user_id=10, attendance_type=Attendance_Type.q),
            AttendanceData(id=11, event_instance_id=EVENT_ID, user_id=11, attendance_type=Attendance_Type.co_q),
            *(AttendanceData(id=i, event_instance_id=EVENT_ID, user_id=i) for i in (12, 13, 14)),
        ]
        attendance.return_value.get_planned_for_event_instance.return_value = roster
        accounts.return_value = [
            SimpleNamespace(user_id=i, slack_id=f"U{i}", slack_team_id="T1") for i in range(10, 15)
        ]
        identity = sessions.return_value.__enter__.return_value.execute.return_value.one_or_none
        identity.return_value = ("U10", 10)
        with patch.object(event_preblast, "_build_preblast_service", return_value=service):
            yield SimpleNamespace(
                event=event,
                events=events.return_value,
                roster=roster,
                identity=identity,
                accounts=accounts.return_value,
                attendance=attendance.return_value,
                settings=SimpleNamespace(team_id="T1", org_id=10, preblast_moleskin_template=None),
            )


@pytest.mark.parametrize("app_only", [False, True])
def test_post_keeps_the_installed_q_out_of_the_hcs(carpool, app_only):
    if app_only:
        del carpool.roster[1:]
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_AO", "ts": "1761800000.000100"}

    event_preblast.send_preblast(client=client, region_record=carpool.settings, event_instance_id=EVENT_ID)

    post = client.chat_postMessage.call_args.kwargs
    lines = post["blocks"][0]["text"]["text"].splitlines()
    assert ("*Q:* <@U10>" if app_only else "*Q:* <@U10> <@U11>") in lines
    assert ("*HC Count:* 0" if app_only else "*HC Count:* 4") in lines
    assert ("*HCs:* None" if app_only else "*HCs:* <@U11> <@U12> <@U13> <@U14>") in lines
    payload = post["metadata"]["event_payload"]
    assert payload["qs"] == ([10] if app_only else [10, 11])
    assert payload["attendees"] == ([] if app_only else [11, 12, 13, 14])
    assert actions.EVENT_PREBLAST_TAKE_Q not in str(post["blocks"])


@pytest.mark.parametrize("identity", [None, ("U10", None), ("", 10)])
def test_preblast_keeps_a_lookalike_without_a_verified_installation(carpool, identity):
    carpool.accounts[0].is_bot = True
    carpool.roster[0].f3_name = "F3 Nation"
    carpool.identity.return_value = identity
    client = MagicMock()
    client.chat_postMessage.return_value = {"channel": "C_AO", "ts": "1761800000.000100"}

    event_preblast.send_preblast(client=client, region_record=carpool.settings, event_instance_id=EVENT_ID)

    post = client.chat_postMessage.call_args.kwargs
    lines = post["blocks"][0]["text"]["text"].splitlines()
    assert "*HC Count:* 5" in lines
    assert "*HCs:* <@U10> <@U11> <@U12> <@U13> <@U14>" in lines
    assert post["metadata"]["event_payload"]["attendees"] == [10, 11, 12, 13, 14]


@pytest.mark.parametrize("photo", [False, True])
def test_failed_bot_lookup_reports_the_saved_edit_without_posting(carpool, photo):
    carpool.identity.side_effect = SQLAlchemyError("unavailable")
    client = MagicMock()
    send = actions.EVENT_PREBLAST_SEND_OPTIONS
    image = actions.EVENT_PREBLAST_IMAGE
    values = {send: {send: {"type": "radio_buttons", "selected_option": {"value": "Send now"}}}}
    if photo:
        values[image] = {image: {"type": "file_input", "files": [{"id": "F1"}]}}
    body = {
        "user": {"id": "U11"},
        "view": {"id": "V_WAIT", "private_metadata": '{"event_instance_id": 42}', "state": {"values": values}},
    }
    with (
        patch.object(event_preblast, "get_user", return_value=carpool.accounts[1]),
        patch.object(event_preblast, "_upload_preblast_image", return_value=None),
    ):
        event_preblast.handle_event_preblast_edit(body, client, MagicMock(), {}, carpool.settings)

    carpool.events.update_preblast_fields.assert_called_once()
    client.chat_postMessage.assert_not_called()
    client.chat_update.assert_not_called()
    result = client.views_update.call_args.kwargs
    assert result["view_id"] == "V_WAIT"
    text = result["view"].to_dict()["blocks"][0]["text"]["text"]
    assert "Preblast saved" in text and "not posted" in text
    assert "try again" in text.lower()
    assert (event_preblast.PREBLAST_IMAGE_UPLOAD_FAILED_TEXT in text) is photo


def test_failed_bot_lookup_reaches_the_automated_sender_without_opening_a_view(carpool):
    carpool.identity.side_effect = SQLAlchemyError("unavailable")
    client = MagicMock()

    with pytest.raises(BotLookupError):
        event_preblast.send_preblast(client=client, region_record=carpool.settings, event_instance_id=EVENT_ID)

    client.chat_postMessage.assert_not_called()
    client.views_update.assert_not_called()


def test_hc_is_saved_but_not_announced_when_the_app_lookup_fails(carpool):
    carpool.event.preblast_ts = 1761800000.0001
    carpool.identity.side_effect = SQLAlchemyError("unavailable")
    carpool.attendance.add_hc.return_value = carpool.roster.pop()
    client = MagicMock()
    body = {
        "actions": [{"action_id": actions.EVENT_PREBLAST_HC_UN_HC}],
        "user": {"id": "U14"},
        "message": {"ts": "1761800000.000100", "metadata": {"event_payload": {"event_instance_id": EVENT_ID}}},
    }
    with (
        patch.object(event_preblast, "get_user", return_value=carpool.accounts[-1]),
        patch.object(event_preblast, "get_user_names", return_value=(["Rider"], [None])),
    ):
        event_preblast.handle_event_preblast_action(body, client, MagicMock(), {}, carpool.settings)

    carpool.attendance.add_hc.assert_called_once_with(EVENT_ID, 14, acting_user_id=14)
    carpool.identity.assert_called_once()
    client.chat_update.assert_not_called()
    notice = client.chat_postMessage.call_args.kwargs
    assert notice["channel"] == "U14"
    assert "HC was saved but not announced" in notice["text"]


def test_hc_and_un_hc_redraw_keep_the_app_co_q_out_of_the_attendees(carpool):
    carpool.event.preblast_ts = 1761800000.0001
    carpool.identity.return_value = ("U11", 11)
    joining = carpool.roster.pop()

    def add_hc(*args, **kwargs):
        carpool.roster.append(joining)
        return joining

    carpool.attendance.add_hc.side_effect = add_hc
    carpool.attendance.remove_hc.side_effect = lambda *_: carpool.roster.remove(joining)
    client = MagicMock()
    body = {
        "actions": [{"action_id": actions.EVENT_PREBLAST_HC_UN_HC}],
        "user": {"id": "U14"},
        "message": {"ts": "1761800000.000100", "metadata": {"event_payload": {"event_instance_id": EVENT_ID}}},
    }
    with (
        patch.object(event_preblast, "get_user", return_value=carpool.accounts[-1]),
        patch.object(event_preblast, "get_user_names", return_value=(["Rider"], [None])),
        patch.object(event_preblast, "post_hc_thread_reply"),
    ):
        for attendees, mentions in [
            ([10, 12, 13, 14], "<@U10> <@U12> <@U13> <@U14>"),
            ([10, 12, 13], "<@U10> <@U12> <@U13>"),
        ]:
            event_preblast.handle_event_preblast_action(body, client, MagicMock(), {}, carpool.settings)

            update = client.chat_update.call_args.kwargs
            lines = update["blocks"][0]["text"]["text"].splitlines()
            assert "*Q:* <@U10> <@U11>" in lines
            assert f"*HC Count:* {len(attendees)}" in lines
            assert f"*HCs:* {mentions}" in lines
            assert update["metadata"]["event_payload"]["qs"] == [10, 11]
            assert update["metadata"]["event_payload"]["attendees"] == attendees


@pytest.mark.parametrize(("members", "qs"), [(WITH_LEADERS, [CO_Q_USER, Q_USER]), (PAX_ONLY, [])])
def test_hc_refresh_records_the_leaders(members, qs):
    client = MagicMock()
    body = {
        "actions": [{"action_id": actions.EVENT_PREBLAST_HC_UN_HC}],
        "user": {"id": SENDER},
        "message": {
            "ts": "1761800000.000100",
            "metadata": {"event_payload": {"event_instance_id": EVENT_ID, "attendees": [], "qs": []}},
        },
    }

    with (
        patch.object(event_preblast, "get_user", return_value=MagicMock(user_id=PAX_USER)),
        patch.object(
            event_preblast,
            "_build_event_instance_service",
            return_value=MagicMock(get_by_id=MagicMock(return_value=_info(members, 1761800000.0001).event_record)),
        ),
        patch.object(event_preblast, "_build_attendance_service"),
        patch.object(event_preblast, "_build_preblast_service", return_value=MagicMock()),
        patch.object(event_preblast, "build_preblast_info", return_value=_info(members, 1761800000.0001)),
        patch.object(event_preblast, "get_user_names", return_value=(["Q"], [None])),
        patch.object(event_preblast, "get_preblast_channel", return_value="C_AO"),
        patch.object(event_preblast, "get_preblast_action_blocks", return_value=[]) as buttons,
        patch.object(event_preblast, "post_hc_thread_reply"),
        patch.object(event_preblast, "build_event_preblast_form"),
    ):
        event_preblast.handle_event_preblast_action(body, client, MagicMock(), {}, MagicMock())

    assert buttons.call_args.kwargs["has_q"] is bool(qs)
    assert client.chat_update.call_args.kwargs["metadata"]["event_payload"]["qs"] == qs


def test_build_and_show_preblast_form_prefills_only_co_qs():
    build_form = MagicMock(return_value=MagicMock())

    with (
        patch.object(event_preblast, "build_preblast_info", return_value=_info(WITH_LEADERS)),
        patch.object(event_preblast, "get_preblast_channel", return_value="C_AO"),
        patch.object(event_preblast, "_build_preblast_service", return_value=MagicMock()),
        patch.object(event_preblast, "_build_event_type_service") as event_type_svc,
        patch("application.location.service.LocationService") as location_svc,
        patch("application.event_tag.service.EventTagService") as tag_svc,
        patch("infrastructure.api_client.get_api_location_repository"),
        patch("infrastructure.api_client.get_api_event_tag_repository"),
        patch.object(event_preblast.PreblastViews, "build_preblast_form", build_form),
    ):
        event_type_svc.return_value.get_all_event_types_for_org.return_value = []
        location_svc.return_value.get_org_locations.return_value = []
        tag_svc.return_value.get_all_tags_for_org.return_value = []

        event_preblast._build_and_show_preblast_form(
            body={},
            client=MagicMock(),
            logger=MagicMock(),
            context={},
            region_record=MagicMock(org_id=10, preblast_moleskin_template=None),
            event_instance_id=EVENT_ID,
            loading_view_id="V_LOAD",
            update_view_id=None,
        )

    assert build_form.call_args.kwargs["initial_coq_slack_ids"] == [SLACK_IDS[CO_Q_USER]]


@pytest.mark.parametrize(
    ("viewer", "expected_is_q", "expected_actions"),
    [
        (Q_USER, True, [actions.EVENT_PREBLAST_REMOVE_Q]),
        (CO_Q_USER, True, [actions.EVENT_PREBLAST_REMOVE_Q]),
        (PAX_USER, False, [actions.EVENT_PREBLAST_UN_HC]),
    ],
)
def test_build_preblast_info_filters_leaders_for_q_line_and_actions(viewer, expected_is_q, expected_actions):
    event = EventInstanceData(
        id=EVENT_ID,
        name="The Grind",
        org_id=10,
        start_date=date(2026, 11, 2),
        start_time="0530",
        end_time="0615",
        event_type_ids=[5],
        event_tag_ids=[],
        meta={},
    )
    attendance_data = [
        AttendanceData(id=n, event_instance_id=EVENT_ID, user_id=uid, attendance_type=att_type)
        for n, (uid, att_type) in enumerate(WITH_LEADERS, start=1)
    ]

    with (
        patch.object(event_preblast, "_build_event_instance_service") as evt_svc,
        patch.object(event_preblast, "_build_attendance_service") as att_svc,
        patch("f3_data_models.utils.DbManager.find_records") as find_records,
        patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=viewer)),
    ):
        evt_svc.return_value.get_by_id.return_value = event
        att_svc.return_value.get_planned_for_event_instance.return_value = attendance_data
        find_records.return_value = [SimpleNamespace(user_id=uid, slack_id=sid) for uid, sid in SLACK_IDS.items()]

        info = event_preblast.build_preblast_info(
            body={"user": {"id": SLACK_IDS[viewer]}},
            client=MagicMock(),
            logger=MagicMock(),
            context={},
            region_record=MagicMock(team_id="T1", preblast_moleskin_template=None),
            event_instance_id=EVENT_ID,
        )

    lines = info.preblast_blocks[0]["text"]["text"].splitlines()
    assert f"*Q:* <@{SLACK_IDS[CO_Q_USER]}> <@{SLACK_IDS[Q_USER]}>" in lines
    assert f"*HCs:* <@{SLACK_IDS[PAX_USER]}> <@{SLACK_IDS[CO_Q_USER]}> <@{SLACK_IDS[Q_USER]}>" in lines
    assert info.user_is_q is expected_is_q
    assert [block["action_id"] for block in info.action_blocks] == expected_actions


@pytest.mark.parametrize("member", [True, False])
def test_reposts_replace_only_the_previous_message_and_keep_the_roster(member):
    info = _info(WITH_LEADERS, 1761800000.0001)
    info.event_record.meta = {"preblast_post_channel_id": "C_FIRST"}
    info.event_record.org_meta = {"slack_channel_id": "C_FIRST"}
    client = MagicMock()
    client.conversations_info.return_value = {
        "channel": {
            "id": "C_FIRST",
            "is_channel": True,
            "is_archived": False,
            "is_private": False,
            "is_shared": False,
            "is_ext_shared": False,
        }
    }

    def history(**kwargs):
        if not member and not client.conversations_join.called:
            raise event_preblast.SlackApiError("Not a member", {"error": "not_in_channel"})
        return {
            "messages": [
                {
                    "ts": kwargs["latest"],
                    "metadata": {"event_type": "preblast", "event_payload": {"event_instance_id": EVENT_ID}},
                }
            ]
        }

    client.conversations_history.side_effect = history
    client.chat_postMessage.side_effect = [
        {"channel": "C_FIRST", "ts": "1761800001.000200"},
        {"channel": "C_FIRST", "ts": "1761800002.000300"},
    ]
    events = MagicMock()
    events.get_by_id.return_value = info.event_record
    events.persist_posted_preblast.side_effect = [
        SimpleNamespace(id=EVENT_ID, previous_preblast_ts=ts, previous_preblast_channel="C_FIRST")
        for ts in (1761800000.0001, 1761800001.0002)
    ]
    service = PreblastService(event_instance_service=events)
    with (
        patch.object(event_preblast, "build_preblast_info", return_value=info),
        patch.object(event_preblast, "_build_preblast_service", return_value=service),
        patch.object(event_preblast, "_build_event_instance_service", return_value=events),
        patch(
            "utilities.helper_functions.DbManager.find_first_record",
            return_value=SimpleNamespace(settings={"team_id": "T1"}),
        ),
        patch.object(event_preblast, "get_preblast_channel", return_value="C_FIRST"),
        patch.object(event_preblast, "post_bot_log") as bot_log,
    ):
        for _ in range(2):
            event_preblast.send_preblast(
                client=client,
                region_record=MagicMock(team_id="T1", default_preblast_destination="ao_channel"),
                event_instance_id=EVENT_ID,
                repost=True,
            )
    if member:
        client.conversations_join.assert_not_called()
    else:
        client.conversations_join.assert_called_once_with(channel="C_FIRST")
    assert "ts=1761800001.000200" in bot_log.call_args_list[0].kwargs["text"]
    assert len(client.chat_update.call_args_list) == 2
    for call, old, new in zip(
        client.chat_update.call_args_list,
        ["1761800000.000100", "1761800001.000200"],
        ["1761800001.000200", "1761800002.000300"],
        strict=True,
    ):
        assert call.kwargs["channel"] == "C_FIRST"
        assert call.kwargs["ts"] == old
        assert call.kwargs["blocks"] == []
        assert f"id=C_FIRST&ts={new}" in call.kwargs["text"]
    for call in client.chat_postMessage.call_args_list:
        assert call.kwargs["metadata"]["event_payload"]["attendees"] == [12, 11, 10]
    client.chat_delete.assert_not_called()


@pytest.mark.parametrize("failure", ["post", "save", "retire"])
def test_failed_repost_preserves_the_last_saved_post_and_warns_the_editor(failure):
    info = _info(WITH_LEADERS, 1761800000.0001)
    info.event_record.meta = {"preblast_post_channel_id": "C_OLD"}
    client, events = MagicMock(), MagicMock()
    client.conversations_history.side_effect = lambda **kwargs: {
        "messages": [
            {
                "ts": kwargs["latest"],
                "metadata": {"event_type": "preblast", "event_payload": {"event_instance_id": EVENT_ID}},
            }
        ]
    }
    client.chat_postMessage.return_value = {"ts": "1761800001.000200"}
    events.persist_posted_preblast.return_value = SimpleNamespace(
        id=EVENT_ID, previous_preblast_ts=1761800000.0001, previous_preblast_channel="C_OLD"
    )
    operation = {"post": client.chat_postMessage, "save": events.persist_posted_preblast, "retire": client.chat_update}
    operation[failure].side_effect = RuntimeError("private detail")
    with (
        patch.object(event_preblast, "build_preblast_info", return_value=info),
        patch.object(event_preblast, "_build_preblast_service", return_value=PreblastService(events)),
        patch.object(event_preblast, "get_preblast_channel", return_value="C_NEW"),
        patch.object(event_preblast, "get_user_names", return_value=(["Q"], [None])),
        patch.object(event_preblast, "post_bot_log") as bot_log,
        patch.object(event_preblast, "update_submission_wait_view") as result,
    ):
        event_preblast.send_preblast(
            body={"user": {"id": SENDER}, "view": {"id": "V"}},
            client=client,
            region_record=MagicMock(team_id="T1"),
            event_instance_id=EVENT_ID,
            repost=True,
        )
    assert result.call_args.kwargs["title"] == ("Old post not updated" if failure == "retire" else "Error")
    if failure == "save":
        assert "slack://" not in bot_log.call_args.kwargs["text"]
        assert "buttons cannot be used" in result.call_args.kwargs["text"]
    if failure == "retire":
        assert "id=C_NEW&ts=1761800001.000200" in bot_log.call_args.kwargs["text"]
    if failure == "retire":
        assert client.chat_update.call_args.kwargs["channel"] == "C_OLD"
        assert "id=C_NEW&ts=1761800001.000200" in client.chat_update.call_args.kwargs["text"]
        assert "previous preblast" in result.call_args.kwargs["text"]
        assert info.event_record.preblast_ts == 1761800001.0002
    else:
        client.chat_update.assert_not_called()
        assert info.event_record.preblast_ts == 1761800000.0001


@pytest.mark.parametrize(
    "event_id,ts,kind",
    [(EVENT_ID + 1, "1.000100", "preblast"), (EVENT_ID, "1.000200", "preblast"), (EVENT_ID, "1.000100", "backblast")],
)
def test_retirement_rejects_unrelated_messages(event_id, ts, kind):
    client = MagicMock()
    client.conversations_history.return_value = {
        "messages": [{"ts": ts, "metadata": {"event_type": kind, "event_payload": {"event_instance_id": event_id}}}]
    }
    assert not event_preblast.retire_preblast(
        client, MagicMock(), EVENT_ID, "C_OLD", "1.000100", "T1", "C_NEW", "2.000200"
    )
    client.chat_update.assert_not_called()


@pytest.mark.parametrize("known", [True, False])
def test_empty_exact_history_requires_a_known_channel(known):
    client = MagicMock()
    client.conversations_history.return_value = {"messages": []}
    assert (
        event_preblast.retire_preblast(
            client, MagicMock(), EVENT_ID, "COLD", "1.000100", "T", "CNEW", "2.000200", known_channel=known
        )
        is known
    )
    client.conversations_history.assert_called_once_with(
        channel="COLD", oldest="1.000100", latest="1.000100", inclusive=True, limit=1, include_all_metadata=True
    )
    client.chat_update.assert_not_called()


@pytest.mark.parametrize(
    "case",
    [
        "private",
        "shared",
        "unknown",
        "untrusted",
        "public",
        "archived",
        "implicit",
        "mode_changed",
        "invalid_settings",
        "no_settings",
        "regional_changed",
        "unset_with_region",
        "remapped",
        "wrong_id",
        "missing_event",
        "lookup_failed",
        "nonboolean_channel",
        "pending",
        "external",
        "other_ao",
        "regional_mode",
        "missing_previous",
        "wrong_response",
        "different_channel",
        "wrong_event",
        "denied",
    ],
)
def test_nonmember_joins_only_a_configured_local_public_channel(case, monkeypatch):
    client, logger = MagicMock(), MagicMock()
    info = {
        "id": "COLD",
        "is_channel": "false" if case == "nonboolean_channel" else True,
        "is_private": case == "private",
        "is_shared": case == "shared",
        "is_ext_shared": case == "external",
        "is_archived": case == "archived",
        "is_pending_ext_shared": case == "pending",
    }
    client.conversations_info.return_value = {"channel": {} if case == "unknown" else info}
    client.conversations_history.side_effect = [
        event_preblast.SlackApiError(
            "private detail", {"error": "missing_scope" if case == "denied" else "not_in_channel"}
        ),
        {
            "messages": [
                {
                    "ts": "1.000100",
                    "metadata": {
                        "event_type": "preblast",
                        "event_payload": {"event_instance_id": EVENT_ID + 1 if case == "wrong_event" else EVENT_ID},
                    },
                }
            ]
        },
    ]
    client.chat_update.side_effect = [TimeoutError(), {}]
    settings = SimpleNamespace(
        team_id="T",
        preblast_destination_channel="COLD" if case in ("public", "regional_changed") else "COTHER",
        default_preblast_destination="specified_channel" if case in ("regional_mode", "public") else "ao_channel",
    )
    if case in ("implicit", "unset_with_region"):
        settings.default_preblast_destination = None
        if case == "implicit":
            settings.preblast_destination_channel = None
    events = MagicMock()
    monkeypatch.setattr(event_preblast, "_build_event_instance_service", lambda: events)
    events.get_by_id.return_value = SimpleNamespace(
        id=EVENT_ID + 1 if case == "wrong_id" else EVENT_ID,
        org_meta={"slack_channel_id": "COTHER" if case == "remapped" else "COLD"},
    )
    if case == "missing_event":
        events.get_by_id.return_value = None
    if case == "lookup_failed":
        events.get_by_id.side_effect = TimeoutError()
    stored = vars(settings).copy()
    if case in ("mode_changed", "regional_changed"):
        stored.update(default_preblast_destination="specified_channel", preblast_destination_channel="COTHER")
    if case == "no_settings":
        stored = None
    if case == "invalid_settings":
        stored["team_id"] = "T_OTHER"
    monkeypatch.setattr(
        "utilities.helper_functions.DbManager.find_first_record",
        MagicMock(return_value=SimpleNamespace(settings=stored)),
    )
    destination = "CNEW" if case in ("public", "different_channel") else "COLD"
    saved = SimpleNamespace(
        id=EVENT_ID,
        previous_preblast_ts=1.0001,
        previous_preblast_channel=None if case == "missing_previous" else "COLD",
        meta={"preblast_channel_id": "COLD"},
        org_meta={"slack_channel_id": "COTHER" if case == "other_ao" else "COLD"},
    )
    assert event_preblast.retire_previous_post(
        client,
        logger,
        settings,
        saved,
        "COLD",
        destination,
        "2.000200",
        event=None if case == "untrusted" else saved,
        post_response={"channel": "COTHER" if case == "wrong_response" else destination},
    ) is (case in ("public", "implicit"))
    if case in (
        "implicit",
        "mode_changed",
        "invalid_settings",
        "no_settings",
        "remapped",
        "wrong_id",
        "missing_event",
        "lookup_failed",
        "wrong_event",
    ):
        events.get_by_id.assert_called_once_with(EVENT_ID)
    else:
        events.get_by_id.assert_not_called()
    if case in ("private", "archived", "remapped", "missing_event"):
        logger.warning.assert_called_once_with(
            "slack.preblast.join_refused event_instance_id=%s channel=%s", EVENT_ID, "COLD"
        )
    if case in ("public", "implicit"):
        client.conversations_join.assert_called_once_with(channel="COLD")
        assert client.chat_update.call_count == 2
    elif case == "wrong_event":
        logger.warning.assert_called_once_with(
            "slack.preblast.retirement_unverified event_instance_id=%s channel=%s", EVENT_ID, "COLD"
        )
        client.conversations_join.assert_called_once_with(channel="COLD")
        client.chat_update.assert_not_called()
    else:
        client.conversations_join.assert_not_called()
        client.chat_update.assert_not_called()
    if case == "untrusted":
        fields = logger.log.call_args.kwargs["extra"]["json_fields"]
        assert fields["event_instance_id"] == EVENT_ID and fields["slack_error"] == "not_in_channel"
        assert "private detail" not in str(logger.log.call_args)


def test_channel_backfill_does_not_retire_the_live_message():
    client = MagicMock()
    latest = _info([], 1761800000.0001).event_record
    latest.meta = {"preblast_post_channel_id": "COLD"}
    assert event_preblast.reconcile_post(
        client, MagicMock(), MagicMock(), EVENT_ID, "COLD", "1761800000.000100", latest
    )
    client.conversations_history.assert_not_called()
    client.chat_update.assert_not_called()


@pytest.mark.parametrize("flow", ["editor", "attendance", "home"])
@pytest.mark.parametrize("case", ["confirmed", "no_record", "missing_channel", "wrong_ts", "wrong_channel", "failed"])
def test_late_edit_requires_slack_and_recorded_ao_evidence(flow, case, monkeypatch):
    from features.calendar import home

    old, winner = _info(PAX_ONLY, 1761800000.0001), _info(PAX_ONLY, 1761800001.0002)
    for info in (old, winner):
        info.event_record.org_meta = {"slack_channel_id": "CAO"}
        info.event_record.meta = {"preblast_post_channel_id": "CAO"}
    if case == "no_record":
        old.event_record.meta = {}
    settings = event_preblast.SlackSettings(team_id="T1", default_preblast_destination="ao_channel")
    client, events, logger = MagicMock(), MagicMock(), MagicMock()
    events.get_by_id.return_value = winner.event_record
    if flow == "attendance":
        events.get_by_id.return_value = old.event_record

    def update(**kwargs):
        events.get_by_id.return_value = winner.event_record
        if case == "failed" and client.chat_update.call_count == 1:
            raise TimeoutError()
        return {
            "channel": {"wrong_channel": "COTHER", "missing_channel": None}.get(case, "CAO"),
            "ts": "1.000000" if case == "wrong_ts" else kwargs["ts"],
        }

    client.chat_update.side_effect = update
    client.conversations_info.return_value = {
        "channel": {
            "id": "CAO",
            "is_channel": True,
            "is_archived": False,
            "is_private": False,
            "is_shared": False,
            "is_ext_shared": False,
        }
    }
    client.conversations_history.side_effect = [
        event_preblast.SlackApiError("Not a member", {"error": "not_in_channel"}),
        {
            "messages": [
                {
                    "ts": "1761800000.000100",
                    "metadata": {"event_type": "preblast", "event_payload": {"event_instance_id": EVENT_ID}},
                }
            ]
        },
    ]
    monkeypatch.setattr(
        "utilities.helper_functions.DbManager.find_first_record",
        MagicMock(return_value=SimpleNamespace(settings=vars(settings))),
    )
    for module in (home, event_preblast):
        monkeypatch.setattr(module, "_build_event_instance_service", lambda: events)
        monkeypatch.setattr(
            module, "build_preblast_info", MagicMock(side_effect=[winner] if module is home else [old, winner])
        )
        monkeypatch.setattr(module, "post_hc_thread_reply", MagicMock())
    monkeypatch.setattr(event_preblast, "_build_preblast_service", lambda: PreblastService(events))
    monkeypatch.setattr(event_preblast, "post_bot_log", MagicMock())
    monkeypatch.setattr(event_preblast, "get_user_names", MagicMock(return_value=(["Q"], [None])))
    if flow == "editor":
        event_preblast.send_preblast(client=client, logger=logger, region_record=settings, event_instance_id=EVENT_ID)
    elif flow == "attendance":
        event_preblast._refresh_posted_preblast({}, client, logger, {}, settings, EVENT_ID, "U1", True)
    else:
        home._update_preblast_post(client, logger, settings, old, EVENT_ID, "U1", True, repost=False)
    if case == "confirmed":
        client.conversations_join.assert_called_once_with(channel="CAO")
        retired = client.chat_update.call_args_list[1].kwargs
        assert retired["ts"] == "1761800000.000100" and retired["blocks"] == []
        assert "CAO&ts=1761800001.000200" in retired["text"]
        assert client.chat_update.call_args.kwargs["ts"] == "1761800001.000200"
        client.chat_postEphemeral.assert_not_called()
    else:
        client.conversations_join.assert_not_called()
        assert client.chat_update.called
        if case != "failed":
            client.conversations_history.assert_called_once()
