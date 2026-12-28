import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from application.position import PositionData, PositionWithAssignmentsData, UserAssignmentData
from application.position.service import PositionService
from features.positions import (
    FORM_OUT_OF_DATE,
    PositionViews,
    _build_position_service,
    build_config_slt_form,
    build_new_position_form,
    build_position_list_form,
    handle_config_slt_post,
    handle_edit_position_post,
    handle_new_position_post,
    handle_position_edit_delete,
)
from tests.modal_assertions import assert_edit_delete_selector
from utilities.builders import NOT_REGION_ADMIN
from utilities.helper_functions import opened_with_metadata
from utilities.slack import actions

# ---------------------------------------------------------------------------
# Test fixtures
# ---------------------------------------------------------------------------


def _make_position(id=1, name="President", org_id=10, description="Top leader", is_active=True):
    return PositionData(id=id, name=name, description=description, org_id=org_id, is_active=is_active)


def _make_position_with_users(id=1, name="President", users=None):
    return PositionWithAssignmentsData(
        id=id,
        name=name,
        description="Role description",
        org_id=10,
        is_active=True,
        users=users or [],
    )


def _make_region_record(org_id=10, team_id="T123"):
    record = MagicMock()
    record.org_id = org_id
    record.team_id = team_id
    return record


# ---------------------------------------------------------------------------
# PositionService tests
# ---------------------------------------------------------------------------


class PositionServiceTest(unittest.TestCase):
    def _mock_repo(self):
        return MagicMock()

    def test_get_org_positions_coerces_string_org_id(self):
        repo = self._mock_repo()
        repo.get_by_org.return_value = [_make_position()]
        service = PositionService(repository=repo)

        result = service.get_org_positions("10")

        repo.get_by_org.assert_called_once_with(10)
        self.assertEqual(len(result), 1)

    def test_get_positions_with_assignments_passes_both_ids(self):
        repo = self._mock_repo()
        repo.get_assignments.return_value = []
        service = PositionService(repository=repo)

        service.get_positions_with_assignments("5", "10")

        repo.get_assignments.assert_called_once_with(5, 10)

    def test_create_position(self):
        repo = self._mock_repo()
        repo.create.return_value = _make_position(id=99)
        service = PositionService(repository=repo)

        result = service.create_position("VP", "Vice President", "10", "region")

        repo.create.assert_called_once_with("VP", "Vice President", 10, "region")
        self.assertEqual(result.id, 99)

    def test_update_position(self):
        repo = self._mock_repo()
        service = PositionService(repository=repo)

        service.update_position(3, "New Name", "New Desc")

        repo.update.assert_called_once_with(3, "New Name", "New Desc")

    def test_delete_position(self):
        repo = self._mock_repo()
        service = PositionService(repository=repo)

        service.delete_position(5)

        repo.delete.assert_called_once_with(5)

    def test_update_org_assignments_coerces_org_id(self):
        repo = self._mock_repo()
        service = PositionService(repository=repo)
        assignments = [{"positionId": 1, "userIds": [42]}]

        service.update_org_assignments("10", assignments)

        repo.update_all_assignments.assert_called_once_with(10, assignments)


# ---------------------------------------------------------------------------
# PositionViews tests
# ---------------------------------------------------------------------------


class PositionViewsBuildSltModalTest(unittest.TestCase):
    def _make_ao(self, id=20, name="Alpha AO"):
        ao = MagicMock()
        ao.id = id
        ao.name = name
        return ao

    def test_build_slt_modal_includes_level_selector(self):
        form = PositionViews.build_slt_modal(
            position_assignments=[],
            aos=[self._make_ao()],
            org_id=10,
            region_org_id=10,
            user_id_to_slack_id={},
        )
        # first block is the level selector
        self.assertEqual(form.blocks[0].action, "slt-level-select")

    def test_build_slt_modal_maps_user_ids_to_slack_ids(self):
        user = UserAssignmentData(user_id=42, f3_name="Dredd")
        position = _make_position_with_users(id=1, users=[user])
        form = PositionViews.build_slt_modal(
            position_assignments=[position],
            aos=[],
            org_id=10,
            region_org_id=10,
            user_id_to_slack_id={42: "USLACK1"},
        )
        # second block should be the position block with initial_value set
        position_block = form.blocks[1]
        self.assertEqual(position_block.element.initial_value, ["USLACK1"])

    def test_build_slt_modal_skips_unmapped_user_ids(self):
        user = UserAssignmentData(user_id=999, f3_name="Ghost")
        position = _make_position_with_users(id=1, users=[user])
        form = PositionViews.build_slt_modal(
            position_assignments=[position],
            aos=[],
            org_id=10,
            region_org_id=10,
            user_id_to_slack_id={},  # 999 not mapped
        )
        position_block = form.blocks[1]
        # initial_value should not be set when no mapped users
        self.assertFalse(hasattr(position_block.element, "initial_value") and position_block.element.initial_value)

    def test_build_slt_modal_shows_region_initial_when_org_matches(self):
        form = PositionViews.build_slt_modal(
            position_assignments=[],
            aos=[],
            org_id=10,
            region_org_id=10,
            user_id_to_slack_id={},
        )
        level_block = form.blocks[0]
        self.assertEqual(level_block.element.initial_value, "0")

    def test_build_slt_modal_shows_ao_initial_when_org_differs(self):
        form = PositionViews.build_slt_modal(
            position_assignments=[],
            aos=[],
            org_id=20,
            region_org_id=10,
            user_id_to_slack_id={},
        )
        level_block = form.blocks[0]
        self.assertEqual(level_block.element.initial_value, "20")


class PositionViewsBuildListModalTest(unittest.TestCase):
    @patch("features.positions._build_position_service")
    def test_position_list_emits_confirmation_on_open_and_update(self, mock_build_service):
        mock_build_service.return_value.get_org_positions.return_value = [_make_position(id=5, name="President")]
        for update_view_id in (None, "V_POSITIONS"):
            with self.subTest(update_view_id=update_view_id):
                client = MagicMock()
                build_position_list_form(
                    {"trigger_id": "T_TRIGGER"},
                    client,
                    MagicMock(),
                    {},
                    _make_region_record(),
                    update_view_id=update_view_id,
                )
                if update_view_id:
                    client.views_update.assert_called_once()
                    client.views_push.assert_not_called()
                    self.assertEqual(client.views_update.call_args.kwargs["view_id"], update_view_id)
                    view = client.views_update.call_args.kwargs["view"]
                else:
                    client.views_push.assert_called_once()
                    client.views_update.assert_not_called()
                    self.assertEqual(client.views_push.call_args.kwargs["trigger_id"], "T_TRIGGER")
                    view = client.views_push.call_args.kwargs["view"]

                selector = assert_edit_delete_selector(
                    self,
                    view,
                    callback_id=actions.EDIT_DELETE_POSITION_CALLBACK_ID,
                    action_id=f"{actions.POSITION_EDIT_DELETE}_5",
                    label="President",
                )
                self.assertEqual(
                    selector["confirm"],
                    {
                        "title": {"type": "plain_text", "text": "Are you sure?"},
                        "text": {
                            "type": "plain_text",
                            "text": ("Are you sure you want to edit / delete this Position? This cannot be undone."),
                        },
                        "confirm": {"type": "plain_text", "text": "Yes, I am sure"},
                        "deny": {"type": "plain_text", "text": "Whups, never mind"},
                    },
                )

    def test_build_position_list_modal_shows_empty_message(self):
        form = PositionViews.build_position_list_modal([])
        # first block is context, second is the "no positions" message
        self.assertEqual(len(form.blocks), 2)

    def test_build_position_list_modal_shows_positions(self):
        positions = [_make_position(id=1, name="Alpha"), _make_position(id=2, name="Beta")]
        form = PositionViews.build_position_list_modal(positions)
        # context block + 2 position blocks
        self.assertEqual(len(form.blocks), 3)


# ---------------------------------------------------------------------------
# Handler tests
# ---------------------------------------------------------------------------


class BuildConfigSltFormTest(unittest.TestCase):
    @patch("features.positions._build_position_service")
    @patch("features.positions._build_ao_service")
    @patch("features.positions.get_linked_user_ids", return_value={})
    @patch("features.positions.PositionViews.build_slt_modal")
    def test_build_config_slt_form_posts_modal(
        self, mock_build_modal, mock_linked_user_ids, mock_build_ao_service, mock_build_service
    ):
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service
        mock_service.get_positions_with_assignments.return_value = []
        mock_ao_service = MagicMock()
        mock_build_ao_service.return_value = mock_ao_service
        mock_ao_service.get_region_aos.return_value = []
        mock_build_modal.return_value = MagicMock()

        body = {"trigger_id": "T1"}
        client = MagicMock()
        region_record = _make_region_record()

        build_config_slt_form(body, client, MagicMock(), {}, region_record)

        mock_service.get_positions_with_assignments.assert_called_once_with(region_record.org_id, region_record.org_id)
        mock_build_modal.return_value.post_modal.assert_called_once()

    @patch("features.positions._build_position_service")
    @patch("features.positions._build_ao_service")
    @patch("features.positions.get_linked_user_ids", return_value={})
    @patch("features.positions.PositionViews.build_slt_modal")
    def test_build_config_slt_form_updates_on_level_change(
        self, mock_build_modal, mock_linked_user_ids, mock_build_ao_service, mock_build_service
    ):
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service
        mock_service.get_positions_with_assignments.return_value = []
        mock_ao_service = MagicMock()
        mock_build_ao_service.return_value = mock_ao_service
        mock_ao_service.get_region_aos.return_value = []
        mock_build_modal.return_value = MagicMock()

        body = {
            "actions": [{"action_id": "slt-level-select", "selected_option": {"value": "20"}}],
            "view": {"id": "V1"},
        }
        region_record = _make_region_record()

        build_config_slt_form(body, MagicMock(), MagicMock(), {}, region_record)

        mock_service.get_positions_with_assignments.assert_called_once_with(20, region_record.org_id)
        mock_build_modal.return_value.update_modal.assert_called_once()


@patch("features.positions.get_linked_user_ids", new=MagicMock(return_value={}))
@patch("features.positions.confirm_region_admin", new=MagicMock(return_value=True))
class HandleConfigSltPostTest(unittest.TestCase):
    @patch("features.positions._build_position_service")
    @patch("features.positions.get_user")
    def test_handle_config_slt_post_calls_update_assignments(self, mock_get_user, mock_build_service):
        mock_slack_user = MagicMock()
        mock_slack_user.user_id = 42
        mock_get_user.return_value = mock_slack_user

        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        values = {"slt-select1_10": {"slt-select1_10": {"selected_users": ["USLACK1"]}}}
        body = {"view": {"private_metadata": opened_with_metadata([]), "state": {"values": values}}}
        region_record = _make_region_record(org_id=10)

        handle_config_slt_post(body, MagicMock(), MagicMock(), {}, region_record)

        mock_service.update_org_assignments.assert_called_once_with(
            org_id=10,
            assignments=[{"positionId": 1, "userIds": [42]}],
        )

    @patch("features.positions._build_position_service")
    @patch("features.positions.get_user")
    def test_handle_config_slt_post_maps_zero_org_to_region(self, mock_get_user, mock_build_service):
        mock_get_user.return_value = MagicMock(user_id=99)
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        # org_id=0 should be replaced with region_record.org_id
        values = {"slt-select2_0": {"slt-select2_0": {"selected_users": ["U1"]}}}
        body = {"view": {"private_metadata": opened_with_metadata([]), "state": {"values": values}}}
        region_record = _make_region_record(org_id=10)

        handle_config_slt_post(body, MagicMock(), MagicMock(), {}, region_record)

        call_args = mock_service.update_org_assignments.call_args
        self.assertEqual(call_args.kwargs["org_id"], 10)


class SltFormHoldersTest(unittest.TestCase):
    """Open the SLT form and save it, with the Slack links and the current holders each test sets."""

    PRESIDENT, TREASURER = 1, 2
    EDITOR = {"id": "U_EDITOR"}

    def setUp(self):
        self.links = {"U_ALPHA": 100, "U_BRAVO": 200}
        self.editor_user_id = self.admin_user_id = 900
        self.holders = {self.PRESIDENT: [100], self.TREASURER: [200]}
        self.resolved = {}
        self.service = MagicMock()
        self.service.get_positions_with_assignments.side_effect = lambda *_args: [
            _make_position_with_users(id=position_id, users=[UserAssignmentData(user_id=u) for u in user_ids])
            for position_id, user_ids in self.holders.items()
        ]
        for target, replacement in (
            ("features.positions._build_position_service", lambda: self.service),
            ("features.positions._build_ao_service", MagicMock()),
            ("features.positions.get_linked_user_ids", lambda _team_id: dict(self.links)),
            ("features.positions.get_user", self._resolve),
            ("utilities.builders.get_admin_users", self._get_admin_users),
        ):
            patcher = patch(target, replacement)
            patcher.start()
            self.addCleanup(patcher.stop)

    def _get_admin_users(self, _org_id, slack_team_id):
        accounts = {self.editor_user_id: SimpleNamespace(slack_id=self.EDITOR["id"])}
        return [(SimpleNamespace(id=self.admin_user_id), accounts.get(self.admin_user_id))]

    def _resolve(self, slack_user_id, *_args):
        return SimpleNamespace(user_id=self.resolved[slack_user_id])

    def _open(self):
        client = MagicMock()
        build_config_slt_form({"trigger_id": "T1"}, client, MagicMock(), {}, _make_region_record())
        view = client.views_push.call_args.kwargs["view"]
        self.metadata = view["private_metadata"]
        blocks = {b.get("block_id"): b for b in view["blocks"]}
        return {
            position_id: blocks[f"{actions.SLT_SELECT}{position_id}_10"]["element"].get("initial_users", [])
            for position_id in self.holders
        }

    def _submit(self, selected):
        keys = {position_id: f"{actions.SLT_SELECT}{position_id}_10" for position_id in selected}
        values = {keys[position_id]: {keys[position_id]: {"selected_users": u}} for position_id, u in selected.items()}
        body = {"user": self.EDITOR, "view": {"private_metadata": self.metadata, "state": {"values": values}}}
        self.client, self.logger = MagicMock(), MagicMock()
        with patch("features.positions.send_error_response") as self.send_error:
            handle_config_slt_post(body, self.client, self.logger, {}, _make_region_record())

    def _save(self, selected):
        self._submit(selected)
        self.send_error.assert_not_called()
        call = self.service.update_org_assignments.call_args.kwargs
        self.assertEqual(call["org_id"], 10)
        return {a["positionId"]: a["userIds"] for a in call["assignments"]}

    def _assert_refused(self, selected):
        self._submit(selected)
        self.service.update_org_assignments.assert_not_called()
        self.assertEqual(self.send_error.call_args.args[2], FORM_OUT_OF_DATE)
        self.logger.warning.assert_called_once_with("slackbot.positions.save_refused reason=form_out_of_date")

    def _assert_told_not_an_admin(self, client, logger):
        self.assertEqual(client.chat_postMessage.call_args.kwargs["channel"], self.EDITOR["id"])
        self.assertEqual(client.chat_postMessage.call_args.kwargs["text"], NOT_REGION_ADMIN)
        logger.warning.assert_called_once_with("slackbot.settings.save_refused reason=not_region_admin")

    def test_refuses_a_save_after_the_editor_was_relinked_to_someone_who_is_not_an_admin(self):
        shown = self._open()
        self.editor_user_id = 901

        self._submit(shown)

        self._assert_told_not_an_admin(self.client, self.logger)
        self.service.update_org_assignments.assert_not_called()

    def test_refuses_to_add_edit_or_delete_a_position_after_the_editor_was_relinked(self):
        view = {"id": "V1", "previous_view_id": "V_SLT", "private_metadata": '{"position_id": 1}', "blocks": []}
        delete = [{"action_id": "edit_1", "selected_option": {"value": "Delete"}}]
        self.editor_user_id = 901
        for handler, write in (
            (handle_new_position_post, self.service.create_position),
            (handle_edit_position_post, self.service.update_position),
            (handle_position_edit_delete, self.service.delete_position),
        ):
            with self.subTest(handler=handler.__name__):
                body = {"user": self.EDITOR, "view": {**view, "state": {"values": {}}}, "actions": delete}
                client, logger = MagicMock(), MagicMock()
                handler(body, client, logger, {}, _make_region_record())

                self._assert_told_not_an_admin(client, logger)
                write.assert_not_called()
                client.views_update.assert_not_called()

    def test_shows_and_keeps_a_relinked_holder_whose_cached_link_is_outdated(self):
        self.links["U_ALPHA"] = 101
        self.holders[self.PRESIDENT] = [101]
        self.resolved["U_ALPHA"] = 100

        shown = self._open()

        self.assertEqual(shown, {self.PRESIDENT: ["U_ALPHA"], self.TREASURER: ["U_BRAVO"]})
        self.assertEqual(self._save(shown), self.holders)

    def test_saving_keeps_a_holder_with_no_slack_account_in_the_workspace(self):
        self.holders[self.PRESIDENT] = [100, 999]

        shown = self._open()

        self.assertEqual(shown[self.PRESIDENT], ["U_ALPHA"])
        self.assertEqual(self._save(shown), self.holders)

    def test_an_admin_can_still_replace_the_holders_the_form_shows(self):
        self.holders[self.PRESIDENT] = [100, 999]
        self._open()

        saved = self._save({self.PRESIDENT: ["U_BRAVO"], self.TREASURER: []})

        self.assertEqual(saved, {self.PRESIDENT: [200, 999], self.TREASURER: []})

    def test_a_kept_holder_who_is_also_selected_is_saved_once(self):
        self.holders[self.PRESIDENT] = [999]
        self.resolved["U_NEW"] = 999
        self._open()

        saved = self._save({self.PRESIDENT: ["U_NEW"], self.TREASURER: ["U_BRAVO"]})

        self.assertEqual(saved, self.holders)

    def test_refuses_a_save_after_a_holder_was_relinked_while_the_form_was_open(self):
        for selected in (["U_ALPHA"], []):
            with self.subTest(selected=selected):
                self.links["U_ALPHA"] = 100
                self._open()
                self.links["U_ALPHA"] = 101

                self._assert_refused({self.PRESIDENT: selected, self.TREASURER: ["U_BRAVO"]})

    def test_refuses_a_save_after_a_holder_was_relinked_to_another_holder(self):
        self.holders[self.PRESIDENT] = [100, 200]
        self._open()
        self.links["U_ALPHA"] = 200

        self._assert_refused({self.PRESIDENT: ["U_BRAVO"], self.TREASURER: ["U_BRAVO"]})

    def test_refuses_a_save_after_a_holder_was_relinked_and_the_position_moved_with_them(self):
        self._open()
        self.links["U_ALPHA"] = 101
        self.holders[self.PRESIDENT] = [101]

        self._assert_refused({self.PRESIDENT: [], self.TREASURER: ["U_BRAVO"]})

    def test_refuses_a_save_after_two_holders_swapped_slack_accounts(self):
        self.holders[self.PRESIDENT] = [100, 200]
        self._open()
        self.links = {"U_ALPHA": 200, "U_BRAVO": 100}

        self._assert_refused({self.PRESIDENT: ["U_BRAVO"], self.TREASURER: ["U_BRAVO"]})

    def test_refuses_a_save_after_two_holders_swapped_positions(self):
        shown = self._open()
        self.holders = {self.PRESIDENT: [200], self.TREASURER: [100]}

        self._assert_refused(shown)

    def test_refuses_a_form_that_does_not_record_who_it_showed(self):
        shown = self._open()
        self.metadata = ""

        self._assert_refused(shown)

    def _slt_view(self, org_id):
        level = {actions.SLT_LEVEL_SELECT: {"selected_option": {"value": str(org_id)}}}
        return {"private_metadata": self.metadata, "state": {"values": {actions.SLT_LEVEL_SELECT: level}}}

    def _submit_child(self, handler, client, view):
        """Submit a form opened from the SLT form, and return the SLT form as it is refreshed underneath."""
        child = {**view, "previous_view_id": "V_SLT", "state": {"values": {}}}
        handler({"user": self.EDITOR, "view": child}, client, MagicMock(), {}, _make_region_record())
        call = client.views_update.call_args.kwargs
        self.assertEqual(call["view_id"], "V_SLT")
        self.metadata = call["view"]["private_metadata"]
        return call["view"]

    def _add_position(self, org_id=0):
        client = MagicMock()
        body = {"trigger_id": "T1", "view": self._slt_view(org_id)}
        build_new_position_form(body, client, MagicMock(), {}, _make_region_record())
        return self._submit_child(handle_new_position_post, client, client.views_push.call_args.kwargs["view"])

    def _edit_position(self, org_id=0):
        """Delete one position from the list and edit another."""
        client = MagicMock()
        self.service.get_org_positions.return_value = [_make_position()]
        self.service.get_by_id.return_value = _make_position()
        body = {"trigger_id": "T1", "view": self._slt_view(org_id)}
        build_position_list_form(body, client, MagicMock(), {}, _make_region_record())
        view = client.views_push.call_args.kwargs["view"]
        for action in ("Delete", "Edit"):
            selected = {"action_id": "edit_1", "selected_option": {"value": action}}
            body = {"user": self.EDITOR, "view": {**view, "id": "V_LIST"}, "actions": [selected]}
            handle_position_edit_delete(body, client, MagicMock(), {}, _make_region_record())
            view = client.views_update.call_args.kwargs["view"]
        return self._submit_child(handle_edit_position_post, client, view)

    def test_adding_or_editing_a_position_keeps_the_record_of_who_the_form_opened_with(self):
        for change_position in (self._add_position, self._edit_position):
            for relinked in (False, True):
                with self.subTest(change_position=change_position.__name__, relinked=relinked):
                    self.service.update_org_assignments.reset_mock()
                    self.links["U_ALPHA"] = 100
                    shown = self._open()
                    self.links["U_ALPHA"] = 101 if relinked else 100
                    change_position()

                    if relinked:
                        self._assert_refused(shown)
                    else:
                        self.assertEqual(self._save(shown), self.holders)

    def test_adding_or_editing_a_position_does_not_give_a_form_the_record_it_lacks(self):
        for change_position in (self._add_position, self._edit_position):
            with self.subTest(change_position=change_position.__name__):
                shown = self._open()
                self.metadata = ""
                change_position()

                self._assert_refused(shown)

    def test_a_position_form_without_the_record_does_not_refresh_it(self):
        for handler in (handle_new_position_post, handle_edit_position_post):
            with self.subTest(handler=handler.__name__):
                shown = self._open()
                self._submit_child(handler, MagicMock(), {"private_metadata": '{"org_id": 10}', "blocks": []})

                self._assert_refused(shown)

    def test_adding_or_editing_a_position_returns_to_the_org_the_form_showed(self):
        for change_position in (self._add_position, self._edit_position):
            for selected, org_id in ((0, 10), (55, 55)):
                with self.subTest(change_position=change_position.__name__, selected=selected):
                    self._open()
                    block_ids = [b.get("block_id") for b in change_position(selected)["blocks"]]

                    self.assertIn(f"{actions.SLT_SELECT}{self.PRESIDENT}_{org_id}", block_ids)

    def test_a_refused_save_does_not_resolve_newly_selected_accounts(self):
        self._open()
        self.links["U_ALPHA"] = 101
        with patch("features.positions.get_user") as get_user:
            self._assert_refused({self.PRESIDENT: ["U_NEW"], self.TREASURER: ["U_BRAVO"]})

        get_user.assert_not_called()

    def test_a_hidden_holder_changed_while_the_form_was_open_is_kept_as_changed(self):
        self.holders[self.PRESIDENT] = [100, 998]
        shown = self._open()
        self.holders[self.PRESIDENT] = [100, 999]

        self.assertEqual(self._save(shown), self.holders)

    def test_a_holder_with_two_slack_accounts_can_be_saved(self):
        self.links = {"U_ALPHA": 100, "U_ALPHA_2": 100, "U_BRAVO": 200}
        shown = self._open()
        self.links = dict(reversed(self.links.items()))

        self.assertEqual(self._save(shown), self.holders)

    def test_refuses_a_save_after_the_holders_changed_while_the_form_was_open(self):
        for holders in ([200], [], [100, 200]):
            with self.subTest(holders=holders):
                self.holders[self.PRESIDENT] = [100]
                shown = self._open()
                self.holders[self.PRESIDENT] = holders

                self._assert_refused(shown)

    def test_someone_relinked_while_the_form_was_open_can_be_added(self):
        self.holders[self.PRESIDENT] = []
        self._open()
        self.links["U_ALPHA"] = 101

        saved = self._save({self.PRESIDENT: ["U_ALPHA"], self.TREASURER: ["U_BRAVO"]})

        self.assertEqual(saved, {self.PRESIDENT: [101], self.TREASURER: [200]})


@patch("features.positions.confirm_region_admin", new=MagicMock(return_value=True))
class HandleNewPositionPostTest(unittest.TestCase):
    @patch("features.positions._build_position_service")
    @patch("features.positions.build_config_slt_form")
    def test_handle_new_position_post_creates_and_refreshes(self, mock_refresh, mock_build_service):
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        body = {
            "view": {
                "private_metadata": '{"org_id": 10}',
                "previous_view_id": "V_PREV",
                "state": {"values": {}},
                "blocks": [],
            }
        }
        region_record = _make_region_record(org_id=10)

        with patch("features.positions.forms.CONFIG_NEW_POSITION_FORM") as mock_form:
            mock_form.get_selected_values.return_value = {
                "new_position_name": "Treasurer",
                "new_position_description": "Handles money",
            }
            handle_new_position_post(body, MagicMock(), MagicMock(), {}, region_record)

        mock_service.create_position.assert_called_once()
        mock_refresh.assert_called_once()


@patch("features.positions.confirm_region_admin", new=MagicMock(return_value=True))
class HandlePositionEditDeleteTest(unittest.TestCase):
    @patch("features.positions._build_position_service")
    @patch("features.positions.build_position_list_form")
    def test_delete_calls_service_and_refreshes(self, mock_list_form, mock_build_service):
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        body = {
            "actions": [{"action_id": "position-edit-delete_5", "selected_option": {"value": "Delete"}}],
            "view": {"id": "V1"},
        }
        region_record = _make_region_record()

        handle_position_edit_delete(body, MagicMock(), MagicMock(), {}, region_record)

        mock_service.delete_position.assert_called_once_with(5)
        mock_list_form.assert_called_once()

    @patch("features.positions._build_position_service")
    @patch("features.positions.build_edit_position_form")
    def test_edit_fetches_position_and_opens_form(self, mock_edit_form, mock_build_service):
        mock_service = MagicMock()
        mock_service.get_by_id.return_value = _make_position(id=3)
        mock_build_service.return_value = mock_service

        body = {
            "actions": [{"action_id": "position-edit-delete_3", "selected_option": {"value": "Edit"}}],
            "view": {"id": "V1"},
        }
        region_record = _make_region_record()

        handle_position_edit_delete(body, MagicMock(), MagicMock(), {}, region_record)

        mock_service.get_by_id.assert_called_once_with(3)
        mock_edit_form.assert_called_once()


@patch("features.positions.confirm_region_admin", new=MagicMock(return_value=True))
class HandleEditPositionPostTest(unittest.TestCase):
    @patch("features.positions._build_position_service")
    @patch("features.positions.build_config_slt_form")
    def test_handle_edit_position_post_updates_and_refreshes(self, mock_refresh, mock_build_service):
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        body = {
            "view": {
                "private_metadata": '{"position_id": 7}',
                "previous_view_id": "V_PREV",
                "state": {"values": {}},
                "blocks": [],
            }
        }
        region_record = _make_region_record()

        with patch("features.positions.forms.CONFIG_NEW_POSITION_FORM") as mock_form:
            mock_form.get_selected_values.return_value = {
                "new_position_name": "Treasurer",
                "new_position_description": "Updated desc",
            }
            handle_edit_position_post(body, MagicMock(), MagicMock(), {}, region_record)

        mock_service.update_position.assert_called_once()
        mock_refresh.assert_called_once()


# ---------------------------------------------------------------------------
# Composition root test
# ---------------------------------------------------------------------------


class BuildPositionServiceTest(unittest.TestCase):
    @patch("features.positions.get_api_position_repository")
    @patch("features.positions.PositionService")
    def test_build_position_service_uses_api_repository(self, mock_svc_cls, mock_get_repo):
        result = _build_position_service()

        mock_get_repo.assert_called_once_with()
        mock_svc_cls.assert_called_once_with(repository=mock_get_repo.return_value)
        self.assertIs(result, mock_svc_cls.return_value)


if __name__ == "__main__":
    unittest.main()
