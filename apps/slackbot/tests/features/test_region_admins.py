"""Open the Edit Region form and save it, with the Slack links and region admins each test sets."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import Org, Role_x_User_x_Org

from features import region
from utilities import builders
from utilities.slack import actions

REGION = SimpleNamespace(org_id=7, team_id="T_SYNTHETIC")
ADMIN_ROLE_ID = 3


class RegionForm:
    def __init__(self, monkeypatch):
        self.links = {"U_ALPHA": 100, "U_BRAVO": 200}
        self.admins = {100, 200}
        self.cached = {}
        self.submitter = "U_BRAVO"
        self.saved_fields = None
        self.client = MagicMock()
        self.logger = MagicMock()
        self.send_error = MagicMock()
        db = MagicMock()
        db.get.return_value = Org(id=7, name="Synthetic Region", meta={})
        db.find_first_record.return_value = SimpleNamespace(id=ADMIN_ROLE_ID)
        db.update_record.side_effect = lambda _model, _id, fields: setattr(self, "saved_fields", fields)
        db.delete_records.side_effect = self._delete_admins
        db.create_or_ignore.side_effect = self._add_admins
        monkeypatch.setattr(region, "DbManager", db)
        monkeypatch.setattr(region, "get_admin_users", self._get_admin_users)
        monkeypatch.setattr(builders, "get_admin_users", self._get_admin_users)
        monkeypatch.setattr(region, "get_linked_user_ids", lambda _team_id: dict(self.links))
        monkeypatch.setattr(region, "get_user", lambda slack_id, *_: SimpleNamespace(user_id=self.cached[slack_id]))
        monkeypatch.setattr(region, "send_error_response", self.send_error)

    def _get_admin_users(self, _org_id, slack_team_id):
        rows = []
        for user_id in sorted(self.admins):
            accounts = [SimpleNamespace(slack_id=s, user_id=u) for s, u in self.links.items() if u == user_id]
            rows += [(SimpleNamespace(id=user_id), account) for account in accounts or [None]]
        return rows

    def _delete_admins(self, model, filters):
        assert model is Role_x_User_x_Org
        [user_ids] = [f.right.value for f in filters if f.left.key == "user_id"]
        self.admins -= set(user_ids)

    def _add_admins(self, model, records):
        assert model is Role_x_User_x_Org
        assert {(r.org_id, r.role_id) for r in records} <= {(7, ADMIN_ROLE_ID)}
        self.admins |= {r.user_id for r in records}

    def open(self):
        client = MagicMock()
        region.build_region_form({"trigger_id": "T1"}, client, self.logger, {}, REGION)
        view = client.views_push.call_args.kwargs["view"]
        self.metadata = view["private_metadata"]
        [element] = [b["element"] for b in view["blocks"] if b.get("block_id") == actions.REGION_ADMINS]
        return element.get("initial_users", [])

    def submit(self, admins):
        values = {
            actions.REGION_NAME: {actions.REGION_NAME: {"type": "plain_text_input", "value": "New Name"}},
            actions.REGION_ADMINS: {
                actions.REGION_ADMINS: {"type": "multi_users_select", "selected_users": admins},
            },
        }
        view = {"private_metadata": self.metadata, "blocks": [], "state": {"values": values}}
        body = {"user": {"id": self.submitter}, "view": view}
        region.handle_region_edit(body, self.client, self.logger, {}, REGION)

    def save(self, admins):
        self.submit(admins)
        self.send_error.assert_not_called()
        assert self.saved_fields[Org.name] == "New Name"
        return self.admins

    def assert_refused(self, admins):
        before = set(self.admins)
        self.submit(admins)
        assert self.send_error.call_args.args[2] == region.FORM_OUT_OF_DATE
        self.logger.warning.assert_called_once_with("slackbot.region.save_refused reason=form_out_of_date")
        assert self.saved_fields is None
        assert self.admins == before


@pytest.fixture
def form(monkeypatch):
    return RegionForm(monkeypatch)


def test_admins_can_be_added_and_removed(form):
    form.links["U_CHARLIE"] = 300
    assert form.open() == ["U_ALPHA", "U_BRAVO"]
    assert form.save(["U_BRAVO", "U_CHARLIE"]) == {200, 300}


def test_a_relinked_admin_whose_cached_link_is_outdated_stays_an_admin(form):
    form.links["U_ALPHA"] = 101
    form.admins = {101, 200}
    form.cached["U_ALPHA"] = 100

    assert form.save(form.open()) == {101, 200}


def test_an_admin_with_no_slack_account_in_the_workspace_is_kept(form):
    form.admins = {100, 999}
    form.submitter = "U_ALPHA"
    assert form.open() == ["U_ALPHA"]
    assert form.save([]) == {999}


def test_the_order_the_database_returns_admins_in_does_not_matter(form):
    form.links["U_ALPHA_2"] = 100
    shown = form.open()
    form.links = dict(reversed(form.links.items()))
    assert form.save(shown) == {100, 200}


def test_someone_with_no_stored_link_is_resolved_when_added(form):
    form.cached["U_NEW"] = 300
    assert form.save([*form.open(), "U_NEW"]) == {100, 200, 300}


@pytest.mark.parametrize("selected", [["U_ALPHA", "U_BRAVO"], ["U_BRAVO"]])
@pytest.mark.parametrize("new_user_id", [101, 200])
def test_refuses_a_save_after_an_admin_was_relinked_while_the_form_was_open(form, selected, new_user_id):
    form.open()
    form.links["U_ALPHA"] = new_user_id
    form.assert_refused(selected)


@pytest.mark.parametrize("admins", [{200}, {100, 200, 300}])
def test_refuses_a_save_after_the_admins_changed_while_the_form_was_open(form, admins):
    form.links["U_CHARLIE"] = 300
    shown = form.open()
    form.admins = admins
    form.assert_refused(shown)


def test_refuses_a_save_after_the_admin_role_moved_with_the_relinked_account(form):
    form.open()
    form.links["U_ALPHA"] = 101
    form.admins = {101, 200}
    form.assert_refused(["U_BRAVO"])


@pytest.mark.parametrize("opened_after_the_relink", [False, True])
def test_refuses_a_save_after_the_editor_was_relinked_to_someone_who_is_not_an_admin(form, opened_after_the_relink):
    if not opened_after_the_relink:
        form.open()
    form.links["U_BRAVO"] = 201
    if opened_after_the_relink:
        form.open()

    form.submit(["U_ALPHA", "U_BRAVO"])

    assert form.client.chat_postMessage.call_args.kwargs["text"] == builders.NOT_REGION_ADMIN
    form.logger.warning.assert_called_once_with("slackbot.settings.save_refused reason=not_region_admin")
    assert form.saved_fields is None
    assert form.admins == {100, 200}


def test_a_relink_during_the_save_does_not_move_the_admin_role(form, monkeypatch):
    shown = form.open()

    def relink_then_read(_team_id):
        form.links["U_ALPHA"] = 101
        return dict(form.links)

    monkeypatch.setattr(region, "get_linked_user_ids", relink_then_read)

    assert form.save(shown) == {100, 200}


def test_refuses_a_form_that_does_not_record_who_it_showed(form):
    shown = form.open()
    form.metadata = ""
    form.assert_refused(shown)
