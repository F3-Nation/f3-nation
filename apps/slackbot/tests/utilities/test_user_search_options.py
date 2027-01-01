from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from features import user as user_form
from utilities import options
from utilities.slack import actions


def _searched_filters(action_id):
    body = {"action_id": action_id, "value": "rabbit"}
    with patch.object(options, "DbManager") as database:
        database.find_records.return_value = []
        options.handle_request(body, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))
    return [
        str(f.compile(compile_kwargs={"literal_binds": True}))
        for f in database.find_records.call_args.kwargs["filters"]
    ]


def test_the_backblast_downrange_pax_search_offers_only_active_users():
    # The API refuses a backblast with an inactive attendee.
    assert "users.status = 'active'" in _searched_filters(actions.USER_OPTION_LOAD)


@pytest.mark.parametrize("action_id", [user_form.USER_FORM_BROUGHT_BY, actions.EMERGENCY_DR_USER_SELECT])
def test_other_user_searches_still_offer_inactive_users(action_id):
    assert not any("users.status" in f for f in _searched_filters(action_id))


@pytest.mark.parametrize(
    "action_id", [actions.USER_OPTION_LOAD, user_form.USER_FORM_BROUGHT_BY, actions.EMERGENCY_DR_USER_SELECT]
)
def test_a_name_and_region_too_long_together_are_shortened(action_id):
    # Slack shows no suggestions at all when one of them is over 75 characters.
    user = SimpleNamespace(id=8, f3_name="Rabbit", home_region_org=SimpleNamespace(name="r" * 67))
    with patch.object(options, "DbManager") as database:
        database.find_records.return_value = [user]

        result = options.handle_request(
            {"action_id": action_id, "value": "rabbit"}, MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1)
        )

    assert result == [{"text": {"type": "plain_text", "text": "Rabbit (" + "r" * 66 + "…"}, "value": "8"}]
