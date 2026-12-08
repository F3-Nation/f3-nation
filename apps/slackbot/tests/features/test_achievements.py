import json
import os
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from features import achievements
from infrastructure.api_client.exceptions import F3ApiError

REGION_ID = 17


def _state(action: str, element: dict) -> dict:
    return {action: {action: element}}


def _text(value):
    return {"type": "plain_text_input", "value": value}


def _choice(value):
    return {"type": "static_select", "selected_option": {"value": value} if value else None}


def _many(kind: str, values: list) -> dict:
    return {"type": kind, "selected_options": [{"value": v} for v in values]}


def _form_values(auto: bool = True, description=None) -> dict:
    return {
        **_state(achievements.ACHIEVEMENT_NEW_NAME, _text("Synthetic Iron PAX")),
        **_state(achievements.ACHIEVEMENT_NEW_DESCRIPTION, _text(description)),
        **_state(achievements.ACHIEVEMENT_NEW_IMAGE, _text("https://example.test/badge.png")),
        **_state(
            achievements.ACHIEVEMENT_NEW_AUTO_MANUAL,
            {"type": "radio_buttons", "selected_option": {"value": "auto" if auto else "manual"}},
        ),
        **_state(achievements.ACHIEVEMENT_NEW_PERIOD, _choice("monthly" if auto else None)),
        **_state(achievements.ACHIEVEMENT_NEW_METRIC, _choice("posts" if auto else None)),
        **_state(achievements.ACHIEVEMENT_NEW_THRESHOLD, {"type": "number_input", "value": "20" if auto else None}),
        **_state(achievements.ACHIEVEMENT_NEW_FILTER_INCLUDE_CATEGORY, _many("checkboxes", ["first_f"])),
        **_state(achievements.ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TYPE, _many("multi_static_select", ["3", "4"])),
        **_state(achievements.ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TAG, _many("multi_static_select", [])),
        **_state(achievements.ACHIEVEMENT_NEW_FILTER_EXCLUDE_CATEGORY, _many("checkboxes", [])),
        **_state(achievements.ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TYPE, _many("multi_static_select", ["none"])),
        **_state(achievements.ACHIEVEMENT_NEW_FILTER_EXCLUDE_EVENT_TAG, _many("multi_static_select", ["9"])),
    }


@pytest.fixture
def bot(monkeypatch):
    """Drives the real handlers with raw payloads; the API calls and the prior-state read are patched."""
    save = MagicMock(return_value={"achievement": {"id": 5}})
    deactivate = MagicMock(return_value={"achievementId": 5})
    stored = {5: SimpleNamespace(id=5, specific_org_id=REGION_ID), 6: SimpleNamespace(id=6, specific_org_id=99)}
    send_error = MagicMock()
    logger = MagicMock()
    monkeypatch.setattr(achievements, "save_achievement", save)
    monkeypatch.setattr(achievements, "deactivate_achievement", deactivate)
    monkeypatch.setattr(achievements.AchievementService, "get_achievement", staticmethod(stored.get))
    monkeypatch.setattr(achievements, "send_error_response", send_error)
    region = SimpleNamespace(org_id=REGION_ID)

    def submit(values: dict, edit_id=None, org_id=REGION_ID):
        metadata = json.dumps({"edit_achievement_id": edit_id}) if edit_id else "{}"
        body = {"view": {"state": {"values": values}, "private_metadata": metadata}}
        achievements.handle_new_achievement_form(body, MagicMock(), logger, {}, SimpleNamespace(org_id=org_id))
        return body

    def overflow(value: str):
        body = {"actions": [{"selected_option": {"value": value}}]}
        achievements.handle_manage_overflow(body, MagicMock(), logger, {}, region)

    return SimpleNamespace(
        save=save, deactivate=deactivate, send_error=send_error, logger=logger, submit=submit, overflow=overflow
    )


AUTO_FILTERS = {
    "include": [{"event_category": ["first_f"]}, {"event_type_id": [3, 4]}],
    "exclude": [{"event_tag_id": [9]}],
}


def test_new_automatic_achievement_is_saved_through_the_api_for_the_region(bot):
    bot.submit(_form_values(auto=True))

    bot.save.assert_called_once_with(
        {
            "name": "Synthetic Iron PAX",
            "imageUrl": "https://example.test/badge.png",
            "autoAward": True,
            "autoCadence": "monthly",
            "autoThreshold": 20,
            "autoThresholdType": "posts",
            "autoFilters": AUTO_FILTERS,
            "specificOrgId": REGION_ID,
        }
    )


def test_new_manual_achievement_is_saved_with_empty_filters(bot):
    bot.submit(_form_values(auto=False, description="Earned by hand"))

    bot.save.assert_called_once_with(
        {
            "name": "Synthetic Iron PAX",
            "description": "Earned by hand",
            "imageUrl": "https://example.test/badge.png",
            "autoAward": False,
            "autoFilters": {},
            "specificOrgId": REGION_ID,
        }
    )


def test_edit_sends_only_the_fields_the_form_supplied(bot):
    bot.submit(_form_values(auto=False), edit_id=5)

    bot.save.assert_called_once_with(
        {
            "id": 5,
            "name": "Synthetic Iron PAX",
            "imageUrl": "https://example.test/badge.png",
            "autoAward": False,
        }
    )


@pytest.mark.parametrize("edit_id", [6, 404])
def test_edit_refuses_an_achievement_this_region_does_not_own(bot, edit_id):
    bot.submit(_form_values(), edit_id=edit_id)

    bot.save.assert_not_called()
    assert bot.send_error.call_args.args[2] == "This achievement isn't one of your region's achievements."


def test_create_refuses_a_workspace_without_a_region(bot):
    bot.submit(_form_values(), org_id=None)

    bot.save.assert_not_called()
    assert "isn't linked to a region" in bot.send_error.call_args.args[2]


def test_a_refused_save_shows_the_apis_reason(bot):
    bot.save.side_effect = F3ApiError(400, json.dumps({"code": "BAD_REQUEST", "message": "Name is required"}))

    body = bot.submit(_form_values())

    bot.send_error.assert_called_once()
    assert bot.send_error.call_args.args[0] is body
    assert bot.send_error.call_args.args[2] == "Name is required"


@pytest.mark.parametrize(
    "detail",
    [
        json.dumps({"code": "BAD_REQUEST", "message": "Input validation failed", "data": {"issues": [{}]}}),
        "not json",
        json.dumps(["unexpected"]),
    ],
)
def test_a_refused_save_without_a_usable_reason_shows_a_general_one(bot, detail):
    bot.save.side_effect = F3ApiError(400, detail)

    bot.submit(_form_values())

    assert bot.send_error.call_args.args[2] == achievements.ACHIEVEMENT_SAVE_REFUSED


def test_a_refused_save_logs_codes_and_fields_but_no_input_values(bot):
    detail = {
        "code": "BAD_REQUEST",
        "message": "Input validation failed",
        "data": {"issues": [{"path": ["imageUrl"], "code": "custom", "message": "https://secret.test/x"}]},
    }
    bot.save.side_effect = F3ApiError(400, json.dumps(detail))

    bot.submit(_form_values())

    logged = bot.logger.warning.call_args.args[0]
    assert "code=BAD_REQUEST issues=imageUrl:custom" in logged
    assert f"org_id={REGION_ID}" in logged
    assert "secret" not in logged and "Synthetic" not in logged


def test_other_api_failures_go_to_the_shared_error_handler(bot):
    bot.save.side_effect = F3ApiError(500, "{}")

    with pytest.raises(F3ApiError):
        bot.submit(_form_values())

    bot.send_error.assert_not_called()


def test_delete_deactivates_the_regions_achievement_through_the_api(bot):
    bot.overflow("delete_5")

    bot.deactivate.assert_called_once_with(5)


def test_delete_refuses_another_regions_achievement(bot):
    bot.overflow("delete_6")

    bot.deactivate.assert_not_called()
    assert bot.send_error.call_args.args[2] == "This achievement isn't one of your region's achievements."


def test_save_achievement_posts_to_the_achievement_endpoint_as_the_bot(monkeypatch):
    api = MagicMock()
    api.post.return_value = {"achievement": {"id": 5}}
    monkeypatch.setattr(achievements, "get_f3_api_client", lambda: api)

    assert achievements.save_achievement({"id": 5, "name": "X"}) == {"achievement": {"id": 5}}
    api.post.assert_called_once_with("/v1/achievement", json={"id": 5, "name": "X"})


def test_deactivate_achievement_deletes_by_id(monkeypatch):
    api = MagicMock()
    api.delete.return_value = {"achievementId": 5}
    monkeypatch.setattr(achievements, "get_f3_api_client", lambda: api)

    assert achievements.deactivate_achievement(5) == {"achievementId": 5}
    api.delete.assert_called_once_with("/v1/achievement/id/5")
