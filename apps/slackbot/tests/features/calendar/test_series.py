import json
import os
import sys
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from application.series import SeriesData
from application.series.service import SeriesService
from features.calendar.series import (
    _build_series_service,
    build_series_list_form,
    handle_series_add,
    handle_series_edit_delete,
    manage_series,
)
from tests.modal_assertions import assert_edit_delete_selector
from utilities.database.orm import SlackSettings
from utilities.slack import actions


def _make_series(
    id: int = 1,
    name: str = "Test Series",
    org_id: int = 10,
    region_id: int = 5,
    start_date: str = "2025-01-06",
    end_date: str | None = None,
    day_of_week: str = "monday",
    start_time: str = "0530",
    end_time: str = "0615",
    event_type_ids: list | None = None,
    event_tag_ids: list | None = None,
    meta: dict | None = None,
    is_private: bool = False,
    highlight: bool = False,
) -> SeriesData:
    return SeriesData(
        id=id,
        name=name,
        org_id=org_id,
        region_id=region_id,
        start_date=start_date,
        end_date=end_date,
        day_of_week=day_of_week,
        start_time=start_time,
        end_time=end_time,
        event_type_ids=event_type_ids or [],
        event_tag_ids=event_tag_ids or [],
        meta=meta,
        is_private=is_private,
        highlight=highlight,
    )


def _make_region_record(org_id: int = 5) -> SlackSettings:
    r = MagicMock(spec=SlackSettings)
    r.org_id = org_id
    r.team_id = "T_REGION"
    return r


def _make_series_service(
    region_series: list | None = None,
    by_id: SeriesData | None = None,
    created: SeriesData | None = None,
    updated: SeriesData | None = None,
) -> SeriesService:
    svc = MagicMock(spec=SeriesService)
    svc.get_region_series.return_value = region_series or []
    svc.get_by_id.return_value = by_id
    svc.create_series.return_value = created or _make_series(id=99)
    svc.update_series.return_value = updated or _make_series(id=1)
    return svc


class ManageSeriesTest(unittest.TestCase):
    @patch("features.calendar.series.build_series_add_form")
    def test_dispatches_add(self, mock_add):
        body = {"actions": [{"selected_option": {"value": "add"}}]}
        client = MagicMock()
        manage_series(body, client, MagicMock(), {}, _make_region_record())
        mock_add.assert_called_once()

    @patch("features.calendar.series.build_series_list_form")
    def test_dispatches_edit(self, mock_list):
        body = {"actions": [{"selected_option": {"value": "edit"}}]}
        client = MagicMock()
        manage_series(body, client, MagicMock(), {}, _make_region_record())
        mock_list.assert_called_once()


class BuildSeriesListFormTest(unittest.TestCase):
    def _patch_services(self, series_list=None, ao_list=None):
        series_svc = _make_series_service(region_series=series_list or [])
        ao_svc = MagicMock()
        ao_svc.get_region_aos.return_value = ao_list or []
        return series_svc, ao_svc

    @patch("features.calendar.series._build_ao_service")
    @patch("features.calendar.series._build_series_service")
    def test_list_emits_series_cascade_confirmation(self, mock_build_series, mock_build_ao):
        series_svc, ao_svc = self._patch_services(series_list=[_make_series(id=7, name="Workout")])
        mock_build_series.return_value = series_svc
        mock_build_ao.return_value = ao_svc
        client = MagicMock()

        build_series_list_form({}, client, MagicMock(), {}, _make_region_record(), update_view_id="V_SERIES")

        client.views_update.assert_called_once()
        client.views_push.assert_not_called()
        self.assertEqual(client.views_update.call_args.kwargs["view_id"], "V_SERIES")
        view = client.views_update.call_args.kwargs["view"]
        selector = assert_edit_delete_selector(
            self,
            view,
            callback_id=actions.EDIT_DELETE_SERIES_CALLBACK_ID,
            action_id=f"{actions.SERIES_EDIT_DELETE}_7",
            label="Workout (Monday @ 0530)",
        )
        self.assertEqual(
            selector["confirm"],
            {
                "title": {"type": "plain_text", "text": "Are you sure?"},
                "text": {
                    "type": "plain_text",
                    "text": (
                        "Are you sure you want to edit / delete this series? This cannot be undone. Also, "
                        "editing or deleting a series will also edit or delete all future events associated "
                        "with the series."
                    ),
                },
                "confirm": {"type": "plain_text", "text": "Yes, I'm sure"},
                "deny": {"type": "plain_text", "text": "Whups, never mind"},
            },
        )

    @patch("features.calendar.series._build_ao_service")
    @patch("features.calendar.series._build_series_service")
    def test_no_filter_uses_region_id(self, mock_build_series, mock_build_ao):
        series_svc, ao_svc = self._patch_services(
            series_list=[_make_series(id=1, name="Monday Workout", day_of_week="monday")]
        )
        mock_build_series.return_value = series_svc
        mock_build_ao.return_value = ao_svc

        body = {
            "actions": [{"action_id": "other_action"}],
            "view": {"id": "V123", "private_metadata": "{}"},
        }
        region = _make_region_record(org_id=5)
        client = MagicMock()

        build_series_list_form(body, client, MagicMock(), {}, region, update_view_id="V123")

        series_svc.get_region_series.assert_called_once_with(5)
        client.views_update.assert_called_once()

    @patch("features.calendar.series._build_ao_service")
    @patch("features.calendar.series._build_series_service")
    def test_ao_filter_uses_ao_id(self, mock_build_series, mock_build_ao):
        series_svc = _make_series_service()
        ao_svc = MagicMock()
        ao_svc.get_region_aos.return_value = []
        mock_build_series.return_value = series_svc
        mock_build_ao.return_value = ao_svc

        # Simulate an AO filter action with a selected AO value
        filter_block_id = "calendar_manage_series_ao"
        body = {
            "actions": [{"action_id": filter_block_id}],
            "view": {
                "id": "V456",
                "blocks": [
                    {
                        "block_id": filter_block_id,
                        "element": {
                            "type": "static_select",
                            "selected_option": {"value": "10", "text": {"text": "AO Name"}},
                        },
                    }
                ],
                "state": {
                    "values": {
                        filter_block_id: {
                            filter_block_id: {
                                "type": "static_select",
                                "selected_option": {"value": "10", "text": {"text": "AO Name"}},
                            }
                        }
                    }
                },
                "private_metadata": "{}",
            },
        }
        region = _make_region_record(org_id=5)
        client = MagicMock()

        build_series_list_form(body, client, MagicMock(), {}, region)

        # filter_org should be 10, so get_region_series called with ao_id=10
        series_svc.get_region_series.assert_called_once_with(5, ao_id=10)

    @patch("features.calendar.series._build_ao_service")
    @patch("features.calendar.series._build_series_service")
    def test_label_uses_string_day_of_week(self, mock_build_series, mock_build_ao):
        series = _make_series(id=1, name="Workout", day_of_week="wednesday", start_time="0600")
        series_svc = _make_series_service(region_series=[series])
        ao_svc = MagicMock()
        ao_svc.get_region_aos.return_value = []
        mock_build_series.return_value = series_svc
        mock_build_ao.return_value = ao_svc

        body = {
            "actions": [{"action_id": "other"}],
            "view": {"id": "V789", "private_metadata": "{}"},
        }
        client = MagicMock()

        build_series_list_form(body, client, MagicMock(), {}, _make_region_record(), update_view_id="V789")
        call_kwargs = client.views_update.call_args.kwargs
        blocks = call_kwargs["view"]["blocks"]
        # The section block label should contain "Wednesday" (capitalized string)
        labels = [b.get("text", {}).get("text", "") for b in blocks if b.get("type") == "section"]
        self.assertTrue(any("Wednesday" in label for label in labels))


class HandleSeriesEditDeleteTest(unittest.TestCase):
    @patch("features.calendar.series.build_series_add_form")
    @patch("features.calendar.series._build_series_service")
    def test_edit_fetches_series_and_builds_form(self, mock_build_svc, mock_build_form):
        series = _make_series(id=7)
        svc = _make_series_service(by_id=series)
        mock_build_svc.return_value = svc

        body = {
            "actions": [
                {
                    "action_id": "series-edit-delete_7",
                    "selected_option": {"value": "Edit"},
                }
            ],
            "view": {"id": "V1", "private_metadata": "{}"},
        }
        client = MagicMock()
        handle_series_edit_delete(body, client, MagicMock(), {}, _make_region_record())

        svc.get_by_id.assert_called_once_with(7)
        mock_build_form.assert_called_once()
        # Ensure edit_event is passed
        call_kwargs = mock_build_form.call_args.kwargs
        self.assertEqual(call_kwargs["edit_event"], series)

    @patch("features.calendar.series.build_series_list_form")
    @patch("features.calendar.series.trigger_map_revalidation")
    @patch("features.calendar.series._build_series_service")
    def test_delete_calls_delete_service_and_shows_list(self, mock_build_svc, mock_trigger, mock_list_form):
        svc = _make_series_service()
        mock_build_svc.return_value = svc

        body = {
            "actions": [
                {
                    "action_id": "series-edit-delete_7",
                    "selected_option": {"value": "Delete"},
                }
            ],
            "view": {"id": "V1", "private_metadata": "{}"},
        }
        client = MagicMock()
        handle_series_edit_delete(body, client, MagicMock(), {}, _make_region_record())

        svc.delete_series.assert_called_once_with(7)
        mock_trigger.assert_called_once()
        mock_list_form.assert_called_once()

    @patch("features.calendar.series.build_series_list_form")
    @patch("features.calendar.series.trigger_map_revalidation")
    @patch("features.calendar.series._build_series_service")
    def test_delete_sets_is_series_metadata(self, mock_build_svc, mock_trigger, mock_list_form):
        svc = _make_series_service()
        mock_build_svc.return_value = svc

        body = {
            "actions": [
                {
                    "action_id": "series-edit-delete_7",
                    "selected_option": {"value": "Delete"},
                }
            ],
            "view": {"id": "V1", "private_metadata": "{}"},
        }
        handle_series_edit_delete(body, MagicMock(), MagicMock(), {}, _make_region_record())
        metadata = json.loads(body["view"]["private_metadata"])
        self.assertEqual(metadata.get("is_series"), "True")


class HandleSeriesAddUpdateTest(unittest.TestCase):
    """Tests for the update (edit) path of handle_series_add."""

    def setUp(self):
        self.enterContext(patch("features.calendar.series.constants.ALL_USERS_ARE_ADMINS", False))
        self.admins = self.enterContext(patch("features.calendar.series.get_admin_users"))
        self.admins.return_value = [(MagicMock(), MagicMock(slack_id="U_EDITOR"))]

        self.aos = self.enterContext(patch("features.calendar.series._build_ao_service")).return_value
        self.aos.get_region_aos.return_value = [MagicMock(id=10)]

    def test_moved_ao_blocks_add_edit_and_move_from_another_region(self):
        for editing, source, destination in [(False, 10, 11), (True, 10, 11), (True, 11, 10)]:
            body = self._make_body(ao_id=str(destination))
            if not editing:
                body["view"]["private_metadata"] = "{}"
            svc = _make_series_service(by_id=_make_series(org_id=source))
            with (
                patch("features.calendar.series._build_series_service", return_value=svc),
                patch("features.calendar.series._build_event_type_service"),
                patch("features.calendar.series.build_series_list_form"),
                patch("features.calendar.series.trigger_map_revalidation"),
                patch("features.calendar.series.post_bot_log"),
                self.assertRaisesRegex(ValueError, "unavailable in this region"),
            ):
                handle_series_add(body, MagicMock(), MagicMock(), {}, _make_region_record())
            self.aos.get_region_aos.assert_called_with(5)
            svc.update_series.assert_not_called()
            svc.create_series.assert_not_called()

    def test_ao_refresh_preserves_clear_and_original_date(self):
        from features.calendar.series import build_series_add_form

        body = self._make_body()
        body["actions"] = [{"action_id": actions.CALENDAR_ADD_SERIES_AO}]
        body["view"].update(
            hash="revision", private_metadata=json.dumps({"series_id": 1, "original_end": "2027-01-01"})
        )
        toggle = actions.SERIES_SET_END_DATE
        body["view"]["state"]["values"][toggle] = {toggle: {"type": "checkboxes", "selected_options": []}}
        svc = _make_series_service(by_id=_make_series(end_date="2027-02-01"))
        client = MagicMock()
        self.aos.get_ao_by_id.return_value = None
        with (
            patch("features.calendar.series._build_series_service", return_value=svc),
            patch("features.calendar.series._build_location_service"),
            patch("features.calendar.series._build_event_type_service"),
            patch("features.calendar.series._build_event_tag_service"),
        ):
            build_series_add_form(body, client, MagicMock(), {}, _make_region_record())
            sent = client.views_update.call_args.kwargs
            self.assertEqual(sent.get("hash"), "revision")
            view = sent["view"]
            self.assertEqual(json.loads(view["private_metadata"])["original_end"], "2027-01-01")
            self.assertNotIn(actions.CALENDAR_ADD_SERIES_END_DATE, [b["block_id"] for b in view["blocks"]])
            body["view"].update(view)
            with self.assertRaisesRegex(ValueError, "end date changed"):
                handle_series_add(body, client, MagicMock(), {}, _make_region_record())
            svc.update_series.assert_not_called()

            picker = actions.CALENDAR_ADD_SERIES_END_DATE
            values = body["view"]["state"]["values"]
            values[toggle][toggle]["selected_options"] = [{"value": "set"}]
            values[picker] = {picker: {"type": "datepicker", "selected_date": None}}
            build_series_add_form(body, client, MagicMock(), {}, _make_region_record())
            blocks = client.views_update.call_args.kwargs["view"]["blocks"]
            self.assertNotIn("initial_date", next(b for b in blocks if b["block_id"] == picker)["element"])

    def test_missing_region_is_not_a_role_denial(self):
        region = _make_region_record()
        region.org_id = None
        with self.assertRaisesRegex(RuntimeError, "region"):
            handle_series_add(self._make_body(), MagicMock(), MagicMock(), {}, region)
        self.admins.assert_not_called()

    def test_submission_explains_access_and_conflict_errors(self):
        from infrastructure.api_client.exceptions import F3ApiError
        from main import main_response

        for reason, message in [
            ("role", "Regional Admin"),
            ("missing", "unavailable"),
            ("stale", "Reopen"),
            ("race", "Reopen"),
        ]:
            body = self._make_body()
            body["type"] = "view_submission"
            body["view"].update(
                callback_id=actions.ADD_SERIES_CALLBACK_ID,
                private_metadata=json.dumps({"series_id": 1, "original_end": "2027-01-01"}),
            )
            toggle = actions.SERIES_SET_END_DATE
            body["view"]["state"]["values"][toggle] = {toggle: {"type": "checkboxes", "selected_options": []}}
            svc = _make_series_service(
                by_id=None if reason == "missing" else _make_series(end_date="2027-01-01" if reason == "race" else None)
            )
            svc.update_series.side_effect = F3ApiError(409, "internal detail")
            client = MagicMock()
            with (
                patch("main.get_region_record", return_value=_make_region_record()),
                patch("features.calendar.series._build_series_service", return_value=svc),
                patch("features.calendar.series._build_event_type_service"),
                patch(
                    "features.calendar.series.get_admin_users",
                    return_value=[] if reason == "role" else self.admins.return_value,
                ),
            ):
                logger = MagicMock()
                main_response(body, logger, client, MagicMock(), {})
            logger.error.assert_not_called()
            if reason == "race":
                logger.warning.assert_called_once_with("slack.series.save_conflict status=%s", 409)
            else:
                logger.warning.assert_called()
            text = client.chat_postMessage.call_args.kwargs["text"]
            self.assertIn(message, text)
            self.assertNotIn("internal detail", text)

    def test_only_series_conflicts_prompt_reopening_manage_series(self):
        from infrastructure.api_client.exceptions import F3ApiError
        from main import get_user_facing_error_message

        for callback, status in [("other_callback", 409), (actions.ADD_SERIES_CALLBACK_ID, 500)]:
            with self.subTest(callback=callback, status=status):
                self.assertEqual(
                    get_user_facing_error_message(F3ApiError(status, "internal detail"), callback),
                    "Something went wrong while contacting the F3 Nation API. Please try again later.",
                )

    def test_revoked_editor_cannot_set_or_clear_a_date(self):
        self.admins.return_value = [(MagicMock(), None), (MagicMock(), MagicMock(slack_id="U_OTHER"))]
        for day in (None, "2027-05-01"):
            body = self._make_body()
            body["view"]["private_metadata"] = json.dumps({"series_id": 1, "original_end": "2100-12-22"})
            values = body["view"]["state"]["values"]
            toggle = actions.SERIES_SET_END_DATE
            values[toggle] = {toggle: {"type": "checkboxes", "selected_options": [{"value": "set"}] if day else []}}
            if day:
                picker = actions.CALENDAR_ADD_SERIES_END_DATE
                values[picker] = {picker: {"type": "datepicker", "selected_date": day}}
                confirm = f"series_confirm_end_date:{day}"
                values[confirm] = {confirm: {"type": "checkboxes", "selected_options": [{"value": day}]}}
            with patch("features.calendar.series._build_series_service") as build:
                with self.assertRaisesRegex(PermissionError, "Regional Admin"):
                    handle_series_add(body, MagicMock(), MagicMock(), {}, _make_region_record())
                build.assert_not_called()
            self.admins.assert_called_with(5, "T_REGION")

    def test_series_time_pickers(self):
        from features.calendar.series import build_series_add_form

        client = MagicMock()
        with (
            patch("features.calendar.series._build_series_service", return_value=_make_series_service()),
            patch("features.calendar.series._build_ao_service"),
            patch("features.calendar.series._build_location_service"),
            patch("features.calendar.series._build_event_type_service"),
            patch("features.calendar.series._build_event_tag_service"),
        ):
            for start, end, expected_start, expected_end in [
                ("2400", "0515", None, "05:15"),
                ("0515", "515\u202fAM", "05:15", None),
                ("515\u202fAM", "2400", None, None),
            ]:
                build_series_add_form(
                    {"trigger_id": "T"},
                    client,
                    MagicMock(),
                    {},
                    _make_region_record(),
                    edit_event=_make_series(start_time=start, end_time=end),
                )
                blocks = client.views_push.call_args.kwargs["view"]["blocks"]
                pickers = {b["block_id"]: b["element"] for b in blocks if "element" in b}
                for field, expected in [
                    (actions.CALENDAR_ADD_SERIES_START_TIME, expected_start),
                    (actions.CALENDAR_ADD_SERIES_END_TIME, expected_end),
                ]:
                    if expected is None:
                        self.assertNotIn("initial_time", pickers[field])
                    else:
                        self.assertEqual(pickers[field]["initial_time"], expected)

    def test_series_form_end_date_opt_in_and_saved_date(self):
        from features.calendar.series import build_series_add_form

        client = MagicMock()
        with (
            patch("features.calendar.series._build_series_service", return_value=_make_series_service()),
            patch("features.calendar.series._build_ao_service"),
            patch("features.calendar.series._build_location_service"),
            patch("features.calendar.series._build_event_type_service"),
            patch("features.calendar.series._build_event_tag_service"),
        ):
            for event in (None, _make_series(), _make_series(end_date="2100-12-22")):
                build_series_add_form(
                    {"trigger_id": "T"}, client, MagicMock(), {}, _make_region_record(), edit_event=event
                )
                view = client.views_push.call_args.kwargs["view"]
                blocks = {b["block_id"]: b for b in view["blocks"]}
                toggle = blocks["series_set_end_date"]
                self.assertTrue(toggle["dispatch_action"])
                self.assertTrue(toggle["optional"])
                self.assertEqual(toggle["element"]["action_id"], actions.SERIES_SET_END_DATE)
                self.assertEqual(toggle["element"]["options"][0]["value"], "set")
                self.assertLess(
                    list(blocks).index("series_set_end_date"),
                    list(blocks).index(actions.CALENDAR_ADD_SERIES_START_TIME),
                )
                if event and event.end_date:
                    self.assertEqual(toggle["element"]["initial_options"][0]["value"], "set")
                    self.assertEqual(
                        blocks[actions.CALENDAR_ADD_SERIES_END_DATE]["element"]["initial_date"], "2100-12-22"
                    )
                else:
                    self.assertNotIn("initial_options", toggle["element"])
                    self.assertNotIn(actions.CALENDAR_ADD_SERIES_END_DATE, blocks)

    def test_date_actions_reveal_blank_picker_and_bind_confirmation_to_selected_day(self):
        from utilities.routing import MAIN_MAPPER

        toggle = actions.SERIES_SET_END_DATE
        date_id = actions.CALENDAR_ADD_SERIES_END_DATE
        values = {toggle: {toggle: {"type": "checkboxes", "selected_options": [{"value": "set"}]}}}
        view = {
            "id": "V1",
            "hash": "H1",
            "type": "modal",
            "title": {"type": "plain_text", "text": "Add a Series"},
            "callback_id": actions.ADD_SERIES_CALLBACK_ID,
            "private_metadata": "{}",
            "state": {"values": values},
            "blocks": [{"block_id": toggle}, {"block_id": "other"}],
        }
        client = MagicMock()

        def dispatch(action, **payload):
            handler = MAIN_MAPPER["block_actions"][action][0]
            body = {"view": view, "actions": [{"action_id": action, **payload}]}
            handler(body, client, MagicMock(), {}, _make_region_record())
            view["blocks"] = client.views_update.call_args.kwargs["view"]["blocks"]
            return view["blocks"]

        picker = dispatch(toggle)[1]
        self.assertNotIn("initial_date", picker["element"])
        self.assertEqual(picker["element"]["action_id"], date_id)
        self.assertTrue(picker["dispatch_action"])
        self.assertEqual(picker["hint"]["type"], "plain_text")
        for day in ("2027-01-01", "2027-03-01"):
            values[date_id] = {date_id: {"type": "datepicker", "selected_date": day}}
            blocks = dispatch(date_id)
            self.assertEqual(len(blocks), 4)
            self.assertEqual(blocks[2]["element"]["options"][0]["value"], day)
            self.assertNotIn("initial_date", blocks[1]["element"])
            self.assertNotIn(day, blocks[2]["element"]["options"][0]["text"]["text"])
            self.assertTrue(blocks[2]["optional"])
            self.assertEqual(blocks[2]["element"]["action_id"], blocks[2]["block_id"])
            self.assertIn("Required", blocks[2]["hint"]["text"])
            self.assertIn(day, blocks[2]["block_id"])
        blocks = dispatch(date_id, selected_date=None)
        self.assertEqual([b["block_id"] for b in blocks], [toggle, date_id, "other"])
        self.assertTrue(blocks[1]["optional"])
        self.assertNotIn("initial_date", blocks[1]["element"])
        self.assertIn("uncheck", blocks[1]["hint"]["text"])
        values[toggle][toggle]["selected_options"] = []
        self.assertEqual(dispatch(toggle), [{"block_id": toggle}, {"block_id": "other"}])

        from slack_sdk.errors import SlackApiError

        client.views_update.side_effect = SlackApiError("stale", {"error": "hash_conflict"})
        dispatch(toggle)
        client.views_update.side_effect = SlackApiError("invalid", {"error": "invalid_arguments"})
        with self.assertRaises(SlackApiError):
            dispatch(toggle)

    def test_submit_rejects_invalid_or_unconfirmed_dates_before_writing(self):
        from main import main_response

        body = self._make_body()
        body["type"] = "view_submission"
        body["view"].update(
            callback_id=actions.ADD_SERIES_CALLBACK_ID,
            private_metadata=json.dumps({"series_id": 1, "series_start": "2025-01-06", "original_end": "2100-12-22"}),
        )
        values = body["view"]["state"]["values"]
        toggle = actions.SERIES_SET_END_DATE
        picker = actions.CALENDAR_ADD_SERIES_END_DATE
        values[toggle] = {toggle: {"type": "checkboxes", "selected_options": [{"value": "set"}]}}
        stale = "series_confirm_end_date:2028-01-01"
        values[stale] = {stale: {"type": "checkboxes", "selected_options": [{"value": "2028-01-01"}]}}
        for day, reason in [
            (None, "Choose an end date or uncheck"),
            ("2027-02-30", "Choose"),
            ("2024-12-31", "before"),
            ("2027-02-01", "Reselect"),
        ]:
            values[picker] = {picker: {"type": "datepicker", "selected_date": day}}
            ack = MagicMock()
            with patch("main.get_region_record") as region:
                main_response(body, MagicMock(), MagicMock(), ack, {})
                region.assert_not_called()
            self.assertEqual(ack.call_args.kwargs["response_action"], "errors")
            self.assertIn(reason, ack.call_args.kwargs["errors"][picker])

        body["view"]["private_metadata"] = "{}"
        start = actions.CALENDAR_ADD_SERIES_START_DATE
        values[start] = {start: {"type": "datepicker", "selected_date": "2027-01-10"}}
        values[picker][picker]["selected_date"] = "2027-01-09"
        ack = MagicMock()
        main_response(body, MagicMock(), MagicMock(), ack, {})
        ack.assert_called_once_with(
            response_action="errors", errors={picker: "End date cannot be before the start date."}
        )
        del values[picker]
        ack = MagicMock()
        main_response(body, MagicMock(), MagicMock(), ack, {})
        ack.assert_called_once_with(
            response_action="errors",
            errors={toggle: "Choose an end date or uncheck Set an end date to keep the series ongoing."},
        )

    def test_legacy_add_form_cannot_silently_drop_a_date(self):
        from features.calendar.series import series_date_errors

        body = self._make_body()
        body["view"]["private_metadata"] = "{}"
        picker = actions.CALENDAR_ADD_SERIES_END_DATE
        body["view"]["state"]["values"][picker] = {picker: {"type": "datepicker", "selected_date": "2027-01-01"}}
        self.assertIn("Reopen", series_date_errors(body)[actions.CALENDAR_ADD_SERIES_AO])

    def test_add_and_edit_save_only_the_intended_date(self):
        from main import main_response

        original = "2100-12-22"
        for editing, day in [
            (True, None),
            (True, original),
            (True, "2027-05-01"),
            (False, None),
            (False, "2027-05-01"),
        ]:
            body = self._make_body()
            body["type"] = "view_submission"
            meta = {"series_id": 1, "original_end": original, "series_start": "2025-01-06"} if editing else {}
            body["view"].update(callback_id=actions.ADD_SERIES_CALLBACK_ID, private_metadata=json.dumps(meta))
            values = body["view"]["state"]["values"]

            def checks(key, selected, values=values):
                values[key] = {
                    key: {"type": "checkboxes", "selected_options": [{"value": selected}] if selected else []}
                }

            checks(actions.SERIES_SET_END_DATE, "set" if day else None)
            checks(actions.CALENDAR_ADD_SERIES_DOW, "monday")
            if day and day != original:
                checks(f"series_confirm_end_date:{day}", day)
            for key, value in [
                (actions.CALENDAR_ADD_SERIES_START_DATE, "2025-01-06"),
                (actions.CALENDAR_ADD_SERIES_END_DATE, day or original),
            ]:
                values[key] = {key: {"type": "datepicker", "selected_date": value}}
            svc = _make_series_service(by_id=_make_series(end_date=original, region_id=6))
            with (
                patch("main.get_region_record", return_value=_make_region_record()),
                patch("features.calendar.series._build_series_service", return_value=svc),
                patch("features.calendar.series._build_event_type_service"),
                patch("features.calendar.series.build_series_list_form"),
                patch("features.calendar.series.trigger_map_revalidation"),
                patch("features.calendar.series.post_bot_log"),
            ):
                ack = MagicMock()
                main_response(body, MagicMock(), MagicMock(), ack, {})
                ack.assert_called_once_with()
                write = svc.update_series if editing else svc.create_series
                write.assert_called_once()
                self.assertEqual(write.call_args.kwargs["end_date"], None if editing and day == original else day)
                if editing:
                    self.assertEqual(write.call_args.kwargs["expected_end_date"], original)
                    self.assertEqual(write.call_args.kwargs["clear_end_date"], day is None)

    def test_add_revalidates_and_reports_only_completed_days_on_partial_failure(self):
        from requests.exceptions import Timeout

        from infrastructure.api_client.exceptions import F3ApiError
        from main import main_response

        body = self._make_body()
        body["type"] = "view_submission"
        body["view"].update(callback_id=actions.ADD_SERIES_CALLBACK_ID, private_metadata="{}")
        values = body["view"]["state"]["values"]
        toggle = actions.SERIES_SET_END_DATE
        values[toggle] = {toggle: {"type": "checkboxes", "selected_options": []}}
        dow = actions.CALENDAR_ADD_SERIES_DOW
        days = ["monday", "wednesday", "friday", "sunday"]
        values[dow] = {dow: {"type": "checkboxes", "selected_options": [{"value": d} for d in days]}}
        for status, count in [(409, 0), (409, 2), (500, 2)]:
            client, logger = MagicMock(), MagicMock()
            svc = _make_series_service()
            records = [_make_series(id=20 + i, day_of_week=d) for i, d in enumerate(days[:count])]
            svc.create_series.side_effect = [*records, F3ApiError(status, "internal detail")]
            with (
                self.subTest(status=status, count=count),
                patch("main.get_region_record", return_value=_make_region_record()),
                patch("features.calendar.series._build_series_service", return_value=svc),
                patch("features.calendar.series._build_event_type_service"),
                patch.dict(os.environ, {"MAP_REVALIDATION_URL": "https://example.invalid/map"}),
                patch("utilities.helper_functions.requests.post", side_effect=[Timeout(), MagicMock()]) as refresh,
                patch("features.calendar.series.post_bot_log") as success,
            ):
                main_response(body, logger, client, MagicMock(), {})
                self.assertEqual(svc.create_series.call_count, count + 1)
                self.assertEqual(
                    [json.loads(c.kwargs["data"])["data"]["eventId"] for c in refresh.call_args_list],
                    [r.id for r in records],
                )
                for call in refresh.call_args_list:
                    self.assertEqual(call.kwargs["timeout"], (2, 3))
                success.assert_not_called()
                text = client.chat_postMessage.call_args.kwargs["text"]
                self.assertIn("Monday, Wednesday" if count else "Reopen", text)
                self.assertNotIn("Friday", text)
                self.assertNotIn("internal detail", text)
                self.assertEqual(logger.error.called, status == 500)

    def test_edit_rejects_unavailable_and_stale_series(self):
        original = "2100-12-22"
        inactive = _make_series(end_date=original)
        inactive.is_active = False
        for event, message in (
            (None, "Series unavailable"),
            (inactive, "Series unavailable"),
            (_make_series(id=2, end_date=original), "Series unavailable"),
            (_make_series(org_id=99, end_date=original), "Series unavailable"),
            (_make_series(end_date="2027-01-01"), "end date changed"),
        ):
            svc = _make_series_service(by_id=event)
            body = self._make_body()
            body["view"]["private_metadata"] = json.dumps({"series_id": 1, "original_end": "2100-12-22"})
            toggle = actions.SERIES_SET_END_DATE
            body["view"]["state"]["values"][toggle] = {toggle: {"type": "checkboxes", "selected_options": []}}
            with (
                patch("features.calendar.series._build_series_service", return_value=svc),
                patch("features.calendar.series._build_event_type_service"),
                self.subTest(event=event),
                self.assertRaisesRegex(ValueError, message),
            ):
                handle_series_add(body, MagicMock(), MagicMock(), {}, _make_region_record())
            svc.update_series.assert_not_called()

    def _make_body(
        self,
        series_id: int = 1,
        series_name: str = "Test Series",
        ao_id: str = "10",
        event_type_id: str = "42",
        start_time: str = "05:30",
        end_time: str = "06:15",
        description: str = "",
        selected_options: list | None = None,
    ) -> dict:
        ao_block_id = "calendar_add_series_ao"
        location_block_id = "calendar_add_series_location"
        event_type_block_id = "calendar_add_series_type"
        start_time_block_id = "calendar_add_series_start_time"
        end_time_block_id = "calendar_add_series_end_time"
        name_block_id = "calendar_add_series_name"
        description_block_id = "calendar_add_series_description"
        options_block_id = "calendar_add_series_options"

        values = {
            ao_block_id: {
                ao_block_id: {"type": "static_select", "selected_option": {"value": ao_id, "text": {"text": "AO"}}}
            },
            location_block_id: {
                location_block_id: {
                    "type": "static_select",
                    "selected_option": {"value": "20", "text": {"text": "Park"}},
                }
            },
            event_type_block_id: {
                event_type_block_id: {
                    "type": "static_select",
                    "selected_option": {"value": event_type_id, "text": {"text": "Bootcamp"}},
                }
            },
            start_time_block_id: {start_time_block_id: {"type": "timepicker", "selected_time": start_time}},
            end_time_block_id: {end_time_block_id: {"type": "timepicker", "selected_time": end_time}},
            name_block_id: {name_block_id: {"type": "plain_text_input", "value": series_name}},
            description_block_id: {description_block_id: {"type": "plain_text_input", "value": description}},
            options_block_id: {
                options_block_id: {
                    "type": "checkboxes",
                    "selected_options": [{"value": o, "text": {"text": o}} for o in (selected_options or [])],
                }
            },
        }

        blocks = [
            {"block_id": ao_block_id, "element": {"type": "static_select", "initial_option": None}},
            {"block_id": location_block_id, "element": {"type": "static_select", "initial_option": {"value": "20"}}},
            {
                "block_id": event_type_block_id,
                "element": {"type": "static_select", "initial_option": {"value": event_type_id}},
            },
            {"block_id": start_time_block_id, "element": {"type": "timepicker"}},
            {"block_id": end_time_block_id, "element": {"type": "timepicker"}},
            {"block_id": name_block_id, "element": {"type": "plain_text_input"}},
            {"block_id": description_block_id, "element": {"type": "plain_text_input"}},
            {"block_id": options_block_id, "element": {"type": "checkboxes"}},
        ]

        return {
            "user": {"id": "U_EDITOR"},
            "view": {
                "id": "V1",
                "previous_view_id": "V0",
                "private_metadata": json.dumps({"series_id": str(series_id)}),
                "blocks": blocks,
                "state": {"values": values},
            },
            "actions": [{"action_id": "add_series_callback_id"}],
        }

    @patch("features.calendar.series.build_series_list_form")
    @patch("features.calendar.series.trigger_map_revalidation")
    @patch("features.calendar.series._build_event_type_service")
    @patch("features.calendar.series._build_series_service")
    def test_update_preserves_start_date_from_existing(self, mock_build_series, mock_build_et, mock_trigger, mock_list):
        existing = _make_series(id=1, start_date="2025-01-06", end_date="2026-01-01")
        svc = _make_series_service(by_id=existing)
        mock_build_series.return_value = svc
        mock_build_et.return_value = MagicMock()

        body = self._make_body(series_id=1)
        client = MagicMock()

        handle_series_add(body, client, MagicMock(), {}, _make_region_record())

        svc.update_series.assert_called_once()
        call_kwargs = svc.update_series.call_args.kwargs
        self.assertEqual(call_kwargs["start_date"], "2025-01-06")
        self.assertIsNone(call_kwargs["end_date"])
        self.assertFalse(call_kwargs["clear_end_date"])

    @patch("features.calendar.series.build_series_list_form")
    @patch("features.calendar.series.trigger_map_revalidation")
    @patch("features.calendar.series._build_event_type_service")
    @patch("features.calendar.series._build_series_service")
    def test_update_merges_meta_flags(self, mock_build_series, mock_build_et, mock_trigger, mock_list):
        existing = _make_series(id=1, meta={"existing_key": True})
        svc = _make_series_service(by_id=existing)
        mock_build_series.return_value = svc
        mock_build_et.return_value = MagicMock()

        body = self._make_body(series_id=1, selected_options=["no_auto_preblasts"])
        handle_series_add(body, MagicMock(), MagicMock(), {}, _make_region_record())

        call_kwargs = svc.update_series.call_args.kwargs
        self.assertEqual(call_kwargs["meta"].get("do_not_send_auto_preblasts"), True)
        self.assertEqual(call_kwargs["meta"].get("existing_key"), True)

    @patch("features.calendar.series.build_series_list_form")
    @patch("features.calendar.series.trigger_map_revalidation")
    @patch("features.calendar.series._build_event_type_service")
    @patch("features.calendar.series._build_series_service")
    def test_update_no_meta_flags_passes_none(self, mock_build_series, mock_build_et, mock_trigger, mock_list):
        existing = _make_series(id=1, meta=None)
        svc = _make_series_service(by_id=existing)
        mock_build_series.return_value = svc
        mock_build_et.return_value = MagicMock()

        body = self._make_body(series_id=1)
        handle_series_add(body, MagicMock(), MagicMock(), {}, _make_region_record())

        call_kwargs = svc.update_series.call_args.kwargs
        self.assertIsNone(call_kwargs["meta"])

    @patch("features.calendar.series.build_series_list_form")
    @patch("features.calendar.series.trigger_map_revalidation")
    @patch("features.calendar.series._build_event_type_service")
    @patch("features.calendar.series._build_series_service")
    def test_update_empty_stored_meta_no_flags_passes_none(
        self, mock_build_series, mock_build_et, mock_trigger, mock_list
    ):
        existing = _make_series(id=1, meta={})
        svc = _make_series_service(by_id=existing)
        mock_build_series.return_value = svc
        mock_build_et.return_value = MagicMock()

        body = self._make_body(series_id=1, selected_options=[])
        handle_series_add(body, MagicMock(), MagicMock(), {}, _make_region_record())

        # Nothing stored to clear, so meta is left out rather than sent as a clear.
        call_kwargs = svc.update_series.call_args.kwargs
        self.assertIsNone(call_kwargs["meta"])

    @patch("features.calendar.series.build_series_list_form")
    @patch("features.calendar.series.trigger_map_revalidation")
    @patch("features.calendar.series._build_event_type_service")
    @patch("features.calendar.series._build_series_service")
    def test_update_unchecking_auto_preblast_opt_out_clears_it(
        self, mock_build_series, mock_build_et, mock_trigger, mock_list
    ):
        existing = _make_series(id=1, meta={"do_not_send_auto_preblasts": True})
        svc = _make_series_service(by_id=existing)
        mock_build_series.return_value = svc
        mock_build_et.return_value = MagicMock()

        body = self._make_body(series_id=1, selected_options=[])
        handle_series_add(body, MagicMock(), MagicMock(), {}, _make_region_record())

        # An empty dict (not None) so the API clears the stored flag instead of keeping it.
        call_kwargs = svc.update_series.call_args.kwargs
        self.assertEqual(call_kwargs["meta"], {})

    def test_update_stale_form_keeps_flags_it_did_not_toggle(self):
        from features.calendar.series import build_series_add_form

        # The form opens with only the Pax Vault exclusion set.
        svc = _make_series_service(by_id=_make_series(id=1, meta={"exclude_from_pax_vault": True}))
        with (
            patch("features.calendar.series._build_series_service", return_value=svc),
            patch("features.calendar.series._build_location_service"),
            patch("features.calendar.series._build_event_type_service"),
            patch("features.calendar.series._build_event_tag_service"),
            patch("features.calendar.series.build_series_list_form"),
            patch("features.calendar.series.trigger_map_revalidation"),
        ):
            body, client = self._open_edit_form([])

            # Another editor opts out of auto-preblasts before this editor saves with both boxes unchecked.
            svc.get_by_id.return_value = _make_series(
                id=1, meta={"exclude_from_pax_vault": True, "do_not_send_auto_preblasts": True}
            )
            # A rebuild (e.g. changing the AO) keeps the flags from when the form first opened.
            build_series_add_form(body, client, MagicMock(), {}, _make_region_record())
            body["view"]["private_metadata"] = client.views_update.call_args.kwargs["view"]["private_metadata"]
            handle_series_add(body, client, MagicMock(), {}, _make_region_record())

        # The opt-out added after the form opened survives; the exclusion this editor unchecked is cleared.
        self.assertEqual(svc.update_series.call_args.kwargs["meta"], {"do_not_send_auto_preblasts": True})

    def _open_edit_form(self, selected_options):
        from features.calendar.series import build_series_add_form

        body = self._make_body(series_id=1, description="Unrelated change", selected_options=selected_options)
        body["actions"] = [{"action_id": actions.CALENDAR_ADD_SERIES_AO}]
        body["view"]["hash"] = "revision"
        client = MagicMock()
        self.aos.get_ao_by_id.return_value = None
        build_series_add_form(body, client, MagicMock(), {}, _make_region_record())
        body["view"]["private_metadata"] = client.views_update.call_args.kwargs["view"]["private_metadata"]
        return body, client

    def test_update_checking_a_flag_on_new_form_sets_it(self):
        svc = _make_series_service(by_id=_make_series(id=1, meta={}))
        with (
            patch("features.calendar.series._build_series_service", return_value=svc),
            patch("features.calendar.series._build_location_service"),
            patch("features.calendar.series._build_event_type_service"),
            patch("features.calendar.series._build_event_tag_service"),
            patch("features.calendar.series.build_series_list_form"),
            patch("features.calendar.series.trigger_map_revalidation"),
        ):
            body, client = self._open_edit_form(["no_auto_preblasts"])
            handle_series_add(body, client, MagicMock(), {}, _make_region_record())

        self.assertEqual(svc.update_series.call_args.kwargs["meta"], {"do_not_send_auto_preblasts": True})

    def test_update_stale_form_keeps_clear_it_did_not_toggle(self):
        svc = _make_series_service(by_id=_make_series(id=1, meta={"exclude_from_pax_vault": True}))
        with (
            patch("features.calendar.series._build_series_service", return_value=svc),
            patch("features.calendar.series._build_location_service"),
            patch("features.calendar.series._build_event_type_service"),
            patch("features.calendar.series._build_event_tag_service"),
            patch("features.calendar.series.build_series_list_form"),
            patch("features.calendar.series.trigger_map_revalidation"),
        ):
            body, client = self._open_edit_form(["exclude_from_pax_vault"])
            # Another editor clears the exclusion; this editor submits with the box left as it opened.
            svc.get_by_id.return_value = _make_series(id=1, meta={})
            handle_series_add(body, client, MagicMock(), {}, _make_region_record())

        self.assertIsNone(svc.update_series.call_args.kwargs["meta"])


class BuildSeriesServiceTest(unittest.TestCase):
    @patch("features.calendar.series.get_api_series_repository")
    def test_returns_series_service(self, mock_get_repo):
        mock_get_repo.return_value = MagicMock()
        svc = _build_series_service()
        self.assertIsInstance(svc, SeriesService)


if __name__ == "__main__":
    unittest.main()
