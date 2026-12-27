from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from utilities import options
from utilities.slack import actions


def test_calendar_region_search_offers_matching_regions():
    body = {"action_id": actions.CALENDAR_HOME_REGION_SEARCH, "value": "broo"}
    with patch.object(options, "DbManager") as database:
        database.find_records.return_value = [SimpleNamespace(id=200, name="Brook")]

        result = options.handle_request(body, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    assert result == [{"text": {"type": "plain_text", "text": "Brook"}, "value": "200"}]
    (name_filter,) = database.find_records.call_args.kwargs["filters"]
    assert "lower(orgs.name) LIKE" in str(name_filter) and "orgs.org_type" in str(name_filter)
    # The calendar drops inactive regions and always shows its own, so the search offers neither.
    compiled = str(name_filter.compile(compile_kwargs={"literal_binds": True}))
    assert "orgs.is_active IS true" in compiled
    assert "orgs.id != 1" in compiled


@pytest.mark.parametrize(
    "action_id",
    [actions.DOWNRANGE_REGION_SELECT, options.connect_form.SELECT_REGION, options.paxminer_mapping.PAXMINER_REGION],
)
def test_non_profile_lookups_still_offer_inactive_regions(action_id):
    body = {"type": "block_suggestion", "action_id": action_id, "value": "broo"}
    with patch.object(options, "DbManager") as database:
        database.find_records.return_value = []

        options.handle_request(body, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    (name_filter,) = database.find_records.call_args.kwargs["filters"]
    assert "is_active" not in str(name_filter)
    assert "orgs.id !=" not in str(name_filter)


def test_user_settings_search_offers_only_matching_home_region_destinations():
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "BROO"}
    with patch.object(options, "get_f3_api_client") as client:
        get = client.return_value.get
        get.return_value = {
            "orgs": [
                {"id": 1, "name": "Brook Retired", "isActive": False, "isHomeRegionEligible": False},
                {"id": 2, "name": "Brook Inactive Area", "isActive": True, "isHomeRegionEligible": False},
                {"id": 3, "name": "North Brook", "isActive": True, "isHomeRegionEligible": True},
                {"id": 4, "name": "South", "isActive": True, "isHomeRegionEligible": True},
            ]
        }
        result = options.handle_request(body, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    assert result == [{"text": {"type": "plain_text", "text": "North Brook"}, "value": "3"}]
    get.assert_called_once_with("/v1/me/regions")


def test_user_settings_does_not_offer_unverified_regions_when_the_api_fails():
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "north"}
    with patch.object(options, "get_f3_api_client") as client:
        client.return_value.get.side_effect = options.F3ApiError(503, "Unavailable")
        assert options.handle_request(body, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1)) == []


@pytest.mark.parametrize(
    "response",
    [
        None,
        "invalid",
        {"orgs": [{"id": 1, "name": "North", "isActive": True}]},
        {"orgs": [{"id": 1, "name": "North", "isHomeRegionEligible": "false"}]},
    ],
)
def test_home_region_search_warns_and_fails_closed_on_invalid_responses(response):
    logger = MagicMock()
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "north"}
    with patch.object(options, "get_f3_api_client") as client:
        client.return_value.get.return_value = response
        assert options.handle_request(body, MagicMock(), logger, {}, SimpleNamespace(org_id=1)) == []
    logger.warning.assert_called_once()


def test_home_region_search_stops_waiting_before_slack_ack_deadline():
    from threading import Event

    release = Event()
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "north"}
    with patch.object(options, "get_f3_api_client") as client:
        client.return_value.get.side_effect = lambda path: (
            release.wait(3) or {"orgs": [{"id": 1, "name": "North", "isHomeRegionEligible": True}]}
        )
        try:
            assert options.handle_request(body, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1)) == []
        finally:
            release.set()


def test_home_region_search_limits_matches_after_filtering_in_api_order():
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "north"}
    with patch.object(options, "get_f3_api_client") as client:
        client.return_value.get.return_value = {
            "orgs": [{"id": i, "name": f"North {i:02}", "isHomeRegionEligible": i > 1} for i in range(1, 53)]
        }
        result = options.handle_request(body, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))
    assert [option["value"] for option in result] == [str(i) for i in range(2, 52)]
