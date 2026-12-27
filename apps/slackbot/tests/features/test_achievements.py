import json
import os
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
import requests

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from features import achievements
from infrastructure.api_client.exceptions import F3ApiError
from scripts.award_achievements import SUPPORTED_THRESHOLD_TYPES
from utilities.builders import send_error_response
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


# The fixture below replaces award_achievement; this is the real one.
AWARD_ACHIEVEMENT = achievements.award_achievement


@pytest.fixture
def award_bot(monkeypatch):
    """Drives the real tag handler with a raw payload; the API call and the reads are patched."""
    award = MagicMock(return_value={"awardedUserIds": [101, 102], "alreadyAwardedUserIds": []})
    send_error = MagicMock()
    client = MagicMock()
    logger = MagicMock()
    inactive_names = MagicMock(return_value=[])
    users = {"U1": 101, "U2": 102}
    stored = {
        5: SimpleNamespace(id=5, name="Iron <PAX>", description="Synthetic", image_url="https://example.test/b.png"),
    }
    monkeypatch.setattr(achievements, "award_achievement", award)
    monkeypatch.setattr(achievements, "inactive_user_names", inactive_names)
    monkeypatch.setattr(achievements, "send_error_response", send_error)
    monkeypatch.setattr(achievements.AchievementService, "get_achievement", staticmethod(stored.get))
    monkeypatch.setattr(
        achievements,
        "get_user",
        lambda slack_id, *_: SimpleNamespace(slack_id=slack_id, user_id=users[slack_id]),
    )

    def submit(send_option="post_individually", org_id=REGION_ID, send=1):
        body = {
            "user": {"id": "UADMIN"},
            "view": {
                "blocks": [],
                "state": {
                    "values": {
                        **_state(actions.ACHIEVEMENT_SELECT, _choice("5")),
                        **_state(
                            actions.ACHIEVEMENT_PAX, {"type": "multi_users_select", "selected_users": ["U1", "U2"]}
                        ),
                        **_state(actions.ACHIEVEMENT_DATE, {"type": "datepicker", "selected_date": "2026-04-15"}),
                    }
                },
            },
        }
        region = SimpleNamespace(
            org_id=org_id,
            send_achievements=send,
            achievement_channel="C1",
            achievement_send_option=send_option,
        )
        achievements.handle_tag_achievement(body, client, logger, {}, region)
        return [(call.kwargs["channel"], call.kwargs["text"]) for call in client.chat_postMessage.call_args_list]

    return SimpleNamespace(
        award=award,
        inactive_names=inactive_names,
        send_error=send_error,
        client=client,
        logger=logger,
        submit=submit,
    )


def test_tagging_awards_every_pax_in_one_call_with_the_picked_date(award_bot):
    award_bot.submit()

    award_bot.award.assert_called_once_with(5, REGION_ID, [101, 102], "2026-04-15")


@pytest.mark.parametrize(
    "send_option,channels",
    [("post_individually", ["C1", "C1"]), ("post_summary", ["C1"]), ("send_in_dms_only", ["U1", "U2"])],
)
def test_tagging_announces_every_new_award_and_sends_no_notice(award_bot, send_option, channels):
    messages = award_bot.submit(send_option)

    assert [channel for channel, _ in messages] == channels
    assert all("*Iron" in text for _, text in messages)


@pytest.mark.parametrize(
    "send_option,announced_in", [("post_individually", "C1"), ("post_summary", "C1"), ("send_in_dms_only", "U2")]
)
def test_tagging_announces_only_new_awards_and_tells_the_submitter_who_already_had_it(
    award_bot, send_option, announced_in
):
    award_bot.award.return_value = {"awardedUserIds": [102], "alreadyAwardedUserIds": [101]}

    (channel, announcement), (notice_channel, notice) = award_bot.submit(send_option)

    assert channel == announced_in
    assert "<@U1>" not in announcement
    assert notice_channel == "UADMIN"
    assert "<@U1>" in notice and "<@U2>" not in notice
    assert "Iron &lt;PAX&gt;" in notice


def test_tagging_announces_nothing_when_everyone_already_had_the_award(award_bot):
    award_bot.award.return_value = {"awardedUserIds": [], "alreadyAwardedUserIds": [101, 102]}

    messages = award_bot.submit("post_summary")

    assert [channel for channel, _ in messages] == ["UADMIN"]


def test_tagging_with_announcements_off_still_tells_the_submitter_who_already_had_it(award_bot):
    award_bot.award.return_value = {"awardedUserIds": [102], "alreadyAwardedUserIds": [101]}

    assert [channel for channel, _ in award_bot.submit(send=0)] == ["UADMIN"]


def test_tagging_refuses_a_workspace_without_a_region(award_bot):
    assert award_bot.submit(org_id=None) == []

    award_bot.award.assert_not_called()
    assert award_bot.send_error.call_args.args[2] == achievements.UNLINKED_WORKSPACE


def test_an_inactive_pax_is_named_and_nobody_is_awarded(award_bot):
    award_bot.inactive_names.return_value = ["Synthetic Two"]

    assert award_bot.submit() == []

    assert [pax.user_id for pax in award_bot.inactive_names.call_args.args[0]] == [101, 102]
    award_bot.award.assert_not_called()
    assert award_bot.send_error.call_args.args[2] == (
        "Nobody was awarded: these PAX have inactive F3 accounts: Synthetic Two. "
        "Remove them, or have them reactivate their account, then try again."
    )


def test_a_long_list_of_inactive_pax_still_fits_a_slack_section(award_bot):
    award_bot.inactive_names.return_value = [f"<{n:03}>" + "x" * 35 for n in range(200)]
    award_bot.send_error.side_effect = send_error_response

    ((channel, text),) = award_bot.submit()

    (block,) = award_bot.client.chat_postMessage.call_args.kwargs["blocks"]
    assert channel == "UADMIN"
    assert len(block["text"]["text"]) <= 3000
    assert "&lt;000&gt;" in text and " more. Remove them" in text
    award_bot.award.assert_not_called()


@pytest.mark.parametrize(
    "detail,shown",
    [
        (
            '{"code": "BAD_REQUEST", "message": "This region can\'t award this achievement"}',
            "This region can't award this achievement",
        ),
        (
            '{"code": "BAD_REQUEST", "message": "x", "data": {"issues": [{"path": ["userIds"], "code": "too_big"}]}}',
            "The achievement couldn't be awarded. Reopen the form and try again.",
        ),
    ],
)
def test_a_refused_award_shows_a_reason_and_announces_nothing(award_bot, detail, shown):
    award_bot.award.side_effect = F3ApiError(400, detail)

    assert award_bot.submit() == []
    assert award_bot.send_error.call_args.args[2] == shown
    logged = award_bot.logger.warning.call_args.args[0]
    assert "slackbot.achievement.award_refused" in logged
    assert "code=BAD_REQUEST" in logged and f"org_id={REGION_ID}" in logged and "achievement_id=5" in logged


def test_a_failed_announcement_does_not_stop_the_others_or_look_like_a_failed_award(award_bot):
    award_bot.client.chat_postMessage.side_effect = [RuntimeError("synthetic"), None, None]

    messages = award_bot.submit("send_in_dms_only")

    assert [channel for channel, _ in messages] == ["U1", "U2", "UADMIN"]
    notice = messages[-1][1]
    assert "*Iron &lt;PAX&gt;* awards were saved" in notice and "couldn't be sent" in notice
    assert "<@U1>" in notice and "<@U2>" not in notice
    award_bot.logger.log.assert_called_once()
    logged = award_bot.logger.log.call_args.args[2]
    assert "slackbot.achievement.announce_failed" in logged and "user_ids=101 " in logged
    award_bot.send_error.assert_not_called()


def test_a_failed_summary_names_every_new_award(award_bot):
    award_bot.client.chat_postMessage.side_effect = [RuntimeError("synthetic"), None]

    _, (_, notice) = award_bot.submit("post_summary")

    assert "<@U1>" in notice and "<@U2>" in notice
    assert "user_ids=101,102 " in award_bot.logger.log.call_args.args[2]


def test_a_failed_announcement_still_tells_the_submitter_who_already_had_it(award_bot):
    award_bot.award.return_value = {"awardedUserIds": [102], "alreadyAwardedUserIds": [101]}
    award_bot.client.chat_postMessage.side_effect = [RuntimeError("synthetic"), None]

    (_, _), (channel, notice) = award_bot.submit("post_summary")

    assert channel == "UADMIN"
    assert "couldn't be sent" in notice and "<@U1>" in notice


def test_a_failed_notice_to_the_submitter_does_not_look_like_a_failed_award(award_bot):
    award_bot.award.return_value = {"awardedUserIds": [102], "alreadyAwardedUserIds": [101]}
    award_bot.client.chat_postMessage.side_effect = [None, RuntimeError("synthetic")]

    messages = award_bot.submit("post_summary")

    assert [channel for channel, _ in messages] == ["C1", "UADMIN"]
    assert "slackbot.achievement.notice_failed" in award_bot.logger.log.call_args.args[2]
    award_bot.send_error.assert_not_called()


def test_other_award_failures_go_to_the_shared_error_handler(award_bot):
    award_bot.award.side_effect = F3ApiError(403, "{}")

    with pytest.raises(F3ApiError):
        award_bot.submit()
    award_bot.client.chat_postMessage.assert_not_called()


@pytest.mark.parametrize("status", [0, 500, 504])
def test_an_award_with_an_unknown_outcome_is_not_called_a_failure(award_bot, status):
    award_bot.award.side_effect = F3ApiError(status, "synthetic")

    assert award_bot.submit() == []
    assert award_bot.send_error.call_args.args[2] == achievements.ACHIEVEMENT_AWARD_UNCONFIRMED
    logged = award_bot.logger.log.call_args.args[2]
    assert "slackbot.achievement.award_unconfirmed" in logged and f"status={status}" in logged


def test_an_unconfirmed_award_logs_why_no_answer_came(award_bot):
    error = F3ApiError(0, "synthetic")
    error.__cause__ = requests.ReadTimeout("synthetic detail")
    award_bot.award.side_effect = error

    award_bot.submit()

    logged = award_bot.logger.log.call_args.args[2]
    assert "cause=ReadTimeout" in logged and "synthetic detail" not in logged


@pytest.mark.parametrize("already", [False, True])
def test_two_slack_accounts_for_one_pax_count_once(award_bot, monkeypatch, already):
    monkeypatch.setattr(achievements, "get_user", lambda slack_id, *_: SimpleNamespace(slack_id=slack_id, user_id=101))
    award_bot.award.return_value = {
        "awardedUserIds": [] if already else [101],
        "alreadyAwardedUserIds": [101] if already else [],
    }

    ((_, text),) = award_bot.submit()

    assert award_bot.award.call_args.args[2] == [101]
    assert "<@U1>" in text and "<@U2>" not in text


def test_award_achievement_posts_to_the_award_endpoint_as_the_bot(monkeypatch):
    api = MagicMock()
    api.post.return_value = {"awardedUserIds": [101], "alreadyAwardedUserIds": []}
    monkeypatch.setattr(achievements, "get_f3_api_client", lambda: api)

    assert achievements.award_achievement(5, REGION_ID, [101], "2026-04-15") == api.post.return_value
    api.post.assert_called_once_with(
        "/v1/achievement/id/5/award",
        json={"orgId": REGION_ID, "userIds": [101], "earnedOn": "2026-04-15"},
        timeout_seconds=20.0,
    )


@pytest.mark.parametrize(
    "reply",
    [None, "", "<html>", [], {}, {"awardedUserIds": [101]}, {"awardedUserIds": None, "alreadyAwardedUserIds": []}],
)
def test_an_unreadable_award_reply_is_an_unknown_outcome(award_bot, monkeypatch, reply):
    api = MagicMock()
    api.post.return_value = reply
    monkeypatch.setattr(achievements, "get_f3_api_client", lambda: api)
    award_bot.award.side_effect = AWARD_ACHIEVEMENT

    assert award_bot.submit() == []
    assert award_bot.send_error.call_args.args[2] == achievements.ACHIEVEMENT_AWARD_UNCONFIRMED
    assert "slackbot.achievement.award_unconfirmed" in award_bot.logger.log.call_args.args[2]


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


def _tag_achievement(monkeypatch, send_option, *, name, description):
    achievement = SimpleNamespace(name=name, description=description, image_url=None, auto_cadence=None)

    class FakeService:
        def get_achievement(self, achievement_id):
            assert achievement_id == 5
            return achievement

    monkeypatch.setattr(achievements, "AchievementService", FakeService)
    monkeypatch.setattr(achievements, "inactive_user_names", lambda users: [])
    monkeypatch.setattr(
        achievements, "award_achievement", lambda *_: {"awardedUserIds": [1], "alreadyAwardedUserIds": []}
    )
    monkeypatch.setattr(
        achievements, "get_user", lambda pax, region_record, client, logger: SimpleNamespace(user_id=1, slack_id="U1")
    )
    client = MagicMock()
    region_record = SimpleNamespace(
        send_achievements=True,
        achievement_channel="C-ACH",
        achievement_send_option=send_option,
        team_id="T1",
        org_id=REGION_ID,
    )
    body = {
        "view": {
            "blocks": [],
            "state": {
                "values": {
                    "achievement-select": {
                        "achievement-select": {"type": "static_select", "selected_option": {"value": "5"}}
                    },
                    "achievement-pax": {"achievement-pax": {"type": "multi_users_select", "selected_users": ["U1"]}},
                    "achievement-date": {"achievement-date": {"type": "datepicker", "selected_date": "2026-12-20"}},
                }
            },
        }
    }

    achievements.handle_tag_achievement(body, client, MagicMock(), {}, region_record)
    return client


@pytest.mark.parametrize("send_option", ["post_individually", "post_summary", "send_in_dms_only"])
def test_tag_announcements_escape_achievement_text_and_keep_pax_mentions(monkeypatch, send_option):
    client = _tag_achievement(monkeypatch, send_option, name="<!channel> test", description="<@U2> & friends")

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
def test_tag_announcements_omit_a_missing_description(monkeypatch, send_option, expected):
    client = _tag_achievement(monkeypatch, send_option, name="Ironman", description=None)

    client.chat_postMessage.assert_called_once()
    assert client.chat_postMessage.call_args.kwargs["text"] == expected
