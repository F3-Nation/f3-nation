"""Find or create F3 users through the F3 API.

Both calls use the bot's own key and never name an acting user: the permission to
create users is the bot's, and a first-time user has no F3 user to name yet. The API matches people by email and never
changes someone who already exists.
"""

from typing import Any

from infrastructure.api_client.client import get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiError

# The most users the API accepts in one bulk call.
MAX_USERS_PER_CALL = 500
_BULK_TIMEOUT_SECONDS = 60


def staging_sink_email(tag: str) -> str:
    """The address a user gets outside production, where nobody's real email is stored."""
    return f"dev.staging-email-sink+{tag}@f3nation.com"


def find_or_create_user(user: dict[str, Any]) -> dict[str, Any]:
    """The API's ``userId`` for this email, and ``created``: whether this call added the user."""
    result = get_f3_api_client().post("/v1/user/find-or-create", json=user)
    if not isinstance(result, dict) or "userId" not in result or "created" not in result:
        raise F3ApiError(0, "Unexpected response from user find-or-create")
    return result


def find_or_create_users(users: list[dict[str, Any]]) -> list[int]:
    """The F3 user id for each of up to ``MAX_USERS_PER_CALL`` users, in order. All are saved, or none."""
    result = get_f3_api_client().post(
        "/v1/user/find-or-create/bulk", json={"users": users}, timeout_seconds=_BULK_TIMEOUT_SECONDS
    )
    try:
        ids = [user["userId"] for user in result["users"]]
    except (KeyError, TypeError):
        ids = []
    if len(ids) != len(users):
        raise F3ApiError(0, "Unexpected response from bulk user find-or-create")
    return ids
