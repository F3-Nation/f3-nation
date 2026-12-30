import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

import unittest
from unittest.mock import MagicMock, patch

import pytest

from application.event_type import EventTypeData
from application.event_type.service import EventTypeService
from features.calendar.event_type import (
    CALENDAR_ADD_EVENT_TYPE_ACRONYM,
    CALENDAR_ADD_EVENT_TYPE_CATEGORY,
    CALENDAR_ADD_EVENT_TYPE_LIST,
    CALENDAR_ADD_EVENT_TYPE_NEW,
    EVENT_TYPE_EDIT_DELETE,
    EVENT_TYPE_FORM,
    EventTypeViews,
    _build_event_type_service,
    handle_event_type_add,
    handle_event_type_edit_delete,
    manage_event_types,
)
from infrastructure.api_client.exceptions import F3ApiError


def _make_type(
    id: int = 1,
    name: str = "Bootcamp",
    acronym: str = "BC",
    event_category: str = "first_f",
    org_id: int = 1,
) -> EventTypeData:
    return EventTypeData(id=id, name=name, acronym=acronym, event_category=event_category, specific_org_id=org_id)


class EventTypeServiceTest(unittest.TestCase):
    def _mock_repo(self):
        return MagicMock()

    def test_get_org_specific_event_types(self):
        repo = self._mock_repo()
        repo.get_by_org.return_value = [_make_type()]

        service = EventTypeService(repository=repo)
        result = service.get_org_specific_event_types("1")

        repo.get_by_org.assert_called_once_with(1)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].name, "Bootcamp")

    def test_get_all_event_types_for_org(self):
        repo = self._mock_repo()
        repo.get_all_for_org.return_value = [_make_type(), _make_type(id=2, org_id=None)]

        service = EventTypeService(repository=repo)
        result = service.get_all_event_types_for_org("1")

        repo.get_all_for_org.assert_called_once_with(1)
        self.assertEqual(len(result), 2)

    def test_get_event_type_by_id(self):
        repo = self._mock_repo()
        repo.get_by_id.return_value = _make_type(id=7)

        service = EventTypeService(repository=repo)
        result = service.get_event_type_by_id(7)

        repo.get_by_id.assert_called_once_with(7)
        self.assertEqual(result.id, 7)

    def test_create_org_specific_type(self):
        repo = self._mock_repo()
        service = EventTypeService(repository=repo)
        service.create_org_specific_type("Swim", "SW", "third_f", "2")

        repo.create.assert_called_once_with("Swim", "SW", "third_f", 2)

    def test_update_org_specific_type(self):
        repo = self._mock_repo()
        service = EventTypeService(repository=repo)
        service.update_org_specific_type(5, "Updated", "UP", "second_f")

        repo.update.assert_called_once_with(5, "Updated", "UP", "second_f")

    def test_delete_org_specific_type(self):
        repo = self._mock_repo()
        service = EventTypeService(repository=repo)
        service.delete_org_specific_type(3)

        repo.delete.assert_called_once_with(3)


class EventTypeViewsTest(unittest.TestCase):
    def test_build_add_type_modal_includes_note_and_list(self):
        all_types = [_make_type()]

        form = EventTypeViews.build_add_type_modal(all_types)

        # Note block present (5 blocks: note, name, category, acronym, list)
        self.assertEqual(len(form.blocks), 5)
        list_block = form.get_block(CALENDAR_ADD_EVENT_TYPE_LIST)
        self.assertIsNotNone(list_block)
        self.assertIn("Bootcamp", list_block.text.text)

    def test_build_add_type_modal_category_options_populated(self):
        form = EventTypeViews.build_add_type_modal([])

        category_block = form.get_block(CALENDAR_ADD_EVENT_TYPE_CATEGORY)
        self.assertIsNotNone(category_block)
        self.assertEqual(len(category_block.element.options), 3)
        option_values = [o.value for o in category_block.element.options]
        self.assertIn("first_f", option_values)
        self.assertIn("second_f", option_values)
        self.assertIn("third_f", option_values)

    def test_build_edit_type_modal_removes_note_and_relabels(self):
        event_type = _make_type()
        all_types = [_make_type()]

        form = EventTypeViews.build_edit_type_modal(event_type, all_types)

        # Note block removed (4 blocks: name, category, acronym, list)
        self.assertEqual(len(form.blocks), 4)
        name_block = form.get_block(CALENDAR_ADD_EVENT_TYPE_NEW)
        self.assertIsNotNone(name_block)
        self.assertEqual(name_block.label.text, "Edit Event Type")
        self.assertEqual(name_block.element.initial_value, "Bootcamp")

    def test_build_edit_type_modal_sets_initial_category(self):
        event_type = _make_type(event_category="second_f")
        form = EventTypeViews.build_edit_type_modal(event_type, [])

        category_block = form.get_block(CALENDAR_ADD_EVENT_TYPE_CATEGORY)
        self.assertIsNotNone(category_block)
        self.assertEqual(category_block.element.initial_option.value, "second_f")

    def test_build_type_list_modal_one_row_per_type(self):
        org_types = [_make_type(id=1), _make_type(id=2, name="Ruck", acronym="RK")]

        form = EventTypeViews.build_type_list_modal(org_types)

        # 1 context block + 2 section blocks
        self.assertEqual(len(form.blocks), 3)
        self.assertEqual(form.blocks[1].block_id, f"{EVENT_TYPE_EDIT_DELETE}_1")
        self.assertEqual(form.blocks[2].block_id, f"{EVENT_TYPE_EDIT_DELETE}_2")

    def test_build_type_list_modal_empty(self):
        form = EventTypeViews.build_type_list_modal([])

        # Only context block
        self.assertEqual(len(form.blocks), 1)


class EventTypeHandlersTest(unittest.TestCase):
    # ------------------------------------------------------------------
    # manage_event_types
    # ------------------------------------------------------------------

    @patch("features.calendar.event_type.add_loading_form")
    @patch("features.calendar.event_type.EventTypeViews")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_manage_event_types_add(self, mock_build_service, mock_views_cls, mock_loading):
        body = {"actions": [{"selected_option": {"value": "add"}}], "trigger_id": "t1"}
        client = MagicMock()
        region_record = MagicMock()
        region_record.org_id = "org1"

        mock_service = MagicMock()
        mock_build_service.return_value = mock_service
        mock_loading.return_value = "view123"
        mock_service.get_all_event_types_for_org.return_value = []
        mock_modal = MagicMock()
        mock_views_cls.return_value.build_add_type_modal.return_value = mock_modal

        manage_event_types(body, client, MagicMock(), {}, region_record)

        mock_service.get_all_event_types_for_org.assert_called_once_with("org1")
        mock_views_cls.return_value.build_add_type_modal.assert_called_once_with([])
        mock_modal.update_modal.assert_called_once()

    @patch("features.calendar.event_type.EventTypeViews")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_manage_event_types_edit(self, mock_build_service, mock_views_cls):
        body = {"actions": [{"selected_option": {"value": "edit"}}], "trigger_id": "t1"}
        client = MagicMock()
        region_record = MagicMock()
        region_record.org_id = "org1"

        mock_service = MagicMock()
        mock_build_service.return_value = mock_service
        mock_service.get_org_specific_event_types.return_value = [_make_type()]
        mock_modal = MagicMock()
        mock_views_cls.return_value.build_type_list_modal.return_value = mock_modal

        manage_event_types(body, client, MagicMock(), {}, region_record)

        mock_service.get_org_specific_event_types.assert_called_once_with("org1")
        mock_views_cls.return_value.build_type_list_modal.assert_called_once()
        mock_modal.post_modal.assert_called_once()

    # ------------------------------------------------------------------
    # handle_event_type_add — create
    # ------------------------------------------------------------------

    @patch("features.calendar.event_type.EVENT_TYPE_FORM")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_handle_event_type_add_creates_new(self, mock_build_service, mock_form):
        mock_form.get_selected_values.return_value = {
            CALENDAR_ADD_EVENT_TYPE_NEW: "Bootcamp",
            CALENDAR_ADD_EVENT_TYPE_CATEGORY: "first_f",
            CALENDAR_ADD_EVENT_TYPE_ACRONYM: "BC",
        }
        body = {"view": {"private_metadata": "{}"}}
        region_record = MagicMock()
        region_record.org_id = "org1"

        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        handle_event_type_add(body, MagicMock(), MagicMock(), {}, region_record)

        mock_service.create_org_specific_type.assert_called_once_with("Bootcamp", "BC", "first_f", "org1")
        mock_service.update_org_specific_type.assert_not_called()

    @patch("features.calendar.event_type.EVENT_TYPE_FORM")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_handle_event_type_add_defaults_acronym(self, mock_build_service, mock_form):
        mock_form.get_selected_values.return_value = {
            CALENDAR_ADD_EVENT_TYPE_NEW: "Bootcamp",
            CALENDAR_ADD_EVENT_TYPE_CATEGORY: "first_f",
            CALENDAR_ADD_EVENT_TYPE_ACRONYM: None,
        }
        body = {"view": {"private_metadata": "{}"}}
        region_record = MagicMock()
        region_record.org_id = "org1"

        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        handle_event_type_add(body, MagicMock(), MagicMock(), {}, region_record)

        mock_service.create_org_specific_type.assert_called_once_with("Bootcamp", "Bo", "first_f", "org1")

    # ------------------------------------------------------------------
    # handle_event_type_add — update
    # ------------------------------------------------------------------

    @patch("features.calendar.event_type.EVENT_TYPE_FORM")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_handle_event_type_add_updates_existing(self, mock_build_service, mock_form):
        mock_form.get_selected_values.return_value = {
            CALENDAR_ADD_EVENT_TYPE_NEW: "Updated",
            CALENDAR_ADD_EVENT_TYPE_CATEGORY: "second_f",
            CALENDAR_ADD_EVENT_TYPE_ACRONYM: "UP",
        }
        body = {"view": {"private_metadata": '{"edit_event_type_id": 42}'}}
        region_record = MagicMock()

        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        handle_event_type_add(body, MagicMock(), MagicMock(), {}, region_record)

        mock_service.update_org_specific_type.assert_called_once_with(42, "Updated", "UP", "second_f")
        mock_service.create_org_specific_type.assert_not_called()

    # ------------------------------------------------------------------
    # handle_event_type_edit_delete — edit
    # ------------------------------------------------------------------

    @patch("features.calendar.event_type.add_loading_form")
    @patch("features.calendar.event_type.EventTypeViews")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_handle_edit_delete_opens_edit_modal(self, mock_build_service, mock_views_cls, mock_loading):
        body = {
            "actions": [
                {
                    "action_id": f"{EVENT_TYPE_EDIT_DELETE}_1",
                    "selected_option": {"value": "Edit"},
                }
            ]
        }
        client = MagicMock()
        region_record = MagicMock()
        region_record.org_id = "org1"

        mock_service = MagicMock()
        mock_build_service.return_value = mock_service
        event_type = _make_type(id=1)
        mock_service.get_all_event_types_for_org.return_value = [event_type]
        mock_loading.return_value = "view456"
        mock_modal = MagicMock()
        mock_views_cls.return_value.build_edit_type_modal.return_value = mock_modal

        handle_event_type_edit_delete(body, client, MagicMock(), {}, region_record)

        mock_views_cls.return_value.build_edit_type_modal.assert_called_once_with(event_type, [event_type])
        mock_modal.update_modal.assert_called_once()

    @patch("features.calendar.event_type._build_event_type_service")
    def test_handle_edit_delete_deletes_type(self, mock_build_service):
        body = {
            "actions": [
                {
                    "action_id": f"{EVENT_TYPE_EDIT_DELETE}_7",
                    "selected_option": {"value": "Delete"},
                }
            ]
        }
        region_record = MagicMock()

        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        handle_event_type_edit_delete(body, MagicMock(), MagicMock(), {}, region_record)

        mock_service.delete_org_specific_type.assert_called_once_with(7)

    @patch("features.calendar.event_type._build_event_type_service")
    def test_handle_edit_delete_returns_early_on_missing_id(self, mock_build_service):
        body = {
            "actions": [
                {
                    "action_id": "",
                    "selected_option": {"value": "Delete"},
                }
            ]
        }
        region_record = MagicMock()
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        handle_event_type_edit_delete(body, MagicMock(), MagicMock(), {}, region_record)

        mock_service.delete_org_specific_type.assert_not_called()


def _submission_body(name=None, category=None, acronym=None, metadata="{}") -> dict:
    """A raw view_submission payload shaped like Slack's ``view.state.values``."""
    category_state: dict = {"type": "static_select", "selected_option": None}
    if category is not None:
        category_state["selected_option"] = {"value": category}
    return {
        "user": {"id": "U123"},
        "view": {
            "id": "V123",
            "private_metadata": metadata,
            "state": {
                "values": {
                    CALENDAR_ADD_EVENT_TYPE_NEW: {
                        CALENDAR_ADD_EVENT_TYPE_NEW: {"type": "plain_text_input", "value": name}
                    },
                    CALENDAR_ADD_EVENT_TYPE_CATEGORY: {CALENDAR_ADD_EVENT_TYPE_CATEGORY: category_state},
                    CALENDAR_ADD_EVENT_TYPE_ACRONYM: {
                        CALENDAR_ADD_EVENT_TYPE_ACRONYM: {"type": "plain_text_input", "value": acronym}
                    },
                }
            },
        },
    }


class EventTypeOptionalFieldsTest(unittest.TestCase):
    """Issue 1893: the form labelled name and category optional, then silently dropped the submission."""

    def _block(self, block_id: str):
        return next(b for b in EVENT_TYPE_FORM.blocks if getattr(b, "block_id", None) == block_id)

    def test_name_and_category_are_required_in_the_form(self):
        self.assertFalse(self._block(CALENDAR_ADD_EVENT_TYPE_NEW).optional)
        self.assertFalse(self._block(CALENDAR_ADD_EVENT_TYPE_CATEGORY).optional)

    def test_acronym_stays_optional(self):
        self.assertTrue(self._block(CALENDAR_ADD_EVENT_TYPE_ACRONYM).optional)

    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_create_with_only_name_and_category_saves(self, mock_build_service, mock_bot_log):
        region_record = MagicMock()
        region_record.org_id = 7

        handle_event_type_add(
            _submission_body(name="Bootcamp", category="first_f"), MagicMock(), MagicMock(), {}, region_record
        )

        mock_build_service.return_value.create_org_specific_type.assert_called_once_with("Bootcamp", "Bo", "first_f", 7)

    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_padded_name_is_trimmed_before_the_default_acronym(self, mock_build_service, mock_bot_log):
        """Dropping the strip() saves the spaces and the acronym becomes two spaces."""
        region_record = MagicMock()
        region_record.org_id = 7

        handle_event_type_add(
            _submission_body(name="  Bootcamp  ", category="first_f"), MagicMock(), MagicMock(), {}, region_record
        )

        mock_build_service.return_value.create_org_specific_type.assert_called_once_with("Bootcamp", "Bo", "first_f", 7)

    @patch("features.calendar.event_type.send_error_response")
    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_create_missing_category_tells_the_admin(self, mock_build_service, mock_bot_log, mock_send_error):
        body = _submission_body(name="Bootcamp", category=None)
        client = MagicMock()

        handle_event_type_add(body, client, MagicMock(), {}, MagicMock())

        mock_build_service.return_value.create_org_specific_type.assert_not_called()
        mock_bot_log.assert_not_called()
        mock_send_error.assert_called_once()
        self.assertIn("category", mock_send_error.call_args.kwargs["error"].lower())

    @patch("features.calendar.event_type.send_error_response")
    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_create_missing_name_tells_the_admin(self, mock_build_service, mock_bot_log, mock_send_error):
        handle_event_type_add(
            _submission_body(name="  ", category="first_f"), MagicMock(), MagicMock(), {}, MagicMock()
        )

        mock_build_service.return_value.create_org_specific_type.assert_not_called()
        mock_send_error.assert_called_once()
        self.assertIn("name", mock_send_error.call_args.kwargs["error"].lower())

    @patch("features.calendar.event_type.send_error_response")
    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_edit_with_cleared_name_tells_the_admin_instead_of_sending_blank(
        self, mock_build_service, mock_bot_log, mock_send_error
    ):
        body = _submission_body(name=None, category="first_f", acronym="BC", metadata='{"edit_event_type_id": 42}')

        handle_event_type_add(body, MagicMock(), MagicMock(), {}, MagicMock())

        mock_build_service.return_value.update_org_specific_type.assert_not_called()
        mock_bot_log.assert_not_called()
        mock_send_error.assert_called_once()
        self.assertEqual(mock_send_error.call_args.kwargs["error"], "The event type wasn't saved: a name is required.")

    @patch("features.calendar.event_type.send_error_response")
    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_create_missing_both_names_both_fields(self, mock_build_service, mock_bot_log, mock_send_error):
        handle_event_type_add(_submission_body(), MagicMock(), MagicMock(), {}, MagicMock())

        mock_build_service.return_value.create_org_specific_type.assert_not_called()
        mock_bot_log.assert_not_called()
        self.assertEqual(
            mock_send_error.call_args.kwargs["error"],
            "The event type wasn't saved: a name and a category are required.",
        )

    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_edit_with_cleared_acronym_uses_the_default(self, mock_build_service, mock_bot_log):
        body = _submission_body(name="Ruck", category="second_f", acronym=None, metadata='{"edit_event_type_id": 42}')

        handle_event_type_add(body, MagicMock(), MagicMock(), {}, MagicMock())

        mock_build_service.return_value.update_org_specific_type.assert_called_once_with(42, "Ruck", "Ru", "second_f")

    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_api_failure_propagates_so_the_admin_sees_it(self, mock_build_service, mock_bot_log):
        mock_build_service.return_value.create_org_specific_type.side_effect = F3ApiError(400, "bad")

        with self.assertRaises(F3ApiError):
            handle_event_type_add(
                _submission_body(name="Ruck", category="second_f"), MagicMock(), MagicMock(), {}, MagicMock()
            )

        mock_bot_log.assert_not_called()


class EventTypeAcronymUniqueTest(unittest.TestCase):
    """The form says acronyms must be unique; the save path refuses one another type already shows."""

    def _service(self, mock_build_service, types):
        mock_build_service.return_value.get_all_event_types_for_org.return_value = types
        return mock_build_service.return_value

    @patch("features.calendar.event_type.send_error_response")
    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_edit_with_cleared_acronym_saves_a_free_default_when_the_first_two_letters_are_taken(
        self, mock_build_service, mock_bot_log, mock_send_error
    ):
        service = self._service(
            mock_build_service,
            [_make_type(id=42, name="Ruck", acronym="RK"), _make_type(id=9, name="Run", acronym="Ru")],
        )
        body = _submission_body(name="Ruck", category="second_f", acronym=None, metadata='{"edit_event_type_id": 42}')

        handle_event_type_add(body, MagicMock(), MagicMock(), {}, MagicMock())

        service.update_org_specific_type.assert_called_once_with(42, "Ruck", "Rc", "second_f")
        mock_send_error.assert_not_called()

    @patch("features.calendar.event_type.send_error_response")
    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_create_with_blank_acronym_skips_taken_pairs_ignoring_case(
        self, mock_build_service, mock_bot_log, mock_send_error
    ):
        service = self._service(
            mock_build_service,
            [_make_type(id=9, name="Run", acronym="RU"), _make_type(id=10, name="Rucksack", acronym="rc", org_id=None)],
        )
        region_record = MagicMock()
        region_record.org_id = 7

        handle_event_type_add(
            _submission_body(name="Ruck", category="second_f"), MagicMock(), MagicMock(), {}, region_record
        )

        service.create_org_specific_type.assert_called_once_with("Ruck", "Rk", "second_f", 7)
        mock_send_error.assert_not_called()

    @patch("features.calendar.event_type.send_error_response")
    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_create_with_blank_acronym_still_saves_when_every_pair_is_taken(
        self, mock_build_service, mock_bot_log, mock_send_error
    ):
        service = self._service(
            mock_build_service,
            [
                _make_type(id=9, name="Run", acronym="Ru"),
                _make_type(id=10, name="Recess", acronym="Rc"),
                _make_type(id=11, name="Rock", acronym="Rk"),
            ],
        )
        region_record = MagicMock()
        region_record.org_id = 7

        handle_event_type_add(
            _submission_body(name="Ruck", category="second_f"), MagicMock(), MagicMock(), {}, region_record
        )

        service.create_org_specific_type.assert_called_once_with("Ruck", "Ru", "second_f", 7)
        mock_send_error.assert_not_called()
        mock_bot_log.assert_called_once()

    @patch("features.calendar.event_type.send_error_response")
    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_create_refuses_a_typed_acronym_in_use_ignoring_case(
        self, mock_build_service, mock_bot_log, mock_send_error
    ):
        service = self._service(mock_build_service, [_make_type(id=1, name="Bootcamp", acronym="BC", org_id=None)])

        handle_event_type_add(
            _submission_body(name="Beach Club", category="first_f", acronym="bc"),
            MagicMock(),
            MagicMock(),
            {},
            MagicMock(),
        )

        service.create_org_specific_type.assert_not_called()
        mock_send_error.assert_called_once()
        self.assertIn("Bootcamp", mock_send_error.call_args.kwargs["error"])

    @patch("features.calendar.event_type.send_error_response")
    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_create_with_unique_acronym_saves(self, mock_build_service, mock_bot_log, mock_send_error):
        service = self._service(mock_build_service, [_make_type(id=1, name="Bootcamp", acronym="BC")])
        region_record = MagicMock()
        region_record.org_id = 7

        handle_event_type_add(
            _submission_body(name="Ruck", category="second_f"), MagicMock(), MagicMock(), {}, region_record
        )

        service.get_all_event_types_for_org.assert_called_once_with(7)
        service.create_org_specific_type.assert_called_once_with("Ruck", "Ru", "second_f", 7)
        mock_send_error.assert_not_called()

    @patch("features.calendar.event_type.send_error_response")
    @patch("features.calendar.event_type.post_bot_log")
    @patch("features.calendar.event_type._build_event_type_service")
    def test_edit_keeping_its_own_acronym_saves_even_with_an_older_duplicate(
        self, mock_build_service, mock_bot_log, mock_send_error
    ):
        service = self._service(
            mock_build_service,
            [_make_type(id=42, name="Ruck", acronym="Ru"), _make_type(id=9, name="Run", acronym="Ru")],
        )
        body = _submission_body(
            name="Ruck Club", category="second_f", acronym="Ru", metadata='{"edit_event_type_id": 42}'
        )

        handle_event_type_add(body, MagicMock(), MagicMock(), {}, MagicMock())

        service.update_org_specific_type.assert_called_once_with(42, "Ruck Club", "Ru", "second_f")
        mock_send_error.assert_not_called()


@pytest.mark.parametrize("action", ["created", "edited", "deleted"])
def test_the_log_message_shows_the_event_type_as_plain_text(action):
    with (
        patch("features.calendar.event_type.post_bot_log") as bot_log,
        patch("features.calendar.event_type._build_event_type_service") as build_service,
    ):
        service = build_service.return_value
        service.get_all_event_types_for_org.return_value = [_make_type(id=42, name="<!channel>")]
        if action == "deleted":
            body = {
                "user": {"id": "U123"},
                "actions": [{"action_id": f"{EVENT_TYPE_EDIT_DELETE}_42", "selected_option": {"value": "Delete"}}],
            }
            handle_event_type_edit_delete(body, MagicMock(), MagicMock(), {}, MagicMock())
        else:
            metadata = '{"edit_event_type_id": 42}' if action == "edited" else "{}"
            body = _submission_body(name="<!channel>", category="first_f", acronym="CH", metadata=metadata)
            handle_event_type_add(body, MagicMock(), MagicMock(), {}, MagicMock())

    assert f"Event type {action}: &lt;!channel&gt; by <@U123>" in bot_log.call_args.kwargs["text"]


class BuildEventTypeServiceTest(unittest.TestCase):
    @patch("features.calendar.event_type.get_api_event_type_repository")
    @patch("features.calendar.event_type.EventTypeService")
    def test_uses_api_repository(self, mock_svc_cls, mock_get_repo):
        result = _build_event_type_service()

        mock_get_repo.assert_called_once_with()
        mock_svc_cls.assert_called_once_with(repository=mock_get_repo.return_value)
        self.assertEqual(result, mock_svc_cls.return_value)


if __name__ == "__main__":
    unittest.main()
