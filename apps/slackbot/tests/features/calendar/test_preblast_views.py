import os
import sys
import unittest
from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from f3_data_models.models import Attendance_Type

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from application.attendance import AttendanceData
from application.event_instance import EventInstanceData
from application.preblast.service import PreblastService
from features.calendar import event_preblast, get_preblast_action_blocks
from features.calendar.event_preblast import (
    PreblastInfo,
    _format_attendance_user,
    build_event_preblast_select_form,
    build_preblast_info,
    get_preblast_channel,
    handle_event_preblast_action,
    handle_event_preblast_edit,
)
from features.calendar.preblast_views import PREBLAST_CHANNEL_SELECTOR, PreblastViews
from utilities import constants
from utilities.database.orm import SlackSettings
from utilities.slack import actions
from utilities.slack.sdk_orm import SdkBlockView


def _event(**overrides) -> EventInstanceData:
    data = {
        "id": 1,
        "name": "The Grind",
        "org_id": 10,
        "event_type_ids": [5],
        "event_tag_ids": [],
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


def _locations():
    return [
        {"id": 1, "name": "The Parking Lot"},
        {"id": 2, "name": "The Track"},
    ]


def _event_tags():
    return [
        {"id": 10, "name": "Hard Charger"},
        {"id": 20, "name": "Open"},
        {"id": 30, "name": "Convergence"},
    ]


@pytest.mark.parametrize("view_source", [None, "view", "loading"])
def test_preblast_selector_emits_unscheduled_event_confirmation(view_source):
    region = MagicMock(spec=SlackSettings)
    region.org_id = 10
    event = SimpleNamespace(
        id=42,
        start_date=date(2026, 10, 12),
        org=SimpleNamespace(name="Test AO"),
        event_types=[SimpleNamespace(name="Bootcamp")],
    )
    client = MagicMock()
    body = {"user": {"id": "U_TEST"}, "trigger_id": "T_TRIGGER"}
    if view_source == "view":
        body["view"] = {"id": "V_PREBLAST"}
    elif view_source == "loading":
        body[actions.LOADING_ID] = "V_PREBLAST"

    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=1)),
        patch("features.calendar.event_preblast.upcoming_qs_awaiting_preblast", return_value=[event]),
    ):
        build_event_preblast_select_form(body, client, MagicMock(), {}, region)

    if view_source:
        client.views_update.assert_called_once()
        client.views_open.assert_not_called()
        assert client.views_update.call_args.kwargs["view_id"] == "V_PREBLAST"
        view = client.views_update.call_args.kwargs["view"]
    else:
        client.views_open.assert_called_once()
        client.views_update.assert_not_called()
        assert client.views_open.call_args.kwargs["trigger_id"] == "T_TRIGGER"
        view = client.views_open.call_args.kwargs["view"]
    assert view["callback_id"] == actions.EVENT_PREBLAST_SELECT_CALLBACK_ID
    buttons = [element for block in view["blocks"] for element in block.get("elements", [])]
    scheduled = next(button for button in buttons if button["action_id"] == f"{actions.EVENT_PREBLAST_FILL_BUTTON}_42")
    assert scheduled["value"] == "42"
    assert "confirm" not in scheduled
    unscheduled = next(button for button in buttons if button["action_id"] == actions.EVENT_PREBLAST_NEW_BUTTON)
    assert unscheduled["text"]["text"] == "New Unscheduled Event"
    assert unscheduled["value"] == "New Unscheduled Event"
    assert unscheduled["confirm"] == {
        "title": {"type": "plain_text", "text": "Are you sure?"},
        "text": {
            "type": "plain_text",
            "text": (
                "This option should ONLY BE USED FOR UNSCHEDULED EVENTS that are not listed on the calendar. "
                "If this is for a normal, scheduled event, please select it from the lists above."
            ),
        },
        "confirm": {"type": "plain_text", "text": "Yes, I'm sure"},
        "deny": {"type": "plain_text", "text": "Whups, never mind"},
        "style": "danger",
    }


def test_preblast_selector_shortens_a_long_event_button():
    region = MagicMock(spec=SlackSettings)
    region.org_id = 10
    long_event = SimpleNamespace(
        id=42,
        start_date=date(2026, 10, 12),
        org=SimpleNamespace(name="A" * 61),
        event_types=[SimpleNamespace(name="Bootcamp")],
    )
    short_event = SimpleNamespace(
        id=43,
        start_date=date(2026, 10, 13),
        org=SimpleNamespace(name="Test AO"),
        event_types=[SimpleNamespace(name="Bootcamp"), SimpleNamespace(name="Ruck")],
    )
    client = MagicMock()

    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=1)),
        patch("features.calendar.event_preblast.upcoming_qs_awaiting_preblast", return_value=[long_event, short_event]),
    ):
        build_event_preblast_select_form(
            {"user": {"id": "U_TEST"}, actions.LOADING_ID: "V_PREBLAST"}, client, MagicMock(), {}, region
        )

    view = client.views_update.call_args.kwargs["view"]
    buttons = {
        element["action_id"]: element["text"]["text"]
        for block in view["blocks"]
        for element in block.get("elements", [])
    }
    assert buttons[f"{actions.EVENT_PREBLAST_FILL_BUTTON}_42"] == "10/12 " + "A" * 61 + " Bootca…"
    assert buttons[f"{actions.EVENT_PREBLAST_FILL_BUTTON}_43"] == "10/13 Test AO Bootcamp / Ruck"


class PreblastViewsTest(unittest.TestCase):
    def setUp(self):
        self.service = PreblastService()

    def _build_form(self, event, *, default_channel_id: str | None = "CDEFAULT", existing_preblast_ts=None, **kw):
        return PreblastViews.build_preblast_form(
            event,
            locations=_locations(),
            event_tags=_event_tags(),
            event_types=[],
            preblast_service=self.service,
            default_channel_id=default_channel_id,
            existing_preblast_ts=existing_preblast_ts,
            **kw,
        )

    def test_get_preblast_channel_prefers_persisted_event_channel(self):
        event = _event(meta={"preblast_channel_id": "CPOST", "slack_channel_id": "CEVENT"})
        region = MagicMock(spec=SlackSettings)
        region.default_preblast_destination = constants.CONFIG_DESTINATION_SPECIFIED["value"]
        region.preblast_destination_channel = "CDEFAULT"

        info = PreblastInfo(event_record=event, attendance_records=[], preblast_blocks=[], action_blocks=[])

        self.assertEqual(get_preblast_channel(region, info), "CPOST")

    def test_get_preblast_channel_uses_existing_fallbacks_without_persisted_channel(self):
        event = _event(meta={"slack_channel_id": "CEVENT"})
        region = MagicMock(spec=SlackSettings)
        region.default_preblast_destination = constants.CONFIG_DESTINATION_SPECIFIED["value"]
        region.preblast_destination_channel = "CDEFAULT"

        info = PreblastInfo(event_record=event, attendance_records=[], preblast_blocks=[], action_blocks=[])

        self.assertEqual(get_preblast_channel(region, info), "CEVENT")

    def test_build_preblast_form_returns_sdk_block_view(self):
        event = _event()
        result = self._build_form(event)
        self.assertIsInstance(result, SdkBlockView)
        self.assertGreater(len(result.blocks), 0)

    def test_build_preblast_form_orders_locations_and_preserves_initial_selection(self):
        result = PreblastViews.build_preblast_form(
            _event(location_id=1),
            locations=iter([{"id": 1, "name": "Zebra park"}, {"id": 2, "name": "alpha Park"}]),
            event_tags=[],
            event_types=[],
            preblast_service=self.service,
        )
        element = result.get_block(actions.EVENT_PREBLAST_LOCATION).element
        self.assertEqual(
            [(option.value, option.text) for option in element.options],
            [("2", "alpha Park"), ("1", "Zebra park")],
        )
        self.assertEqual(element.initial_option.value, "1")

    def test_build_preblast_form_sets_initial_title_and_time(self):
        event = _event(name="Beatdown Blast", start_time="0530")
        result = self._build_form(event)
        block_ids = [getattr(b, "block_id", None) for b in result.blocks]
        self.assertIn(actions.EVENT_PREBLAST_TITLE, block_ids)
        self.assertIn(actions.EVENT_PREBLAST_START_TIME, block_ids)

    def test_build_preblast_form_channel_selector_shown_when_eligible(self):
        event = _event(series_id=None)
        with patch.object(self.service, "is_channel_selector_eligible", return_value=True) as mock_eligible:
            result = self._build_form(event)
            mock_eligible.assert_called_once()
            block_ids = [getattr(b, "block_id", None) for b in result.blocks]
            self.assertIn(PREBLAST_CHANNEL_SELECTOR, block_ids)

    def test_build_preblast_form_shows_channel_selector_for_posted_preblast(self):
        """When editing an already-posted preblast, the channel selector must
        remain visible so the user can change the destination channel."""
        event = _event(series_id=None, preblast_ts=1234567890)
        with patch.object(self.service, "is_channel_selector_eligible", return_value=True):
            result = self._build_form(event, existing_preblast_ts=1234567890)
            block_ids = [getattr(b, "block_id", None) for b in result.blocks]
            self.assertIn(PREBLAST_CHANNEL_SELECTOR, block_ids)

    def test_build_preblast_form_channel_selector_hidden_when_not_eligible(self):
        event = _event(series_id=100, highlight=False, is_private=False)
        with patch.object(self.service, "is_channel_selector_eligible", return_value=False) as mock_eligible:
            result = self._build_form(event)
            mock_eligible.assert_called_once()
            block_ids = [getattr(b, "block_id", None) for b in result.blocks]
            self.assertNotIn(PREBLAST_CHANNEL_SELECTOR, block_ids)

    def test_build_preblast_form_hides_channel_when_no_default(self):
        event = _event(series_id=None)
        result = self._build_form(event, default_channel_id=None)
        block_ids = [getattr(b, "block_id", None) for b in result.blocks]
        self.assertNotIn(PREBLAST_CHANNEL_SELECTOR, block_ids)

    def test_build_preblast_form_shows_channel_hint_when_not_eligible(self):
        event = _event(series_id=100)
        with patch.object(self.service, "is_channel_selector_eligible", return_value=False):
            result = self._build_form(event)
            block_ids = [getattr(b, "block_id", None) for b in result.blocks]
            self.assertIn("preblast_channel_selector_hint", block_ids)

    def test_build_preblast_form_no_channel_hint_when_no_default(self):
        event = _event(series_id=100)
        result = self._build_form(event, default_channel_id=None)
        block_ids = [getattr(b, "block_id", None) for b in result.blocks]
        self.assertNotIn("preblast_channel_selector_hint", block_ids)

    def test_build_preblast_form_shows_send_options_when_not_posted(self):
        """New preblast with a channel should show send options radio."""
        event = _event(preblast_ts=None)
        result = self._build_form(event, existing_preblast_ts=None)
        block_ids = [getattr(b, "block_id", None) for b in result.blocks]
        self.assertIn(actions.EVENT_PREBLAST_SEND_OPTIONS, block_ids)

    def test_build_preblast_form_shows_update_mode_when_posted(self):
        """Already-posted preblast should show update/repost radio."""
        event = _event(preblast_ts=1234567890)
        result = self._build_form(event, existing_preblast_ts=1234567890)
        block_ids = [getattr(b, "block_id", None) for b in result.blocks]
        self.assertIn(actions.EVENT_PREBLAST_UPDATE_MODE, block_ids)
        self.assertNotIn(actions.EVENT_PREBLAST_SEND_OPTIONS, block_ids)

    def test_build_preblast_form_shows_no_channel_notice_when_no_channel(self):
        """When no channel is set, show a notice instead of send options."""
        event = _event()
        result = self._build_form(event, default_channel_id=None)
        block_ids = [getattr(b, "block_id", None) for b in result.blocks]
        self.assertIn("preblast_no_channel_notice", block_ids)
        self.assertNotIn(actions.EVENT_PREBLAST_SEND_OPTIONS, block_ids)

    def test_build_preblast_form_loads_existing_preblast_rich(self):
        """Preblast rich text should always be loaded as initial value, not
        only when the preblast has been posted."""
        event = _event(preblast_rich={"type": "rich_text", "elements": []})
        result = self._build_form(event, existing_preblast_ts=None)
        # The rich text input block should exist
        block_ids = [getattr(b, "block_id", None) for b in result.blocks]
        self.assertIn(actions.EVENT_PREBLAST_MOLESKINE_EDIT, block_ids)
        # Check that the initial value was set
        rich_block = next(b for b in result.blocks if b.block_id == actions.EVENT_PREBLAST_MOLESKINE_EDIT)
        self.assertIsNotNone(rich_block.element.initial_value)

    def test_build_preblast_form_preloads_existing_coqs(self):
        event = _event()
        result = self._build_form(event, initial_coq_slack_ids=["UCOQ1", "UCOQ2"])

        coq_block = next(b for b in result.blocks if b.block_id == actions.EVENT_PREBLAST_COQS)
        self.assertEqual(coq_block.element.initial_users, ["UCOQ1", "UCOQ2"])

    def test_build_preblast_form_uses_moleskin_template_fallback(self):
        """When event has no preblast_rich, fall back to moleskin template."""
        event = _event(preblast_rich=None)
        result = self._build_form(
            event,
            existing_preblast_ts=None,
            preblast_moleskin_template={"type": "rich_text", "elements": [{"type": "text", "text": "template"}]},
        )
        rich_block = next(b for b in result.blocks if b.block_id == actions.EVENT_PREBLAST_MOLESKINE_EDIT)
        self.assertIsNotNone(rich_block.element.initial_value)

    def test_build_select_form_returns_sdk_block_view(self):
        events = [_event(id=1, name="Morning Madness"), _event(id=2, name="Evening Edge")]
        result = PreblastViews.build_select_form(events)
        self.assertIsInstance(result, SdkBlockView)
        self.assertGreater(len(result.blocks), 0)

    def test_build_select_form_shows_empty_when_no_events(self):
        result = PreblastViews.build_select_form([])
        block_ids = [getattr(b, "block_id", None) for b in result.blocks]
        self.assertIn("preblast_select_empty", block_ids)

    def test_preblast_action_blocks_do_not_show_remove_q(self):
        blocks = [block.as_form_field() for block in get_preblast_action_blocks(has_q=True, event_instance_id=42)]
        action_ids = [
            element["action_id"]
            for block in blocks
            for element in block.get("elements", [])
            if element.get("type") == "button"
        ]

        self.assertNotIn(actions.EVENT_PREBLAST_TAKE_Q, action_ids)
        self.assertNotIn(actions.EVENT_PREBLAST_REMOVE_Q, action_ids)

    def test_build_preblast_form_shows_remove_q_button_for_q(self):
        event = _event()
        result = self._build_form(event, user_is_q=True)

        action_ids = [
            getattr(element, "action_id", None) for block in result.blocks for element in getattr(block, "elements", [])
        ]

        self.assertIn(actions.EVENT_PREBLAST_REMOVE_Q, action_ids)

    @patch("f3_data_models.utils.DbManager.find_records")
    @patch("features.calendar.event_preblast._build_attendance_service")
    @patch("features.calendar.event_preblast._build_event_instance_service")
    def test_build_preblast_info_uses_f3_name_fallback_when_slack_id_missing(
        self,
        mock_build_event_service,
        mock_build_attendance_service,
        mock_find_records,
    ):
        event_id = 42
        event_service = MagicMock()
        event_service.get_by_id.return_value = _event(id=event_id, org_name="The AO")
        mock_build_event_service.return_value = event_service

        attendance_service = MagicMock()
        attendance_service.get_planned_for_event_instance.return_value = [
            AttendanceData(
                id=1,
                event_instance_id=event_id,
                user_id=100,
                f3_name="Dredd",
                attendance_type=Attendance_Type.q,
            ),
            AttendanceData(
                id=2,
                event_instance_id=event_id,
                user_id=200,
                f3_name="Ghost",
                attendance_type=Attendance_Type.co_q,
            ),
        ]
        mock_build_attendance_service.return_value = attendance_service
        mock_find_records.return_value = [MagicMock(user_id=200, slack_id="UGHOST")]

        preblast_info = build_preblast_info(
            logger=MagicMock(),
            region_record=MagicMock(team_id="T123"),
            event_instance_id=event_id,
        )

        event_details = preblast_info.preblast_blocks[0]["text"]["text"]
        self.assertIn("*Q:* @Dredd <@UGHOST>", event_details)
        self.assertIn("*HCs:* @Dredd <@UGHOST>", event_details)
        self.assertNotIn("*Q:* Open!", event_details)
        self.assertNotIn("*HCs:* None", event_details)

    @patch("f3_data_models.utils.DbManager.find_records", side_effect=RuntimeError("db unavailable"))
    @patch("features.calendar.event_preblast._build_attendance_service")
    @patch("features.calendar.event_preblast._build_event_instance_service")
    def test_build_preblast_info_raises_when_slack_id_resolution_fails(
        self,
        mock_build_event_service,
        mock_build_attendance_service,
        _mock_find_records,
    ):
        event_id = 42
        event_service = MagicMock()
        event_service.get_by_id.return_value = _event(id=event_id)
        mock_build_event_service.return_value = event_service

        attendance_service = MagicMock()
        attendance_service.get_planned_for_event_instance.return_value = [
            AttendanceData(
                id=1,
                event_instance_id=event_id,
                user_id=100,
                f3_name="Dredd",
                attendance_type=Attendance_Type.q,
            )
        ]
        mock_build_attendance_service.return_value = attendance_service
        logger = MagicMock()

        with self.assertRaises(RuntimeError):
            build_preblast_info(
                logger=logger,
                region_record=MagicMock(team_id="T123"),
                event_instance_id=event_id,
            )
        logger.exception.assert_called_once()

    @patch("features.calendar.event_preblast.get_user")
    @patch("features.calendar.event_preblast.extract_state_values")
    @patch("features.calendar.event_preblast._build_attendance_service")
    @patch("features.calendar.event_preblast._build_event_instance_service")
    @patch("features.calendar.event_preblast._build_preblast_service")
    def test_handle_event_preblast_edit_preserves_existing_q_when_assigning_coq(
        self,
        mock_build_preblast_service,
        mock_build_event_service,
        mock_build_attendance_service,
        mock_extract_state_values,
        mock_get_user,
    ):
        event_id = 42
        existing_q_user_id = 100
        coq_user_id = 200
        event = _event(id=event_id)

        preblast_service = MagicMock()
        preblast_service.build_update_command.return_value = object()
        preblast_service.save_event_update.return_value = event
        mock_build_preblast_service.return_value = preblast_service

        event_service = MagicMock()
        event_service.get_by_id.return_value = event
        mock_build_event_service.return_value = event_service

        attendance_service = MagicMock()
        attendance_service.get_planned_for_event_instance.return_value = [
            AttendanceData(
                id=1,
                event_instance_id=event_id,
                user_id=existing_q_user_id,
                attendance_type=Attendance_Type.q,
            )
        ]
        mock_build_attendance_service.return_value = attendance_service

        mock_extract_state_values.return_value = {
            actions.EVENT_PREBLAST_COQS: ["USLACKCOQ"],
        }
        mock_get_user.return_value = MagicMock(user_id=coq_user_id)

        body = {"view": {"private_metadata": f'{{"event_instance_id": {event_id}, "preblast_ts": "None"}}'}}

        handle_event_preblast_edit(body, MagicMock(), MagicMock(), {}, MagicMock())

        preblast_service.assign_qs.assert_called_once_with(
            event_id,
            existing_q_user_id,
            [coq_user_id],
        )

    @patch("features.calendar.event_preblast.get_user")
    @patch("features.calendar.event_preblast.extract_state_values")
    @patch("features.calendar.event_preblast._build_attendance_service")
    @patch("features.calendar.event_preblast._build_event_instance_service")
    @patch("features.calendar.event_preblast._build_preblast_service")
    def test_handle_event_preblast_edit_clears_coqs_when_multiselect_is_empty(
        self,
        mock_build_preblast_service,
        mock_build_event_service,
        mock_build_attendance_service,
        mock_extract_state_values,
        mock_get_user,
    ):
        event_id = 42
        existing_q_user_id = 100
        event = _event(id=event_id)

        preblast_service = MagicMock()
        preblast_service.build_update_command.return_value = object()
        preblast_service.save_event_update.return_value = event
        mock_build_preblast_service.return_value = preblast_service

        event_service = MagicMock()
        event_service.get_by_id.return_value = event
        mock_build_event_service.return_value = event_service

        attendance_service = MagicMock()
        attendance_service.get_planned_for_event_instance.return_value = [
            AttendanceData(
                id=1,
                event_instance_id=event_id,
                user_id=existing_q_user_id,
                attendance_type=Attendance_Type.q,
            )
        ]
        mock_build_attendance_service.return_value = attendance_service

        mock_extract_state_values.return_value = {
            actions.EVENT_PREBLAST_COQS: [],
        }

        body = {"view": {"private_metadata": f'{{"event_instance_id": {event_id}, "preblast_ts": "None"}}'}}

        handle_event_preblast_edit(body, MagicMock(), MagicMock(), {}, MagicMock())

        mock_get_user.assert_not_called()
        preblast_service.assign_qs.assert_called_once_with(
            event_id,
            existing_q_user_id,
            [],
        )

    @patch("features.calendar.event_preblast.extract_state_values")
    @patch("features.calendar.event_preblast._build_event_instance_service")
    @patch("features.calendar.event_preblast._build_preblast_service")
    def test_handle_event_preblast_edit_clears_existing_tags_when_selection_is_empty(
        self,
        mock_build_preblast_service,
        mock_build_event_service,
        mock_extract_state_values,
    ):
        event_id = 42
        event = _event(id=event_id, event_tag_ids=[10, 20])

        preblast_service = MagicMock()
        preblast_service.build_update_command.return_value = object()
        mock_build_preblast_service.return_value = preblast_service

        event_service = MagicMock()
        event_service.get_by_id.return_value = event
        mock_build_event_service.return_value = event_service
        mock_extract_state_values.return_value = {actions.EVENT_PREBLAST_TAG: []}

        body = {"view": {"private_metadata": f'{{"event_instance_id": {event_id}, "preblast_ts": "None"}}'}}

        handle_event_preblast_edit(body, MagicMock(), MagicMock(), {}, MagicMock())

        self.assertEqual(preblast_service.build_update_command.call_args.kwargs["event_tag_ids"], [])

    @patch("features.calendar.event_preblast.update_submission_wait_view")
    @patch("features.calendar.event_preblast.get_user")
    @patch("features.calendar.event_preblast.extract_state_values")
    @patch("features.calendar.event_preblast._build_attendance_service")
    @patch("features.calendar.event_preblast._build_event_instance_service")
    @patch("features.calendar.event_preblast._build_preblast_service")
    def test_handle_event_preblast_edit_surfaces_unresolved_coq_and_skips_assignment(
        self,
        mock_build_preblast_service,
        mock_build_event_service,
        mock_build_attendance_service,
        mock_extract_state_values,
        mock_get_user,
        mock_update_submission_wait_view,
    ):
        event_id = 42
        event = _event(id=event_id)

        preblast_service = MagicMock()
        preblast_service.build_update_command.return_value = object()
        preblast_service.save_event_update.return_value = event
        mock_build_preblast_service.return_value = preblast_service

        event_service = MagicMock()
        event_service.get_by_id.return_value = event
        mock_build_event_service.return_value = event_service

        attendance_service = MagicMock()
        mock_build_attendance_service.return_value = attendance_service

        mock_extract_state_values.return_value = {
            actions.EVENT_PREBLAST_COQS: ["UBADCOQ"],
        }
        mock_get_user.side_effect = RuntimeError("not found")

        body = {
            "view": {
                "id": "V_SUBMISSION_1",
                "private_metadata": f'{{"event_instance_id": {event_id}, "preblast_ts": "None"}}',
            }
        }

        handle_event_preblast_edit(body, MagicMock(), MagicMock(), {}, MagicMock())

        preblast_service.assign_qs.assert_not_called()
        attendance_service.get_planned_for_event_instance.assert_not_called()
        mock_update_submission_wait_view.assert_called_once()
        _, kwargs = mock_update_submission_wait_view.call_args
        self.assertEqual(kwargs["title"], "Co-Qs not saved")
        self.assertIn("<@UBADCOQ>", kwargs["text"])
        self.assertEqual(kwargs["level"], constants.AlertLevel.ERROR)
        self.assertEqual(kwargs["view_id"], "V_SUBMISSION_1")

    @patch("features.calendar.event_preblast.update_submission_wait_view")
    @patch("features.calendar.event_preblast.get_user")
    @patch("features.calendar.event_preblast.extract_state_values")
    @patch("features.calendar.event_preblast._build_attendance_service")
    @patch("features.calendar.event_preblast._build_event_instance_service")
    @patch("features.calendar.event_preblast._build_preblast_service")
    def test_handle_event_preblast_edit_surfaces_assign_qs_failure(
        self,
        mock_build_preblast_service,
        mock_build_event_service,
        mock_build_attendance_service,
        mock_extract_state_values,
        mock_get_user,
        mock_update_submission_wait_view,
    ):
        event_id = 42
        existing_q_user_id = 100
        coq_user_id = 200
        event = _event(id=event_id)

        preblast_service = MagicMock()
        preblast_service.build_update_command.return_value = object()
        preblast_service.save_event_update.return_value = event
        preblast_service.assign_qs.side_effect = RuntimeError("api failed")
        mock_build_preblast_service.return_value = preblast_service

        event_service = MagicMock()
        event_service.get_by_id.return_value = event
        mock_build_event_service.return_value = event_service

        attendance_service = MagicMock()
        attendance_service.get_planned_for_event_instance.return_value = [
            AttendanceData(
                id=1,
                event_instance_id=event_id,
                user_id=existing_q_user_id,
                attendance_type=Attendance_Type.q,
            )
        ]
        mock_build_attendance_service.return_value = attendance_service

        mock_extract_state_values.return_value = {
            actions.EVENT_PREBLAST_COQS: ["USLACKCOQ"],
        }
        mock_get_user.return_value = MagicMock(user_id=coq_user_id)

        body = {
            "view": {
                "id": "V_SUBMISSION_2",
                "private_metadata": f'{{"event_instance_id": {event_id}, "preblast_ts": "None"}}',
            }
        }

        handle_event_preblast_edit(body, MagicMock(), MagicMock(), {}, MagicMock())

        preblast_service.assign_qs.assert_called_once_with(
            event_id,
            existing_q_user_id,
            [coq_user_id],
        )
        mock_update_submission_wait_view.assert_called_once()
        _, kwargs = mock_update_submission_wait_view.call_args
        self.assertEqual(kwargs["title"], "Co-Qs not saved")
        self.assertIn("<@USLACKCOQ>", kwargs["text"])
        self.assertEqual(kwargs["level"], constants.AlertLevel.ERROR)
        self.assertEqual(kwargs["view_id"], "V_SUBMISSION_2")


class TestPreblastEditStartTimeIntegration(unittest.TestCase):
    """Pins the parse → handler → service path that issue #730 broke.

    Deliberately does NOT patch ``extract_state_values``: the bug lived in the
    parser, and every other test in this file injects an already-parsed dict,
    so the real payload shape was never exercised.
    """

    @patch("features.calendar.event_preblast.get_user")
    @patch("features.calendar.event_preblast._build_attendance_service")
    @patch("features.calendar.event_preblast._build_event_instance_service")
    @patch("features.calendar.event_preblast._build_preblast_service")
    def test_start_time_reaches_service_from_raw_payload(
        self,
        mock_build_preblast_service,
        mock_build_event_service,
        mock_build_attendance_service,
        mock_get_user,
    ):
        event_id = 42
        event = _event(id=event_id, start_time="0600")

        preblast_service = MagicMock()
        preblast_service.build_update_command.return_value = object()
        preblast_service.save_event_update.return_value = event
        mock_build_preblast_service.return_value = preblast_service

        event_service = MagicMock()
        event_service.get_by_id.return_value = event
        mock_build_event_service.return_value = event_service

        attendance_service = MagicMock()
        attendance_service.get_planned_for_event_instance.return_value = []
        mock_build_attendance_service.return_value = attendance_service

        body = {
            "view": {
                "private_metadata": f'{{"event_instance_id": {event_id}, "preblast_ts": "None"}}',
                "state": {
                    "values": {
                        actions.EVENT_PREBLAST_START_TIME: {
                            actions.EVENT_PREBLAST_START_TIME: {
                                "type": "timepicker",
                                "selected_time": "05:30",
                            }
                        },
                        actions.EVENT_PREBLAST_TITLE: {
                            actions.EVENT_PREBLAST_TITLE: {
                                "type": "plain_text_input",
                                "value": "The Gauntlet",
                            }
                        },
                    }
                },
            }
        }

        handle_event_preblast_edit(body, MagicMock(), MagicMock(), {}, MagicMock())

        kwargs = preblast_service.build_update_command.call_args.kwargs
        self.assertEqual(kwargs["start_time"], "0530")
        self.assertEqual(kwargs["name"], "The Gauntlet")


@pytest.fixture
def current_preblast():
    with patch.object(event_preblast, "_build_event_instance_service") as events:
        events.return_value.get_by_id.return_value = SimpleNamespace(
            preblast_ts=1700000000.0001, meta={"preblast_post_channel_id": "C_PREBLAST"}
        )
        yield events.return_value


def _hc_un_hc_body(user_slack_id: str = "U_ACTOR") -> dict:
    return {
        "user": {"id": user_slack_id},
        "channel": {"id": "C_PREBLAST"},
        "message": {
            "ts": "1700000000.000100",
            "metadata": {"event_payload": {"event_instance_id": 42, "attendees": [7], "qs": [7]}},
        },
        "actions": [{"action_id": actions.EVENT_PREBLAST_HC_UN_HC}],
    }


@pytest.mark.parametrize("leader_type", [Attendance_Type.q, Attendance_Type.co_q])
@pytest.mark.usefixtures("current_preblast")
def test_hc_un_hc_button_tells_a_q_how_to_step_down_and_changes_nothing(leader_type):
    preblast_service = MagicMock()
    attendance_service = MagicMock()
    attendance_service.get_planned_for_event_instance.return_value = [
        AttendanceData(id=1, event_instance_id=42, user_id=7, attendance_type=leader_type),
    ]
    client = MagicMock()

    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=7)),
        patch("features.calendar.event_preblast._build_preblast_service", return_value=preblast_service),
        patch("features.calendar.event_preblast._build_attendance_service", return_value=attendance_service),
        patch("features.calendar.event_preblast.build_preblast_info") as build_info,
        patch("features.calendar.event_preblast.post_hc_thread_reply") as thread_reply,
    ):
        handle_event_preblast_action(_hc_un_hc_body(), client, MagicMock(), {}, MagicMock())

    preblast_service.remove_hc.assert_not_called()
    preblast_service.add_hc.assert_not_called()
    build_info.assert_not_called()
    thread_reply.assert_not_called()
    client.chat_update.assert_not_called()
    client.chat_postMessage.assert_not_called()
    client.chat_postEphemeral.assert_called_once_with(
        channel="C_PREBLAST",
        user="U_ACTOR",
        text="You're leading this event, so you stay on its HC list. "
        "To step down, choose *Edit Preblast* for this event on the bot's Home tab or in this post's ⋯ menu, "
        "then tap *Take myself off Q*.",
    )


@pytest.mark.usefixtures("current_preblast")
def test_hc_un_hc_button_changes_nothing_when_q_status_lookup_fails():
    preblast_service = MagicMock()
    attendance_service = MagicMock()
    attendance_service.get_planned_for_event_instance.side_effect = RuntimeError("api down")
    client = MagicMock()

    # The clicker is absent from the message's qs list, so only the live lookup
    # could confirm they aren't a Q.
    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=8)),
        patch("features.calendar.event_preblast._build_preblast_service", return_value=preblast_service),
        patch("features.calendar.event_preblast._build_attendance_service", return_value=attendance_service),
        patch("features.calendar.event_preblast.post_hc_thread_reply") as thread_reply,
    ):
        handle_event_preblast_action(_hc_un_hc_body(), client, MagicMock(), {}, MagicMock())

    preblast_service.remove_hc.assert_not_called()
    preblast_service.add_hc.assert_not_called()
    thread_reply.assert_not_called()
    client.chat_update.assert_not_called()
    client.chat_postEphemeral.assert_called_once_with(
        channel="C_PREBLAST", user="U_ACTOR", text="Sorry, we couldn't update your HC — please try again."
    )


@pytest.mark.usefixtures("current_preblast")
def test_hc_un_hc_button_is_a_no_op_for_q_missing_from_message_qs():
    preblast_service = MagicMock()
    attendance_service = MagicMock()
    attendance_service.get_planned_for_event_instance.return_value = [
        AttendanceData(id=2, event_instance_id=42, user_id=8, attendance_type=Attendance_Type.q),
    ]
    body = _hc_un_hc_body()
    body["message"]["metadata"]["event_payload"]["attendees"] = [7, 8]
    client = MagicMock()

    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=8)),
        patch("features.calendar.event_preblast._build_preblast_service", return_value=preblast_service),
        patch("features.calendar.event_preblast._build_attendance_service", return_value=attendance_service),
        patch("features.calendar.event_preblast.post_hc_thread_reply") as thread_reply,
    ):
        handle_event_preblast_action(body, client, MagicMock(), {}, MagicMock())

    preblast_service.remove_hc.assert_not_called()
    preblast_service.add_hc.assert_not_called()
    thread_reply.assert_not_called()
    client.chat_update.assert_not_called()
    assert client.chat_postEphemeral.call_args.kwargs["text"] == event_preblast.Q_UN_HC_TEXT


@pytest.mark.usefixtures("current_preblast")
def test_hc_un_hc_button_un_hcs_former_q_still_in_message_qs():
    preblast_service = MagicMock()
    preblast_service.remove_hc.return_value = None  # the API client deleted a PAX record
    attendance_service = MagicMock()
    attendance_service.get_planned_for_event_instance.return_value = [
        AttendanceData(id=1, event_instance_id=42, user_id=7, attendance_type=Attendance_Type.pax),
    ]
    preblast_info = SimpleNamespace(
        attendance_records=[],
        preblast_blocks=[],
        event_record=SimpleNamespace(meta={"preblast_post_channel_id": "C_PREBLAST"}, preblast_ts=1700000000.0001),
    )

    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=7)),
        patch("features.calendar.event_preblast._build_preblast_service", return_value=preblast_service),
        patch("features.calendar.event_preblast._build_attendance_service", return_value=attendance_service),
        patch("features.calendar.event_preblast.build_preblast_info", return_value=preblast_info),
        patch("features.calendar.event_preblast.get_user_names", return_value=(["Actor"], [None])),
        patch("features.calendar.event_preblast.get_preblast_channel", return_value="C_PREBLAST"),
        patch("features.calendar.event_preblast.post_hc_thread_reply") as thread_reply,
    ):
        handle_event_preblast_action(_hc_un_hc_body(), MagicMock(), MagicMock(), {}, MagicMock())

    preblast_service.remove_hc.assert_called_once_with(42, 7)
    assert thread_reply.call_args.kwargs["is_hc"] is False


@pytest.mark.usefixtures("current_preblast")
@pytest.mark.parametrize("role", [Attendance_Type.q, Attendance_Type.pax])
def test_un_hc_does_not_announce_removal_of_a_retained_member(role):
    attendance_service = MagicMock()
    attendance_service.get_planned_for_event_instance.return_value = [
        AttendanceData(id=2, event_instance_id=42, user_id=8, attendance_type=Attendance_Type.pax)
    ]
    preblast_service = MagicMock()
    preblast_service.remove_hc.return_value = AttendanceData(
        id=2, event_instance_id=42, user_id=8, attendance_type=role
    )
    body = _hc_un_hc_body()
    body["message"]["metadata"]["event_payload"]["attendees"] = [7, 8]
    client = MagicMock()

    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=8)),
        patch("features.calendar.event_preblast._build_preblast_service", return_value=preblast_service),
        patch.object(event_preblast, "_build_attendance_service", return_value=attendance_service),
        patch("features.calendar.event_preblast.post_hc_thread_reply") as thread_reply,
    ):
        handle_event_preblast_action(body, client, MagicMock(), {}, MagicMock())

    preblast_service.remove_hc.assert_called_once_with(42, 8)
    thread_reply.assert_not_called()
    client.chat_update.assert_not_called()
    text = client.chat_postEphemeral.call_args.kwargs["text"]
    if role == Attendance_Type.q:
        assert text == event_preblast.Q_UN_HC_TEXT
    else:
        assert "try again" in text


@pytest.mark.parametrize("cached_attendees", [[7], [7, 8]])
@pytest.mark.usefixtures("current_preblast")
def test_hc_un_hc_button_still_un_hcs_a_non_q_attendee(cached_attendees):
    preblast_service = MagicMock()
    preblast_service.remove_hc.return_value = None  # the API client deleted a PAX record
    attendance_service = MagicMock()
    attendance_service.get_planned_for_event_instance.return_value = [
        AttendanceData(id=1, event_instance_id=42, user_id=7, attendance_type=Attendance_Type.q),
        AttendanceData(id=2, event_instance_id=42, user_id=8, attendance_type=Attendance_Type.pax),
    ]
    body = _hc_un_hc_body()
    body["message"]["metadata"]["event_payload"]["attendees"] = cached_attendees
    preblast_info = SimpleNamespace(
        attendance_records=[],
        preblast_blocks=[],
        event_record=SimpleNamespace(meta={"preblast_post_channel_id": "C_PREBLAST"}, preblast_ts=1700000000.0001),
    )

    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=8)),
        patch("features.calendar.event_preblast._build_preblast_service", return_value=preblast_service),
        patch("features.calendar.event_preblast._build_attendance_service", return_value=attendance_service),
        patch("features.calendar.event_preblast.build_preblast_info", return_value=preblast_info),
        patch("features.calendar.event_preblast.get_user_names", return_value=(["Actor"], [None])),
        patch("features.calendar.event_preblast.get_preblast_channel", return_value="C_PREBLAST"),
        patch("features.calendar.event_preblast.post_hc_thread_reply") as thread_reply,
    ):
        handle_event_preblast_action(body, MagicMock(), MagicMock(), {}, MagicMock())

    preblast_service.remove_hc.assert_called_once_with(42, 8)
    assert thread_reply.call_args.kwargs["is_hc"] is False


@pytest.mark.parametrize("cached_attendees", [[7], [7, 8]])
@pytest.mark.usefixtures("current_preblast")
def test_hc_un_hc_button_hcs_a_non_q_non_attendee(cached_attendees):
    preblast_service = MagicMock()
    attendance_service = MagicMock()
    attendance_service.get_planned_for_event_instance.return_value = [
        AttendanceData(id=1, event_instance_id=42, user_id=7, attendance_type=Attendance_Type.q),
    ]
    preblast_info = SimpleNamespace(
        attendance_records=[],
        preblast_blocks=[],
        event_record=SimpleNamespace(meta={"preblast_post_channel_id": "C_PREBLAST"}, preblast_ts=1700000000.0001),
    )

    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=8)),
        patch("features.calendar.event_preblast._build_preblast_service", return_value=preblast_service),
        patch("features.calendar.event_preblast._build_attendance_service", return_value=attendance_service),
        patch("features.calendar.event_preblast.build_preblast_info", return_value=preblast_info),
        patch("features.calendar.event_preblast.get_user_names", return_value=(["Actor"], [None])),
        patch("features.calendar.event_preblast.get_preblast_channel", return_value="C_PREBLAST"),
        patch("features.calendar.event_preblast.post_hc_thread_reply") as thread_reply,
    ):
        body = _hc_un_hc_body()
        body["message"]["metadata"]["event_payload"]["attendees"] = cached_attendees
        handle_event_preblast_action(body, MagicMock(), MagicMock(), {}, MagicMock())

    # The member HCs themself, so the call is made on their behalf.
    preblast_service.add_hc.assert_called_once_with(42, 8, acting_user_id=8)
    preblast_service.remove_hc.assert_not_called()
    thread_reply.assert_called_once()
    assert thread_reply.call_args.kwargs["is_hc"] is True


@pytest.mark.parametrize("in_modal", [True, False])
@pytest.mark.parametrize("saved_type", list(Attendance_Type))
def test_an_hc_redraws_the_preblast_but_announces_only_a_saved_pax_record(current_preblast, saved_type, in_modal):
    # Someone else can make the user the Q or a Co-Q after their roster was read; the API then keeps that role.
    preblast_service = MagicMock()
    preblast_service.add_hc.return_value = AttendanceData(
        id=1, event_instance_id=42, user_id=8, attendance_type=saved_type
    )
    attendance_service = MagicMock()
    attendance_service.get_planned_for_event_instance.return_value = []
    body = _hc_un_hc_body()
    if in_modal:
        body["view"] = {"id": "V_TEST", "private_metadata": '{"event_instance_id":42,"preblast_ts":"1.0"}'}
        body["actions"][0]["action_id"] = actions.EVENT_PREBLAST_HC
    info = SimpleNamespace(
        attendance_records=[],
        preblast_blocks=[],
        event_record=SimpleNamespace(meta={"preblast_post_channel_id": "C_PREBLAST"}, preblast_ts=1700000000.0001),
    )
    current_preblast.get_by_id.return_value = info.event_record
    client = MagicMock()

    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=8)),
        patch("features.calendar.event_preblast._build_preblast_service", return_value=preblast_service),
        patch("features.calendar.event_preblast._build_attendance_service", return_value=attendance_service),
        patch("features.calendar.event_preblast.build_preblast_info", return_value=info),
        patch("features.calendar.event_preblast.get_user_names", return_value=([], [])),
        patch("features.calendar.event_preblast.get_preblast_channel", return_value="C_PREBLAST"),
        patch("features.calendar.event_preblast.post_hc_thread_reply") as thread_reply,
        patch("features.calendar.event_preblast.build_event_preblast_form"),
    ):
        handle_event_preblast_action(body, client, MagicMock(), {}, MagicMock())

    client.chat_update.assert_called_once()
    if saved_type == Attendance_Type.pax:
        thread_reply.assert_called_once()
        # Positional: client, logger, region record, then the channel, thread and member.
        assert thread_reply.call_args.args[3:] == ("C_PREBLAST", "1700000000.000100", "U_ACTOR")
        assert thread_reply.call_args.kwargs == {"is_hc": True, "event_instance_id": 42}
    else:
        thread_reply.assert_not_called()


def test_in_modal_hc_is_made_on_behalf_of_the_slack_user():
    preblast_service = MagicMock()
    body = _hc_un_hc_body()
    body["view"] = {"id": "V_TEST", "private_metadata": '{"event_instance_id":42}'}
    body["actions"][0]["action_id"] = actions.EVENT_PREBLAST_HC
    info = SimpleNamespace(
        attendance_records=[],
        preblast_blocks=[],
        event_record=SimpleNamespace(meta={"preblast_post_channel_id": "C_PREBLAST"}, preblast_ts=1700000000.0001),
    )

    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=8)),
        patch("features.calendar.event_preblast._build_preblast_service", return_value=preblast_service),
        patch.object(event_preblast, "_build_attendance_service"),
        patch("features.calendar.event_preblast.build_preblast_info", return_value=info),
        patch("features.calendar.event_preblast.build_event_preblast_form"),
    ):
        handle_event_preblast_action(body, MagicMock(), MagicMock(), {}, MagicMock())

    preblast_service.add_hc.assert_called_once_with(42, 8, acting_user_id=8)


@pytest.mark.parametrize(
    ("kept", "announced"),
    [(AttendanceData(id=1, event_instance_id=42, user_id=8, attendance_type=Attendance_Type.q), False), (None, True)],
)
def test_in_modal_un_hc_announces_only_a_removed_hc(kept, announced, current_preblast):
    # A modal opened before the user became a Q can still show Un-HC; the API client then keeps their record.
    preblast_service = MagicMock()
    preblast_service.remove_hc.return_value = kept
    body = _hc_un_hc_body()
    body["view"] = {"id": "V_TEST", "private_metadata": '{"event_instance_id":42,"preblast_ts":"1.0"}'}
    body["actions"][0]["action_id"] = actions.EVENT_PREBLAST_UN_HC
    info = SimpleNamespace(
        attendance_records=[],
        preblast_blocks=[],
        event_record=SimpleNamespace(meta={"preblast_post_channel_id": "C_REPOST"}, preblast_ts=1700000000.0001),
    )
    current_preblast.get_by_id.return_value = info.event_record
    client = MagicMock()

    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=8)),
        patch("features.calendar.event_preblast._build_preblast_service", return_value=preblast_service),
        patch("features.calendar.event_preblast.build_preblast_info", return_value=info),
        patch("features.calendar.event_preblast.get_user_names", return_value=([], [])),
        patch("features.calendar.event_preblast.get_preblast_channel", return_value="C_PREBLAST"),
        patch("features.calendar.event_preblast.post_hc_thread_reply") as thread_reply,
        patch("features.calendar.event_preblast.build_event_preblast_form") as rebuild_form,
    ):
        handle_event_preblast_action(body, client, MagicMock(), {}, MagicMock())

    preblast_service.remove_hc.assert_called_once_with(42, 8)
    assert thread_reply.called is announced
    assert client.chat_update.called is announced
    if announced:
        assert client.chat_update.call_args.kwargs["ts"] == "1700000000.000100"
        assert client.chat_update.call_args.kwargs["channel"] == "C_REPOST"
        assert thread_reply.call_args.args[3:5] == ("C_REPOST", "1700000000.000100")
    rebuild_form.assert_called_once()


@pytest.mark.parametrize("in_modal", [False, True])
@pytest.mark.usefixtures("current_preblast")
def test_preblast_action_renders_requesting_workspace_identity(monkeypatch, in_modal):
    from utilities import helper_functions

    monkeypatch.setattr(helper_functions, "session_scope", lambda: pytest.fail("caller-only test must not access DB"))
    monkeypatch.setattr(helper_functions.DbManager, "find_records", lambda *_a, **_k: pytest.fail("no DB"))
    helper_functions.SLACK_USERS.clear()
    helper_functions.SLACK_USERS.update(
        {
            ("T_OTHER", "U_ACTOR"): SimpleNamespace(user_id=99, user_name="Other Actor", avatar_url="other-avatar"),
            ("T_ACTIVE", "U_ACTOR"): SimpleNamespace(user_id=8, user_name="Active Actor", avatar_url="active-avatar"),
        }
    )
    body = _hc_un_hc_body()
    if in_modal:
        body["view"] = {
            "id": "V_TEST",
            "private_metadata": '{"event_instance_id":42,"preblast_ts":"1700000000.000100"}',
        }
        body["actions"][0]["action_id"] = actions.EVENT_PREBLAST_HC
    info = SimpleNamespace(
        attendance_records=[],
        preblast_blocks=[],
        event_record=SimpleNamespace(meta={"preblast_post_channel_id": "C_PREBLAST"}, preblast_ts=1700000000.0001),
    )
    client = MagicMock()
    with (
        patch("features.calendar.event_preblast.get_user", return_value=SimpleNamespace(user_id=8)),
        patch("features.calendar.event_preblast._build_preblast_service"),
        patch.object(event_preblast, "_build_attendance_service"),
        patch("features.calendar.event_preblast.build_preblast_info", return_value=info),
        patch("features.calendar.event_preblast.build_event_preblast_form"),
        patch("features.calendar.event_preblast.get_preblast_channel", return_value="C_PREBLAST"),
        patch("features.calendar.event_preblast.post_hc_thread_reply"),
    ):
        handle_event_preblast_action(body, client, MagicMock(), {}, SimpleNamespace(team_id="T_ACTIVE", org_id=1))
    assert client.chat_update.call_args.kwargs["username"] == "Active Actor (via F3 Nation)"
    assert client.chat_update.call_args.kwargs["icon_url"] == "active-avatar"


if __name__ == "__main__":
    unittest.main()


@pytest.mark.parametrize(("user_label", "named"), [(None, "<@U_ACTOR>"), ("Pickle", "Pickle")])
def test_hc_thread_reply_names_the_user_by_the_label_given(user_label, named):
    from features.calendar import event_preblast

    client = MagicMock()
    region_record = SimpleNamespace(hc_announce_option="standard", hc_announce_targets="both")

    event_preblast.post_hc_thread_reply(
        client, MagicMock(), region_record, "C_PREBLAST", "1700000000.000100", "U_ACTOR", is_hc=True,
        user_label=user_label,
    )  # fmt: skip

    sent = client.chat_postMessage.call_args.kwargs
    assert (sent["channel"], sent["thread_ts"]) == ("C_PREBLAST", "1700000000.000100")
    assert sent["text"] == constants.HC_STANDARD_RESPONSE.format(user=named)


def test_an_attendee_without_a_slack_account_is_named_by_escaped_f3_name():
    attendance = SimpleNamespace(user_id=5, f3_name="Pickle <!here>")

    assert _format_attendance_user(attendance, {}) == "@Pickle &lt;!here&gt;"
    assert _format_attendance_user(attendance, {5: "U_FIVE"}) == "<@U_FIVE>"


@pytest.mark.parametrize("length", [75, 76, 82])
@pytest.mark.parametrize("selected_id", [1, 2])
def test_long_location_labels_serialize_without_changing_ids_or_names(length, selected_id):
    locations = [{"id": 1, "name": "L" * length}, {"id": 2, "name": "Ordinary park"}]
    form = PreblastViews.build_preblast_form(
        _event(location_id=selected_id),
        locations=locations,
        event_tags=[],
        event_types=[],
        preblast_service=PreblastService(),
    )
    client = MagicMock()
    form.update_modal(client, "V_LOADING", "Edit Event Preblast", actions.EVENT_PREBLAST_CALLBACK_ID)
    client.views_update.assert_called_once()
    payload = client.views_update.call_args.kwargs["view"]
    selector = next(b["element"] for b in payload["blocks"] if b.get("block_id") == actions.EVENT_PREBLAST_LOCATION)
    options = {o["value"]: o for o in selector["options"]}
    assert options["1"]["text"]["text"] == ("L" * 75 if length == 75 else "L" * 74 + "…")
    assert options["2"]["text"]["text"] == "Ordinary park"
    assert selector["initial_option"] == options[str(selected_id)]
    assert locations == [{"id": 1, "name": "L" * length}, {"id": 2, "name": "Ordinary park"}]


@pytest.mark.parametrize(
    ("start_time", "initial_time"),
    [
        ("0515", "05:15"),
        ("0000", "00:00"),
        ("2359", "23:59"),
        ("515\u202fAM", None),
        ("515", None),
        ("05150", None),
        ("0515\n", None),
        ("2400", None),
        ("0560", None),
        ("٠٥١٥", None),
        ("", None),
        (None, None),
    ],
)
def test_editor_opens_whatever_the_stored_start_time_is(start_time, initial_time, caplog):
    form = PreblastViews.build_preblast_form(
        _event(start_time=start_time),
        locations=[],
        event_tags=[],
        event_types=[],
        preblast_service=PreblastService(),
    )
    client = MagicMock()
    form.update_modal(client, "V_LOADING", "Edit Event Preblast", actions.EVENT_PREBLAST_CALLBACK_ID)
    payload = client.views_update.call_args.kwargs["view"]
    block = next(b for b in payload["blocks"] if b.get("block_id") == actions.EVENT_PREBLAST_START_TIME)
    assert block["element"].get("initial_time") == initial_time
    # The Q has to pick a time when the stored one can't be shown.
    assert not block.get("optional")
    unusable = bool(start_time) and initial_time is None
    assert ("slack.preblast.start_time_invalid event_instance_id=1" in caplog.messages) == unusable


@pytest.mark.parametrize("failure", ["build", "update", "double_update"])
def test_preblast_failure_replaces_loading_with_private_serializable_error(failure):
    client = MagicMock()
    logger = MagicMock()
    error = RuntimeError("SENSITIVE_EXCEPTION_DETAIL")
    if failure in {"update", "double_update"}:
        client.views_update.side_effect = [error, error if failure == "double_update" else {"ok": True}]
    region = MagicMock(spec=SlackSettings)
    region.org_id = 10
    info = PreblastInfo(event_record=_event(location_id=1), attendance_records=[], preblast_blocks=[], action_blocks=[])
    with (
        patch.object(
            event_preblast, "build_preblast_info", side_effect=error if failure == "build" else None, return_value=info
        ),
        patch.object(event_preblast, "get_preblast_channel", return_value=None),
        patch.object(event_preblast, "_build_preblast_service", return_value=PreblastService()),
        patch.object(event_preblast, "_build_event_type_service") as types,
        patch("application.location.service.LocationService") as locations,
        patch("infrastructure.api_client.get_api_location_repository"),
        patch("application.event_tag.service.EventTagService") as tags,
        patch("infrastructure.api_client.get_api_event_tag_repository"),
    ):
        types.return_value.get_all_event_types_for_org.return_value = []
        locations.return_value.get_org_locations.return_value = []
        tags.return_value.get_all_tags_for_org.return_value = []
        event_preblast.build_event_preblast_form(
            {"user": {"id": "U_ACTOR"}}, client, logger, {}, region, event_instance_id=1, update_view_id="V_LOADING"
        )
    payload = client.views_update.call_args.kwargs
    assert payload["view_id"] == "V_LOADING"
    assert payload["view"]["title"]["text"] == "Error"
    assert "submit" not in payload["view"]
    assert payload["view"]["blocks"][0]["text"]["text"] == (
        ":warning: Unable to load the preblast form. Close this window and try again. "
        "If the problem continues, contact your regional admin."
    )
    assert "SENSITIVE_EXCEPTION_DETAIL" not in str(payload)
    if failure == "double_update":
        assert client.chat_postMessage.call_args.kwargs["channel"] == "U_ACTOR"
        assert "SENSITIVE_EXCEPTION_DETAIL" not in str(client.chat_postMessage.call_args)
    else:
        client.chat_postMessage.assert_not_called()

    logger.exception.assert_not_called()
    fields = logger.log.call_args_list[0].kwargs["extra"]["json_fields"]
    assert fields["event"] == "slack.preblast.form_build_failed"
    assert fields["event_instance_id"] == 1
    assert fields["error_type"] == "RuntimeError"
    assert "SENSITIVE_EXCEPTION_DETAIL" not in str(logger.mock_calls)


@pytest.mark.parametrize("propagate", [False, True])
def test_sdk_modal_update_preserves_default_suppression_and_can_propagate(propagate):
    client = MagicMock()
    error = RuntimeError("synthetic failure")
    client.views_update.side_effect = error
    form = PreblastViews.build_preblast_form(
        _event(),
        locations=_locations(),
        event_tags=[],
        event_types=[],
        preblast_service=PreblastService(),
    )
    if propagate:
        with pytest.raises(RuntimeError) as raised:
            form.update_modal(client, "V_LOADING", "Preblast", "preblast", raise_on_error=True)
        assert raised.value is error
    else:
        assert form.update_modal(client, "V_LOADING", "Preblast", "preblast") is None
    assert client.views_update.call_args.kwargs["view_id"] == "V_LOADING"


@pytest.mark.parametrize(
    ("action_id", "kept"),
    [
        (actions.EVENT_PREBLAST_HC, False),
        (actions.EVENT_PREBLAST_UN_HC, False),
        (actions.EVENT_PREBLAST_UN_HC, True),
        (actions.EVENT_PREBLAST_TAKE_Q, False),
        (actions.EVENT_PREBLAST_REMOVE_Q, False),
    ],
)
@pytest.mark.parametrize("failure", ["build", "update"])
def test_failed_action_refresh_preserves_editor_and_notifies_privately(action_id, kept, failure):
    from contextlib import ExitStack

    client = MagicMock()
    client.views_update.side_effect = RuntimeError("SENSITIVE_REFRESH_DETAIL")
    body = {
        "user": {"id": "U_ACTOR"},
        "actions": [{"action_id": action_id}],
        "view": {
            "id": "V_EDITOR",
            "private_metadata": '{"event_instance_id":1}',
            "state": {
                "values": {
                    actions.EVENT_PREBLAST_TITLE: {
                        actions.EVENT_PREBLAST_TITLE: {"type": "plain_text_input", "value": "Unsaved draft"}
                    }
                }
            },
        },
    }
    info = PreblastInfo(event_record=_event(), attendance_records=[], preblast_blocks=[], action_blocks=[])
    with ExitStack() as stack:
        stack.enter_context(patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=8)))
        service = stack.enter_context(patch.object(event_preblast, "_build_preblast_service"))
        service.return_value.remove_hc.return_value = object() if kept else None
        stack.enter_context(
            patch.object(
                event_preblast,
                "build_preblast_info",
                return_value=info,
                side_effect=RuntimeError("SENSITIVE_REFRESH_DETAIL") if failure == "build" else None,
            )
        )
        stack.enter_context(patch.object(event_preblast, "get_preblast_channel", return_value=None))
        types = stack.enter_context(patch.object(event_preblast, "_build_event_type_service"))
        types.return_value.get_all_event_types_for_org.return_value = []
        locations = stack.enter_context(patch("application.location.service.LocationService"))
        locations.return_value.get_org_locations.return_value = []
        tags = stack.enter_context(patch("application.event_tag.service.EventTagService"))
        tags.return_value.get_all_tags_for_org.return_value = []
        stack.enter_context(patch("infrastructure.api_client.get_api_location_repository"))
        stack.enter_context(patch("infrastructure.api_client.get_api_event_tag_repository"))
        handle_event_preblast_action(body, client, MagicMock(), {}, MagicMock(org_id=10))
    assert client.views_update.call_count == (0 if failure == "build" else 1)
    notice = client.chat_postMessage.call_args.kwargs
    assert notice["channel"] == "U_ACTOR"
    assert "draft" in notice["text"].lower()
    assert "SENSITIVE_REFRESH_DETAIL" not in str(notice)


def test_failed_warning_view_notifies_privately_without_logging_response(caplog):
    from slack_sdk.errors import SlackApiError

    client = MagicMock()
    client.views_update.side_effect = SlackApiError(
        "SENSITIVE_RESPONSE", {"error": "invalid_arguments", "detail": "SENSITIVE_RESPONSE"}
    )
    import logging

    logger = logging.getLogger("preblast_recovery_test")
    with patch.object(event_preblast, "build_preblast_info", side_effect=RuntimeError("SENSITIVE_BUILD")):
        event_preblast.build_event_preblast_form(
            {"user": {"id": "U_ACTOR"}},
            client,
            logger,
            {},
            MagicMock(),
            event_instance_id=1,
            update_view_id="V_LOADING",
        )
    assert client.views_update.call_count == 1
    notice = client.chat_postMessage.call_args.kwargs
    assert notice["channel"] == "U_ACTOR"
    assert "try again" in notice["text"].lower()
    assert "SENSITIVE" not in str(notice)
    assert "SENSITIVE" not in caplog.text
    record = next(
        r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.preblast.recovery_failed"
    )
    assert record.json_fields["slack_error"] == "invalid_arguments"


@pytest.mark.parametrize("refresh_in_place", [False, True])
def test_failed_private_notice_logs_safely_without_replacing_editor(refresh_in_place, caplog):
    import logging

    from slack_sdk.errors import SlackApiError

    client = MagicMock()
    error = SlackApiError("SENSITIVE_NOTICE", {"error": "invalid_arguments", "detail": "SENSITIVE_NOTICE"})
    client.views_update.side_effect = error
    client.chat_postMessage.side_effect = error
    with patch.object(event_preblast, "build_preblast_info", side_effect=RuntimeError("SENSITIVE_BUILD")):
        event_preblast.build_event_preblast_form(
            {"user_id": "U_ACTOR"},
            client,
            logging.getLogger("preblast_notice_test"),
            {},
            MagicMock(),
            event_instance_id=1,
            update_view_id="V_EDITOR",
            refresh_in_place=refresh_in_place,
        )
    assert client.views_update.call_count == (0 if refresh_in_place else 1)
    assert client.chat_postMessage.call_args.kwargs["channel"] == "U_ACTOR"
    assert "SENSITIVE" not in caplog.text
    record = next(
        r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.preblast.notification_failed"
    )
    assert record.json_fields["slack_error"] == "invalid_arguments"


@pytest.mark.parametrize(
    ("selected", "live_ids", "expected"),
    [
        (["U_OLD"], [300], [300]),
        (["U_OLD", "U_NEW"], [300], [300, 400]),
        ([], [200, 300], [300]),
    ],
)
def test_preblast_coq_edits_reconcile_against_live_attendance(selected, live_ids, expected):
    import json

    event = _event()
    persisted = {"title": event.name, "coqs": list(live_ids)}
    service = MagicMock()
    service.build_update_command.side_effect = lambda _event, **kw: SimpleNamespace(name=kw["name"])
    service.save_event_update.side_effect = lambda command, **kw: persisted.update(title=command.name)
    service.adjust_coqs.side_effect = lambda event_id, added, removed: persisted.update(
        coqs=[uid for uid in persisted["coqs"] if uid not in removed] + added
    )
    body = {
        "view": {
            "id": "V_EDITOR",
            "private_metadata": json.dumps(
                {
                    "event_instance_id": 1,
                    "preblast_ts": "None",
                    "initial_coqs": {"U_OLD": 200},
                }
            ),
            "state": {
                "values": {
                    actions.EVENT_PREBLAST_TITLE: {
                        actions.EVENT_PREBLAST_TITLE: {"type": "plain_text_input", "value": "Edited draft"}
                    },
                    actions.EVENT_PREBLAST_COQS: {
                        actions.EVENT_PREBLAST_COQS: {"type": "multi_users_select", "selected_users": selected}
                    },
                }
            },
        }
    }
    with (
        patch.object(event_preblast, "_build_preblast_service", return_value=service),
        patch.object(event_preblast, "_build_event_instance_service") as events,
        patch.object(event_preblast, "_build_attendance_service") as attendance,
        patch.object(
            event_preblast,
            "get_user",
            side_effect=lambda slack_id, *_: SimpleNamespace(user_id={"U_OLD": 200, "U_NEW": 400}[slack_id]),
        ),
    ):
        events.return_value.get_by_id.return_value = event
        attendance.return_value.get_planned_for_event_instance.return_value = [
            AttendanceData(id=1, event_instance_id=1, user_id=100, attendance_type=Attendance_Type.q),
            *[
                AttendanceData(id=uid, event_instance_id=1, user_id=uid, attendance_type=Attendance_Type.co_q)
                for uid in live_ids
            ],
        ]
        handle_event_preblast_edit(body, MagicMock(), MagicMock(), {}, MagicMock())
    assert persisted == {"title": "Edited draft", "coqs": expected}
    if selected == ["U_OLD"]:
        service.assign_qs.assert_not_called()
        service.adjust_coqs.assert_not_called()
    else:
        service.adjust_coqs.assert_called_once_with(
            1, [400] if "U_NEW" in selected else [], [200] if not selected else []
        )
        attendance.return_value.get_planned_for_event_instance.assert_not_called()


@pytest.mark.parametrize("refresh_fails", [True, False])
def test_step_down_then_save_draft_does_not_restore_coq(refresh_fails):
    import json
    from contextlib import ExitStack

    event = _event()
    persisted = {"title": event.name, "coqs": [200]}
    service = MagicMock()
    service.remove_q.side_effect = lambda *_: persisted.update(coqs=[])
    service.build_update_command.side_effect = lambda _event, **kw: SimpleNamespace(name=kw["name"])
    service.save_event_update.side_effect = lambda command, **kw: persisted.update(title=command.name)
    service.assign_qs.side_effect = lambda _id, _q, coqs: persisted.update(coqs=coqs)
    client = MagicMock()
    body = {
        "user": {"id": "U_OLD"},
        "view": {"id": "V_EDITOR"},
        "actions": [{"action_id": actions.EVENT_PREBLAST_REMOVE_Q}],
    }

    def info(*_):
        return PreblastInfo(
            event_record=event,
            attendance_records=[{"user_id": uid, "attendance_type": Attendance_Type.co_q} for uid in persisted["coqs"]],
            attendance_slack_dict={200: "U_OLD"},
            preblast_blocks=[],
            action_blocks=[],
        )

    with ExitStack() as stack:
        stack.enter_context(patch.object(event_preblast, "build_preblast_info", side_effect=info))
        stack.enter_context(patch.object(event_preblast, "_build_preblast_service", return_value=service))
        stack.enter_context(patch.object(event_preblast, "get_preblast_channel", return_value=None))
        stack.enter_context(patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=200)))
        events = stack.enter_context(patch.object(event_preblast, "_build_event_instance_service"))
        events.return_value.get_by_id.return_value = event
        attendance = stack.enter_context(patch.object(event_preblast, "_build_attendance_service"))
        attendance.return_value.get_planned_for_event_instance.side_effect = lambda *_: [
            AttendanceData(id=uid, event_instance_id=1, user_id=uid, attendance_type=Attendance_Type.co_q)
            for uid in persisted["coqs"]
        ]
        types = stack.enter_context(patch.object(event_preblast, "_build_event_type_service"))
        types.return_value.get_all_event_types_for_org.return_value = []
        locations = stack.enter_context(patch("application.location.service.LocationService"))
        locations.return_value.get_org_locations.return_value = []
        tags = stack.enter_context(patch("application.event_tag.service.EventTagService"))
        tags.return_value.get_all_tags_for_org.return_value = []
        stack.enter_context(patch("infrastructure.api_client.get_api_location_repository"))
        stack.enter_context(patch("infrastructure.api_client.get_api_event_tag_repository"))
        event_preblast.build_event_preblast_form(
            body, client, MagicMock(), {}, MagicMock(org_id=10), event_instance_id=1, update_view_id="V_EDITOR"
        )
        body["view"]["private_metadata"] = client.views_update.call_args.kwargs["view"]["private_metadata"]
        assert json.loads(body["view"]["private_metadata"])["initial_coqs"] == {"U_OLD": 200}
        body["view"]["state"] = {
            "values": {
                actions.EVENT_PREBLAST_TITLE: {
                    actions.EVENT_PREBLAST_TITLE: {"type": "plain_text_input", "value": "Edited draft"}
                },
                actions.EVENT_PREBLAST_COQS: {
                    actions.EVENT_PREBLAST_COQS: {"type": "multi_users_select", "selected_users": ["U_OLD"]}
                },
            }
        }
        client.reset_mock()
        client.views_update.side_effect = RuntimeError("synthetic refresh failure") if refresh_fails else None
        handle_event_preblast_action(body, client, MagicMock(), {}, MagicMock(org_id=10))
        assert persisted["coqs"] == []
        assert client.views_update.call_count == 1
        if not refresh_fails:
            body["view"]["private_metadata"] = client.views_update.call_args.kwargs["view"]["private_metadata"]
            assert json.loads(body["view"]["private_metadata"])["initial_coqs"] == {"U_OLD": 200}
        client.views_update.side_effect = None
        handle_event_preblast_edit(body, client, MagicMock(), {}, MagicMock())
    assert persisted == {"title": "Edited draft", "coqs": []}
    service.assign_qs.assert_not_called()
    service.adjust_coqs.assert_not_called()


@pytest.fixture
def preblast_form_dependencies():
    from contextlib import ExitStack

    with ExitStack() as stack:
        info = stack.enter_context(patch.object(event_preblast, "build_preblast_info"))
        info.return_value = PreblastInfo(
            event_record=_event(), attendance_records=[], attendance_slack_dict={}, preblast_blocks=[], action_blocks=[]
        )
        stack.enter_context(patch.object(event_preblast, "get_preblast_channel", return_value=None))
        stack.enter_context(patch.object(event_preblast, "_build_preblast_service", return_value=PreblastService()))
        types = stack.enter_context(patch.object(event_preblast, "_build_event_type_service"))
        types.return_value.get_all_event_types_for_org.return_value = []
        locations = stack.enter_context(patch("application.location.service.LocationService"))
        locations.return_value.get_org_locations.return_value = []
        tags = stack.enter_context(patch("application.event_tag.service.EventTagService"))
        tags.return_value.get_all_tags_for_org.return_value = []
        stack.enter_context(patch("infrastructure.api_client.get_api_location_repository"))
        stack.enter_context(patch("infrastructure.api_client.get_api_event_tag_repository"))
        yield info


@pytest.mark.parametrize("mapping", [{999: "U_OTHER"}, None])
def test_preblast_baseline_omits_coqs_without_workspace_slack_accounts(preblast_form_dependencies, mapping):
    import json

    info = preblast_form_dependencies.return_value
    info.attendance_records = [{"user_id": 200, "attendance_type": Attendance_Type.co_q}]
    info.attendance_slack_dict = mapping
    client = MagicMock()
    event_preblast._build_and_show_preblast_form(
        {}, client, MagicMock(), {}, MagicMock(org_id=10), 1, "V_EDITOR", "V_EDITOR"
    )
    payload = client.views_update.call_args.kwargs["view"]
    assert json.loads(payload["private_metadata"])["initial_coqs"] == {}
    assert payload["title"]["text"] == "Edit Event Preblast"


def test_preblast_baseline_does_not_copy_another_events_metadata(preblast_form_dependencies):
    import json

    info = preblast_form_dependencies.return_value
    info.attendance_records = [{"user_id": 200, "attendance_type": Attendance_Type.co_q}]
    info.attendance_slack_dict = {200: "U_CURRENT"}
    body = {"view": {"private_metadata": json.dumps({"event_instance_id": 2, "initial_coqs": {"U_OTHER": 9}})}}
    client = MagicMock()
    event_preblast._build_and_show_preblast_form(
        body, client, MagicMock(), {}, MagicMock(org_id=10), 1, "V_EDITOR", "V_EDITOR"
    )
    assert json.loads(client.views_update.call_args.kwargs["view"]["private_metadata"])["initial_coqs"] == {
        "U_CURRENT": 200
    }


@pytest.mark.parametrize("refresh", [False, True])
@pytest.mark.parametrize(
    "origin,code,quiet",
    [
        ("views.update", "not_found", True),
        ("users.info", "not_found", False),
        ("views.update", "internal_error", False),
    ],
)
def test_missing_preblast_view_is_quiet_only_for_targeted_update(
    preblast_form_dependencies, caplog, refresh, origin, code, quiet
):
    import logging

    from slack_sdk.errors import SlackApiError
    from slack_sdk.web.slack_response import SlackResponse

    logger = logging.getLogger("test.preblast.view_gone")
    caplog.set_level(logging.WARNING, logger=logger.name)
    error = SlackApiError(
        "SENSITIVE_DETAIL",
        SlackResponse(
            client=MagicMock(),
            http_verb="POST",
            api_url="https://slack.com/api/" + origin,
            req_args={},
            data={"ok": False, "error": code},
            headers={},
            status_code=200,
        ),
    )
    client = MagicMock()
    if origin == "views.update":
        client.views_update.side_effect = error
    else:
        preblast_form_dependencies.side_effect = error
    event_preblast.build_event_preblast_form(
        {"user": {"id": "U_ACTOR"}},
        client,
        logger,
        {},
        MagicMock(org_id=10),
        event_instance_id=1,
        update_view_id="V_EDITOR",
        refresh_in_place=refresh,
    )
    if quiet:
        assert client.views_update.call_count == 1
        client.chat_postMessage.assert_not_called()
        assert not any(r.levelno >= logging.ERROR for r in caplog.records)
        assert any(getattr(r, "json_fields", {}).get("event") == "slack.preblast.view_gone" for r in caplog.records)
    else:
        if refresh or origin == "views.update":
            client.chat_postMessage.assert_called_once()
        else:
            client.chat_postMessage.assert_not_called()
            client.views_update.assert_called_once()
        assert any(r.levelno >= logging.ERROR for r in caplog.records)
    assert "SENSITIVE_DETAIL" not in caplog.text


@pytest.mark.parametrize(
    "selected,baseline,not_found,expected,absent",
    [
        (["U_KEEP"], {"U_KEEP": 200, "U_REMOVE": 300}, False, "Not removed: <@U_REMOVE>", "<@U_KEEP>"),
        (["U_KEEP", "U_ADD"], {"U_KEEP": 200}, False, "Not added: <@U_ADD>", "<@U_KEEP>"),
        (["U_KEEP", "U_ADD"], {"U_KEEP": 200}, True, "missing or inactive", "try again"),
        (["U_KEEP", "U_ADD"], {"U_KEEP": 200}, "event", "Please reopen", "missing or inactive"),
        (["U_KEEP", "U_ADD"], {"U_KEEP": 200, "U_REMOVE": 300}, False, "Not removed: <@U_REMOVE>", "<@U_KEEP>"),
    ],
)
def test_preblast_delta_failure_describes_only_attempted_changes(selected, baseline, not_found, expected, absent):
    import json

    from infrastructure.api_client.exceptions import F3ApiNotFoundError

    service = MagicMock()
    service.adjust_coqs.side_effect = (
        F3ApiNotFoundError(404, "Event not found" if not_found == "event" else "An added user is missing or inactive")
        if not_found
        else RuntimeError("synthetic")
    )
    body = {
        "view": {
            "id": "V_EDITOR",
            "private_metadata": json.dumps({"event_instance_id": 1, "initial_coqs": baseline}),
            "state": {
                "values": {
                    actions.EVENT_PREBLAST_COQS: {
                        actions.EVENT_PREBLAST_COQS: {"type": "multi_users_select", "selected_users": selected}
                    }
                }
            },
        }
    }
    with (
        patch.object(event_preblast, "_build_preblast_service", return_value=service),
        patch.object(event_preblast, "_build_event_instance_service") as events,
        patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=400)),
        patch.object(event_preblast, "update_submission_wait_view") as notice,
    ):
        events.return_value.get_by_id.return_value = _event()
        handle_event_preblast_edit(body, MagicMock(), MagicMock(), {}, MagicMock())
    text = notice.call_args.kwargs["text"] + " " + " ".join(notice.call_args.kwargs.get("detail_sections", []))
    assert expected in text
    assert absent not in text
    if "U_ADD" in selected and not not_found:
        assert "Not added: <@U_ADD>" in text
    if not_found is True:
        assert "remove" in text.lower()


def test_preblast_swapping_slack_aliases_for_same_user_sends_no_delta():
    import json

    service = MagicMock()
    body = {
        "view": {
            "id": "V_EDITOR",
            "private_metadata": json.dumps({"event_instance_id": 1, "initial_coqs": {"U_A": 200}}),
            "state": {
                "values": {
                    actions.EVENT_PREBLAST_COQS: {
                        actions.EVENT_PREBLAST_COQS: {"type": "multi_users_select", "selected_users": ["U_B"]}
                    }
                }
            },
        }
    }
    with (
        patch.object(event_preblast, "_build_preblast_service", return_value=service),
        patch.object(event_preblast, "_build_event_instance_service") as events,
        patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=200)),
    ):
        events.return_value.get_by_id.return_value = _event()
        handle_event_preblast_edit(body, MagicMock(), MagicMock(), {}, MagicMock())
    service.adjust_coqs.assert_not_called()
    service.assign_qs.assert_not_called()


@pytest.mark.parametrize(
    "selected,added,removed",
    [
        (["U_A", "U_B"], [], []),
        (["U_B"], [], []),
        (["U_A", "U_B", "U_NEW"], [400], []),
        (["U_NEW"], [400], [200]),
        ([], [], [200]),
    ],
)
def test_preblast_alias_changes_do_not_restore_a_stepped_down_f3_user(selected, added, removed):
    import json

    persisted = {"coqs": []}
    service = MagicMock()
    service.adjust_coqs.side_effect = lambda _event, adds, removes: persisted.update(
        coqs=[uid for uid in persisted["coqs"] if uid not in removes] + adds
    )
    body = {
        "view": {
            "id": "V_EDITOR",
            "private_metadata": json.dumps({"event_instance_id": 1, "initial_coqs": {"U_A": 200}}),
            "state": {
                "values": {
                    actions.EVENT_PREBLAST_COQS: {
                        actions.EVENT_PREBLAST_COQS: {"type": "multi_users_select", "selected_users": selected}
                    }
                }
            },
        }
    }
    with (
        patch.object(event_preblast, "_build_preblast_service", return_value=service),
        patch.object(event_preblast, "_build_event_instance_service") as events,
        patch.object(
            event_preblast,
            "get_user",
            side_effect=lambda sid, *_: SimpleNamespace(user_id={"U_B": 200, "U_NEW": 400}[sid]),
        ),
    ):
        events.return_value.get_by_id.return_value = _event()
        handle_event_preblast_edit(body, MagicMock(), MagicMock(), {}, MagicMock())
    assert persisted["coqs"] == added
    if added or removed:
        service.adjust_coqs.assert_called_once_with(1, added, removed)
    else:
        service.adjust_coqs.assert_not_called()
    service.assign_qs.assert_not_called()


@pytest.mark.parametrize("count", [5, 100])
@pytest.mark.parametrize("missing_account", [False, True])
def test_preblast_delta_error_serializes_complete_bounded_member_sections(count, missing_account):
    import json

    from infrastructure.api_client.exceptions import F3ApiNotFoundError

    added = ["U_ADD_" + str(i).zfill(34) for i in range(count)]
    removed = ["U_REMOVE_" + str(i).zfill(34) for i in range(count)]
    service = MagicMock()
    service.adjust_coqs.side_effect = (
        F3ApiNotFoundError(404, "An added user is missing or inactive")
        if missing_account
        else RuntimeError("synthetic")
    )
    body = {
        "view": {
            "id": "V_EDITOR",
            "private_metadata": json.dumps(
                {"event_instance_id": 1, "initial_coqs": {sid: 2000 + i for i, sid in enumerate(removed)}}
            ),
            "state": {
                "values": {
                    actions.EVENT_PREBLAST_COQS: {
                        actions.EVENT_PREBLAST_COQS: {"type": "multi_users_select", "selected_users": added}
                    }
                }
            },
        }
    }
    client = MagicMock()
    with (
        patch.object(event_preblast, "_build_preblast_service", return_value=service),
        patch.object(event_preblast, "_build_event_instance_service") as events,
        patch.object(
            event_preblast, "get_user", side_effect=lambda sid, *_: SimpleNamespace(user_id=1000 + added.index(sid))
        ),
    ):
        events.return_value.get_by_id.return_value = _event()
        handle_event_preblast_edit(body, client, MagicMock(), {}, MagicMock())
    client.views_update.assert_called_once()
    sent = client.views_update.call_args.kwargs["view"]
    payload = sent.to_dict() if hasattr(sent, "to_dict") else sent
    assert payload["title"]["text"] == "Co-Qs not saved"
    text_blocks = [b["text"]["text"] for b in payload["blocks"] if "text" in b and isinstance(b["text"], dict)]
    assert len(text_blocks[0]) <= 200
    assert "Co-Qs were not updated" in text_blocks[0]
    if missing_account:
        assert "missing or inactive" in text_blocks[0]
    all_text = "\n".join(text_blocks)
    assert "Not added:" in all_text and "Not removed:" in all_text
    for sid in added + removed:
        assert sum(block.count(f"<@{sid}>") for block in text_blocks) == 1
    assert all(len(text) <= 3000 for text in text_blocks)


@pytest.mark.parametrize(
    "action",
    [
        actions.EVENT_PREBLAST_HC_UN_HC,
        actions.EVENT_PREBLAST_TAKE_Q,
        actions.EVENT_PREBLAST_EDIT,
        actions.PREBLAST_FILL_BACKBLAST_BUTTON,
    ],
)
@pytest.mark.parametrize("channel,ts", [("C_PREBLAST", 1700000001.0002), ("C_NEW", 1700000000.0001)])
def test_superseded_message_redirects_without_mutating_or_opening_a_form(action, channel, ts):
    body = _hc_un_hc_body()
    body["actions"] = [{"action_id": action, "value": "42", "selected_option": {"value": f"{action}_42"}}]
    client = MagicMock()
    with (
        patch.object(event_preblast, "add_loading_form", return_value="V") as loading,
        patch.object(event_preblast, "update_submission_wait_view") as alert,
        patch.object(event_preblast, "_build_event_instance_service") as events,
        patch.object(event_preblast, "_build_attendance_service"),
        patch.object(event_preblast, "_build_preblast_service") as service,
        patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=7)),
        patch.object(event_preblast, "build_preblast_info"),
        patch.object(event_preblast, "build_event_preblast_form") as edit,
        patch.object(event_preblast.backblast, "build_backblast_form") as fill,
    ):
        events.return_value.get_by_id.return_value = SimpleNamespace(
            preblast_ts=ts, meta={"preblast_post_channel_id": channel}
        )
        handler = (
            event_preblast.route_preblast_overflow_action
            if action in (actions.EVENT_PREBLAST_EDIT, actions.PREBLAST_FILL_BACKBLAST_BUTTON)
            else handle_event_preblast_action
        )
        handler(body, client, MagicMock(), {}, MagicMock(team_id="T1"))
    service.return_value.add_hc.assert_not_called()
    service.return_value.remove_hc.assert_not_called()
    service.return_value.take_q.assert_not_called()
    client.chat_update.assert_not_called()
    edit.assert_not_called()
    fill.assert_not_called()
    if action == actions.EVENT_PREBLAST_HC_UN_HC:
        loading.assert_not_called()
        notice = client.chat_postEphemeral.call_args.kwargs
        assert notice["channel"] == "C_PREBLAST"
        assert notice["user"] == "U_ACTOR"
        text = notice["text"]
    else:
        loading.assert_called_once()
        assert alert.call_args.kwargs["view_id"] == "V"
        text = alert.call_args.args[4]
    assert f"id={channel}&ts={ts:.6f}" in text


@pytest.mark.parametrize("failure", ["lookup", "missing", "unposted"])
def test_unverified_message_cannot_change_attendance(current_preblast, failure):
    if failure == "lookup":
        current_preblast.get_by_id.side_effect = RuntimeError("private detail")
    else:
        current_preblast.get_by_id.return_value = None if failure == "missing" else SimpleNamespace(preblast_ts=None)
    client = MagicMock()
    with patch.object(event_preblast, "_build_preblast_service") as service:
        handle_event_preblast_action(_hc_un_hc_body(), client, MagicMock(), {}, MagicMock())
    service.return_value.add_hc.assert_not_called()
    service.return_value.remove_hc.assert_not_called()
    assert "Could not verify" in client.chat_postEphemeral.call_args.kwargs["text"]


@pytest.mark.parametrize("action", [actions.EVENT_PREBLAST_EDIT, actions.PREBLAST_FILL_BACKBLAST_BUTTON])
def test_current_preblast_menu_opens_the_requested_form(current_preblast, action):
    body = _hc_un_hc_body()
    body["actions"] = [{"action_id": actions.PREBLAST_OVERFLOW_ACTION, "selected_option": {"value": f"{action}_42"}}]
    with (
        patch.object(event_preblast, "add_loading_form", return_value="V"),
        patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=7)),
        patch.object(event_preblast, "build_event_preblast_form") as edit,
        patch.object(event_preblast.backblast, "build_backblast_form") as fill,
    ):
        event_preblast.route_preblast_overflow_action(body, MagicMock(), MagicMock(), {}, MagicMock())
    assert body[actions.LOADING_ID] == "V"
    form = edit if action == actions.EVENT_PREBLAST_EDIT else fill
    assert form.call_args.kwargs["event_instance_id"] == 42


def test_take_q_opens_loading_before_lookup_and_uses_button_without_metadata(current_preblast):
    body = _hc_un_hc_body()
    del body["message"]["metadata"]
    body["actions"] = [{"action_id": actions.EVENT_PREBLAST_TAKE_Q, "value": "42"}]
    with (
        patch.object(event_preblast, "add_loading_form", return_value="V") as loading,
        patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=8)),
        patch.object(event_preblast, "_build_preblast_service") as service,
        patch.object(event_preblast, "build_event_preblast_form") as edit,
    ):
        event = current_preblast.get_by_id.return_value

        def lookup(instance_id):
            loading.assert_called_once()
            return event

        current_preblast.get_by_id.side_effect = lookup
        handle_event_preblast_action(body, MagicMock(), MagicMock(), {}, MagicMock())
    current_preblast.get_by_id.assert_called_once_with(42)
    service.return_value.take_q.assert_called_once_with(42, 8)
    assert edit.call_args.kwargs == {"event_instance_id": 42, "update_view_id": "V"}


@pytest.mark.parametrize("fails", [True, False])
def test_refresh_after_repost_during_attendance_lookup(current_preblast, fails):
    client = MagicMock()
    if fails:
        client.chat_update.side_effect = RuntimeError("update failed")
    info = SimpleNamespace(
        attendance_records=[], preblast_blocks=[], event_record=current_preblast.get_by_id.return_value
    )

    def load(*args, **kwargs):
        if current_preblast.get_by_id.return_value is info.event_record:
            current_preblast.get_by_id.return_value = SimpleNamespace(
                preblast_ts=1700000002.0002, meta={"preblast_post_channel_id": "C_NEW"}
            )
            return info
        return SimpleNamespace(
            attendance_records=[],
            preblast_blocks=[{"type": "divider"}],
            event_record=current_preblast.get_by_id.return_value,
        )

    with (
        patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=8)),
        patch.object(event_preblast, "_build_attendance_service") as attendance,
        patch.object(event_preblast, "_build_preblast_service") as service,
        patch.object(event_preblast, "build_preblast_info", side_effect=load),
        patch.object(event_preblast, "get_user_names", return_value=(["Actor"], [None])),
        patch.object(event_preblast, "post_hc_thread_reply") as thread,
    ):
        attendance.return_value.get_planned_for_event_instance.return_value = []
        handle_event_preblast_action(_hc_un_hc_body(), client, MagicMock(), {}, MagicMock())
    service.return_value.add_hc.assert_called_once_with(42, 8, acting_user_id=8)
    assert client.chat_update.call_args.kwargs["ts"] == "1700000002.000200"
    assert client.chat_update.call_args.kwargs["blocks"][0] == {"type": "divider"}
    assert thread.call_args.args[3:5] == ("C_NEW", "1700000002.000200")
    if fails:
        assert "Could not refresh" in client.chat_postEphemeral.call_args.kwargs["text"]
    else:
        client.chat_postEphemeral.assert_not_called()


@pytest.mark.parametrize("change", ["late", "missing", "unposted", "unstable"])
def test_refresh_rechecks_the_destination_after_writing(current_preblast, change):
    client, logger = MagicMock(), MagicMock()
    old = current_preblast.get_by_id.return_value
    new = SimpleNamespace(preblast_ts=1700000001.0002, meta={"preblast_post_channel_id": "C_NEW"})
    current_preblast.get_by_id.return_value = {
        "late": old,
        "missing": None,
        "unposted": SimpleNamespace(preblast_ts=None),
        "unstable": new,
    }[change]

    def write(**kwargs):
        current_preblast.get_by_id.return_value = new

    client.chat_update.side_effect = write

    def build(*args):
        event = new if change == "late" and client.chat_update.called else old
        return SimpleNamespace(event_record=event, attendance_records=[], preblast_blocks=[])

    with (
        patch.object(event_preblast, "build_preblast_info", side_effect=build) as rebuild,
        patch.object(event_preblast, "get_user_names", return_value=(["Actor"], [])),
        patch.object(event_preblast, "retire_preblast") as retire,
        patch.object(event_preblast, "post_hc_thread_reply") as thread,
    ):
        event_preblast._refresh_posted_preblast(
            {"view": {"id": "V", "private_metadata": '{"preblast_ts":"1.0"}'}},
            client,
            logger,
            {},
            MagicMock(team_id="T"),
            42,
            "U",
            True,
        )
    if change == "late":
        assert [c.kwargs["channel"] for c in client.chat_update.call_args_list] == ["C_PREBLAST", "C_NEW"]
        assert retire.call_args.args[3:5] == ("C_PREBLAST", "1700000000.000100")
        assert thread.call_args.args[3:5] == ("C_NEW", "1700000001.000200")
    else:
        assert rebuild.call_count == (2 if change == "unstable" else 1)
        client.chat_update.assert_not_called()
        thread.assert_not_called()
        assert client.chat_postMessage.call_args.kwargs["channel"] == "U"
        assert "not announced" in client.chat_postMessage.call_args.kwargs["text"]
        assert ("retry_limit" if change == "unstable" else "destination_missing") in str(logger.warning.call_args)


def test_legacy_timestamp_without_a_saved_channel_accepts_a_real_channel(current_preblast):
    current_preblast.get_by_id.return_value.meta = {}
    with (
        patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=8)),
        patch.object(event_preblast, "_build_attendance_service") as attendance,
        patch.object(event_preblast, "_build_preblast_service") as service,
        patch.object(event_preblast, "_refresh_posted_preblast"),
    ):
        attendance.return_value.get_planned_for_event_instance.return_value = []
        handle_event_preblast_action(_hc_un_hc_body(), MagicMock(), MagicMock(), {}, MagicMock())
    service.return_value.add_hc.assert_called_once_with(42, 8, acting_user_id=8)


@pytest.mark.parametrize("direct", [True, False])
@pytest.mark.parametrize("status", ["allowed", "denied", "stale"])
def test_edit_reuses_the_loading_modal(current_preblast, direct, status):
    body = _hc_un_hc_body()
    body["actions"] = [
        {
            "action_id": actions.EVENT_PREBLAST_EDIT if direct else actions.PREBLAST_OVERFLOW_ACTION,
            "selected_option": {"value": f"{actions.EVENT_PREBLAST_EDIT}_42"},
        }
    ]
    if status == "stale":
        current_preblast.get_by_id.return_value.preblast_ts += 1
    with (
        patch.object(event_preblast, "_build_preblast_service") as service,
        patch.object(event_preblast.constants, "ALL_USERS_ARE_ADMINS", False),
        patch.object(event_preblast, "add_loading_form", return_value="V") as load,
        patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=8 if status == "denied" else 7)),
        patch.object(event_preblast, "get_admin_users", return_value=[]),
        patch.object(event_preblast, "get_aoq_users", return_value=[]),
        patch.object(event_preblast, "build_event_preblast_form") as edit,
        patch.object(event_preblast, "update_submission_wait_view") as alert,
    ):
        handler = handle_event_preblast_action if direct else event_preblast.route_preblast_overflow_action
        handler(body, MagicMock(), MagicMock(), {}, MagicMock())
    assert service.return_value.method_calls == []
    load.assert_called_once()
    if status == "allowed":
        assert edit.call_args.kwargs == {"event_instance_id": 42, "update_view_id": "V"}
        alert.assert_not_called()
    else:
        edit.assert_not_called()
        assert alert.call_args.kwargs["view_id"] == "V"
        assert alert.call_args.args[2] == ("Cannot edit preblast" if status == "denied" else "Preblast unavailable")


@pytest.mark.parametrize("posted", [True, False])
def test_editor_opened_before_first_post_uses_live_destination(current_preblast, posted):
    client = MagicMock()
    event = current_preblast.get_by_id.return_value
    if not posted:
        event.preblast_ts = None
    body = {
        "view": {"id": "V", "private_metadata": '{"event_instance_id":42,"preblast_ts":"None"}'},
        "user": {"id": "U"},
        "actions": [{"action_id": actions.EVENT_PREBLAST_HC}],
    }
    with (
        patch.object(event_preblast, "get_user", return_value=SimpleNamespace(user_id=8)),
        patch.object(event_preblast, "get_user_names", return_value=([], [])),
        patch.object(event_preblast, "_build_preblast_service"),
        patch.object(event_preblast, "build_event_preblast_form"),
        patch.object(event_preblast, "post_hc_thread_reply") as thread,
        patch.object(
            event_preblast,
            "build_preblast_info",
            return_value=SimpleNamespace(event_record=event, attendance_records=[], preblast_blocks=[]),
        ),
    ):
        handle_event_preblast_action(body, client, MagicMock(), {}, MagicMock())
    assert client.chat_update.called is posted
    assert thread.called is posted
    client.chat_postMessage.assert_not_called()
