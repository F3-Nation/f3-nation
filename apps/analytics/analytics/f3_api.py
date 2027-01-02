"""Client for the F3 API's automatic award endpoints."""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import requests

_CLIENT_IDENTIFIER = "f3-nation-award-achievements"
_TIMEOUT_SECONDS = (5, 60)
# The API's rate limit is counted over a minute, so the waits together must last longer than that.
_RETRY_WAITS_SECONDS = (2, 15, 60)
_TEMPORARY_STATUSES = frozenset({408, 429, 500, 502, 503, 504})


class F3ApiError(RuntimeError):
    """An API call failed. ``reason`` is a fixed token; the response text is never kept, as it can hold user ids."""

    def __init__(self, reason: str, status: int | None = None) -> None:
        super().__init__(reason if status is None else f"{reason} {status}")
        self.reason = reason
        self.status = status


@dataclass(frozen=True, slots=True)
class AwardCounts:
    awarded: int = 0
    already_awarded: int = 0
    skipped: int = 0

    def __add__(self, other: AwardCounts) -> AwardCounts:
        return AwardCounts(
            self.awarded + other.awarded,
            self.already_awarded + other.already_awarded,
            self.skipped + other.skipped,
        )


class F3ApiClient:
    def __init__(
        self,
        base_url: str,
        api_key: str,
        *,
        on_retry: Callable[[F3ApiError, int], None] = lambda _error, _wait_seconds: None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        """``on_retry`` gets the temporary error and the wait, before each wait."""
        self._base_url = base_url
        self._on_retry = on_retry
        self._sleep = sleep
        self._session = requests.Session()
        self._session.headers.update({"Authorization": f"Bearer {api_key}", "Client": _CLIENT_IDENTIFIER})

    def automatic_achievements(self) -> list[dict[str, Any]]:
        """Every active, nation-wide, automatic achievement with its rule as stored, which can be incomplete."""
        payload = self._request("GET", "/v1/achievement/auto")
        achievements = payload.get("achievements")
        if not isinstance(achievements, list) or not all(isinstance(item, dict) for item in achievements):
            raise F3ApiError("invalid_response")
        return achievements

    def award_bulk(self, achievement_id: int, user_ids: list[int], earned_on: str, source: str) -> AwardCounts:
        """Save one achievement for users who earned it in the period containing ``earned_on``."""
        payload = self._request(
            "POST",
            f"/v1/achievement/id/{achievement_id}/award-bulk",
            {"userIds": user_ids, "earnedOn": earned_on, "source": source},
        )
        groups = [payload.get(key) for key in ("awardedUserIds", "alreadyAwardedUserIds", "skippedUserIds")]
        if not all(isinstance(group, list) for group in groups):
            raise F3ApiError("invalid_response")
        return AwardCounts(*(len(group) for group in groups if group is not None))

    def _request(self, method: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        """Retries are safe for both endpoints: saving an award that already exists changes nothing."""
        for wait in _RETRY_WAITS_SECONDS:
            try:
                return self._send(method, path, body)
            except F3ApiError as error:
                if error.reason != "network_error" and error.status not in _TEMPORARY_STATUSES:
                    raise
                self._on_retry(error, wait)
            self._sleep(wait)
        return self._send(method, path, body)

    def _send(self, method: str, path: str, body: dict[str, Any] | None) -> dict[str, Any]:
        try:
            response = self._session.request(
                method, f"{self._base_url}{path}", json=body, timeout=_TIMEOUT_SECONDS, allow_redirects=False
            )
        except requests.RequestException:
            # The original error's text holds the URL and, for a bad header, the key.
            raise F3ApiError("network_error") from None
        if response.status_code != 200:
            raise F3ApiError("http_error", response.status_code)
        try:
            payload = response.json()
        except ValueError:
            raise F3ApiError("invalid_response") from None
        if not isinstance(payload, dict):
            raise F3ApiError("invalid_response")
        return payload
