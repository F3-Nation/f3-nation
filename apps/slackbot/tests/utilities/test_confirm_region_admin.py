from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from utilities import builders

REGION = SimpleNamespace(org_id=7, team_id="T_SYNTHETIC")
ADMINS = [
    (SimpleNamespace(id=100), SimpleNamespace(slack_id="U_ADMIN")),
    (SimpleNamespace(id=999), None),
]


@pytest.mark.parametrize(
    ("body", "all_users_are_admins", "allowed"),
    [
        ({"user": {"id": "U_ADMIN"}}, False, True),
        ({"user": {"id": "U_OTHER"}}, False, False),
        ({}, False, False),
        ({"user": {"id": "U_OTHER"}}, True, True),
    ],
)
def test_only_a_current_region_admin_is_confirmed(monkeypatch, body, all_users_are_admins, allowed):
    get_admin_users = MagicMock(return_value=ADMINS)
    send_error = MagicMock()
    monkeypatch.setattr(builders, "get_admin_users", get_admin_users)
    monkeypatch.setattr(builders, "send_error_response", send_error)
    monkeypatch.setattr(builders.constants, "ALL_USERS_ARE_ADMINS", all_users_are_admins)
    client = MagicMock()

    assert builders.confirm_region_admin(body, client, MagicMock(), REGION) is allowed

    if not all_users_are_admins:
        get_admin_users.assert_called_once_with(7, slack_team_id="T_SYNTHETIC")
    if allowed:
        send_error.assert_not_called()
    else:
        send_error.assert_called_once_with(body, client, builders.NOT_REGION_ADMIN)
