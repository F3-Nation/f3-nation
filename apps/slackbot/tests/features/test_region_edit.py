"""Submit the Edit Region form with raw Slack payloads.

Slack, storage, the API client and the admin, member and inactive-account lookups are fakes.
"""

import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from features import region
from infrastructure.api_client.exceptions import F3ApiAuthError, F3ApiError, F3ApiNotFoundError
from utilities.slack import actions

LOGO_FILE = {"id": "SYNTHETIC_LOGO", "filetype": "png", "mimetype": "image/png"}
LOGO_URL = "https://example.test/org-logos/7.png"
F3_IDS = {"U_ACTING": 41, "U_KEPT": 42, "U_ADDED": 43}
TEXT_VALUES = {
    actions.REGION_NAME: "Synthetic Region",
    actions.REGION_DESCRIPTION: "Synthetic description",
    actions.REGION_WEBSITE: "https://example.test/region",
    actions.REGION_EMAIL: "region@example.test",
    actions.REGION_TWITTER: "@synthetic",
    actions.REGION_FACEBOOK: "synthetic page",
    actions.REGION_INSTAGRAM: "synthetic.ig",
    actions.REGION_DEFAULT_PV_FILTERS: "https://pax-vault.f3nation.com/stats/region/7?year=2026",
}


class RegionForm:
    def __init__(self, monkeypatch):
        self.api = MagicMock(acts_for_users=True)
        self.api.patch.return_value = {"org": {"id": 7}, "adminUserIds": [41]}
        self.upload = MagicMock(return_value=([LOGO_URL], [], ["SYNTHETIC_LOGO"], []))
        self.send_error = MagicMock()
        self.logger = MagicMock()
        self.inactive_ids = set()
        # User 44 is an admin the submitter unticked; user 99 has no Slack account in the workspace.
        self.admins = [
            (SimpleNamespace(id=41), SimpleNamespace(slack_id="U_ACTING", user_id=41)),
            (SimpleNamespace(id=42), SimpleNamespace(slack_id="U_KEPT", user_id=42)),
            (SimpleNamespace(id=44), SimpleNamespace(slack_id="U_REMOVED", user_id=44)),
            (SimpleNamespace(id=99), None),
        ]
        monkeypatch.setattr(region, "get_f3_api_client", lambda: self.api)
        monkeypatch.setattr(region, "upload_files_to_storage", self.upload)
        monkeypatch.setattr(region, "send_error_response", self.send_error)
        monkeypatch.setattr(region, "get_admin_users", lambda org_id, slack_team_id: self.admins)
        monkeypatch.setattr(region, "get_user", lambda slack_id, *_: SimpleNamespace(user_id=F3_IDS[slack_id]))
        monkeypatch.setattr(
            region,
            "inactive_user_names",
            lambda users: [f"<!channel> {user.user_id}" for user in users if user.user_id in self.inactive_ids],
        )

    def submit(self, texts=None, logo=False):
        values = {
            action: {action: {"type": "plain_text_input", "value": value}}
            for action, value in {**TEXT_VALUES, **(texts or {})}.items()
        }
        values[actions.REGION_ADMINS] = {
            actions.REGION_ADMINS: {
                "type": "multi_users_select",
                "selected_users": ["U_ACTING", "U_KEPT", "U_ADDED"],
            }
        }
        values[actions.REGION_LOGO] = {
            actions.REGION_LOGO: {"type": "file_input", "files": [LOGO_FILE] if logo else []}
        }
        self.body = {"user": {"id": "U_ACTING"}, "view": {"id": "V1", "state": {"values": values}, "blocks": []}}
        self.client = MagicMock()
        region.handle_region_edit(
            self.body, self.client, self.logger, {}, SimpleNamespace(org_id=7, team_id="T_SYNTHETIC")
        )

    def saved(self):
        self.api.patch.assert_called_once()
        return self.api.patch.call_args.kwargs["json"]

    def shown_error(self):
        self.send_error.assert_called_once()
        assert self.send_error.call_args.args[:2] == (self.body, self.client)
        return self.send_error.call_args.args[2]


@pytest.fixture
def form(monkeypatch):
    return RegionForm(monkeypatch)


def _api_error(error_type, status, code, message="API reason", issues=None):
    return error_type(status, json.dumps({"code": code, "message": message, "data": {"issues": issues or []}}))


def test_saves_everything_in_one_call_as_the_submitting_member(form):
    form.submit()

    form.api.patch.assert_called_once_with(
        "/v1/org/region/7",
        json={
            "name": "Synthetic Region",
            "description": "Synthetic description",
            "website": "https://example.test/region",
            "email": "region@example.test",
            "twitter": "@synthetic",
            "facebook": "synthetic page",
            "instagram": "synthetic.ig",
            "meta": {"region_default_pv_filters": "year=2026"},
            "admins": {"managedUserIds": [41, 42, 43, 44], "adminUserIds": [41, 42, 43]},
        },
        acting_user_id=41,
    )
    form.upload.assert_not_called()
    form.send_error.assert_not_called()


@pytest.mark.parametrize("website", [None, "not a link"])
@pytest.mark.parametrize("email", [None, "not an email"])
def test_blank_or_malformed_contact_fields_are_cleared(form, website, email):
    form.submit({actions.REGION_WEBSITE: website, actions.REGION_EMAIL: email, actions.REGION_TWITTER: None})
    saved = form.saved()
    assert (saved["website"], saved["email"], saved["twitter"]) == (None, None, None)


@pytest.mark.parametrize(
    "filters", [None, "https://example.test/?year=2026", "https://pax-vault.f3nation.com/stats/region/7"]
)
def test_blank_or_malformed_filters_leave_the_stored_ones_alone(form, filters):
    form.submit({actions.REGION_DEFAULT_PV_FILTERS: filters})
    assert "meta" not in form.saved()


def test_sends_the_url_of_an_uploaded_logo(form):
    form.submit(logo=True)
    assert form.upload.call_args.kwargs["files"] == [LOGO_FILE]
    assert form.saved()["logoUrl"] == LOGO_URL
    form.send_error.assert_not_called()


def test_a_failed_logo_upload_still_saves_the_rest_and_tells_the_user(form):
    form.upload.return_value = ([], [], ["SYNTHETIC_LOGO"], [])
    form.submit(logo=True)
    saved = form.saved()
    assert "logoUrl" not in saved
    assert saved["name"] == "Synthetic Region"
    assert form.shown_error() == (
        "The region settings were saved, but the logo couldn't be uploaded. Please try again."
    )


def test_names_a_new_admin_with_an_inactive_account_and_saves_nothing(form):
    form.inactive_ids = {43}
    form.submit(logo=True)
    assert form.shown_error() == (
        "Your changes weren't saved: these members' F3 accounts are inactive: &lt;!channel&gt; 43. "
        "Remove them from Region Admins, or have them reactivate their account, then try again."
    )
    form.upload.assert_not_called()
    form.api.patch.assert_not_called()


def test_a_current_admin_with_an_inactive_account_does_not_block_the_save(form):
    form.inactive_ids = {42}
    form.submit()
    assert 42 in form.saved()["admins"]["adminUserIds"]
    form.send_error.assert_not_called()


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (
            _api_error(F3ApiError, 400, "BAD_REQUEST", issues=[{"code": "custom", "path": ["website"]}]),
            "Region Website isn't valid.",
        ),
        (_api_error(F3ApiError, 400, "BAD_REQUEST"), "API reason"),
        (_api_error(F3ApiNotFoundError, 404, "NOT_FOUND"), "API reason"),
        (_api_error(F3ApiError, 409, "CONFLICT"), "API reason"),
        (_api_error(F3ApiAuthError, 401, "UNAUTHORIZED"), region.NOT_REGION_ADMIN),
        (_api_error(F3ApiAuthError, 401, "ACTING_USER_INVALID"), region.INACTIVE_ACCOUNT),
    ],
)
def test_a_refused_save_shows_only_the_reason(form, error, expected):
    form.api.patch.side_effect = error
    form.upload.return_value = ([], [], ["SYNTHETIC_LOGO"], [])
    form.submit(logo=True)
    assert form.shown_error() == expected
    form.logger.warning.assert_called_once()
    logged = form.logger.warning.call_args.args[0]
    assert logged.startswith(f"slackbot.region.save_refused status={error.status_code} code=")
    assert "API reason" not in logged
    assert "Synthetic" not in logged


@pytest.mark.parametrize(
    "error",
    [
        _api_error(F3ApiAuthError, 401, "ACTING_USER_NOT_ALLOWED"),
        F3ApiNotFoundError(404, "no such route"),
        _api_error(F3ApiError, 500, "INTERNAL_SERVER_ERROR"),
        F3ApiError(0, "network"),
    ],
)
def test_a_fault_the_member_cannot_fix_reaches_the_shared_error_handler(form, error):
    form.api.patch.side_effect = error
    with pytest.raises(F3ApiError) as raised:
        form.submit()
    assert raised.value is error
    form.send_error.assert_not_called()


def test_a_bot_not_set_up_to_act_for_members_does_not_blame_the_member(form):
    form.api.acts_for_users = False
    error = form.api.patch.side_effect = _api_error(F3ApiAuthError, 401, "UNAUTHORIZED")
    with pytest.raises(F3ApiAuthError) as raised:
        form.submit()
    assert raised.value is error
    form.send_error.assert_not_called()
