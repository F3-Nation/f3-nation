"""Store and read Strava connections through the F3 API.

The bot never reads or writes ``user_strava_credentials``. Tokens stay in the
API's response only long enough to call Strava, and are not logged.
"""

import json
import logging

from infrastructure.api_client.client import get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiError, F3ApiNotFoundError

_OWNERSHIP = "strava_ownership_conflict"
# The API waits up to 10s for Strava, then writes. The shared client's 8s
# default would drop a slow success after the OAuth state is already used.
_API_TIMEOUT_SECONDS = 20.0


class StravaOwnershipConflict(Exception):
    """The athlete already belongs to another F3 profile; keep its owner."""


class StravaNotConnectedError(Exception):
    """No stored Strava connection; its message is safe to show to the member."""


class StravaProviderError(Exception):
    """Strava refused the exchange or returned an unusable bundle."""


def _reason(error: F3ApiError) -> str | None:
    try:
        body = json.loads(error.detail)
    except (TypeError, ValueError):
        return None
    if not isinstance(body, dict):
        return None
    message = body.get("message")
    if isinstance(message, str):
        return message
    data = body.get("data")
    if isinstance(data, dict) and isinstance(data.get("code"), str):
        return data["code"]
    return None


def save_connection(user_id: int, code: str) -> bool:
    """Ask the API to exchange ``code`` and store the connection for ``user_id``."""
    if not isinstance(code, str) or not code:
        raise ValueError("Invalid Strava authorization code")
    try:
        get_f3_api_client().post(
            "/v1/strava/connection",
            json={"userId": user_id, "code": code},
            timeout_seconds=_API_TIMEOUT_SECONDS,
        )
    except F3ApiError as error:
        reason = _reason(error)
        if error.status_code == 409 and reason == _OWNERSHIP:
            logging.warning("strava.credentials.ownership_conflict user_id=%s", user_id)
            raise StravaOwnershipConflict("Strava account is already connected to another F3 profile") from None
        if error.status_code == 502 and reason == "strava_provider_failed":
            logging.warning("strava.credentials.provider_failed user_id=%s", user_id)
            raise StravaProviderError("Strava could not complete the connection") from None
        logging.error(
            "strava.credentials.storage_failed operation=save user_id=%s status=%s reason=%s",
            user_id,
            error.status_code,
            _reason(error),
        )
        raise RuntimeError("Strava credential storage failed") from None
    logging.info("strava.credentials.saved")
    return True


def get_access_token(user_id: int) -> str | None:
    """A usable access token, or None when the member has no connection."""
    try:
        body = get_f3_api_client().get(
            f"/v1/strava/access-token/{user_id}",
            timeout_seconds=_API_TIMEOUT_SECONDS,
        )
    except F3ApiNotFoundError as error:
        if _reason(error) == "strava_not_connected":
            return None
        logging.error("strava.credentials.storage_failed operation=read user_id=%s status=404", user_id)
        raise RuntimeError("Strava credential storage failed") from None
    except F3ApiError as error:
        logging.error(
            "strava.credentials.storage_failed operation=read user_id=%s status=%s reason=%s",
            user_id,
            error.status_code,
            _reason(error),
        )
        raise RuntimeError("Strava credential storage failed") from None
    token = body.get("accessToken") if isinstance(body, dict) else None
    if not isinstance(token, str) or not token:
        raise RuntimeError("Strava credential storage failed")
    return token
