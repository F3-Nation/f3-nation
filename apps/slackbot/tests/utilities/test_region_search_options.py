from types import SimpleNamespace
from unittest.mock import MagicMock, patch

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
    # The calendar drops inactive regions, so the search doesn't offer them.
    assert "orgs.is_active IS true" in str(name_filter)


def test_downrange_region_search_still_offers_inactive_regions():
    body = {"action_id": actions.DOWNRANGE_REGION_SELECT, "value": "broo"}
    with patch.object(options, "DbManager") as database:
        database.find_records.return_value = []

        options.handle_request(body, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    (name_filter,) = database.find_records.call_args.kwargs["filters"]
    assert "is_active" not in str(name_filter)
