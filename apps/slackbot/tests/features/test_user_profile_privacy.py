import json
import os
import sys
import time
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from features import user
from infrastructure.api_client.exceptions import F3ApiError
from utilities import constants, helper_functions

PHOTO_FILE = {"id": "SYNTHETIC_FILE", "filetype": "jpg", "mimetype": "image/jpeg"}
SAVE_FAILED = "Your profile couldn't be saved. Please try again."
PHOTO_FAILED = "Your profile was saved, but your photo couldn't be uploaded. Please try again."


def _state(action: str, element: dict) -> dict:
    return {action: {action: element}}


def _full_form_values(photo: bool = True) -> dict:
    values = {
        **_state(user.USER_FORM_USERNAME, {"type": "plain_text_input", "value": "Synthetic Test Pax"}),
        **_state(user.USER_FORM_HOME_REGION, {"type": "external_select", "selected_option": {"value": "17"}}),
        **_state(
            user.USER_EMERGENCY_INFO_SHARING,
            {"type": "checkboxes", "selected_options": [{"value": "enabled"}]},
        ),
        **_state(user.USER_FORM_EMERGENCY_CONTACT, {"type": "plain_text_input", "value": "Synthetic Contact"}),
        **_state(user.USER_FORM_EMERGENCY_CONTACT_PHONE, {"type": "plain_text_input", "value": "555-0100"}),
        **_state(user.USER_FORM_EMERGENCY_CONTACT_NOTES, {"type": "plain_text_input", "value": "Synthetic notes"}),
        **_state(user.USER_FORM_START_DATE, {"type": "datepicker", "selected_date": "2025-01-02"}),
        **_state(user.USER_FORM_BROUGHT_BY, {"type": "external_select", "selected_option": {"value": "23"}}),
        **_state(user.USER_FORM_F3_NAME_ORIGIN, {"type": "plain_text_input", "value": "Synthetic origin"}),
        **_state(user.USER_FORM_F3_WHY, {"type": "plain_text_input", "value": "Synthetic why"}),
    }
    if photo:
        values.update(_state(user.USER_FORM_IMAGE_UPLOAD, {"type": "file_input", "files": [PHOTO_FILE]}))
    return values


def _minimal_form_values() -> dict:
    return {
        **_state(user.USER_FORM_USERNAME, {"type": "plain_text_input", "value": "Synthetic Test Pax"}),
        **_state(user.USER_FORM_HOME_REGION, {"type": "external_select", "selected_option": {"value": "17"}}),
        **_state(user.USER_EMERGENCY_INFO_SHARING, {"type": "checkboxes", "selected_options": []}),
        **_state(user.USER_FORM_EMERGENCY_CONTACT, {"type": "plain_text_input", "value": None}),
        **_state(user.USER_FORM_EMERGENCY_CONTACT_PHONE, {"type": "plain_text_input", "value": None}),
        **_state(user.USER_FORM_EMERGENCY_CONTACT_NOTES, {"type": "plain_text_input", "value": None}),
        **_state(user.USER_FORM_START_DATE, {"type": "datepicker", "selected_date": None}),
        **_state(user.USER_FORM_BROUGHT_BY, {"type": "external_select", "selected_option": None}),
        **_state(user.USER_FORM_F3_NAME_ORIGIN, {"type": "plain_text_input", "value": None}),
        **_state(user.USER_FORM_F3_WHY, {"type": "plain_text_input", "value": None}),
        **_state(user.USER_FORM_IMAGE_UPLOAD, {"type": "file_input", "files": []}),
    }


def _body(values: dict, slack_id: str = "U_SYNTHETIC", private_metadata: str = '{"f3_user_id": 42}') -> dict:
    view = {"id": "V1", "state": {"values": values}, "blocks": [], "private_metadata": private_metadata}
    return {"user": {"id": slack_id}, "view": view}


@pytest.fixture
def submit(monkeypatch):
    """Drives the real handler with a raw payload; the API call and the photo upload are patched."""
    monkeypatch.setattr(constants, "is_production_deployment", lambda: True, raising=False)
    monkeypatch.setattr(user, "get_user", MagicMock(return_value=SimpleNamespace(user_id=42)))
    save = MagicMock(return_value={"user": {"id": 42}})
    monkeypatch.setattr(user, "save_profile", save)
    upload = MagicMock(return_value=(["https://example.test/user-avatars/42.png"], [], ["SYNTHETIC_FILE"], []))
    monkeypatch.setattr(user, "upload_files_to_storage", upload)
    send_error = MagicMock()
    monkeypatch.setattr(user, "send_error_response", send_error)
    client = MagicMock()
    logger = MagicMock()

    form = SimpleNamespace(save=save, upload=upload, send_error=send_error, client=client, logger=logger, body=None)

    def run(values: dict, **body):
        form.body = _body(values, **body)
        user.handle_user_form(form.body, client, logger, {}, MagicMock())
        return form

    form.run = run
    return form


def test_user_form_saves_every_field_through_the_api_as_the_member(submit):
    result = submit.run(_full_form_values())

    result.upload.assert_called_once_with(
        [PHOTO_FILE],
        client=result.client,
        logger=result.logger,
        bucket_name="user-avatars",
        file_name="42",
        enforce_png=True,
    )
    assert result.save.call_args_list[0].args == (
        42,
        {
            "f3Name": "Synthetic Test Pax",
            "homeRegionId": 17,
            "emergencyContact": "Synthetic Contact",
            "emergencyPhone": "555-0100",
            "emergencyNotes": "Synthetic notes",
            "meta": {
                user.USER_EMERGENCY_INFO_SHARING: True,
                user.USER_META_START_DATE: "2025-01-02",
                user.USER_META_BROUGHT_BY: 23,
                user.USER_META_F3_NAME_ORIGIN: "Synthetic origin",
                user.USER_META_F3_WHY: "Synthetic why",
            },
        },
    )
    assert result.save.call_args_list[1].args == (42, {"avatarUrl": "https://example.test/user-avatars/42.png"})
    assert result.save.call_count == 2
    result.send_error.assert_not_called()


def test_user_form_saves_the_avatar_even_when_the_profile_already_points_at_the_upload(submit):
    submit.save.return_value = {"user": {"id": 42, "avatarUrl": "https://example.test/user-avatars/42.png"}}

    result = submit.run(_full_form_values())

    assert result.save.call_count == 2
    assert result.save.call_args_list[1].args == (42, {"avatarUrl": "https://example.test/user-avatars/42.png"})
    result.send_error.assert_not_called()


@pytest.mark.parametrize(
    ("error", "logged"),
    [
        (
            F3ApiError(
                400,
                '{"code":"BAD_REQUEST","status":400,"message":"Input validation failed","data":{"issues":['
                '{"code":"invalid_format","path":["avatarUrl"],"message":"Invalid URL"}]}}',
            ),
            "slackbot.profile.avatar_save_failed status=400 code=BAD_REQUEST issues=avatarUrl:invalid_format",
        ),
        (
            F3ApiError(500, '{"message":"https://example.test/user-avatars/42.png"}'),
            "slackbot.profile.avatar_save_failed status=500",
        ),
    ],
)
def test_user_form_reports_a_failed_avatar_save_as_a_photo_failure(submit, error, logged):
    submit.save.side_effect = [{"user": {"id": 42, "avatarUrl": None}}, error]

    result = submit.run(_full_form_values())

    assert result.save.call_count == 2
    result.send_error.assert_called_once_with(result.body, result.client, PHOTO_FAILED)
    (message,) = result.logger.warning.call_args.args
    assert message.startswith(logged)
    assert "example.test" not in message


def test_user_form_clears_empty_optional_fields_and_sends_no_avatar(submit):
    result = submit.run(_minimal_form_values())

    result.upload.assert_not_called()
    result.save.assert_called_once_with(
        42,
        {
            "f3Name": "Synthetic Test Pax",
            "homeRegionId": 17,
            "emergencyContact": None,
            "emergencyPhone": None,
            "emergencyNotes": None,
            "meta": {
                user.USER_EMERGENCY_INFO_SHARING: False,
                user.USER_META_START_DATE: None,
                user.USER_META_BROUGHT_BY: None,
                user.USER_META_F3_NAME_ORIGIN: None,
                user.USER_META_F3_WHY: None,
            },
        },
    )
    result.send_error.assert_not_called()


def test_user_form_keeps_avatar_saves_profile_and_tells_user_when_photo_upload_fails(submit):
    submit.upload.return_value = ([], [], [], [])

    result = submit.run(_full_form_values())

    result.save.assert_called_once()
    assert "avatarUrl" not in result.save.call_args.args[1]
    result.send_error.assert_called_once_with(result.body, result.client, PHOTO_FAILED)


@pytest.mark.parametrize(
    ("status", "detail", "shown"),
    [
        (
            400,
            '{"defined":false,"code":"BAD_REQUEST","status":400,'
            '"message":"Home region must be an active region with active ancestors"}',
            "Home region must be an active region with active ancestors",
        ),
        (
            409,
            '{"code":"CONFLICT","status":409,"message":"The home region hierarchy changed. Reload and try again."}',
            "The home region hierarchy changed. Reload and try again.",
        ),
        (
            400,
            '{"code":"BAD_REQUEST","status":400,"message":"Input validation failed","data":{"issues":['
            '{"code":"too_big","maximum":50,"path":["emergencyPhone"],"message":"Too big"},'
            '{"code":"too_big","maximum":200,"path":["f3Name"],"message":"Too big"}]}}',
            "Emergency Contact Phone can be at most 50 characters. Username can be at most 200 characters.",
        ),
        (
            400,
            '{"code":"BAD_REQUEST","status":400,"message":"Input validation failed","data":{"issues":['
            '{"code":"invalid_format","path":["avatarUrl"],"message":"Invalid URL"}]}}',
            "Profile picture isn't valid.",
        ),
        (
            400,
            '{"code":"BAD_REQUEST","status":400,"message":"Input validation failed","data":{"issues":['
            '{"code":"custom","path":["meta","f3_name_origin"],"message":"Invalid"}]}}',
            SAVE_FAILED,
        ),
        (400, "{}", SAVE_FAILED),
        (400, "not json", SAVE_FAILED),
    ],
)
def test_user_form_tells_the_member_when_the_api_refuses_the_save(submit, status, detail, shown):
    submit.save.side_effect = F3ApiError(status, detail)

    result = submit.run(_full_form_values())

    result.send_error.assert_called_once_with(result.body, result.client, shown)
    result.upload.assert_not_called()
    logged = " ".join(str(call) for call in result.logger.method_calls)
    assert "Synthetic" not in logged and "555-0100" not in logged


@pytest.mark.parametrize(
    ("detail", "summary"),
    [
        (
            '{"code":"BAD_REQUEST","status":400,"message":"Input validation failed","data":{"issues":['
            '{"code":"too_big","maximum":50,"path":["emergencyPhone"],"message":"Too big"}]}}',
            "status=400 code=BAD_REQUEST issues=emergencyPhone:too_big fallback=false",
        ),
        (
            '{"code":"BAD_REQUEST","status":400,"message":"Input validation failed","data":{"issues":['
            '{"code":"custom","path":["meta","f3_name_origin"],"message":"Invalid"}]}}',
            "status=400 code=BAD_REQUEST issues=meta:custom fallback=true",
        ),
        ("{}", "status=400 code=? fallback=true"),
        ("not json", "status=400 code=? fallback=true"),
    ],
)
def test_user_form_logs_why_the_api_refused_without_input_values(submit, detail, summary):
    submit.save.side_effect = F3ApiError(400, detail)

    result = submit.run(_full_form_values())

    result.logger.warning.assert_called_once_with(f"slackbot.profile.save_refused {summary}")


def test_user_form_refused_save_never_uploads_the_photo_or_reports_it(submit):
    submit.upload.return_value = ([], [], [], [])
    submit.save.side_effect = F3ApiError(
        400,
        '{"code":"BAD_REQUEST","status":400,"message":"Home region must be an active region with active ancestors"}',
    )

    result = submit.run(_full_form_values())

    result.upload.assert_not_called()
    result.send_error.assert_called_once_with(
        result.body, result.client, "Home region must be an active region with active ancestors"
    )


@pytest.mark.parametrize("status", [0, 401, 403, 404, 500])
def test_user_form_leaves_other_api_failures_to_the_shared_error_handler(submit, status):
    error = F3ApiError(status, '{"message":"Sign in with your user account"}')
    submit.save.side_effect = error

    with pytest.raises(F3ApiError) as raised:
        submit.run(_full_form_values())

    assert raised.value is error
    submit.send_error.assert_not_called()


@pytest.fixture
def opened_form(monkeypatch):
    """Opens the real form for F3 user 42 and returns the metadata Slack was sent with it."""
    profile = SimpleNamespace(
        id=42,
        f3_name="Synthetic Test Pax",
        emergency_contact="Synthetic Contact",
        emergency_phone=None,
        emergency_notes=None,
        meta=None,
        home_region_id=None,
        avatar_url=None,
    )
    monkeypatch.setattr(user, "get_user", lambda *_args: SimpleNamespace(user_id=42))
    monkeypatch.setattr(user.DbManager, "get", lambda *_args, **_kwargs: profile)

    def open_form(loading: bool = False, first_attempt_fails: bool = False) -> str:
        client = MagicMock()
        post = client.views_update if loading else client.views_push
        if first_attempt_fails:
            post.side_effect = [RuntimeError("synthetic image failure"), MagicMock()]
        body = {"user": {"id": "U_SYNTHETIC"}, "trigger_id": "T1"}
        if loading:
            body[user.actions.LOADING_ID] = "V_LOADING"
        user.build_user_form(body, client, MagicMock(), {}, MagicMock())
        assert post.call_count == (2 if first_attempt_fails else 1)
        return post.call_args.kwargs["view"]["private_metadata"]

    return open_form


@pytest.mark.parametrize(("loading", "first_attempt_fails"), [(False, False), (False, True), (True, False)])
def test_user_form_records_whose_profile_it_shows(opened_form, loading, first_attempt_fails):
    assert json.loads(opened_form(loading, first_attempt_fails)) == {"f3_user_id": 42}


def test_user_form_saves_when_the_member_is_still_linked_to_the_same_user(opened_form, submit):
    result = submit.run(_minimal_form_values(), private_metadata=opened_form())

    result.save.assert_called_once()
    assert result.save.call_args.args[0] == 42
    result.send_error.assert_not_called()


def test_user_form_opened_before_a_relink_changes_neither_profile(opened_form, submit, monkeypatch):
    opened_for_previous_user = opened_form()
    monkeypatch.setattr(user, "get_user", lambda *_args: SimpleNamespace(user_id=99))

    result = submit.run(_full_form_values(), private_metadata=opened_for_previous_user)

    result.save.assert_not_called()
    result.upload.assert_not_called()
    result.send_error.assert_called_once_with(result.body, result.client, user.FORM_OUT_OF_DATE)
    result.logger.warning.assert_called_once_with("slackbot.profile.save_refused reason=form_out_of_date")


@pytest.mark.parametrize("private_metadata", ["", "{}", "not json"])
def test_user_form_that_does_not_say_whose_profile_it_shows_is_not_saved(submit, private_metadata):
    result = submit.run(_full_form_values(), private_metadata=private_metadata)

    result.save.assert_not_called()
    result.upload.assert_not_called()
    result.send_error.assert_called_once_with(result.body, result.client, user.FORM_OUT_OF_DATE)


def test_nonproduction_user_form_saves_only_the_linked_user_without_slack_profile_fetch(monkeypatch):
    monkeypatch.setattr(constants, "is_production_deployment", lambda: False, raising=False)
    slack_user = SimpleNamespace(user_id=42, slack_id="U_NONPROD_PROFILE")
    helper_functions.SLACK_USERS.clear()
    helper_functions.SLACK_USERS[("T_NONPROD", slack_user.slack_id)] = slack_user
    just_read = {("T_NONPROD", slack_user.slack_id): time.monotonic()}
    monkeypatch.setattr(helper_functions, "_SLACK_USERS_CHECKED_AT", just_read)
    save = MagicMock(return_value={"user": {"id": 42}})
    monkeypatch.setattr(user, "save_profile", save)
    client = MagicMock()

    user.handle_user_form(
        _body(_minimal_form_values(), slack_user.slack_id),
        client,
        MagicMock(),
        {},
        SimpleNamespace(org_id=17, team_id="T_NONPROD"),
    )

    save.assert_called_once()
    assert save.call_args.args[0] == 42
    client.users_info.assert_not_called()


def test_save_profile_patches_the_members_own_profile_as_them(monkeypatch):
    api = MagicMock()
    api.patch.return_value = {"user": {"id": 42}}
    monkeypatch.setattr(user, "get_f3_api_client", lambda: api)

    result = user.save_profile(42, {"f3Name": "Synthetic Test Pax"})

    assert result == {"user": {"id": 42}}
    api.patch.assert_called_once_with("/v1/me/profile", json={"f3Name": "Synthetic Test Pax"}, acting_user_id=42)


def test_opt_out_without_a_region_does_not_clear_a_concurrent_assignment(submit):
    values = _minimal_form_values()
    values[user.USER_FORM_HOME_REGION][user.USER_FORM_HOME_REGION]["selected_option"] = None
    result = submit.run(values)
    member, fields = result.save.call_args.args
    assert member == 42
    assert fields["meta"][user.USER_EMERGENCY_INFO_SHARING] is False
    assert "homeRegionId" not in fields
