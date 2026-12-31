"""Slack handlers that find an event's Q and Co-Qs read `attendance.attendance_type`.

The database holds one event with a Q, a Co-Q and a PAX (see `tests.attendance_type_db`),
typed only by the column, and each test checks the handler treats the leaders and the
PAX differently.
"""

import json
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from f3_data_models import utils as data_model_utils
from f3_data_models.models import Attendance_Type, Series_Exception

from application.attendance.service import AttendanceService
from features import backblast
from features.calendar import event_preblast, home, nearby_events
from infrastructure.api_client.attendance_repository import ApiAttendanceRepository
from infrastructure.api_client.exceptions import F3ApiError
from tests import postgres_fixture
from tests.attendance_type_db import (
    CO_Q_USER,
    PAX_USER,
    Q_USER,
    REGION_ID,
    SLACK_IDS,
    TEAM_ID,
    attendance_api,
    create_schema,
    planned_attendance,
    seed_event,
    set_planned_type,
)
from utilities.database import special_queries
from utilities.slack import actions

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

USER_BY_SLACK_ID = {slack_id: user_id for user_id, slack_id in SLACK_IDS.items()}


@pytest.fixture
def postgres_schema():
    return create_schema


@pytest.fixture
def db(isolated_postgres, monkeypatch):
    monkeypatch.setattr(special_queries, "get_session", data_model_utils.get_session)
    for module in (backblast, event_preblast, home, nearby_events):
        monkeypatch.setattr(
            module,
            "get_user",
            lambda slack_id, *args, **kwargs: SimpleNamespace(user_id=USER_BY_SLACK_ID[slack_id], slack_id=slack_id),
        )
    return isolated_postgres


@pytest.fixture
def region_record():
    return SimpleNamespace(org_id=REGION_ID, team_id=TEAM_ID, migration_date=None)


def _sent(client) -> str:
    return str(client.mock_calls)


@pytest.mark.parametrize(("user_id", "allowed"), [(Q_USER, True), (CO_Q_USER, True), (PAX_USER, False)])
def test_fill_backblast_button_opens_the_form_only_for_a_leader(db, region_record, user_id, allowed):
    seed_event(db, start_date=date.today() - timedelta(days=1))
    body = {
        "user": {"id": SLACK_IDS[user_id]},
        "actions": [{"action_id": actions.PREBLAST_FILL_BACKBLAST_BUTTON, "value": "100"}],
    }

    with (
        patch.object(backblast, "get_admin_users", return_value=[]),
        patch.object(backblast, "build_backblast_form") as build_form,
    ):
        backblast.backblast_middleware(body, MagicMock(), MagicMock(), {}, region_record)

    assert build_form.called is allowed


def _form_settings(region_record):
    """The region settings the backblast form reads, on top of the shared region record."""
    return SimpleNamespace(
        **vars(region_record),
        backblast_moleskin_template=None,
        custom_fields={},
        email_enabled=0,
        email_option_show=0,
        default_backblast_destination="",
        backblast_destination_channel=None,
        strava_enabled=False,
        backblast_weather_enabled=None,
    )


@pytest.mark.parametrize(
    "event_fields",
    [{"is_planned": True}, {"is_planned": False, "pax_count": 3}],
    ids=["planned", "saved_backblast"],
)
def test_backblast_form_lists_attendees_typed_only_by_the_column(db, region_record, event_fields):
    seed_event(db, start_date=date.today() - timedelta(days=1), **event_fields)
    client = MagicMock()
    body = {"user": {"id": SLACK_IDS[Q_USER]}, "actions": [{"action_id": actions.BACKBLAST_EDIT_BUTTON}]}

    backblast.build_backblast_form(body, client, MagicMock(), {}, _form_settings(region_record), event_instance_id=100)

    view = (client.views_update.call_args or client.views_open.call_args).kwargs["view"]
    elements = {block["block_id"]: block.get("element", {}) for block in view["blocks"] if block.get("block_id")}
    assert elements[actions.BACKBLAST_Q].get("initial_user") == SLACK_IDS[Q_USER]
    assert elements[actions.BACKBLAST_COQ].get("initial_users") == [SLACK_IDS[CO_Q_USER]]
    assert sorted(elements[actions.BACKBLAST_PAX].get("initial_users")) == sorted(SLACK_IDS.values())


@pytest.mark.parametrize(("user_id", "listed"), [(Q_USER, True), (CO_Q_USER, True), (PAX_USER, False)])
def test_backblast_picker_lists_past_events_the_user_led(db, region_record, user_id, listed):
    seed_event(db, start_date=date.today() - timedelta(days=1))
    client = MagicMock()

    backblast.backblast_middleware({"user": {"id": SLACK_IDS[user_id]}}, client, MagicMock(), {}, region_record)

    assert (f"{actions.BACKBLAST_FILL_BUTTON}_100" in _sent(client)) is listed


@pytest.mark.parametrize("series_exception", [None, Series_Exception.different_time])
def test_missing_backblast_notify_q_messages_only_the_leaders(db, region_record, series_exception):
    """Only a closed event skips the reminder: an event moved to a different time still has a backblast to chase."""
    seed_event(db, start_date=date.today() - timedelta(days=1), series_exception=series_exception)
    client = MagicMock()
    body = {
        "user": {"id": SLACK_IDS[PAX_USER]},
        "view": {"id": "V1"},
        "actions": [
            {
                "action_id": f"{actions.MISSING_BACKBLASTS_EVENT}_100",
                "selected_option": {"value": "Notify Q"},
            }
        ],
    }

    with patch.object(backblast, "build_missing_backblasts_form"):
        backblast.handle_missing_backblasts_overflow(body, client, MagicMock(), {}, region_record)

    channels = sorted(call.kwargs["channel"] for call in client.chat_postMessage.call_args_list)
    assert channels == [SLACK_IDS[Q_USER], SLACK_IDS[CO_Q_USER]]


def test_missing_backblasts_modal_leaves_out_a_closed_event(db, region_record):
    """A closed event has no backblast, so the list offers no row (and no Notify Q) for it."""
    seed_event(db, start_date=date.today() - timedelta(days=1))
    seed_event(db, start_date=date.today() - timedelta(days=2), event_id=101, series_exception=Series_Exception.closed)
    client = MagicMock()
    body = {"user": {"id": SLACK_IDS[PAX_USER]}, "view": {"id": "V1", "state": {"values": {}}, "blocks": []}}
    admin = SimpleNamespace(id=PAX_USER)

    with (
        patch.object(backblast, "get_admin_users", return_value=[(admin,)]),
        patch.object(backblast, "get_aoq_users", return_value=[]),
    ):
        backblast.build_missing_backblasts_form(body, client, MagicMock(), {}, region_record)

    blocks = client.views_update.call_args.kwargs["view"]["blocks"]
    rows = [b["accessory"]["action_id"] for b in blocks if b.get("accessory", {}).get("type") == "overflow"]
    assert rows == [f"{actions.MISSING_BACKBLASTS_EVENT}_100"]


def test_missing_backblast_notify_q_does_not_message_the_q_of_an_event_closed_since(db, region_record):
    """A list drawn before the event was closed still has its row. Notify Q tells the admin and redraws."""
    seed_event(db, start_date=date.today() - timedelta(days=1), series_exception=Series_Exception.closed)
    client = MagicMock()
    logger = MagicMock()
    body = {
        "user": {"id": SLACK_IDS[PAX_USER]},
        "view": {"id": "V1"},
        "actions": [
            {
                "action_id": f"{actions.MISSING_BACKBLASTS_EVENT}_100",
                "selected_option": {"value": "Notify Q"},
            }
        ],
    }

    with patch.object(backblast, "build_missing_backblasts_form") as redraw:
        backblast.handle_missing_backblasts_overflow(body, client, logger, {}, region_record)

    client.chat_postMessage.assert_called_once()
    assert client.chat_postMessage.call_args.kwargs["channel"] == SLACK_IDS[PAX_USER]
    assert "closed" in client.chat_postMessage.call_args.kwargs["text"].lower()
    logged = logger.warning.call_args.args[0]
    assert "slack.missing_backblasts.notify_skipped_closed" in logged
    assert "event_id=100" in logged
    redraw.assert_called_once()


@pytest.mark.parametrize(("user_id", "listed"), [(Q_USER, True), (CO_Q_USER, True), (PAX_USER, False)])
def test_preblast_picker_lists_upcoming_events_the_user_leads(db, region_record, user_id, listed):
    seed_event(db, start_date=date.today() + timedelta(days=1))
    client = MagicMock()

    event_preblast.build_event_preblast_select_form(
        {"user": {"id": SLACK_IDS[user_id]}}, client, MagicMock(), {}, region_record
    )

    assert (f"{actions.EVENT_PREBLAST_FILL_BUTTON}_100" in _sent(client)) is listed


def _home_action(user_id: int, action: str) -> dict:
    return {
        "user": {"id": SLACK_IDS[user_id]},
        "view": {"id": "V1"},
        "actions": [{"action_id": "event_100", "selected_option": {"value": action}}],
    }


@pytest.fixture
def home_refresh():
    with (
        patch.object(home, "build_home_form"),
        patch.object(home, "build_preblast_info") as preblast_info,
    ):
        preblast_info.return_value = SimpleNamespace(event_record=SimpleNamespace(preblast_ts=None))
        yield


def _api_attendance_service(engine):
    """The real attendance service on an API client that reads the database and records any write it is asked for."""
    api = MagicMock()

    def get(path, params=None):
        return {
            "attendance": [
                {"id": user_id, "eventInstanceId": 100, "userId": user_id, "attendanceType": attendance_type.name}
                for user_id, attendance_type in planned_attendance(engine).items()
            ]
        }

    api.get.side_effect = get
    api.post.return_value = {"success": True, "attendanceId": 1}
    return api, AttendanceService(ApiAttendanceRepository(api))


@pytest.fixture
def api(db):
    """The F3 API the Home tab's attendance service calls; it reads this database and writes nothing."""
    api, service = _api_attendance_service(db)
    with patch.object(home, "_build_attendance_service", return_value=service):
        yield api


@pytest.mark.parametrize("user_id", [PAX_USER, Q_USER])
def test_home_take_q_asks_the_api_to_make_the_user_the_q(db, region_record, home_refresh, api, user_id):
    seed_event(db, start_date=date.today() + timedelta(days=1), leaders=False)

    home.handle_home_event(_home_action(user_id, "Take Q"), MagicMock(), MagicMock(), {}, region_record)

    api.post.assert_called_once_with("/v1/attendance/take-q", json={"eventInstanceId": 100, "userId": user_id})
    assert planned_attendance(db) == {PAX_USER: Attendance_Type.pax}


def test_home_hc_asks_the_api_to_sign_the_user_up_as_themself(db, region_record, home_refresh, api):
    seed_event(db, start_date=date.today() + timedelta(days=1), leaders=False)

    home.handle_home_event(_home_action(Q_USER, "HC"), MagicMock(), MagicMock(), {}, region_record)

    api.post.assert_called_once_with(
        "/v1/attendance",
        json={"eventInstanceId": 100, "userId": Q_USER, "attendanceType": "pax", "keepExisting": True},
        acting_user_id=Q_USER,
    )


@pytest.mark.parametrize("user_id", [Q_USER, CO_Q_USER, PAX_USER])
def test_home_hc_by_a_user_already_signed_up_writes_nothing(db, region_record, home_refresh, api, user_id):
    seed_event(db, start_date=date.today() + timedelta(days=1))

    home.handle_home_event(_home_action(user_id, "HC"), MagicMock(), MagicMock(), {}, region_record)

    api.post.assert_not_called()
    assert planned_attendance(db) == {
        Q_USER: Attendance_Type.q,
        CO_Q_USER: Attendance_Type.co_q,
        PAX_USER: Attendance_Type.pax,
    }


def test_home_un_hc_by_a_pax_removes_their_record_and_announces_it(db, region_record, home_refresh):
    seed_event(db, start_date=date.today() + timedelta(days=1), preblast_ts=1.0)
    api, service = _api_attendance_service(db)

    with (
        patch.object(home, "_build_attendance_service", return_value=service),
        patch.object(home, "_update_preblast_post") as update_post,
    ):
        home.handle_home_event(_home_action(PAX_USER, "Un-HC"), MagicMock(), MagicMock(), {}, region_record)

    api.delete.assert_called_once_with(
        f"/v1/attendance/event-instance/100/user/{PAX_USER}", json={"expectedType": "pax"}
    )
    update_post.assert_called_once()
    assert update_post.call_args.args[6] is False


@pytest.mark.parametrize("user_id", [Q_USER, CO_Q_USER])
def test_home_un_hc_by_a_leader_keeps_their_record_and_announces_nothing(db, region_record, home_refresh, user_id):
    seed_event(db, start_date=date.today() + timedelta(days=1), preblast_ts=1.0)
    api, service = _api_attendance_service(db)

    with (
        patch.object(home, "_build_attendance_service", return_value=service),
        patch.object(home, "_update_preblast_post") as update_post,
    ):
        home.handle_home_event(_home_action(user_id, "Un-HC"), MagicMock(), MagicMock(), {}, region_record)

    assert planned_attendance(db) == {
        Q_USER: Attendance_Type.q,
        CO_Q_USER: Attendance_Type.co_q,
        PAX_USER: Attendance_Type.pax,
    }
    api.delete.assert_not_called()
    api.patch.assert_not_called()
    update_post.assert_not_called()


def test_home_take_q_by_the_q_of_an_event_with_a_co_q_changes_nothing(db, region_record, home_refresh, api):
    seed_event(db, start_date=date.today() + timedelta(days=1))
    client = MagicMock()

    home.handle_home_event(_home_action(Q_USER, "Take Q"), client, MagicMock(), {}, region_record)

    api.post.assert_not_called()
    assert home.Q_TAKEN_TEXT in json.dumps(client.views_push.call_args.kwargs["view"]["blocks"])


def test_home_take_q_the_api_refuses_as_taken_shows_the_taken_notice(db, region_record, home_refresh, api):
    # The bot's pre-check finds no other leader; the API then finds another user's Q.
    seed_event(db, start_date=date.today() + timedelta(days=1), leaders=False)
    api.post.side_effect = F3ApiError(409, "Event already has a Q assigned")
    client = MagicMock()

    home.handle_home_event(_home_action(Q_USER, "Take Q"), client, MagicMock(), {}, region_record)

    assert home.Q_TAKEN_TEXT in json.dumps(client.views_push.call_args.kwargs["view"]["blocks"])


@pytest.mark.parametrize(
    ("new_q", "new_co_qs", "expected"),
    [
        (CO_Q_USER, [], {"qUserId": CO_Q_USER, "coQUserIds": []}),
        (CO_Q_USER, [PAX_USER], {"qUserId": CO_Q_USER, "coQUserIds": [PAX_USER]}),
        # A user picked as both Q and Co-Q is the Q.
        (PAX_USER, [PAX_USER], {"qUserId": PAX_USER, "coQUserIds": []}),
    ],
)
def test_assign_q_asks_the_api_to_replace_the_leaders(db, region_record, api, new_q, new_co_qs, expected):
    seed_event(db, start_date=date.today() + timedelta(days=1))
    body = {
        "user": {"id": SLACK_IDS[PAX_USER]},
        "view": {
            "private_metadata": json.dumps({"event_instance_id": 100}),
            "blocks": [],
            "state": {
                "values": {
                    actions.CALENDAR_HOME_ASSIGN_Q_USER: {
                        actions.CALENDAR_HOME_ASSIGN_Q_USER: {
                            "type": "multi_users_select",
                            "selected_users": [SLACK_IDS[new_q]],
                        }
                    },
                    actions.CALENDAR_HOME_ASSIGN_Q_CO_QS: {
                        actions.CALENDAR_HOME_ASSIGN_Q_CO_QS: {
                            "type": "multi_users_select",
                            "selected_users": [SLACK_IDS[user_id] for user_id in new_co_qs],
                        }
                    },
                }
            },
        },
    }

    home.handle_assign_q_form(body, MagicMock(), MagicMock(), {}, region_record)

    api.put.assert_called_once_with("/v1/attendance/assign-q", json={"eventInstanceId": 100, **expected})
    assert planned_attendance(db) == {
        Q_USER: Attendance_Type.q,
        CO_Q_USER: Attendance_Type.co_q,
        PAX_USER: Attendance_Type.pax,
    }


@pytest.fixture
def nearby(db, region_record):
    """Clicks a Nearby Special Events button on event 100, with an API that writes this database."""
    api = attendance_api(db)
    service = AttendanceService(ApiAttendanceRepository(api))
    with (
        patch.object(home, "_build_attendance_service", return_value=service),
        patch.object(nearby_events, "build_nearby_events_modal") as modal,
        patch.object(event_preblast, "build_preblast_info"),
        patch.object(home, "_update_preblast_post") as announce,
    ):
        logger = MagicMock()

        def click(user_id, action_id):
            body = {
                "user": {"id": SLACK_IDS[user_id]},
                "actions": [
                    {
                        "action_id": action_id,
                        "value": json.dumps({"event_instance_id": 100, "region_org_id": REGION_ID}),
                    }
                ],
            }
            nearby_events.handle_nearby_events_hc_action(body, MagicMock(), logger, {}, region_record)

        yield SimpleNamespace(click=click, api=api, modal=modal, announce=announce, logger=logger)


def test_nearby_events_hc_signs_the_user_up_as_pax_as_themself(db, nearby):
    seed_event(db, start_date=date.today() + timedelta(days=1), leaders=False, preblast_ts=1.0)

    nearby.click(Q_USER, actions.NEARBY_EVENTS_HC)

    assert planned_attendance(db) == {PAX_USER: Attendance_Type.pax, Q_USER: Attendance_Type.pax}
    assert nearby.api.post.call_args.kwargs["acting_user_id"] == Q_USER
    nearby.announce.assert_called_once()
    assert nearby.announce.call_args.args[6] is True


@pytest.mark.parametrize("user_id", [Q_USER, CO_Q_USER, PAX_USER])
def test_nearby_events_hc_by_a_user_already_signed_up_changes_and_announces_nothing(db, nearby, user_id):
    seed_event(db, start_date=date.today() + timedelta(days=1), preblast_ts=1.0)
    before = planned_attendance(db)

    nearby.click(user_id, actions.NEARBY_EVENTS_HC)

    assert planned_attendance(db) == before
    nearby.announce.assert_not_called()
    nearby.modal.assert_called_once()


@pytest.mark.parametrize("new_type", [Attendance_Type.q, Attendance_Type.co_q])
@pytest.mark.parametrize("promoted", ["before_the_second_read", "before_the_write"])
def test_nearby_events_hc_of_a_user_made_a_leader_meanwhile_keeps_the_record(db, nearby, new_type, promoted):
    seed_event(db, start_date=date.today() + timedelta(days=1), leaders=False, preblast_ts=1.0)
    call, nth = (nearby.api.get, 2) if promoted == "before_the_second_read" else (nearby.api.post, 1)
    endpoint = call.side_effect

    def promote_then_answer(*args, **kwargs):
        if call.call_count == nth:
            set_planned_type(db, Q_USER, new_type)
        return endpoint(*args, **kwargs)

    call.side_effect = promote_then_answer

    nearby.click(Q_USER, actions.NEARBY_EVENTS_HC)

    call.assert_called()
    assert planned_attendance(db) == {PAX_USER: Attendance_Type.pax, Q_USER: new_type}
    nearby.announce.assert_not_called()


@pytest.mark.parametrize("status", [0, 408, 500])
@pytest.mark.parametrize("new_type", [Attendance_Type.pax, Attendance_Type.q, Attendance_Type.co_q])
def test_nearby_events_failed_hc_announces_only_a_saved_pax_record(db, nearby, new_type, status):
    seed_event(db, start_date=date.today() + timedelta(days=1), leaders=False, preblast_ts=1.0)

    def save_then_lose_the_response(*_args, **_kwargs):
        set_planned_type(db, Q_USER, new_type)
        raise F3ApiError(status, "failed")

    nearby.api.post.side_effect = save_then_lose_the_response

    nearby.click(Q_USER, actions.NEARBY_EVENTS_HC)

    assert planned_attendance(db)[Q_USER] == new_type
    assert nearby.announce.called is (new_type == Attendance_Type.pax)


def test_nearby_events_hc_the_api_refuses_is_not_announced_when_a_record_is_saved_meanwhile(db, nearby):
    seed_event(db, start_date=date.today() + timedelta(days=1), leaders=False, preblast_ts=1.0)

    def signed_up_elsewhere_then_refuse(*_args, **_kwargs):
        set_planned_type(db, Q_USER, Attendance_Type.pax)
        raise F3ApiError(403, "Forbidden")

    nearby.api.post.side_effect = signed_up_elsewhere_then_refuse

    with pytest.raises(F3ApiError) as raised:
        nearby.click(Q_USER, actions.NEARBY_EVENTS_HC)

    assert raised.value.status_code == 403
    assert planned_attendance(db)[Q_USER] == Attendance_Type.pax
    nearby.announce.assert_not_called()


@pytest.mark.parametrize("user_id", [PAX_USER, Q_USER, CO_Q_USER])
def test_nearby_events_un_hc_removes_and_announces_only_a_pax_record(db, nearby, user_id):
    seed_event(db, start_date=date.today() + timedelta(days=1), preblast_ts=1.0)
    expected = planned_attendance(db)
    if user_id == PAX_USER:
        del expected[PAX_USER]

    nearby.click(user_id, actions.NEARBY_EVENTS_UN_HC)

    assert planned_attendance(db) == expected
    assert nearby.announce.called is (user_id == PAX_USER)
    nearby.modal.assert_called_once()


def test_nearby_events_un_hc_without_a_sign_up_announces_nothing(db, nearby):
    seed_event(db, start_date=date.today() + timedelta(days=1), leaders=False, preblast_ts=1.0)

    nearby.click(Q_USER, actions.NEARBY_EVENTS_UN_HC)

    assert planned_attendance(db) == {PAX_USER: Attendance_Type.pax}
    nearby.announce.assert_not_called()
    nearby.modal.assert_called_once()


@pytest.mark.parametrize("status", [0, 408, 500])
def test_nearby_events_un_hc_saved_despite_a_failed_response_is_announced(db, nearby, status):
    seed_event(db, start_date=date.today() + timedelta(days=1), preblast_ts=1.0)
    remove = nearby.api.delete.side_effect

    def remove_then_fail(*args, **kwargs):
        remove(*args, **kwargs)
        raise F3ApiError(status, "failed")

    nearby.api.delete.side_effect = remove_then_fail

    nearby.click(PAX_USER, actions.NEARBY_EVENTS_UN_HC)

    assert PAX_USER not in planned_attendance(db)
    nearby.announce.assert_called_once()
    assert f"status {status}" in nearby.logger.warning.call_args.args[0]


def test_nearby_events_un_hc_the_api_refuses_is_not_announced_when_the_record_goes_meanwhile(db, nearby):
    seed_event(db, start_date=date.today() + timedelta(days=1), preblast_ts=1.0)
    remove = nearby.api.delete.side_effect

    def removed_elsewhere_then_refuse(*args, **kwargs):
        remove(*args, **kwargs)
        raise F3ApiError(403, "Forbidden")

    nearby.api.delete.side_effect = removed_elsewhere_then_refuse

    with pytest.raises(F3ApiError) as raised:
        nearby.click(PAX_USER, actions.NEARBY_EVENTS_UN_HC)

    assert raised.value.status_code == 403
    nearby.announce.assert_not_called()


@pytest.mark.parametrize("new_type", [Attendance_Type.q, Attendance_Type.co_q])
@pytest.mark.parametrize("promoted", ["before_the_read", "before_the_delete"])
def test_nearby_events_un_hc_of_a_user_made_a_leader_meanwhile_keeps_the_record(db, nearby, new_type, promoted):
    seed_event(db, start_date=date.today() + timedelta(days=1), leaders=False, preblast_ts=1.0)
    call = nearby.api.get if promoted == "before_the_read" else nearby.api.delete
    endpoint = call.side_effect

    def promote_then_answer(*args, **kwargs):
        set_planned_type(db, PAX_USER, new_type)
        return endpoint(*args, **kwargs)

    call.side_effect = promote_then_answer

    nearby.click(PAX_USER, actions.NEARBY_EVENTS_UN_HC)

    call.assert_called()
    assert planned_attendance(db) == {PAX_USER: new_type}
    nearby.announce.assert_not_called()


@pytest.mark.parametrize(
    ("user_id", "action_id", "failing"),
    [(Q_USER, actions.NEARBY_EVENTS_HC, "post"), (PAX_USER, actions.NEARBY_EVENTS_UN_HC, "delete")],
)
def test_nearby_events_change_the_api_fails_reaches_the_error_handler(db, nearby, user_id, action_id, failing):
    seed_event(db, start_date=date.today() + timedelta(days=1), leaders=False, preblast_ts=1.0)
    getattr(nearby.api, failing).side_effect = F3ApiError(500, "down")

    with pytest.raises(F3ApiError):
        nearby.click(user_id, action_id)

    assert planned_attendance(db) == {PAX_USER: Attendance_Type.pax}
    nearby.announce.assert_not_called()
