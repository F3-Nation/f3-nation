from unittest.mock import MagicMock

import pytest

from infrastructure import f3_users
from infrastructure.api_client.exceptions import F3ApiError


def _use_client(monkeypatch, **behavior):
    client = MagicMock()
    client.post.configure_mock(**behavior)
    monkeypatch.setattr(f3_users, "get_f3_api_client", lambda: client)
    return client


def test_find_or_create_user_posts_the_fields_under_the_bots_own_key(monkeypatch):
    client = _use_client(monkeypatch, return_value={"userId": 42, "created": True})

    result = f3_users.find_or_create_user({"email": "a@example.invalid", "f3Name": "A", "homeRegionId": None})

    assert result == {"userId": 42, "created": True}
    client.post.assert_called_once_with(
        "/v1/user/find-or-create",
        json={"email": "a@example.invalid", "f3Name": "A", "homeRegionId": None},
    )


def test_find_or_create_users_returns_ids_in_order_and_allows_a_long_save(monkeypatch):
    client = _use_client(
        monkeypatch, return_value={"users": [{"userId": 9, "created": True}, {"userId": 4, "created": False}]}
    )
    users = [{"email": "b@example.invalid"}, {"email": "a@example.invalid"}]

    assert f3_users.find_or_create_users(users) == [9, 4]
    client.post.assert_called_once_with("/v1/user/find-or-create/bulk", json={"users": users}, timeout_seconds=60)


@pytest.mark.parametrize("call", [f3_users.find_or_create_user, lambda user: f3_users.find_or_create_users([user])])
def test_api_failures_reach_the_caller(monkeypatch, call):
    _use_client(monkeypatch, side_effect=F3ApiError(503, "down"))

    with pytest.raises(F3ApiError):
        call({"email": "a@example.invalid"})


@pytest.mark.parametrize("reply", ["<html>", None, {}, {"userId": 1}, {"users": []}, {"users": [{}]}])
@pytest.mark.parametrize("call", [f3_users.find_or_create_user, lambda user: f3_users.find_or_create_users([user])])
def test_unexpected_reply_is_an_api_failure(monkeypatch, call, reply):
    _use_client(monkeypatch, return_value=reply)

    with pytest.raises(F3ApiError) as error:
        call({"email": "a@example.invalid"})
    assert error.value.status_code == 0
