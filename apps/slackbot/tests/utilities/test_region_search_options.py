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
    [
        actions.CALENDAR_HOME_REGION_SEARCH,
        actions.DOWNRANGE_REGION_SELECT,
        options.connect_form.SELECT_REGION,
        options.paxminer_mapping.PAXMINER_REGION,
    ],
)
def test_a_long_region_name_does_not_hide_the_other_matches(action_id):
    # Slack shows no suggestions at all when one of them is over 75 characters.
    regions = [SimpleNamespace(id=1, name="n" * 75), SimpleNamespace(id=2, name="n" * 76)]
    with patch.object(options, "DbManager") as database:
        database.find_records.return_value = regions

        result = options.handle_request(
            {"action_id": action_id, "value": "nnn"}, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=9)
        )

    assert [(o["text"]["text"], o["value"]) for o in result] == [("n" * 75, "1"), ("n" * 74 + "…", "2")]


def test_the_home_region_search_shortens_a_long_name():
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "n"}
    with patch.object(options, "get_f3_api_client") as client:
        client.return_value.get_suggestion_json.return_value = {
            "orgs": [{"id": 3, "name": "n" * 76, "isHomeRegionEligible": True}]
        }

        result = options.handle_request(body, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    assert result == [{"text": {"type": "plain_text", "text": "n" * 74 + "…"}, "value": "3"}]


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
        get = client.return_value.get_suggestion_json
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


@pytest.mark.parametrize(
    ("status", "level"),
    [(200, "error"), (401, "error"), (403, "error"), (429, "warning"), (503, "warning"), (0, "warning")],
)
def test_user_settings_does_not_offer_unverified_regions_when_the_api_fails(status, level):
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "north"}
    with patch.object(options, "get_f3_api_client") as client:
        logger = MagicMock()
        client.return_value.get_suggestion_json.side_effect = options.F3ApiError(status, "Unavailable")
        assert options.handle_request(body, MagicMock(), logger, {}, SimpleNamespace(org_id=1)) == []
        getattr(logger, level).assert_called_once_with("Home region lookup failed: status=%s", status)


@pytest.mark.parametrize(
    "response",
    [
        None,
        "invalid",
        {"orgs": [{"id": 1, "name": "North", "isActive": True}]},
        {"orgs": [{"id": 1, "name": "North", "isHomeRegionEligible": "false"}]},
    ],
)
def test_home_region_search_logs_and_fails_closed_on_invalid_responses(response):
    logger = MagicMock()
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "north"}
    with patch.object(options, "get_f3_api_client") as client:
        client.return_value.get_suggestion_json.return_value = response
        assert options.handle_request(body, MagicMock(), logger, {}, SimpleNamespace(org_id=1)) == []
    logger.error.assert_called_once_with("Invalid home region response")


def test_home_region_search_stops_waiting_before_slack_ack_deadline():
    from threading import Event

    release = Event()
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "north"}
    with patch.object(options, "get_f3_api_client") as client:
        client.return_value.get_suggestion_json.side_effect = lambda path, **kwargs: (
            release.wait(3) or {"orgs": [{"id": 1, "name": "North", "isHomeRegionEligible": True}]}
        )
        logger = MagicMock()
        try:
            assert options.handle_request(body, MagicMock(), logger, {}, SimpleNamespace(org_id=1)) == []
            logger.warning.assert_called_once_with("Home region lookup timed out")
        finally:
            release.set()


def test_home_region_search_limits_matches_after_filtering_in_api_order():
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "north"}
    with patch.object(options, "get_f3_api_client") as client:
        client.return_value.get_suggestion_json.return_value = {
            "orgs": [{"id": i, "name": f"North {i:02}", "isHomeRegionEligible": i > 1} for i in range(1, 53)]
        }
        result = options.handle_request(body, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))
    assert [option["value"] for option in result] == [str(i) for i in range(2, 52)]


def test_home_region_search_drops_excess_requests_and_recovers():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier, Event

    started = Barrier(5, timeout=5)
    release = Event()
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "north"}
    logger = MagicMock()

    def search():
        return options.handle_request(body, MagicMock(), logger, {}, SimpleNamespace(org_id=1))

    def stalled(*args, **kwargs):
        started.wait()
        release.wait(5)
        raise TimeoutError()

    with patch.object(options, "get_f3_api_client") as client, ThreadPoolExecutor(max_workers=4) as callers:
        client.return_value.get_suggestion_json.side_effect = stalled
        with ThreadPoolExecutor(max_workers=4) as workers, patch.object(options, "_region_lookups", workers):
            pending = [callers.submit(search) for _ in range(4)]
            try:
                started.wait()
                for request in pending:
                    assert request.result(timeout=3) == []
                assert logger.warning.call_count == 4
                with patch.object(workers, "submit", wraps=workers.submit) as submit:
                    assert search() == []
                    submit.assert_not_called()
                logger.warning.assert_called_with("Home region lookup at capacity")
            finally:
                release.set()
        assert logger.warning.call_count == 5
        client.return_value.get_suggestion_json.side_effect = None
        client.return_value.get_suggestion_json.return_value = {
            "orgs": [{"id": 1, "name": "North", "isHomeRegionEligible": True}]
        }
        assert search() == [{"text": {"type": "plain_text", "text": "North"}, "value": "1"}]


def test_missing_home_region_client_configuration_is_not_logged_verbatim():
    body = {"type": "block_suggestion", "action_id": options.user_form.USER_FORM_HOME_REGION, "value": "north"}
    logger = MagicMock()
    with patch.object(options, "get_f3_api_client", side_effect=ValueError("sensitive configuration")):
        assert options.handle_request(body, MagicMock(), logger, {}, SimpleNamespace(org_id=1)) == []
    logger.error.assert_called_once_with("Home region lookup configuration error")
