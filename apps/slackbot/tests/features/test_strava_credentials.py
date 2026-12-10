import json
import logging
from unittest.mock import MagicMock, patch

import pytest

from infrastructure.api_client.exceptions import F3ApiError, F3ApiNotFoundError
from infrastructure.strava_credentials import (
    StravaOwnershipConflict,
    StravaProviderError,
    get_access_token,
    save_connection,
)


def _error(status, message):
    return F3ApiError(status, json.dumps({"message": message}))


@patch("infrastructure.strava_credentials.get_f3_api_client")
def test_save_posts_the_code_and_logs_no_token(get_client, caplog):
    caplog.set_level(logging.INFO)
    client = MagicMock()
    get_client.return_value = client

    assert save_connection(12, "auth-code") is True

    client.post.assert_called_once_with(
        "/v1/strava/connection",
        json={"userId": 12, "code": "auth-code"},
        timeout_seconds=20.0,
    )
    assert "auth-code" not in caplog.text


@patch("infrastructure.strava_credentials.get_f3_api_client")
def test_save_maps_ownership_conflict(get_client):
    get_client.return_value.post.side_effect = _error(409, "strava_ownership_conflict")

    with pytest.raises(StravaOwnershipConflict):
        save_connection(12, "auth-code")


@patch("infrastructure.strava_credentials.get_f3_api_client")
def test_save_maps_provider_failure_without_the_body(get_client, caplog):
    get_client.return_value.post.side_effect = F3ApiError(
        502,
        json.dumps({"message": "strava_provider_failed", "detail": "synthetic-secret-body"}),
    )

    with pytest.raises(StravaProviderError):
        save_connection(12, "auth-code")
    assert "synthetic-secret-body" not in caplog.text


@patch("infrastructure.strava_credentials.get_f3_api_client")
def test_save_other_failures_are_storage_errors(get_client, caplog):
    caplog.set_level(logging.ERROR)
    get_client.return_value.post.side_effect = _error(500, "strava_not_configured")

    with pytest.raises(RuntimeError, match="storage failed"):
        save_connection(12, "auth-code")
    assert "operation=save" in caplog.text
    assert "reason=strava_not_configured" in caplog.text


@pytest.mark.parametrize(
    "error",
    [
        F3ApiError(409, '{"message":"other"}'),
        F3ApiError(502, '{"message":"other"}'),
        F3ApiError(409, "not json"),
    ],
)
@patch("infrastructure.strava_credentials.get_f3_api_client")
def test_save_unrelated_status_is_a_storage_error(get_client, error):
    get_client.return_value.post.side_effect = error

    with pytest.raises(RuntimeError, match="storage failed") as raised:
        save_connection(42, "code")
    assert not isinstance(raised.value, StravaOwnershipConflict)
    assert not isinstance(raised.value, StravaProviderError)


@patch("infrastructure.strava_credentials.get_f3_api_client")
def test_save_reads_the_conflict_code_from_data(get_client):
    get_client.return_value.post.side_effect = F3ApiError(409, '{"data":{"code":"strava_ownership_conflict"}}')

    with pytest.raises(StravaOwnershipConflict):
        save_connection(42, "code")


def test_save_rejects_an_empty_code():
    with pytest.raises(ValueError):
        save_connection(12, "")


@patch("infrastructure.strava_credentials.get_f3_api_client")
def test_get_returns_only_the_access_token(get_client, caplog):
    caplog.set_level(logging.DEBUG)
    get_client.return_value.get.return_value = {
        "accessToken": "synthetic-access",
        "refreshToken": "synthetic-refresh",
    }

    assert get_access_token(12) == "synthetic-access"
    get_client.return_value.get.assert_called_once_with("/v1/strava/access-token/12", timeout_seconds=20.0)
    assert "synthetic-refresh" not in caplog.text


@patch("infrastructure.strava_credentials.get_f3_api_client")
def test_get_missing_connection_is_none(get_client):
    get_client.return_value.get.side_effect = F3ApiNotFoundError(404, json.dumps({"message": "strava_not_connected"}))

    assert get_access_token(12) is None


@patch("infrastructure.strava_credentials.get_f3_api_client")
def test_get_missing_route_is_an_outage(get_client):
    get_client.return_value.get.side_effect = F3ApiNotFoundError(404, "Not Found")

    with pytest.raises(RuntimeError, match="storage failed"):
        get_access_token(12)


@patch("infrastructure.strava_credentials.get_f3_api_client")
def test_get_other_failures_are_storage_errors(get_client):
    get_client.return_value.get.side_effect = _error(500, "nope")

    with pytest.raises(RuntimeError, match="storage failed"):
        get_access_token(12)
