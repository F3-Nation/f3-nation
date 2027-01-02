"""
F3 Nation REST API HTTP client.

Injects the required ``Authorization`` and ``Client`` headers on every
request. Ordinary requests share a connection pool. Suggestions use a
dedicated connection so a deadline can interrupt an in-flight read.

Required environment variable:
    F3_API_KEY  –  Bearer token / API key for the F3 Nation API.

Required outside production:
    F3_API_BASE_URL  –  The API to call. When ``SLACKBOT_ENV`` is
                        ``production`` it defaults to
                        https://api.f3nation.com; in any other environment
                        an unset or blank value raises ``ValueError``
                        rather than defaulting to the Production API.
                        ``check_api_base_url`` applies the same rule at
                        process start.

Optional:
    F3_API_ACT_FOR_USERS  –  ``true`` sends the acting user a caller names
                        (the ``acting-user-id`` header), so the API checks
                        that member's permissions and records them as the
                        actor. Any other value sends calls under the bot's
                        own key. Turn it on only once the key holds the
                        act-for-users role: the API refuses the header from
                        a key without it.
"""

from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import requests

from infrastructure.api_client.exceptions import F3ApiAuthError, F3ApiError, F3ApiNotFoundError
from utilities.constants import is_production_deployment

_DEFAULT_BASE_URL = "https://api.f3nation.com"
_CLIENT_IDENTIFIER = "f3-nation-slack-bot"
_DEFAULT_TIMEOUT_SECONDS = 8.0
_SUGGESTION_REQUEST = Path(__file__).with_name("suggestion_request.py")
_ACTING_USER_HEADER = "acting-user-id"

logger = logging.getLogger(__name__)


def _api_base_url_missing() -> bool:
    """F3_API_BASE_URL is required, and unset or blank, because SLACKBOT_ENV is not production."""
    return not os.environ.get("F3_API_BASE_URL", "").strip() and not is_production_deployment()


def check_api_base_url() -> bool:
    """Log `slack.f3_api.base_url_missing` at ERROR if F3ApiClient would refuse to start.

    Call it at process start, so a deploy without F3_API_BASE_URL fails there
    instead of at the first API call.
    """
    if _api_base_url_missing():
        event = "slack.f3_api.base_url_missing"
        logger.error(event, extra={"json_fields": {"event": event}})
        return False
    return True


class F3ApiClient:
    """Attach API credentials and map HTTP failures to typed exceptions."""

    def __init__(self) -> None:
        api_key = os.environ.get("F3_API_KEY")
        if not api_key:
            raise ValueError("F3_API_KEY is required for F3ApiClient")

        # Header validation errors can include the full bearer token in a traceback.
        if "\r" in api_key or "\n" in api_key:
            raise ValueError("Invalid F3_API_KEY")

        if _api_base_url_missing():
            raise ValueError("F3_API_BASE_URL is required for F3ApiClient when SLACKBOT_ENV is not production")
        base_url = (os.environ.get("F3_API_BASE_URL", "").strip() or _DEFAULT_BASE_URL).rstrip("/")
        timeout_raw = os.environ.get("F3_API_TIMEOUT_SECONDS", str(_DEFAULT_TIMEOUT_SECONDS))

        self._base_url = base_url
        self._acts_for_users = os.environ.get("F3_API_ACT_FOR_USERS") == "true"
        self._timeout_seconds = _DEFAULT_TIMEOUT_SECONDS
        try:
            self._timeout_seconds = float(timeout_raw)
        except (TypeError, ValueError):
            self._timeout_seconds = _DEFAULT_TIMEOUT_SECONDS

        self._session = requests.Session()
        self._headers = {
            "Authorization": f"Bearer {api_key}",
            "Client": _CLIENT_IDENTIFIER,
            "Content-Type": "application/json",
        }
        self._session.headers.update(self._headers)

    # ------------------------------------------------------------------
    # Public verb methods
    # ------------------------------------------------------------------

    def get(
        self,
        path: str,
        params: dict[str, Any] | None = None,
        timeout_seconds: float | None = None,
    ) -> Any:
        """``timeout_seconds`` replaces the client's timeout for an endpoint known to
        take longer, when it is the longer of the two."""
        return self._request("get", path, params=params, timeout_seconds=timeout_seconds)

    def get_suggestion_json(self, path: str) -> Any:
        """Bound DNS, connection setup and response reads without touching pooled requests."""
        # A socket timeout cannot cancel getaddrinfo. Run only this lookup in
        # a child that subprocess.run kills and reaps on timeout. Credentials
        # travel through stdin, not the process list or the inherited environment.
        payload = (f"{self._base_url}{path}", self._headers, min(self._timeout_seconds, 0.5))
        try:
            result = subprocess.run(
                [sys.executable, "-I", "-S", str(_SUGGESTION_REQUEST)],
                input=json.dumps(payload).encode(),
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                env={key: os.environ[key] for key in ("SSL_CERT_FILE", "SSL_CERT_DIR") if key in os.environ},
                timeout=1.0,
                check=True,
            )
        except subprocess.TimeoutExpired:
            raise TimeoutError from None
        except (OSError, subprocess.CalledProcessError):
            raise F3ApiError(0, "Suggestion network error") from None
        status, _, body = result.stdout.partition(b"\n")
        if status == b"timeout":
            raise TimeoutError
        if status != b"200":
            raise F3ApiError(int(status), "Suggestion lookup failed")
        try:
            return json.loads(body)
        except ValueError:
            raise F3ApiError(200, "Invalid suggestion JSON") from None

    def post(
        self,
        path: str,
        json: dict[str, Any] | None = None,
        acting_user_id: int | None = None,
        timeout_seconds: float | None = None,
    ) -> Any:
        """``acting_user_id`` is the F3 id the bot links to the Slack user Slack
        authenticated on the request being handled; never an id a user typed
        or one read back from view metadata. ``timeout_seconds`` replaces the
        client's timeout for an endpoint known to take longer, when it is the longer
        of the two."""
        return self._request("post", path, acting_user_id=acting_user_id, timeout_seconds=timeout_seconds, json=json)

    def put(self, path: str, json: dict[str, Any] | None = None, acting_user_id: int | None = None) -> Any:
        """``acting_user_id`` is the F3 id the bot links to the Slack user Slack
        authenticated on the request being handled; never an id a user typed
        or one read back from view metadata."""
        return self._request("put", path, acting_user_id=acting_user_id, json=json)

    def patch(self, path: str, json: dict[str, Any] | None = None, acting_user_id: int | None = None) -> Any:
        """``acting_user_id`` is the F3 id the bot links to the Slack user Slack
        authenticated on the request being handled; never an id a user typed
        or one read back from view metadata."""
        return self._request("patch", path, acting_user_id=acting_user_id, json=json)

    def delete(self, path: str, json: dict[str, Any] | None = None) -> Any:
        return self._request("delete", path, json=json)

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------

    def _request(
        self,
        method: str,
        path: str,
        acting_user_id: int | None = None,
        timeout_seconds: float | None = None,
        **kwargs,
    ) -> Any:
        request_fn = getattr(self._session, method)
        if acting_user_id is not None and self._acts_for_users:
            kwargs["headers"] = {_ACTING_USER_HEADER: str(acting_user_id)}
        url = f"{self._base_url}{path}"
        try:
            response = request_fn(url, timeout=max(timeout_seconds or 0, self._timeout_seconds), **kwargs)
        except requests.RequestException as exc:
            raise F3ApiError(0, f"Network error calling F3 API {method.upper()} {path}: {exc}") from exc
        return self._handle_response(response)

    def _handle_response(self, response: requests.Response) -> Any:
        if response.status_code == 404:
            raise F3ApiNotFoundError(404, response.text)
        if response.status_code in (401, 403):
            raise F3ApiAuthError(response.status_code, response.text)
        if not response.ok:
            raise F3ApiError(response.status_code, response.text)

        if response.status_code == 204:
            return None

        try:
            return response.json()
        except ValueError:
            return response.text


# ---------------------------------------------------------------------------
# Module-level singleton
# ---------------------------------------------------------------------------

_client: F3ApiClient | None = None


def get_f3_api_client() -> F3ApiClient:
    """Return the shared ``F3ApiClient`` instance, creating it on first call."""
    global _client
    if _client is None:
        _client = F3ApiClient()
    return _client
