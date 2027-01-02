"""Submit the Edit Region form with raw Slack payloads.

Slack, storage, the API client and the admin, member and inactive-account lookups are fakes.
"""

import json
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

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
    actions.REGION_TWITTER: "https://x.com/synthetic",
    actions.REGION_FACEBOOK: "https://www.facebook.com/synthetic",
    actions.REGION_INSTAGRAM: "https://www.instagram.com/synthetic.ig",
    actions.REGION_DEFAULT_PV_FILTERS: "https://pax-vault.f3nation.com/stats/region/7?year=2026",
}
SOCIAL_GUIDANCE = {
    actions.REGION_TWITTER: (
        "Region Twitter",
        "Please enter a valid X/Twitter URL (e.g. https://x.com/f3nation)",
    ),
    actions.REGION_FACEBOOK: (
        "Region Facebook",
        "Please enter a valid Facebook URL (e.g. https://www.facebook.com/f3nation)",
    ),
    actions.REGION_INSTAGRAM: (
        "Region Instagram",
        "Please enter a valid Instagram URL (e.g. https://www.instagram.com/f3nation)",
    ),
}
VALID_SOCIAL_URLS = [
    (actions.REGION_TWITTER, "twitter", "https://twitter.com/f3nation"),
    (actions.REGION_TWITTER, "twitter", "https://www.twitter.com/f3nation"),
    (actions.REGION_TWITTER, "twitter", "https://x.com/f3nation"),
    (actions.REGION_TWITTER, "twitter", "https://www.x.com/f3nation"),
    (actions.REGION_TWITTER, "twitter", "http://x.com/f3nation"),
    (actions.REGION_TWITTER, "twitter", "https://WWW.X.COM/f3nation"),
    (actions.REGION_TWITTER, "twitter", "https://twitter.com"),
    (actions.REGION_TWITTER, "twitter", "https://x.com/"),
    (actions.REGION_TWITTER, "twitter", "https://x.com/foo/../f3nation"),
    (actions.REGION_TWITTER, "twitter", "https://x.com/intent/../f3nation"),
    (actions.REGION_FACEBOOK, "facebook", "https://facebook.com/f3nation"),
    (actions.REGION_FACEBOOK, "facebook", "https://www.facebook.com/f3nation"),
    (actions.REGION_FACEBOOK, "facebook", "https://m.facebook.com/f3nation"),
    (actions.REGION_FACEBOOK, "facebook", "http://facebook.com/f3nation"),
    (actions.REGION_FACEBOOK, "facebook", "https://facebook.com/profile.php?id=12345"),
    (actions.REGION_FACEBOOK, "facebook", "https://facebook.com"),
    (actions.REGION_FACEBOOK, "facebook", "https://www.facebook.com/"),
    (actions.REGION_FACEBOOK, "facebook", "https://m.facebook.com/"),
    (actions.REGION_INSTAGRAM, "instagram", "https://instagram.com/f3nation"),
    (actions.REGION_INSTAGRAM, "instagram", "https://www.instagram.com/f3nation"),
    (actions.REGION_INSTAGRAM, "instagram", "http://instagram.com/f3nation"),
    (actions.REGION_INSTAGRAM, "instagram", "https://instagram.com"),
    (actions.REGION_INSTAGRAM, "instagram", "https://www.instagram.com/"),
]
INVALID_SOCIAL_URLS = [
    (actions.REGION_TWITTER, "@f3region"),
    (actions.REGION_TWITTER, "f3region"),
    (actions.REGION_TWITTER, "twitter.com/f3region"),
    (actions.REGION_TWITTER, "ftp://twitter.com/f3region"),
    (actions.REGION_TWITTER, "HTTPS://x.com/f3region"),
    (actions.REGION_TWITTER, "https://example.com/f3region"),
    (actions.REGION_TWITTER, "https://nottwitter.com/f3region"),
    (actions.REGION_TWITTER, "https://notx.com/f3region"),
    (actions.REGION_TWITTER, "https://instagram.com/f3region"),
    (actions.REGION_TWITTER, "https://twitter.com/intent/tweet?text=hello"),
    (actions.REGION_TWITTER, "https://x.com/user/status/12345"),
    (actions.REGION_TWITTER, "https://twitter.com/user/status/12345"),
    (actions.REGION_TWITTER, "https://x.com/foo/../status/12345"),
    (actions.REGION_TWITTER, "https://x"),
    (actions.REGION_TWITTER, "https://twitter"),
    (actions.REGION_FACEBOOK, "@f3region"),
    (actions.REGION_FACEBOOK, "facebook.com/f3region"),
    (actions.REGION_FACEBOOK, "https://example.com/f3region"),
    (actions.REGION_FACEBOOK, "https://notfacebook.com/f3region"),
    (actions.REGION_FACEBOOK, "https://x.com/f3region"),
    (actions.REGION_FACEBOOK, "https://facebook.com/sharer/sharer.php?u=https://example.com"),
    (actions.REGION_FACEBOOK, "https://facebook.com/share?url=https://x.com"),
    (actions.REGION_FACEBOOK, "https://www.facebook.com/share/17edENZtXt/"),
    (actions.REGION_FACEBOOK, "https://facebook"),
    (actions.REGION_FACEBOOK, "https://www.facebook"),
    (actions.REGION_INSTAGRAM, "@f3region"),
    (actions.REGION_INSTAGRAM, "instagram.com/f3region"),
    (actions.REGION_INSTAGRAM, "https://example.com/f3region"),
    (actions.REGION_INSTAGRAM, "https://notinstagram.com/f3region"),
    (actions.REGION_INSTAGRAM, "https://facebook.com/f3region"),
    (actions.REGION_INSTAGRAM, "https://instagram.com/reel/abc123"),
    (actions.REGION_INSTAGRAM, "https://www.instagram.com/reel/abc123"),
    (actions.REGION_INSTAGRAM, "https://instagram.com/p/abc123"),
    (actions.REGION_INSTAGRAM, "https://instagram.com/explore"),
    (actions.REGION_INSTAGRAM, "https://instagram.com/stories/user/123"),
    (actions.REGION_INSTAGRAM, "https://instagram.com/foo/../reel/123"),
    (actions.REGION_INSTAGRAM, "https://instagram.com/foo/%2e%2e/reel/123"),
    (actions.REGION_INSTAGRAM, "https://instagram"),
    (actions.REGION_INSTAGRAM, "https://www.instagram"),
]


class RegionForm:
    def __init__(self, monkeypatch):
        self.api = MagicMock(acts_for_users=True)
        self.api.patch.return_value = {"org": {"id": 7}, "adminUserIds": [41]}
        self.upload = MagicMock(return_value=([LOGO_URL], [], ["SYNTHETIC_LOGO"], []))
        self.send_error = MagicMock()
        self.logger = MagicMock()
        self.inactive_ids = set()
        self.stored_org = SimpleNamespace(twitter=None, facebook=None, instagram=None)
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
        monkeypatch.setattr(region.DbManager, "get", lambda model, org_id: self.stored_org)
        monkeypatch.setattr(
            region,
            "inactive_user_names",
            lambda users: [f"<!channel> {user.user_id}" for user in users if user.user_id in self.inactive_ids],
        )

    def body_for(self, texts=None, logo=False):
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
        return {"user": {"id": "U_ACTING"}, "view": {"id": "V1", "state": {"values": values}, "blocks": []}}

    def submit(self, texts=None, logo=False):
        self.body = self.body_for(texts, logo)
        self.client = MagicMock()
        region.handle_region_edit(
            self.body, self.client, self.logger, {}, SimpleNamespace(org_id=7, team_id="T_SYNTHETIC")
        )

    def route(self, texts=None, logo=False):
        from main import main_response

        self.body = self.body_for(texts, logo)
        self.body.update(type="view_submission", team={"id": "T_SYNTHETIC"})
        self.body["view"]["callback_id"] = actions.REGION_CALLBACK_ID
        self.client = MagicMock()
        self.ack = MagicMock()
        with patch("main.get_region_record", return_value=SimpleNamespace(org_id=7, team_id="T_SYNTHETIC")):
            main_response(self.body, self.logger, self.client, self.ack, {})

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
            "twitter": "https://x.com/synthetic",
            "facebook": "https://www.facebook.com/synthetic",
            "instagram": "https://www.instagram.com/synthetic.ig",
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


@pytest.mark.parametrize(("action", "field", "url"), VALID_SOCIAL_URLS)
def test_valid_social_urls_are_saved(form, action, field, url):
    form.submit({action: url})
    assert form.saved()[field] == url
    form.send_error.assert_not_called()


@pytest.mark.parametrize(
    ("action", "field", "value", "expected"),
    [
        (actions.REGION_TWITTER, "twitter", "  https://x.com/f3nation\n", "https://x.com/f3nation"),
        (actions.REGION_FACEBOOK, "facebook", "\thttps://facebook.com/f3nation ", "https://facebook.com/f3nation"),
        (actions.REGION_INSTAGRAM, "instagram", " https://instagram.com/f3nation ", "https://instagram.com/f3nation"),
    ],
)
def test_surrounding_spaces_are_trimmed_from_social_urls(form, action, field, value, expected):
    form.submit({action: value})
    assert form.saved()[field] == expected
    form.send_error.assert_not_called()


@pytest.mark.parametrize(
    ("action", "field"),
    [
        (actions.REGION_TWITTER, "twitter"),
        (actions.REGION_FACEBOOK, "facebook"),
        (actions.REGION_INSTAGRAM, "instagram"),
    ],
)
@pytest.mark.parametrize("value", [None, "", "   "])
def test_blank_social_fields_are_cleared(form, action, field, value):
    form.submit({action: value})
    assert form.saved()[field] is None
    form.send_error.assert_not_called()


@pytest.mark.parametrize(("action", "value"), INVALID_SOCIAL_URLS)
def test_invalid_social_url_is_rejected_before_upload_or_save(form, action, value):
    form.submit({action: value}, logo=True)
    form.upload.assert_not_called()
    form.api.patch.assert_not_called()
    label, guidance = SOCIAL_GUIDANCE[action]
    assert form.shown_error() == (
        f"Your changes weren't saved: {label} isn't valid. {guidance}. Leave a field blank to clear it."
    )


@pytest.mark.parametrize(
    ("action", "field", "stored", "expected"),
    [
        (actions.REGION_TWITTER, "twitter", "@oldregion", "https://x.com/oldregion"),
        (actions.REGION_FACEBOOK, "facebook", "@oldregion", "https://www.facebook.com/oldregion"),
        (actions.REGION_INSTAGRAM, "instagram", "@oldregion", "https://www.instagram.com/oldregion"),
    ],
)
def test_a_stored_legacy_handle_is_normalized_to_a_full_url(form, action, field, stored, expected):
    setattr(form.stored_org, field, stored)
    form.submit({actions.REGION_NAME: "Renamed Region", action: stored})
    saved = form.saved()
    assert saved[field] == expected
    assert saved["name"] == "Renamed Region"
    form.send_error.assert_not_called()


@pytest.mark.parametrize(
    ("action", "field", "stored"),
    [
        (actions.REGION_TWITTER, "twitter", "f3region"),
        (actions.REGION_FACEBOOK, "facebook", "synthetic page"),
        (actions.REGION_INSTAGRAM, "instagram", "synthetic.ig"),
    ],
)
def test_an_unchanged_unrecognizable_stored_social_value_does_not_block_edits(form, action, field, stored):
    setattr(form.stored_org, field, stored)
    form.submit({actions.REGION_DESCRIPTION: "Updated description", action: stored})
    saved = form.saved()
    assert saved[field] == stored
    assert saved["description"] == "Updated description"
    form.send_error.assert_not_called()


def test_a_changed_legacy_handle_is_rejected(form):
    form.stored_org.twitter = "@oldregion"
    form.submit({actions.REGION_TWITTER: "@newregion"})
    form.upload.assert_not_called()
    form.api.patch.assert_not_called()
    assert form.shown_error() == (
        "Your changes weren't saved: Region Twitter isn't valid. "
        "Please enter a valid X/Twitter URL (e.g. https://x.com/f3nation). Leave a field blank to clear it."
    )


def test_router_returns_inline_errors_for_a_new_invalid_link_without_saving(form):
    form.route(
        {
            actions.REGION_DESCRIPTION: "Updated description",
            actions.REGION_TWITTER: "https://x.com/user/status/12345",
        },
        logo=True,
    )
    form.ack.assert_called_once_with(
        response_action="errors",
        errors={
            actions.REGION_TWITTER: (
                "Region Twitter isn't valid. Please enter a valid X/Twitter URL (e.g. https://x.com/f3nation)."
            )
        },
    )
    form.api.patch.assert_not_called()
    form.upload.assert_not_called()
    form.send_error.assert_not_called()


def test_router_acks_normally_and_saves_a_valid_submission(form):
    form.route({actions.REGION_DESCRIPTION: "Updated description"})
    form.ack.assert_called_once_with()
    saved = form.saved()
    assert saved["description"] == "Updated description"
    form.send_error.assert_not_called()


def test_router_lets_an_unchanged_stored_legacy_value_through(form):
    form.stored_org.twitter = "f3region"
    form.route({actions.REGION_DESCRIPTION: "Updated description", actions.REGION_TWITTER: "f3region"})
    form.ack.assert_called_once_with()
    saved = form.saved()
    assert saved["twitter"] == "f3region"
    assert saved["description"] == "Updated description"
    form.send_error.assert_not_called()


def test_every_invalid_social_field_is_named(form):
    form.submit(
        {
            actions.REGION_TWITTER: "@synthetic",
            actions.REGION_FACEBOOK: "synthetic page",
            actions.REGION_INSTAGRAM: "synthetic.ig",
        }
    )
    form.api.patch.assert_not_called()
    assert form.shown_error() == (
        "Your changes weren't saved: "
        "Region Twitter isn't valid. Please enter a valid X/Twitter URL (e.g. https://x.com/f3nation). "
        "Region Facebook isn't valid. Please enter a valid Facebook URL (e.g. https://www.facebook.com/f3nation). "
        "Region Instagram isn't valid. Please enter a valid Instagram URL (e.g. https://www.instagram.com/f3nation). "
        "Leave a field blank to clear it."
    )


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
