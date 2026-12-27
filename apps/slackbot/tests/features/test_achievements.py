import json
import os
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from f3_data_models.models import User_Status

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from features import achievements
from infrastructure.api_client.exceptions import F3ApiError
from scripts.award_achievements import SUPPORTED_THRESHOLD_TYPES
from utilities import constants
from utilities.slack import actions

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
    stored = {
        5: SimpleNamespace(id=5, specific_org_id=REGION_ID, is_active=True, auto_filters={}),
        6: SimpleNamespace(id=6, specific_org_id=99, is_active=True, auto_filters={}),
        7: SimpleNamespace(id=7, specific_org_id=REGION_ID, is_active=False, auto_filters={}),
        8: SimpleNamespace(id=8, specific_org_id=None, is_active=True, auto_filters={}),
    }
    send_error = MagicMock()
    logger = MagicMock()
    monkeypatch.setattr(achievements, "save_achievement", save)
    monkeypatch.setattr(achievements, "deactivate_achievement", deactivate)
    monkeypatch.setattr(achievements, "_find_achievement", stored.get)
    monkeypatch.setattr(achievements, "send_error_response", send_error)

    def submit(values: dict, edit_id=None, org_id=REGION_ID):
        metadata = json.dumps({"edit_achievement_id": edit_id}) if edit_id else "{}"
        body = {"view": {"state": {"values": values}, "private_metadata": metadata}}
        achievements.handle_new_achievement_form(body, MagicMock(), logger, {}, SimpleNamespace(org_id=org_id))
        return body

    def overflow(value: str, org_id=REGION_ID):
        body = {"actions": [{"selected_option": {"value": value}}]}
        achievements.handle_manage_overflow(body, MagicMock(), logger, {}, SimpleNamespace(org_id=org_id))

    return SimpleNamespace(
        save=save,
        deactivate=deactivate,
        send_error=send_error,
        logger=logger,
        submit=submit,
        overflow=overflow,
        stored=stored,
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
    values = _form_values(auto=False, description="Earned by hand")
    # Rule controls left filled in, with a threshold the API would reject, before switching to Manual.
    values.update(
        {
            **_state(achievements.ACHIEVEMENT_NEW_PERIOD, _choice("monthly")),
            **_state(achievements.ACHIEVEMENT_NEW_METRIC, _choice("posts")),
            **_state(achievements.ACHIEVEMENT_NEW_THRESHOLD, {"type": "number_input", "value": "0"}),
        }
    )
    bot.submit(values)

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


def test_manual_edit_leaves_a_prefilled_auto_award_rule_unchanged(bot):
    values = {
        **_form_values(auto=False),
        **_state(achievements.ACHIEVEMENT_NEW_PERIOD, _choice("weekly")),
        **_state(achievements.ACHIEVEMENT_NEW_METRIC, _choice("qs")),
        **_state(achievements.ACHIEVEMENT_NEW_THRESHOLD, {"type": "number_input", "value": "-1"}),
    }

    bot.submit(values, edit_id=5)

    bot.save.assert_called_once_with(
        {
            "id": 5,
            "name": "Synthetic Iron PAX",
            "imageUrl": "https://example.test/badge.png",
            "autoAward": False,
        }
    )


# Clauses with keys the form has no controls for; a mixed clause matches only events meeting all its keys.
FILTERS_OUTSIDE_FORM = {
    "include": [{"ao_org_id": 41}],
    "exclude": [{"first_f_ind": 1, "event_category": ["second_f"]}, {"third_f_ind": 0}],
}


def test_automatic_edit_keeps_filter_clauses_the_form_cannot_show(bot):
    bot.stored[5].auto_filters = {
        "include": [{"event_type_id": [1]}, *FILTERS_OUTSIDE_FORM["include"]],
        "exclude": [*FILTERS_OUTSIDE_FORM["exclude"], {"event_category": ["third_f"]}],
    }

    bot.submit(_form_values(auto=True), edit_id=5)

    # The form's clauses replace the stored ones it shows; the clauses it can't show are kept whole.
    assert bot.save.call_args.args[0]["autoFilters"] == {
        "include": [*FILTERS_OUTSIDE_FORM["include"], *AUTO_FILTERS["include"]],
        "exclude": [*FILTERS_OUTSIDE_FORM["exclude"], *AUTO_FILTERS["exclude"]],
    }


def test_automatic_edit_without_hidden_clauses_saves_the_forms_filters(bot):
    bot.stored[5].auto_filters = {"include": [{"event_type_id": [1]}], "exclude": [{"event_tag_id": [2]}]}

    bot.submit(_form_values(auto=True), edit_id=5)

    assert bot.save.call_args.args[0]["autoFilters"] == AUTO_FILTERS


def test_automatic_edit_sends_a_stored_true_false_f_indicator_as_1_or_0(bot):
    # A direct DB write can store true/false, which the award job accepts but the API refuses.
    bot.stored[5].auto_filters = {"include": [{"first_f_ind": True}], "exclude": [{"third_f_ind": False}]}

    bot.submit(_form_values(auto=True), edit_id=5)

    # True == 1 in Python, so compare the JSON the API receives.
    sent = json.dumps(bot.save.call_args.args[0]["autoFilters"])
    assert sent == json.dumps(
        {
            "include": [{"first_f_ind": 1}, *AUTO_FILTERS["include"]],
            "exclude": [{"third_f_ind": 0}, *AUTO_FILTERS["exclude"]],
        }
    )


def _edit_modal(auto_filters: dict):
    achievement = SimpleNamespace(
        name="Synthetic Iron PAX",
        description=None,
        image_url=None,
        auto_award=True,
        auto_cadence=None,
        auto_threshold_type=None,
        auto_threshold=None,
        auto_filters=auto_filters,
    )
    return achievements.AchievementViews.build_new_achievement_modal(REGION_ID, [], [], edit_achievement=achievement)


@pytest.mark.parametrize(
    "auto_filters, shown",
    [
        (FILTERS_OUTSIDE_FORM, True),
        ({"include": [{"event_type_id": [3]}], "exclude": [{"event_tag_id": [2]}]}, False),
        ({}, False),
    ],
    ids=["hidden_clauses", "form_clauses_only", "no_filters"],
)
def test_edit_form_notes_filter_clauses_it_cannot_show(auto_filters, shown):
    form = _edit_modal(auto_filters)

    assert (form.get_block(achievements.ACHIEVEMENT_NEW_HIDDEN_FILTERS_NOTICE) is not None) == shown


def test_new_achievement_form_has_no_hidden_filter_notice():
    form = achievements.AchievementViews.build_new_achievement_modal(REGION_ID, [], [])

    assert form.get_block(achievements.ACHIEVEMENT_NEW_HIDDEN_FILTERS_NOTICE) is None


def test_new_achievement_form_does_not_offer_posts_at_ao():
    form = achievements.AchievementViews.build_new_achievement_modal(REGION_ID, [], [])
    options = form.get_block(achievements.ACHIEVEMENT_NEW_METRIC).element.options

    assert {option.value for option in options} == SUPPORTED_THRESHOLD_TYPES - {"posts_at_ao"}


def test_edit_form_prefills_a_posts_at_ao_metric():
    achievement = SimpleNamespace(
        name="Synthetic AO Regular",
        description=None,
        image_url=None,
        auto_award=True,
        auto_cadence=None,
        auto_threshold_type="posts_at_ao",
        auto_threshold=10,
        auto_filters={"include": [{"ao_org_id": 55}]},
    )

    form = achievements.AchievementViews.build_new_achievement_modal(REGION_ID, [], [], edit_achievement=achievement)
    element = form.get_block(achievements.ACHIEVEMENT_NEW_METRIC).element

    assert element.initial_option is not None
    assert element.initial_option.value == "posts_at_ao"


def test_edit_form_prefills_only_the_filter_clauses_it_can_show(monkeypatch):
    captured = {}
    monkeypatch.setattr(achievements.SdkBlockView, "set_initial_values", lambda self, values: captured.update(values))
    achievement = SimpleNamespace(
        name="Synthetic Iron PAX",
        description=None,
        image_url=None,
        auto_award=True,
        auto_cadence=None,
        auto_threshold_type=None,
        auto_threshold=None,
        auto_filters={
            "include": [{"event_type_id": [3]}, *FILTERS_OUTSIDE_FORM["include"]],
            "exclude": FILTERS_OUTSIDE_FORM["exclude"],
        },
    )

    achievements.AchievementViews.build_new_achievement_modal(REGION_ID, [], [], edit_achievement=achievement)

    assert captured[achievements.ACHIEVEMENT_NEW_FILTER_INCLUDE_EVENT_TYPE] == ["3"]
    # The second_f category belongs to a kept exclude clause, so showing it would add a broader exclusion on save.
    assert achievements.ACHIEVEMENT_NEW_FILTER_EXCLUDE_CATEGORY not in captured


@pytest.mark.parametrize("edit_id", [6, 7, 8, 404], ids=["other_region", "deleted", "nation_wide", "missing"])
def test_edit_refuses_an_achievement_that_is_not_an_active_one_of_the_regions(bot, edit_id):
    bot.submit(_form_values(), edit_id=edit_id)

    bot.save.assert_not_called()
    assert bot.send_error.call_args.args[2] == "This achievement isn't one of your region's achievements."


def test_edit_refuses_a_workspace_without_a_region_even_for_a_nation_wide_achievement(bot):
    bot.submit(_form_values(), edit_id=8, org_id=None)

    bot.save.assert_not_called()
    assert "isn't linked to a region" in bot.send_error.call_args.args[2]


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


def test_a_refused_edit_with_kept_clauses_points_at_the_hidden_filter(bot):
    bot.stored[5].auto_filters = FILTERS_OUTSIDE_FORM
    detail = {"code": "BAD_REQUEST", "message": "A filter names an AO this achievement can't use"}
    bot.save.side_effect = F3ApiError(400, json.dumps(detail))

    bot.submit(_form_values(), edit_id=5)

    assert bot.send_error.call_args.args[2] == achievements.ACHIEVEMENT_HIDDEN_FILTER_REFUSED
    logged = bot.logger.warning.call_args.args[0]
    assert "slackbot.achievement.save_refused" in logged and "achievement_id=5" in logged


def test_a_refused_edit_with_kept_clauses_points_at_an_autofilters_issue(bot):
    bot.stored[5].auto_filters = FILTERS_OUTSIDE_FORM
    detail = {"code": "BAD_REQUEST", "data": {"issues": [{"path": ["autoFilters", "include"], "code": "custom"}]}}
    bot.save.side_effect = F3ApiError(400, json.dumps(detail))

    bot.submit(_form_values(), edit_id=5)

    assert bot.send_error.call_args.args[2] == achievements.ACHIEVEMENT_HIDDEN_FILTER_REFUSED


@pytest.mark.parametrize("named", ["event type", "event tag"])
def test_a_refused_form_pick_with_only_a_kept_ao_clause_shows_the_apis_reason(bot, named):
    bot.stored[5].auto_filters = {"include": [{"ao_org_id": 41}], "exclude": []}
    message = f"A filter names an {named} this achievement can't use"
    bot.save.side_effect = F3ApiError(400, json.dumps({"code": "BAD_REQUEST", "message": message}))

    bot.submit(_form_values(), edit_id=5)

    assert bot.send_error.call_args.args[2] == message


@pytest.mark.parametrize("named,key", [("event type", "event_type_id"), ("event tag", "event_tag_id")])
def test_a_refused_kept_clause_naming_an_event_type_or_tag_points_at_the_hidden_filter(bot, named, key):
    bot.stored[5].auto_filters = {"include": [{"ao_org_id": 41, key: [7]}], "exclude": []}
    message = f"A filter names an {named} this achievement can't use"
    bot.save.side_effect = F3ApiError(400, json.dumps({"code": "BAD_REQUEST", "message": message}))

    bot.submit(_form_values(), edit_id=5)

    assert bot.send_error.call_args.args[2] == achievements.ACHIEVEMENT_HIDDEN_FILTER_REFUSED


def test_a_refused_filter_with_nothing_kept_shows_the_apis_reason(bot):
    message = "A filter names an AO this achievement can't use"
    bot.save.side_effect = F3ApiError(400, json.dumps({"code": "BAD_REQUEST", "message": message}))

    bot.submit(_form_values(), edit_id=5)

    assert bot.send_error.call_args.args[2] == message


def test_a_refused_edit_with_kept_clauses_shows_a_reason_unrelated_to_filters(bot):
    bot.stored[5].auto_filters = FILTERS_OUTSIDE_FORM
    message = "The image URL must be an http(s) URL"
    bot.save.side_effect = F3ApiError(400, json.dumps({"code": "BAD_REQUEST", "message": message}))

    bot.submit(_form_values(), edit_id=5)

    assert bot.send_error.call_args.args[2] == message


def test_a_conflicting_save_shows_the_apis_reason(bot):
    bot.stored[5].auto_filters = FILTERS_OUTSIDE_FORM
    message = "This achievement's filters changed while saving. Reopen it and try again."
    bot.save.side_effect = F3ApiError(409, json.dumps({"code": "CONFLICT", "message": message}))

    bot.submit(_form_values(), edit_id=5)

    assert bot.send_error.call_args.args[2] == message


def test_other_api_failures_go_to_the_shared_error_handler(bot):
    bot.save.side_effect = F3ApiError(500, "{}")

    with pytest.raises(F3ApiError):
        bot.submit(_form_values())

    bot.send_error.assert_not_called()


def test_delete_deactivates_the_regions_achievement_through_the_api(bot):
    bot.overflow("delete_5")

    bot.deactivate.assert_called_once_with(5)


@pytest.mark.parametrize("achievement_id", [6, 7, 8, 404], ids=["other_region", "deleted", "nation_wide", "missing"])
def test_delete_refuses_an_achievement_that_is_not_an_active_one_of_the_regions(bot, achievement_id):
    bot.overflow(f"delete_{achievement_id}")

    bot.deactivate.assert_not_called()
    assert bot.send_error.call_args.args[2] == "This achievement isn't one of your region's achievements."


def test_delete_refuses_a_workspace_without_a_region_even_for_a_nation_wide_achievement(bot):
    bot.overflow("delete_8", org_id=None)

    bot.deactivate.assert_not_called()
    assert "isn't linked to a region" in bot.send_error.call_args.args[2]


def test_an_unrelated_lookup_error_is_not_shown_as_a_refusal(bot):
    bot.save.side_effect = KeyError("id")

    with pytest.raises(KeyError):
        bot.submit(_form_values())

    bot.send_error.assert_not_called()


@pytest.mark.parametrize("rows, expected", [([], None), (["first"], "first")])
def test_find_achievement_returns_none_for_a_missing_id(monkeypatch, rows, expected):
    find_records = MagicMock(return_value=rows)
    monkeypatch.setattr(achievements.DbManager, "find_records", find_records)

    assert achievements._find_achievement(5) == expected
    (model,) = find_records.call_args.args
    (predicate,) = find_records.call_args.kwargs["filters"]
    assert model is achievements.Achievement
    assert predicate.compare(achievements.Achievement.id == 5)
    assert not predicate.compare(achievements.Achievement.id == 6)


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


@pytest.fixture
def manual_award(monkeypatch):
    monkeypatch.setattr(constants, "ALL_USERS_ARE_ADMINS", True)
    monkeypatch.setattr(achievements, "ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS", [REGION_ID])
    admin = SimpleNamespace(status=User_Status.active)
    admins = MagicMock(return_value=[(admin, None), (admin, SimpleNamespace(slack_id="U_ADMIN"))])
    monkeypatch.setattr(achievements, "get_admin_users", admins)
    options = MagicMock(return_value=[SimpleNamespace(name="Badge", id=5, description="Monthly award")])
    monkeypatch.setattr(achievements.AchievementService, "get_all_achievements", options)
    transaction = MagicMock()
    session = transaction.return_value.__enter__.return_value
    monkeypatch.setattr(achievements, "session_scope", transaction)
    refresh = MagicMock()
    monkeypatch.setattr(achievements, "update_local_region_records", refresh)
    visitor = SimpleNamespace(user_id=21, slack_id="U_VISITOR")
    resolve = MagicMock(return_value=visitor)
    monkeypatch.setattr(achievements, "get_user", resolve)
    region = SimpleNamespace(
        org_id=REGION_ID,
        team_id="T_REGION",
        send_achievements=True,
        achievement_channel="C_AWARDS",
        achievement_send_option="post_summary",
    )
    workspace = SimpleNamespace(settings=vars(region).copy())
    session.scalar.return_value = workspace
    monkeypatch.setattr(achievements.DbManager, "find_first_record", MagicMock(return_value=workspace))
    return SimpleNamespace(
        session=session,
        refresh=refresh,
        workspace=workspace,
        admin=admin,
        admins=admins,
        options=options,
        resolve=resolve,
        write=session.add_all,
        region=region,
        client=MagicMock(),
    )


@pytest.mark.parametrize("actor", [{"user_id": "U_OTHER"}, {"user": {"id": "U_OTHER"}}])
def test_only_region_admins_can_open_manual_awards(manual_award, actor):
    bot = manual_award
    body = {**actor, actions.LOADING_ID: "V_LOADING", "org_id": 99}
    achievements.build_tag_achievement_form(body, bot.client, MagicMock(), {}, bot.region)

    bot.options.assert_not_called()
    bot.admins.assert_called_once_with(REGION_ID, "T_REGION")
    view = bot.client.views_update.call_args.kwargs["view"]
    assert "region admin" in view["blocks"][0]["text"]["text"]
    assert "submit" not in view
    bot.write.assert_not_called()
    bot.client.chat_postMessage.assert_not_called()


@pytest.mark.parametrize("actor", [{"user_id": "U_ADMIN"}, {"user": {"id": "U_ADMIN"}}])
def test_inactive_admin_cannot_open_manual_awards(manual_award, actor):
    bot = manual_award
    bot.admin.status = User_Status.inactive
    body = {**actor, actions.LOADING_ID: "V_LOADING"}
    achievements.build_tag_achievement_form(body, bot.client, MagicMock(), {}, bot.region)
    bot.options.assert_not_called()
    assert "submit" not in bot.client.views_update.call_args.kwargs["view"]
    bot.client.chat_postMessage.assert_not_called()


def _award_submission():
    values = {
        **_state(actions.ACHIEVEMENT_SELECT, _choice("5")),
        **_state(actions.ACHIEVEMENT_PAX, {"type": "multi_users_select", "selected_users": ["U_VISITOR"]}),
        **_state(actions.ACHIEVEMENT_DATE, {"type": "datepicker", "selected_date": "2026-01-12"}),
    }
    return {"user": {"id": "U_ADMIN"}, "view": {"blocks": [], "state": {"values": values}}}


@pytest.mark.parametrize("actor", [{"user_id": "U_ADMIN"}, {"user": {"id": "U_ADMIN"}}])
@pytest.mark.parametrize("revocation", ["role", "inactive"])
def test_access_revoked_after_open_prevents_awards_and_announcements(manual_award, actor, monkeypatch, revocation):
    bot = manual_award
    body = {**actor, actions.LOADING_ID: "V_LOADING"}
    achievements.build_tag_achievement_form(body, bot.client, MagicMock(), {}, bot.region)
    view = bot.client.views_update.call_args.kwargs["view"]
    assert view["callback_id"] == actions.ACHIEVEMENT_TAG_CALLBACK_ID
    assert view["blocks"][0]["element"]["options"][0]["value"] == "5"
    if revocation == "role":
        bot.admins.return_value = []
    else:
        bot.admin.status = User_Status.inactive
    monkeypatch.setattr(achievements.DbManager, "find_records", MagicMock(return_value=[_badge(REGION_ID)]))
    achievements.handle_tag_achievement(_award_submission(), bot.client, MagicMock(), {}, bot.region)
    bot.write.assert_not_called()
    bot.resolve.assert_not_called()
    bot.client.chat_postMessage.assert_called_once()
    denial = bot.client.chat_postMessage.call_args.kwargs
    assert denial["channel"] == "U_ADMIN"
    assert "region admin" in denial["text"]


@pytest.mark.parametrize(
    "settings", [None, {"team_id": "T_REGION", "org_id": 99}, {"team_id": "T_OTHER", "org_id": REGION_ID}]
)
def test_unverified_or_reassigned_workspace_refuses_cached_admin(manual_award, monkeypatch, settings):
    bot = manual_award
    bot.workspace.settings = settings
    monkeypatch.setattr(achievements, "ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS", [REGION_ID, 99])
    monkeypatch.setattr(achievements.DbManager, "find_records", MagicMock(return_value=[_badge(None)]))
    body = {"user_id": "U_ADMIN", actions.LOADING_ID: "V_LOADING"}
    achievements.build_tag_achievement_form(body, bot.client, MagicMock(), {}, bot.region)
    achievements.handle_tag_achievement(_award_submission(), bot.client, MagicMock(), {}, bot.region)
    bot.options.assert_not_called()
    bot.resolve.assert_not_called()
    bot.write.assert_not_called()
    bot.client.chat_postMessage.assert_called_once()
    assert bot.client.chat_postMessage.call_args.kwargs["channel"] == "U_ADMIN"
    assert bot.refresh.call_count == 2
    assert (
        bot.client.chat_postMessage.call_args.kwargs["text"]
        == "Workspace settings changed. Reopen the achievement form."
    )


def _badge(owner, active=True):
    return SimpleNamespace(
        specific_org_id=owner,
        is_active=active,
        name="Badge",
        description=None,
        image_url=None,
        auto_cadence=achievements.Achievement_Cadence.monthly,
    )


@pytest.mark.parametrize(
    "rows",
    [[_badge(99)], [_badge(REGION_ID, active=False)], [], [_badge(None, active=False)]],
    ids=["foreign", "inactive", "missing", "inactive-national"],
)
def test_admin_cannot_award_foreign_inactive_or_missing_achievement(manual_award, monkeypatch, rows):
    bot = manual_award
    monkeypatch.setattr(achievements.DbManager, "find_records", MagicMock(return_value=rows))
    achievements.handle_tag_achievement(_award_submission(), bot.client, MagicMock(), {}, bot.region)
    bot.write.assert_not_called()
    bot.resolve.assert_not_called()
    bot.client.chat_postMessage.assert_called_once()
    denial = bot.client.chat_postMessage.call_args.kwargs
    assert denial["channel"] == "U_ADMIN"
    assert "achievement" in denial["text"].lower()


def test_achievement_deactivated_during_recipient_lookup_is_refused(manual_award, monkeypatch):
    bot = manual_award
    lookup = MagicMock(return_value=[_badge(REGION_ID)])
    monkeypatch.setattr(achievements.DbManager, "find_records", lookup)

    def deactivate(*args):
        lookup.return_value = [_badge(REGION_ID, active=False)]
        return bot.resolve.return_value

    bot.resolve.side_effect = deactivate
    achievements.handle_tag_achievement(_award_submission(), bot.client, MagicMock(), {}, bot.region)
    bot.resolve.assert_called_once()
    bot.write.assert_not_called()
    bot.client.chat_postMessage.assert_called_once()
    assert bot.client.chat_postMessage.call_args.kwargs["channel"] == "U_ADMIN"


@pytest.mark.parametrize("owner", [REGION_ID, None])
def test_reassignment_during_recipient_lookup_prevents_award(manual_award, monkeypatch, owner):
    bot = manual_award
    monkeypatch.setattr(achievements.DbManager, "find_records", MagicMock(return_value=[_badge(owner)]))

    def reassign(*args):
        bot.workspace.settings["org_id"] = 99
        return bot.resolve.return_value

    bot.resolve.side_effect = reassign
    achievements.handle_tag_achievement(_award_submission(), bot.client, MagicMock(), {}, bot.region)
    bot.resolve.assert_called_once()
    bot.write.assert_not_called()
    bot.client.chat_postMessage.assert_called_once()
    assert bot.client.chat_postMessage.call_args.kwargs["channel"] == "U_ADMIN"
    assert bot.refresh.call_count == 1
    assert (
        bot.client.chat_postMessage.call_args.kwargs["text"]
        == "Workspace settings changed. Reopen the achievement form."
    )


@pytest.mark.parametrize("owner", [REGION_ID, None])
def test_admin_can_award_a_visitor_and_announce(manual_award, monkeypatch, owner):
    bot = manual_award
    bot.region.achievement_channel = "C_STALE"
    monkeypatch.setattr(achievements.DbManager, "find_records", MagicMock(return_value=[_badge(owner)]))
    achievements.handle_tag_achievement(_award_submission(), bot.client, MagicMock(), {}, bot.region)
    bot.admins.assert_called_once_with(REGION_ID, "T_REGION")
    bot.write.assert_called_once()
    (award,) = bot.write.call_args.args[0]
    assert (award.achievement_id, award.user_id) == (5, 21)
    bot.client.chat_postMessage.assert_called_once_with(channel="C_AWARDS", text="🏆 *Badge*\nEarned by <@U_VISITOR>")


@pytest.mark.parametrize("missing", ["actor", "team", "region", "alpha", "other_region"])
def test_submission_requires_verified_region_admin(manual_award, monkeypatch, missing):
    bot = manual_award
    body = _award_submission()
    if missing == "actor":
        del body["user"]
    elif missing == "team":
        bot.region.team_id = None
    elif missing == "region":
        bot.region.org_id = None
    elif missing == "alpha":
        monkeypatch.setattr(achievements, "ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS", [])
    else:
        body["org_id"] = 99
        bot.admins.side_effect = lambda org, team: (
            [(bot.admin, SimpleNamespace(slack_id="U_ADMIN"))] if org == 99 else []
        )
    lookup = MagicMock(return_value=[])
    monkeypatch.setattr(achievements.DbManager, "find_records", lookup)
    achievements.handle_tag_achievement(body, bot.client, MagicMock(), {}, bot.region)
    lookup.assert_not_called()
    bot.write.assert_not_called()
    if missing == "actor":
        bot.client.chat_postMessage.assert_not_called()
    else:
        bot.client.chat_postMessage.assert_called_once()
        assert bot.client.chat_postMessage.call_args.kwargs["channel"] == "U_ADMIN"


def test_missing_actor_replaces_loading_view_without_sending_a_dm(manual_award):
    bot = manual_award
    body = {actions.LOADING_ID: "V_LOADING"}
    achievements.build_tag_achievement_form(body, bot.client, MagicMock(), {}, bot.region)
    bot.client.views_update.assert_called_once()
    update = bot.client.views_update.call_args.kwargs
    assert update["view_id"] == "V_LOADING"
    assert "region admin" in update["view"]["blocks"][0]["text"]["text"]
    assert "submit" not in update["view"]
    bot.options.assert_not_called()
    bot.write.assert_not_called()
    bot.client.chat_postMessage.assert_not_called()


def test_no_achievements_placeholder_is_refused_before_lookup(manual_award, monkeypatch):
    bot = manual_award
    body = _award_submission()
    key = actions.ACHIEVEMENT_SELECT
    body["view"]["state"]["values"][key][key] = _choice("None")
    lookup = MagicMock(return_value=[])
    monkeypatch.setattr(achievements.DbManager, "find_records", lookup)
    achievements.handle_tag_achievement(body, bot.client, MagicMock(), {}, bot.region)
    lookup.assert_not_called()
    bot.resolve.assert_not_called()
    bot.write.assert_not_called()
    bot.client.chat_postMessage.assert_called_once()
    denial = bot.client.chat_postMessage.call_args.kwargs
    assert denial["channel"] == "U_ADMIN"
    assert denial["text"] == achievements.NOT_REGION_ACHIEVEMENT


def _section_text(blocks, block_id):
    return next(block.text.text for block in blocks if getattr(block, "block_id", None) == block_id)


def test_config_achievement_list_escapes_user_supplied_text():
    achievement = SimpleNamespace(
        name="<!channel> test", description="<@U2> & friends", specific_org_id=REGION_ID, auto_award=False
    )

    form = achievements.AchievementViews.build_config_modal(
        SimpleNamespace(send_achievements=0, achievement_send_option=None, achievement_channel=None), [achievement]
    )

    assert _section_text(form.blocks, achievements.ACHIEVEMENT_CONFIG_ACHIEVEMENTS_LIST) == (
        "• *&lt;!channel&gt; test* (📍 Region, Manual): _&lt;@U2&gt; &amp; friends_"
    )


def test_config_achievement_list_stays_within_the_section_limit():
    achievements_list = [
        SimpleNamespace(name="&" * 100, description="&" * 500, specific_org_id=REGION_ID, auto_award=False)
        for _ in range(10)
    ]

    form = achievements.AchievementViews.build_config_modal(
        SimpleNamespace(send_achievements=0, achievement_send_option=None, achievement_channel=None), achievements_list
    )

    text = _section_text(form.blocks, achievements.ACHIEVEMENT_CONFIG_ACHIEVEMENTS_LIST)
    assert len(text) <= 3000
    assert text.endswith("_…and 9 more_")


def test_config_achievement_list_keeps_every_entry_when_it_fits():
    achievements_list = [
        SimpleNamespace(name=f"Award {index}", description="Short", specific_org_id=REGION_ID, auto_award=False)
        for index in range(1, 4)
    ]

    form = achievements.AchievementViews.build_config_modal(
        SimpleNamespace(send_achievements=0, achievement_send_option=None, achievement_channel=None), achievements_list
    )

    text = _section_text(form.blocks, achievements.ACHIEVEMENT_CONFIG_ACHIEVEMENTS_LIST)
    assert text.split("\n") == [f"• *Award {index}* (📍 Region, Manual): _Short_" for index in range(1, 4)]
    assert "…and" not in text


def test_config_achievement_list_omits_a_missing_description():
    form = achievements.AchievementViews.build_config_modal(
        SimpleNamespace(send_achievements=0, achievement_send_option=None, achievement_channel=None),
        [SimpleNamespace(name="Ironman", description=None, specific_org_id=REGION_ID, auto_award=False)],
    )

    assert _section_text(form.blocks, achievements.ACHIEVEMENT_CONFIG_ACHIEVEMENTS_LIST) == (
        "• *Ironman* (📍 Region, Manual)"
    )


def test_manage_achievement_list_escapes_user_supplied_text():
    form = achievements.AchievementViews.build_manage_modal([SimpleNamespace(id=7, name="<!channel>", auto_award=True)])

    assert form.blocks[1].text.text == "*&lt;!channel&gt;*\n🤖 Auto"


def _tag_achievement(bot, monkeypatch, send_option, *, name, description):
    badge = _badge(REGION_ID)
    badge.name = name
    badge.description = description
    monkeypatch.setattr(achievements.DbManager, "find_records", MagicMock(return_value=[badge]))
    bot.resolve.return_value = SimpleNamespace(user_id=1, slack_id="U1")
    bot.workspace.settings.update(achievement_channel="C-ACH", achievement_send_option=send_option)
    achievements.handle_tag_achievement(_award_submission(), bot.client, MagicMock(), {}, bot.region)
    (award,) = bot.write.call_args.args[0]
    assert (award.achievement_id, award.user_id) == (5, 1)
    return bot.client


@pytest.mark.parametrize("send_option", ["post_individually", "post_summary", "send_in_dms_only"])
def test_tag_announcements_escape_achievement_text_and_keep_pax_mentions(manual_award, monkeypatch, send_option):
    client = _tag_achievement(
        manual_award, monkeypatch, send_option, name="<!channel> test", description="<@U2> & friends"
    )

    client.chat_postMessage.assert_called_once()
    message = client.chat_postMessage.call_args.kwargs
    assert "<!channel>" not in message["text"]
    assert "<@U2>" not in message["text"]
    assert "&lt;!channel&gt; test" in message["text"]
    assert "&lt;@U2&gt; &amp; friends" in message["text"]
    if send_option == "send_in_dms_only":
        assert message["channel"] == "U1"
    else:
        assert message["channel"] == "C-ACH"
        assert "<@U1>" in message["text"]


@pytest.mark.parametrize(
    ("send_option", "expected"),
    [
        ("post_individually", "🏆 *Ironman*\n\nEarned by <@U1>!"),
        ("post_summary", "🏆 *Ironman*\nEarned by <@U1>"),
        ("send_in_dms_only", "🎉 Congratulations! You've earned an achievement!\n\n🏆 *Ironman*"),
    ],
)
def test_tag_announcements_omit_a_missing_description(manual_award, monkeypatch, send_option, expected):
    client = _tag_achievement(manual_award, monkeypatch, send_option, name="Ironman", description=None)

    client.chat_postMessage.assert_called_once()
    assert client.chat_postMessage.call_args.kwargs["text"] == expected


def test_every_recipient_gets_an_award_in_the_selected_period(manual_award, monkeypatch):
    bot = manual_award
    monkeypatch.setattr(achievements.DbManager, "find_records", MagicMock(return_value=[_badge(REGION_ID)]))
    monkeypatch.setattr(achievements, "current_date_cst", lambda: "TODAY")
    bot.resolve.side_effect = lambda slack_id, *_: SimpleNamespace(
        user_id={"U_VISITOR": 21, "U_SECOND": 22}[slack_id], slack_id=slack_id
    )
    body = _award_submission()
    values = body["view"]["state"]["values"]
    values[actions.ACHIEVEMENT_PAX][actions.ACHIEVEMENT_PAX]["selected_users"] = ["U_VISITOR", "U_SECOND"]
    values[actions.ACHIEVEMENT_DATE][actions.ACHIEVEMENT_DATE]["selected_date"] = "2025-03-12"
    achievements.handle_tag_achievement(body, bot.client, MagicMock(), {}, bot.region)
    awards = bot.write.call_args.args[0]
    assert [(a.user_id, a.award_year, a.award_period, a.date_awarded) for a in awards] == [
        (21, 2025, 3, "TODAY"),
        (22, 2025, 3, "TODAY"),
    ]


@pytest.mark.parametrize(
    ("stored", "channels"),
    [
        ({"send_achievements": False}, []),
        ({"achievement_send_option": "post_individually"}, ["C_AWARDS"]),
        ({"achievement_send_option": "send_in_dms_only"}, ["U_VISITOR"]),
    ],
)
def test_announcement_follows_stored_settings(manual_award, monkeypatch, stored, channels):
    bot = manual_award
    bot.region.achievement_channel = "C_STALE"
    bot.workspace.settings.update(stored)
    monkeypatch.setattr(achievements.DbManager, "find_records", MagicMock(return_value=[_badge(REGION_ID)]))
    achievements.handle_tag_achievement(_award_submission(), bot.client, MagicMock(), {}, bot.region)
    bot.write.assert_called_once()
    assert [call.kwargs["channel"] for call in bot.client.chat_postMessage.call_args_list] == channels


def test_duplicate_holder_named_privately_without_announcement(manual_award, monkeypatch):
    bot = manual_award
    bot.session.scalars.return_value = [21]
    bot.resolve.side_effect = [
        SimpleNamespace(user_id=21, slack_id="U_VISITOR"),
        SimpleNamespace(user_id=22, slack_id="U_SECOND"),
    ]
    body = _award_submission()
    body["view"]["state"]["values"][actions.ACHIEVEMENT_PAX][actions.ACHIEVEMENT_PAX]["selected_users"] = [
        "U_VISITOR",
        "U_SECOND",
    ]
    monkeypatch.setattr(achievements.DbManager, "find_records", MagicMock(return_value=[_badge(REGION_ID)]))
    achievements.handle_tag_achievement(body, bot.client, MagicMock(), {}, bot.region)
    bot.write.assert_not_called()
    bot.client.chat_postMessage.assert_called_once()
    message = bot.client.chat_postMessage.call_args.kwargs
    assert message["channel"] == "U_ADMIN"
    assert "<@U_VISITOR>" in message["text"]
    assert "U_SECOND" not in message["text"]
    assert "Remove" in message["text"]
    assert "blocks" not in message


def test_reopening_uses_refreshed_workspace_for_new_admin(manual_award, monkeypatch):
    from utilities import helper_functions

    bot = manual_award
    bot.workspace.settings["org_id"] = 99
    monkeypatch.setattr(achievements, "ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS", [REGION_ID, 99])
    monkeypatch.setattr(helper_functions, "REGION_RECORDS", {"T_REGION": bot.region})
    monkeypatch.setattr(achievements.DbManager, "find_records", MagicMock(return_value=[bot.workspace]))
    monkeypatch.setattr(achievements, "update_local_region_records", helper_functions.update_local_region_records)
    body = {"user_id": "U_ADMIN", actions.LOADING_ID: "V_LOADING"}
    logger = MagicMock()
    achievements.build_tag_achievement_form(body, bot.client, logger, {}, bot.region)
    assert "Workspace settings changed" in bot.client.views_update.call_args.kwargs["view"]["blocks"][0]["text"]["text"]
    bot.admins.assert_not_called()
    refreshed = helper_functions.get_region_record("T_REGION", body, {}, bot.client, logger)
    achievements.build_tag_achievement_form(body, bot.client, logger, {}, refreshed)
    bot.admins.assert_called_once_with(99, "T_REGION")
    bot.options.assert_called_once_with(99)


def test_individual_posts_use_write_time_settings_and_one_mention_per_account(manual_award, monkeypatch):
    bot = manual_award
    bot.session.scalar.return_value = SimpleNamespace(
        settings={**bot.workspace.settings, "achievement_send_option": "post_individually"}
    )
    monkeypatch.setattr(achievements.DbManager, "find_records", MagicMock(return_value=[_badge(REGION_ID)]))
    bot.resolve.side_effect = [
        SimpleNamespace(user_id=21, slack_id="U_VISITOR"),
        SimpleNamespace(user_id=21, slack_id="U_ALIAS"),
        SimpleNamespace(user_id=22, slack_id="U_SECOND"),
    ]
    body = _award_submission()
    values = body["view"]["state"]["values"]
    values[actions.ACHIEVEMENT_PAX][actions.ACHIEVEMENT_PAX]["selected_users"] = ["U_VISITOR", "U_ALIAS", "U_SECOND"]
    achievements.handle_tag_achievement(body, bot.client, MagicMock(), {}, bot.region)
    assert [award.user_id for award in bot.write.call_args.args[0]] == [21, 22]
    assert [call.kwargs["text"] for call in bot.client.chat_postMessage.call_args_list] == [
        "🏆 *Badge*\n\nEarned by <@U_VISITOR>!",
        "🏆 *Badge*\n\nEarned by <@U_SECOND>!",
    ]
