import copy
import dataclasses
import hashlib
import io
import json
import logging
import os
import re
import threading
import traceback
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, datetime
from logging import Logger
from typing import Any, Dict, List, Tuple
from urllib.parse import urlparse

import pytz
import requests
from f3_data_models.models import (
    Location,
    Org,
    Org_x_SlackSpace,
    Role,
    Role_x_User_x_Org,
    SlackSpace,
    SlackUser,
    User,
    User_Status,
)
from f3_data_models.utils import DbManager, session_scope
from slack_bolt.oauth.oauth_settings import OAuthSettings
from slack_sdk.errors import SlackApiError
from slack_sdk.oauth.state_store import FileOAuthStateStore
from slack_sdk.web import SlackResponse, WebClient
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from infrastructure.api_client.exceptions import F3ApiError
from infrastructure.f3_users import (
    MAX_USERS_PER_CALL,
    find_or_create_user,
    find_or_create_users,
    staging_sink_email,
)
from utilities import constants, storage
from utilities.constants import LOCAL_DEVELOPMENT
from utilities.database.orm import SlackSettings
from utilities.slack_tokens.store import SlackSpaceInstallationStore

REGION_RECORDS: Dict[str, SlackSettings] = {}
SLACK_USERS: Dict[tuple[str, str], SlackUser] = {}
_REGION_RECORDS_REFRESH_LOCK = threading.RLock()
_SLACK_USERS_REFRESH_LOCK = threading.RLock()


def _replace_cache_in_place(cache: dict, fresh: dict) -> None:
    """Replace cache entries in place without ever leaving the dict empty.

    Callers import `SLACK_USERS` and `REGION_RECORDS` by reference and read
    them without the refresh lock. Calling `.clear()` before `.update()`
    exposes an empty dict to concurrent threads: direct `.get()` readers see
    a miss, and `ensure_*_loaded` callers miss the fast path and block on
    the refresh lock.
    """
    cache.update(fresh)
    for stale_key in list(cache.keys() - fresh.keys()):
        cache.pop(stale_key, None)


def ensure_slack_users_loaded() -> None:
    if SLACK_USERS:
        return
    with _SLACK_USERS_REFRESH_LOCK:
        if not SLACK_USERS:
            update_local_slack_users()


def ensure_region_records_loaded() -> None:
    if REGION_RECORDS:
        return
    with _REGION_RECORDS_REFRESH_LOCK:
        if not REGION_RECORDS:
            update_local_region_records()


def get_location_display_name(location: Location) -> str:
    if location.name != "":
        return location.name
    elif location.description or "" != "":
        return location.description[:30]
    elif location.address_street or "" != "":
        return location.address_street[:30]
    else:
        return "Unnamed Location"


@dataclass
class MapUpdateData:
    eventId: int | None = None
    locationId: int | None = None
    orgId: int | None = None


@dataclass
class MapUpdate:
    """
    Sample payload:
    {
        "version": "1.0",
        "timestamp": "2025-05-07T19:45:12Z",
        "action": "map.updated", // OR map.created / map.deleted
        "data": {
            "eventId":   1123,   // may be null / omitted
            "locationId": 987,   // may be null / omitted
            "orgId":     null.   // may be null / omitted
        } // likely in the future I will send the actual data here too (like new address)
    }
    """

    version: str
    timestamp: str
    action: str
    source: str
    data: MapUpdateData


def trigger_map_revalidation(
    logger: Logger,
    action: str = None,
    map_update_data: MapUpdateData = None,
    *,
    timeout: tuple[float, float] | None = None,
) -> bool:
    if action and map_update_data:
        update_info = MapUpdate(
            version="1.0",
            timestamp=datetime.now(pytz.utc).isoformat(),
            action=action,
            source="slackbot",
            data=map_update_data,
        )
    else:
        update_info = None

    if not os.environ.get("MAP_REVALIDATION_URL"):
        logger.info(
            f"Map revalidation URL not set. Would have sent: {dataclasses.asdict(update_info) if update_info else 'No data'}"  # noqa
        )
        return True

    try:
        response = requests.post(
            url=os.environ.get("MAP_REVALIDATION_URL"),
            headers={
                "Content-Type": "application/json",
                "x-api-key": os.environ.get("MAP_REVALIDATION_KEY"),
            },
            data=json.dumps(dataclasses.asdict(update_info)) if update_info else None,
            timeout=timeout,
        )
        response.raise_for_status()
    except requests.exceptions.RequestException as e:
        logger.warning(
            "slack.map.revalidation_failed event_id=%s reason=%s status=%s",
            map_update_data.eventId if map_update_data else None,
            type(e).__name__,
            e.response.status_code if e.response is not None else None,
        )
        return False
    return True


def get_oauth_settings():
    if LOCAL_DEVELOPMENT:
        return None
    else:
        return OAuthSettings(
            client_id=os.environ[constants.SLACK_CLIENT_ID],
            client_secret=os.environ[constants.SLACK_CLIENT_SECRET],
            scopes=os.environ[constants.SLACK_SCOPES].split(","),
            installation_store=SlackSpaceInstallationStore(),
            installation_store_bot_only=True,
            state_store=FileOAuthStateStore(expiration_seconds=600, base_dir="/mnt/oauth_states"),
        )


def safe_get(data, *keys):
    if data is None:
        return None
    try:
        result = data
        for k in keys:
            # List/tuple index access
            if isinstance(k, int) and isinstance(result, (list, tuple)):
                if 0 <= k < len(result):
                    result = result[k]
                else:
                    return None
                continue
            # SQLAlchemy Row index access (also supports integer indexing)
            if isinstance(k, int) and hasattr(result, "_mapping"):
                if 0 <= k < len(result):
                    result = result[k]
                else:
                    return None
                continue
            # Dict access
            elif isinstance(result, dict) or isinstance(result, SlackResponse):
                if k in result:
                    result = result[k]
                else:
                    return None
                continue
            # SQLAlchemy Row (mapping interface)
            elif hasattr(result, "_mapping"):
                mapping = result._mapping
                if k in mapping:
                    result = mapping[k]
                else:
                    return None
                continue
            # Fallback: attribute access
            elif hasattr(result, k):
                result = getattr(result, k)
            else:
                return None
        return result
    except (KeyError, IndexError, TypeError):
        return None


def is_deactivated_slack_user(slack_user_info: dict) -> bool:
    """Return True when a Slack user payload represents a deactivated account."""
    return bool(safe_get(slack_user_info, "deleted"))


def get_pax(pax):
    p = ""
    for x in pax:
        p += "<@" + x + "> "
    return p


def get_channel_names(
    array_of_channel_ids,
    logger: Logger,
    client: WebClient,
):
    names = _channel_names_by_id(array_of_channel_ids, client)
    return [names[channel_id] for channel_id in array_of_channel_ids if channel_id in names]


def _channel_names_by_id(channel_ids: List[str], client: WebClient) -> Dict[str, str]:
    """The name of each channel, leaving out any that Slack gives no name for."""
    names = {}
    channel_records = client.conversations_list().get("channels")

    for channel_id in dict.fromkeys(channel_ids):
        channel = [u for u in channel_records if u.get("id") == channel_id]
        if channel:
            channel_name = channel[0].get("name")
        else:
            channel_info_dict = client.conversations_info(channel=channel_id)
            channel_name = safe_get(channel_info_dict, "channel", "name") or None
        if channel_name:
            names[channel_id] = channel_name

    return names


def get_channel_id(name, logger, client):
    channel_info_dict = client.conversations_list()
    channels = channel_info_dict["channels"]
    for channel in channels:
        if channel["name"] == name:
            return channel["id"]
    return None


def get_user_names(
    array_of_user_ids,
    logger,
    client: WebClient,
    return_urls=False,
    *,
    team_id: str,
):
    names = []
    urls = []

    for user_id in array_of_user_ids:
        user: SlackUser = SLACK_USERS.get((team_id, user_id))
        if user:
            names.append(user.user_name)
            urls.append(user.avatar_url)
        else:
            names.append(user_id)
            urls.append(None)

    if return_urls:
        return names, urls
    else:
        return names


def slack_identity_error_context(team_id: str, error: Exception) -> dict[str, str]:
    slack_error = None
    if isinstance(error, SlackApiError):
        try:
            response = error.response
            data = getattr(response, "data", response)
            slack_error = data.get("error") if isinstance(data, Mapping) else None
        except Exception:
            # Diagnostics must not replace the caller's recovery path with another failure.
            slack_error = "response_inspection_failed"
    if slack_error not in (
        "response_inspection_failed",
        "invalid_auth",
        "token_revoked",
        "ratelimited",
        "missing_scope",
        "user_not_found",
        "account_inactive",
        "not_authed",
    ):
        slack_error = "other"
    error_type = type(error).__name__
    return {
        "team_id": team_id if isinstance(team_id, str) and re.fullmatch(r"T[A-Z0-9_]{1,63}", team_id) else "other",
        "error_type": error_type if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", error_type) else "Exception",
        "slack_error": slack_error if isinstance(error, SlackApiError) else "none",
    }


def _identity_database_error_context(error: Exception) -> dict[str, str]:
    context = {"sqlstate": "none", "constraint": "none"}
    try:
        original = getattr(error, "orig", None)
        state = getattr(original, "sqlstate", None) or getattr(original, "pgcode", None)
        constraint = getattr(getattr(original, "diag", None), "constraint_name", None)
        if state is not None:
            context["sqlstate"] = state if isinstance(state, str) and re.fullmatch(r"[A-Z0-9]{5}", state) else "other"
        if constraint is not None:
            context["constraint"] = (
                constraint
                if constraint
                in (
                    "uq_slack_users_slack_id_team_id",
                    "users_email_key",
                    "slack_users_user_id_fkey",
                    "slack_users_pkey",
                    "users_pkey",
                )
                else "other"
            )
    except Exception:
        # Driver diagnostics are best effort and must not defeat cached-user recovery.
        pass
    return context


class UnlinkedSlackIdentityError(ValueError):
    """The workspace identity cannot yet supply an F3 account for an interaction."""

    def __init__(self):
        super().__init__(
            "An F3 account link could not be verified for a Slack member in this action. "
            "Check that the app can read the member's email, then try again."
        )


def get_user(
    slack_user_id: str, region_record: SlackSettings, client: WebClient, logger: Logger, *, require_link: bool = True
) -> SlackUser:
    user = _resolve_user(slack_user_id, region_record, client, logger, require_link)
    if require_link and safe_get(user, "user_id") is None:
        raise UnlinkedSlackIdentityError()
    return user


def _resolve_user(
    slack_user_id: str, region_record: SlackSettings, client: WebClient, logger: Logger, require_link: bool
) -> SlackUser:
    if not slack_user_id:
        raise ValueError("Slack user ID is required")
    team_id = safe_get(region_record, "team_id")
    if not team_id:
        raise ValueError("Slack team ID is required")
    if not constants.is_production_deployment():
        ensure_slack_users_loaded()
        cached_user: SlackUser | None = SLACK_USERS.get((team_id, slack_user_id))
        if cached_user and safe_get(cached_user, "user_id"):
            return cached_user
        return create_user(
            {"id": slack_user_id}, region_record.org_id, team_id=team_id, keep_unlinked_on_api_error=not require_link
        )

    ensure_slack_users_loaded()

    user: SlackUser | None = SLACK_USERS.get((team_id, slack_user_id))
    # An unlinked cached identity can be linked when a member email becomes available.
    if not user or not safe_get(user, "user_id"):
        try:
            user_info = client.users_info(user=slack_user_id)
            # Slack may send "profile": null, which setdefault would keep.
            profile = user_info["user"]["profile"] = user_info["user"].get("profile") or {}
            # Carry a cached non-bot member’s email into identity resolution when Slack omits it,
            # preserving email-based matching.
            if user and not safe_get(user, "is_bot") and safe_get(user, "email") and not safe_get(profile, "email"):
                profile["email"] = safe_get(user, "email")
            slack_user_record = create_user(
                user_info["user"],
                region_record.org_id,
                team_id=team_id,
                keep_unlinked_on_api_error=not require_link,
            )
        except Exception as error:
            # A caller that needs the link must see an API outage as one, not as a member with no usable email.
            if user and not (require_link and isinstance(error, F3ApiError)):
                # Keep cached profiles available to display-only callers when refresh fails.
                context = {**slack_identity_error_context(team_id, error), **_identity_database_error_context(error)}
                level = logging.WARNING if isinstance(error, SlackApiError) else logging.ERROR
                logging.getLogger(__name__).log(
                    level,
                    "slack.identity.cached_link_failed team_id=%s error_type=%s "
                    "slack_error=%s sqlstate=%s constraint=%s",
                    context["team_id"],
                    context["error_type"],
                    context["slack_error"],
                    context["sqlstate"],
                    context["constraint"],
                    extra={"json_fields": {"event": "slack.identity.cached_link_failed", **context}},
                )
                return user
            raise

        SLACK_USERS[(team_id, slack_user_id)] = slack_user_record
        return slack_user_record
    else:
        return user


def inactive_user_names(users: List[SlackUser]) -> List[str]:
    """The names of the users whose F3 accounts are inactive, which the API refuses."""
    names = {user.user_id: user.user_name for user in users if user.user_id}
    if not names:
        return []
    inactive = DbManager.find_records(
        User,
        [User.id.in_(list(names)), User.status != User_Status.active],
    )
    return sorted(names[user.id] or user.f3_name or str(user.id) for user in inactive if user.id in names)


def _parse_view_private_metadata(body: dict) -> dict:
    """Slack may send private_metadata as a dict, JSON string, or double-encoded JSON string."""
    raw = safe_get(body, "view", "private_metadata")

    if raw in (None, "", {}):
        return {}

    if isinstance(raw, dict):
        return raw

    value = raw
    try:
        # Try up to 2 decoding passes (handles values like "\"{\\\"event_instance_id\\\": 441}\"").
        for _ in range(2):
            if isinstance(value, str):
                value = json.loads(value)
            else:
                break
    except (TypeError, json.JSONDecodeError):
        return {}

    return value if isinstance(value, dict) else {}


def get_member_email(value) -> str | None:
    # Raw Slack-ID placeholders in SlackUser.email are not person-matching evidence.
    if not isinstance(value, str):
        return None
    value = value.strip().lower()
    local, separator, domain = value.partition("@")
    return value if local and separator and domain and not any(c.isspace() for c in value) else None


def _find_slack_identity(session: Session, team_id: str, slack_id: str) -> SlackUser | None:
    return session.scalars(
        select(SlackUser)
        .where(SlackUser.slack_id == slack_id, SlackUser.slack_team_id == team_id)
        .order_by(SlackUser.slack_updated.desc().nulls_last(), SlackUser.id.asc())
    ).first()


def _log_member_refused(team_id: str, error: F3ApiError) -> None:
    """Log at WARNING: every later lookup of the member logs it again until their email changes."""
    log_error_event(
        logging.getLogger(__name__),
        "slack.identity.member_refused",
        error,
        team_id=team_id,
        level=logging.WARNING,
        status=str(error.status_code),
    )


def create_user(
    slack_user_info: dict,
    home_region_id: int | None = None,
    team_id: str | None = None,
    *,
    keep_unlinked_on_api_error: bool = False,
) -> SlackUser:
    """Return the Slack account's identity in this workspace, linked to an F3 user when it can be.

    The API call that finds or creates the F3 user runs before the lock is taken, because a lock must not
    be held across a network call. Two requests for one account can therefore both make it, so everything
    sent has to identify the same person each time. If the link can't be saved afterwards, the next request
    finds the same F3 user and links it.

    ``keep_unlinked_on_api_error`` stores the identity without a link when the API can't be used, for
    features that work without an F3 account. A later lookup links it.
    """
    slack_id = safe_get(slack_user_info, "id")
    if not slack_id:
        raise ValueError("Slack user ID is required")
    resolved_team_id = team_id or safe_get(slack_user_info, "team_id")
    if not resolved_team_id:
        raise ValueError("Slack team ID is required")

    with session_scope() as session:
        stored = _find_slack_identity(session, resolved_team_id, slack_id)
        if stored:
            session.expunge(stored)
    if stored and stored.user_id is not None:
        SLACK_USERS[(resolved_team_id, slack_id)] = stored
        return stored

    pair = json.dumps([resolved_team_id, slack_id], separators=(",", ":"))
    pair_digest = hashlib.sha256(pair.encode("utf-8"))
    production = constants.is_production_deployment()
    email: str | None
    if production:
        email = get_member_email(safe_get(slack_user_info, "profile", "email"))
        if not email and stored and not stored.is_bot:
            email = get_member_email(stored.email)
        user_name = (
            safe_get(slack_user_info, "profile", "display_name")
            or safe_get(slack_user_info, "profile", "real_name")
            or slack_id
        )
        identity_fields = {
            "email": email or slack_id.lower(),
            "user_name": user_name,
            "avatar_url": safe_get(slack_user_info, "profile", "image_192"),
            "is_admin": safe_get(slack_user_info, "is_admin") or False,
            "is_owner": safe_get(slack_user_info, "is_owner") or False,
            "is_bot": safe_get(slack_user_info, "is_bot") or False,
            "slack_updated": safe_convert(slack_user_info.get("updated"), int),
        }
    else:
        # Derived from the account, so repeated requests find one user, and hashed so the shared users
        # table doesn't hold the Slack ID.
        tag = pair_digest.hexdigest()
        email = staging_sink_email(f"slack-{tag[:12]}")
        user_name = f"F3 {tag[:6]}"
        identity_fields = {
            "email": email,
            "user_name": user_name,
            "avatar_url": None,
            "is_admin": False,
            "is_owner": False,
            "is_bot": False,
        }

    user_id = None
    if email:
        try:
            user_id = find_or_create_user({"email": email, "f3Name": user_name, "homeRegionId": home_region_id})[
                "userId"
            ]
        except F3ApiError as error:
            if error.status_code == 400:
                # The API won't take this email, so the member stays unlinked, as one with no email does.
                _log_member_refused(resolved_team_id, error)
            elif keep_unlinked_on_api_error:
                log_error_event(
                    logging.getLogger(__name__),
                    "slack.identity.link_failed",
                    error,
                    team_id=resolved_team_id,
                    status=str(error.status_code),
                )
            else:
                raise

    lock_key = int.from_bytes(pair_digest.digest()[:8], "big", signed=True)
    with session_scope() as session:
        session.execute(text("SELECT pg_advisory_xact_lock(:lock_key)"), {"lock_key": lock_key})
        slack_user_record = _find_slack_identity(session, resolved_team_id, slack_id)
        if not slack_user_record:
            session.execute(
                insert(SlackUser)
                .values(slack_id=slack_id, slack_team_id=resolved_team_id, **identity_fields)
                .on_conflict_do_nothing(index_elements=[SlackUser.slack_id, SlackUser.slack_team_id])
            )
            slack_user_record = _find_slack_identity(session, resolved_team_id, slack_id)
        if slack_user_record is None:
            raise RuntimeError("Slack identity was not saved")
        if slack_user_record.user_id is None and user_id is not None:
            slack_user_record.user_id = user_id
            if not production:
                for field in ("email", "user_name", "avatar_url"):
                    setattr(slack_user_record, field, identity_fields[field])
        session.flush()

        # Detach before commit expires attributes; only a successful commit may
        # publish the resolved identity to the process-local cache.
        session.expunge(slack_user_record)

    SLACK_USERS[(resolved_team_id, slack_id)] = slack_user_record
    return slack_user_record


def update_local_slack_users(slack_user: SlackUser = None) -> None:
    print("Updating local slack users...")

    if slack_user:
        SLACK_USERS[(slack_user.slack_team_id, slack_user.slack_id)] = slack_user
        return
    with _SLACK_USERS_REFRESH_LOCK:
        slack_users: List[SlackUser] = DbManager.find_records(SlackUser, filters=[True])
        selected = {}
        for user in sorted(
            slack_users,
            key=lambda user: (
                safe_get(user, "slack_updated") is None,
                -(safe_get(user, "slack_updated") or 0),
                safe_get(user, "id") or 0,
            ),
        ):
            selected.setdefault((user.slack_team_id, user.slack_id), user)
        _replace_cache_in_place(SLACK_USERS, selected)


def parse_stored_settings(slack_space: SlackSpace | None, team_id: str) -> SlackSettings | None:
    """The workspace's stored settings, or None if the row has none or they are invalid.

    Invalid settings are logged at ERROR (`slack.settings.invalid`) for an
    operator to repair; the caller runs the workspace on starter settings.
    """
    settings = safe_get(slack_space, "settings")
    if settings is None:
        return None
    error_type = None
    if isinstance(settings, str):
        try:
            settings = json.loads(settings)
        except (TypeError, json.JSONDecodeError) as e:
            error_type = type(e).__name__
    if error_type is None and (not isinstance(settings, Mapping) or settings.get("team_id") != team_id):
        error_type = "team_id_mismatch" if isinstance(settings, Mapping) else "not_an_object"
    if error_type is None:
        try:
            return SlackSettings.from_stored(settings)
        except (TypeError, ValueError) as e:
            error_type = type(e).__name__
    event = "slack.settings.invalid"
    logging.getLogger(__name__).error(
        event, extra={"json_fields": {"event": event, "team_id": team_id, "error_type": error_type}}
    )
    return None


def get_stored_workspace_settings(team_id: str) -> SlackSettings | None:
    """Read workspace settings without falling back to cached or starter settings."""
    space = DbManager.find_first_record(SlackSpace, filters=[SlackSpace.team_id == team_id])
    return parse_stored_settings(space, team_id)


def get_region_record(team_id: str, body, context, client, logger) -> SlackSettings:
    ensure_region_records_loaded()

    region_record: SlackSettings | None = safe_get(REGION_RECORDS, team_id)
    team_domain = safe_get(body, "team", "domain")

    if not region_record:
        slack_space_record: SlackSpace | None = DbManager.find_first_record(
            SlackSpace, filters=[SlackSpace.team_id == team_id]
        )
        # Another process may have configured this workspace after this one
        # loaded its cache; its settings are the source of truth.
        stored = parse_stored_settings(slack_space_record, team_id)
        if stored:
            REGION_RECORDS[team_id] = stored
            return stored

        try:
            team_info = client.team_info()
            team_name = team_info["team"]["name"]
        except Exception:
            team_name = team_domain

        org_record = DbManager.find_first_record(
            Org, [Org.slack_space.has(SlackSpace.team_id == team_id)], joinedloads=[Org.slack_space]
        )

        settings_starters = {
            "team_id": team_id,
            "workspace_name": team_name,
        }
        region_record = SlackSettings(**settings_starters)
        if org_record:
            settings_starters.update({"org_id": org_record.id})
            region_record = SlackSettings(**settings_starters)

        # The installation store creates the row (with its token) at install time,
        # so normally this only fills in the settings; the token is never written here.
        # Settings that exist but failed to parse are left for an operator to repair.
        if slack_space_record:
            if slack_space_record.settings is None:
                DbManager.update_record(
                    SlackSpace, slack_space_record.id, {SlackSpace.settings: region_record.__dict__}
                )
        else:
            slack_space_record = DbManager.create_record(
                SlackSpace(team_id=team_id, workspace_name=team_name, settings=region_record.__dict__)
            )

        if org_record and LOCAL_DEVELOPMENT:
            # Connect the org to the slack space
            DbManager.create_record(
                Org_x_SlackSpace(
                    org_id=org_record.id,
                    slack_space_id=slack_space_record.id,
                )
            )
            # Make the current user an admin of the org
            user_id = get_user(
                safe_get(body, "user_id") or safe_get(body, "user", "id"), region_record, client, logger
            ).user_id
            admin_role_id = DbManager.find_first_record(Role, filters=[Role.name == "admin"]).id
            DbManager.create_record(
                Role_x_User_x_Org(
                    user_id=user_id,
                    org_id=org_record.id,
                    role_id=admin_role_id,
                )
            )

        REGION_RECORDS[team_id] = region_record

        org_id = org_record.id if org_record else None
        populate_users(client, team_id, org_id)

    return region_record


def _import_f3_users(members: list[dict], team_id: str, org_id: int | None) -> dict[str, int | None]:
    """The F3 user id for each member's Slack ID: None if the API refuses the member, and absent if the call failed.

    The API saves a batch whole or not at all, so a refused batch is halved until only the member at fault is left out.
    """
    try:
        ids = find_or_create_users(
            [
                {
                    "email": get_member_email(u["profile"]["email"]),
                    "f3Name": u["profile"]["display_name"] or u["profile"]["real_name"],
                    "avatarUrl": u["profile"].get("image_192"),
                    "homeRegionId": org_id,
                }
                for u in members
            ]
        )
    except F3ApiError as error:
        if error.status_code != 400:
            log_error_event(
                logging.getLogger(__name__),
                "slack.identity.import_failed",
                error,
                team_id=team_id,
                status=str(error.status_code),
                members=len(members),
            )
            return {}
        if len(members) == 1:
            _log_member_refused(team_id, error)
            return {members[0]["id"]: None}
        middle = len(members) // 2
        return {
            **_import_f3_users(members[:middle], team_id, org_id),
            **_import_f3_users(members[middle:], team_id, org_id),
        }
    return dict(zip((u["id"] for u in members), ids, strict=True))


def populate_users(client: WebClient, team_id: str, org_id: int = None) -> None:
    if not constants.is_production_deployment():
        return
    if not team_id:
        raise ValueError("Slack team ID is required")

    users = client.users_list().get("members") or []
    active_users = []
    for u in users:
        user_id = safe_get(u, "id")
        if not user_id or user_id == "USLACKBOT":
            continue
        if is_deactivated_slack_user(u):
            continue
        active_users.append(u)

    with_email = [u for u in active_users if get_member_email(u["profile"].get("email"))]
    user_ids: dict[str, int | None] = {}
    for start in range(0, len(with_email), MAX_USERS_PER_CALL):
        user_ids.update(_import_f3_users(with_email[start : start + MAX_USERS_PER_CALL], team_id, org_id))
    # With no stored identity, the scheduled Slack user sync treats a member as new and tries again.
    failed = {u["id"] for u in with_email} - user_ids.keys()

    slack_user_list = [
        SlackUser(
            slack_id=u["id"],
            user_id=user_ids.get(u["id"]),
            user_name=u["profile"]["display_name"] or u["profile"]["real_name"],
            email=get_member_email(u["profile"].get("email")) or u["id"].lower(),
            avatar_url=u["profile"]["image_192"],
            slack_team_id=team_id,
            is_admin=u.get("is_admin") or False,
            is_owner=u.get("is_owner") or False,
            is_bot=u.get("is_bot") or False,
            slack_updated=safe_convert(safe_get(u, "updated"), int),
        )
        for u in active_users
        if u["id"] not in failed
    ]
    DbManager.create_or_ignore(SlackUser, slack_user_list)
    update_local_slack_users()


def get_request_type(body: dict) -> Tuple[str]:
    from utilities import routing

    request_type = safe_get(body, "type")
    if request_type == "event_callback":
        return ("event_callback", safe_get(body, "event", "type"))
    elif request_type == "block_actions":
        block_action = safe_get(body, "actions", 0, "action_id")
        for action in routing.ACTION_PREFIXES:
            if block_action[: len(action)] == action:
                return ("block_actions", action)
        return ("block_actions", block_action)
    elif request_type == "view_submission":
        return ("view_submission", safe_get(body, "view", "callback_id"))
    elif not request_type and "command" in body:
        return ("command", safe_get(body, "command"))
    elif request_type == "view_closed":
        return ("view_closed", safe_get(body, "view", "callback_id"))
    elif request_type == "block_suggestion":
        return ("block_suggestion", safe_get(body, "action_id"))
    elif request_type == "shortcut":
        return ("shortcut", safe_get(body, "callback_id"))
    else:
        return ("unknown", "unknown")


def update_local_region_records() -> None:
    print("Updating local region records...")
    with _REGION_RECORDS_REFRESH_LOCK:
        slack_space_records: List[SlackSpace] = DbManager.find_records(SlackSpace, filters=[True])
        region_records = []
        for slack_space in slack_space_records:
            settings = safe_get(slack_space, "settings")
            if isinstance(settings, str):
                try:
                    settings = json.loads(settings)
                except (TypeError, json.JSONDecodeError):
                    settings = None

            team_id = safe_get(slack_space, "team_id")
            if not isinstance(settings, Mapping) or not settings.get("team_id") or settings.get("team_id") != team_id:
                logging.getLogger(__name__).warning("Skipping Slack workspace with invalid settings")
                continue

            try:
                region_records.append(SlackSettings.from_stored(settings))
            except (TypeError, ValueError):
                logging.getLogger(__name__).warning("Skipping Slack workspace with invalid settings")

        _replace_cache_in_place(REGION_RECORDS, {region.team_id: region for region in region_records})


def parse_rich_block(
    # client: WebClient,
    # logger: Logger,
    block: Dict[str, Any],
    # parse_users: bool = True,
    # parse_channels: bool = True,
    # region_record: Region = None,
    *,
    escape_text: bool = False,
) -> str:
    """Extracts the plain text representation from a rich text block.

    Args:
        client (WebClient): Slack client
        logger (Logger): Logger
        block (Dict[str, Any]): Block to parse
        parse_users (bool, optional): If True, user mentions will be parsed to their name. Defaults to True.
        parse_channels (bool, optional): If True, channel mentions will be parsed to its name. Defaults to True.
        escape_text (bool, optional): If True, literal text is escaped with ``escape_mrkdwn``, so a typed
            ``<!channel>`` stays literal when the result is sent as mrkdwn; user and channel elements
            still become working mentions. Defaults to False.

    Returns:
        str: Extracted plain text
    """

    def process_text_element(text, element):
        msg = ""
        if element["type"] == "rich_text_quote":
            msg += '"'
        if text["type"] == "text":
            msg += escape_mrkdwn(text["text"]) if escape_text else text["text"]
        if text["type"] == "emoji":
            msg += f":{text['name']}:"
        if text["type"] == "link":
            msg += text["url"]
        if text["type"] == "user":
            msg += f"<@{text['user_id']}>"
        if text["type"] == "channel":
            msg += f"<#{text['channel_id']}>"
        if element["type"] == "rich_text_quote":
            msg += '"'
        return msg

    # user_list = []
    # channel_list = []
    # user_index = 0
    # channel_index = 0

    msg = ""

    for element in safe_get(block, "elements") or []:
        if element["type"] in ["rich_text_section", "rich_text_preformatted", "rich_text_quote"]:
            for text_element in element["elements"]:
                msg += process_text_element(text_element, element)
        elif element["type"] == "rich_text_list":
            for list_num, item in enumerate(element["elements"]):
                line_msg = ""
                for text_element in item["elements"]:
                    line_msg += process_text_element(text_element, item)
                line_start = f"{list_num + 1}. " if element["style"] == "ordered" else "- "  # TODO: handle nested lists
                msg += f"{line_start}{line_msg}\n"
    return msg


def _log_channel_lookup_failed(
    logger: Logger, region_record: SlackSettings, channel_id: str, error: SlackApiError
) -> None:
    if logger is None:
        return
    response = getattr(error, "response", None)
    data = getattr(response, "data", response)
    error_code = data.get("error") if isinstance(data, Mapping) else None
    logger.warning(
        "slack.channel_name_lookup_failed team_id=%s channel_id=%s error=%s",
        region_record.team_id,
        channel_id,
        error_code,
    )


def _channel_names_or_ids(
    channel_ids: List[str], region_record: SlackSettings, client: WebClient, logger: Logger
) -> Dict[str, str]:
    """Return a name for each channel id, or the id when Slack returns no name or the lookup fails.

    Reads Slack's channel list once for the whole batch, then asks conversations.info only for ids
    missing from that list. Slack raises SlackApiError when the bot cannot read a channel, such as a
    private channel it is not in. Keeping the id lets the message that mentions the channel still
    save and post.
    """
    resolved: Dict[str, str] = {}
    if not channel_ids:
        return resolved
    channel_ids = list(dict.fromkeys(channel_ids))
    try:
        channel_records = client.conversations_list().get("channels") or []
    except SlackApiError as error:
        for channel_id in channel_ids:
            _log_channel_lookup_failed(logger, region_record, channel_id, error)
            resolved[channel_id] = channel_id
        return resolved
    for channel_id in channel_ids:
        channel = next((u for u in channel_records if u.get("id") == channel_id), None)
        name = channel.get("name") if channel else None
        if not name:
            try:
                channel_info_dict = client.conversations_info(channel=channel_id)
                name = safe_get(channel_info_dict, "channel", "name") or None
            except SlackApiError as error:
                _log_channel_lookup_failed(logger, region_record, channel_id, error)
                name = None
        resolved[channel_id] = name or channel_id
    return resolved


def replace_user_channel_ids(
    text: str,
    region_record: SlackSettings,
    client: WebClient,
    logger: Logger,
) -> str:
    """Replace user and channel ids with their names

    Only matched ``<@U…>`` and ``<#C…>`` references are rewritten; the rest of the message is
    copied as typed. Message text and names are member input that can contain literal braces, so
    never use them as a format template. A user missing from the cache, or a channel that Slack
    returns without a name or whose lookup fails, keeps its id.

    Args:
        text (str): text with slack ids
        region_record (Region): region record
        client (WebClient): slack client
        logger (Logger): logger

    Returns:
        str: text with slack ids replaced
    """
    if not text:
        return text

    USER_PATTERN = r"<@([A-Z0-9]+)>"
    CHANNEL_PATTERN = r"<#([A-Z0-9]+)(?:\|[A-Za-z\d]+)?>"

    user_names: Dict[str, str] = {}

    def replace_user(match: re.Match) -> str:
        user_id = match.group(1)
        if user_id not in user_names:
            user_names[user_id] = get_user_names(
                [user_id], logger, client, return_urls=False, team_id=region_record.team_id
            )[0]
        return user_names[user_id]

    text = re.sub(USER_PATTERN, replace_user, text)

    channel_ids = list(dict.fromkeys(re.findall(CHANNEL_PATTERN, text)))
    channel_names = _channel_names_or_ids(channel_ids, region_record, client, logger)
    return re.sub(CHANNEL_PATTERN, lambda match: channel_names[match.group(1)], text)


def replace_rich_text_user_channel(
    block: Dict[str, Any],
    region_record: SlackSettings,
    client: WebClient,
    logger: Logger,
) -> Dict[str, Any]:
    """Replace user and channel ids with their names in a rich text block

    Args:
        block (Dict[str, Any]): rich text block with slack ids
        region_record (SlackSettings): region record
        client (WebClient): slack client
        logger (Logger): logger

    Returns:
        block (Dict[str, Any]): rich text block with slack ids replaced
    """
    new_block = copy.deepcopy(block)

    if not new_block or new_block.get("type") != "rich_text":
        return new_block

    def channel_ids_in(elements: List[Dict[str, Any]]) -> List[str]:
        found = []
        for element in elements:
            if element["type"] == "channel":
                found.append(element["channel_id"])
            else:
                found.extend(channel_ids_in(safe_get(element, "elements") or []))
        return found

    # Looked up together, since each lookup fetches the workspace's channel list.
    channel_ids = channel_ids_in(safe_get(new_block, "elements") or [])
    channel_names = _channel_names_or_ids(channel_ids, region_record, client, logger)

    def replace_in(elements: List[Dict[str, Any]]) -> None:
        for element in elements:
            if element["type"] == "user":
                user_name = get_user_names(
                    [element["user_id"]], logger, client, return_urls=False, team_id=region_record.team_id
                )[0]
                element["text"] = f"@{user_name}"
                element["type"] = "text"
                del element["user_id"]
            elif element["type"] == "channel":
                channel_name = channel_names[element["channel_id"]]
                element["text"] = f"#{channel_name}"
                element["type"] = "text"
                del element["channel_id"]
            else:
                # Sections, quotes and preformatted text hold elements, and a list holds sections.
                replace_in(safe_get(element, "elements") or [])

    replace_in(safe_get(new_block, "elements") or [])

    return new_block


def fix_from_llm_tags(block: Dict[str, Any]) -> Dict[str, Any]:
    """Removes the 'from_llm' tag that Slack adds in the Android app to rich text blocks

    Args:
        block (Dict[str, Any]): rich text block with potential 'from_llm' tags

    Returns:
        Dict[str, Any]: rich text block with 'from_llm' tags removed
    """

    if not block or block.get("type") != "rich_text":
        return block

    for element in safe_get(block, "elements") or []:
        if element["type"] in ["rich_text_section", "rich_text_preformatted", "rich_text_quote"]:
            for text_element in element["elements"]:
                if text_element.get("from_llm") is not None:
                    del text_element["from_llm"]

    return block


def plain_text_to_rich_block(text: str) -> Dict[str, Any]:
    """Converts plain text to a rich text block

    Args:
        text (str): plain text

    Returns:
        Dict[str, Any]: rich text block
    """

    # split out bolded text using *
    split_text = re.split(r"(\*.*?\*)", text)
    text_elements = [
        (
            {"type": "text", "text": s.replace("*", ""), "style": {"bold": True}}
            if s.startswith("*")
            else {"type": "text", "text": s}
        )
        for s in split_text
    ]

    # now convert emojis
    final_text_elements = []
    for element in text_elements:
        if element["type"] == "text" and not element.get("style"):
            split_emoji_text = re.split(r"(:\S*?:)", element["text"])
            emoji_elements = [
                (
                    {"type": "emoji", "name": s.replace(":", "")}
                    if s.startswith(":") and s.endswith(":")
                    else {"type": "text", "text": s}
                )
                for s in split_emoji_text
            ]
            final_text_elements.extend(emoji_elements)
        else:
            final_text_elements.append(element)

    final_text_elements = [e for e in final_text_elements if e.get("text") != ""]

    return {
        "type": "rich_text",
        "elements": [
            {
                "type": "rich_text_section",
                "elements": final_text_elements,
            }
        ],
    }


def remove_keys_from_dict(d, keys_to_remove):
    if isinstance(d, dict):
        return {
            key: remove_keys_from_dict(value, keys_to_remove) for key, value in d.items() if key not in keys_to_remove
        }
    elif isinstance(d, list):
        return [remove_keys_from_dict(item, keys_to_remove) for item in d]
    else:
        return d


_URL_IN_TEXT = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)


def usable_invite_link(saved: str | None) -> str | None:
    """The first http(s) URL in a region's saved Slack invite link, minus trailing punctuation.

    Returns None when the text has no URL or the first one has no host. A saved link can be Slack's whole share
    message ("Join me on Slack -- ... from any device: https://...") rather than a bare URL, and sending that text
    as a link gives the recipient a broken link.
    """
    match = _URL_IN_TEXT.search(saved or "")
    if not match:
        return None
    url = match.group(0).rstrip(".,;:!?)]}")
    try:
        netloc = urlparse(url).netloc
    except ValueError:  # e.g. an unmatched IPv6 bracket ("https://[::1")
        return None
    return url if netloc else None


def safe_convert(value: str | None, conversion, args: list = None, default=None):
    """
    Safely apply conversion to value.
    Returns default (None unless specified) when:
      - value is None or empty string
      - conversion raises TypeError or ValueError (e.g., int(""), json.loads(""))
    """
    if value is None or value == "":
        return default
    args = args or []
    try:
        return conversion(value, *args)
    except (TypeError, ValueError):
        return default


def time_int_to_str(time: int) -> str:
    return f"{time // 100:02d}:{time % 100:02d}"


def time_str_to_int(time: str) -> int:
    return int(time.replace(":", ""))


def current_date_cst() -> date:
    """Returns the current date in US/Central timezone."""
    return datetime.now(pytz.timezone("US/Central")).date()


def escape_mrkdwn(text: str) -> str:
    """Escape the characters Slack treats as control sequences in mrkdwn (`<!channel>`, `<@U…>`, links)."""
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


# Matches a URL or an email address, so that an @ inside it is skipped, or the @ that starts a mention. Slack makes no
# mention of an @ right after an unaccented letter or digit, with or without an underscore between them. The URL part
# stops at a word that notifies a whole channel, because where Slack ends a link can't be told reliably. Slack
# also links an address typed without `https://` or `www.`: on these common domains, an @ after a slash is skipped.
# It doesn't link one with a single-letter name, such as `x.com`.
_NOTIFIES_CHANNEL = r"@(?:channel|here|everyone|group)(?![A-Za-z0-9])"
_URL_CHAR = rf"(?!{_NOTIFIES_CHANNEL})(?:[\w!#$%'+,./:;=?@-]|~(?=\w))"
_COMMON_DOMAIN = (
    r"(?<![^\s(])(?:[A-Za-z0-9][A-Za-z0-9-]*\.)*[A-Za-z0-9][A-Za-z0-9-]+\.(?:com|org|net|edu|gov|io|co|us|be|me|tv|app)"
)
_LINK_OR_MENTION_AT = re.compile(
    rf"(?:(?i:https?)://|www\.)[A-Za-z0-9](?:&(?!(?:amp;)?@|lt;|gt;)|\((?:{_URL_CHAR})*\)|{_URL_CHAR})*"
    rf"|{_COMMON_DOMAIN}/(?:[A-Za-z0-9_.-]+/)*(?!{_NOTIFIES_CHANNEL})@(?=\w)"
    r"|[A-Za-z0-9]_?@[A-Za-z0-9.-]*"
    r"|@(?=\w)"
)


def defuse_mentions(text: str) -> str:
    """Keep Slack from making a live mention of a plainly typed `@channel`, `@here` or `@name` in a mrkdwn block.

    Slack does that even to text that went through `escape_mrkdwn`. An invisible word joiner after the @ prevents it
    and leaves links clickable, which the block's `verbatim` option doesn't. A URL that itself contains `@here` or
    another word that notifies a channel gets the joiner too, so that link no longer works, and so does an `@name` in an
    address typed without `https://` or `www.`, unless it follows a slash on a common domain such as `.com`. Any other
    `@name` in a URL or right after one is left alone, so in rare cases it can still mention that one person."""
    return _LINK_OR_MENTION_AT.sub(lambda m: "@\u2060" if m.group() == "@" else m.group(), text)


def defuse_mention_codes(text: str) -> str:
    """Keep codes such as `<!channel>`, `<!subteam^S…>` and `<@U…>` in typed text from going live where the text is
    posted without `escape_mrkdwn`. Slack shows the code as text once an invisible word joiner follows its `<`.

    Every `<` gets one, whatever follows it, because text removed or joined later can put a code together."""
    return re.sub("<(?!\u2060)", "<\u2060", text)


def defuse_typed_text(text: str) -> str:
    """Keep what a person typed in a plain text field from mentioning anyone, as typed or as a code, except an `@name`
    in or right after a URL, which `defuse_mentions` leaves alone.

    For typed text only: it also stops links written as `<https://…|label>`, which the bot's own messages use."""
    return defuse_mentions(defuse_mention_codes(text))


# Escaping can make a name five times longer, so a line holding two names at this length still fits a Slack section.
LISTED_NAME_LIMIT = 200


def listed_name(name: str, limit: int = LISTED_NAME_LIMIT) -> str:
    """A name escaped for mrkdwn, cut short with an ellipsis when it is longer than `limit` characters.

    The cut is made before escaping, so it never splits an escape sequence."""
    if len(name) <= limit:
        return escape_mrkdwn(name)
    return escape_mrkdwn(name[:limit]) + "…"


# Leaves room in a Slack section for the sentence around the names.
LISTED_NAMES_LIMIT = 2000


def listed_names(names: List[str], limit: int = LISTED_NAMES_LIMIT) -> str:
    """The names escaped for mrkdwn and joined with commas: as many as fit in `limit` characters, then how many
    were left out."""
    shown = ""
    for index, name in enumerate(names):
        longer = f"{shown}, {listed_name(name)}" if shown else listed_name(name)
        if len(longer) > limit:
            return f"{shown} and {len(names) - index} more"
        shown = longer
    return shown


def upload_files_to_storage(
    files: List[Dict[str, str]],
    client: WebClient,
    logger: Logger,
    enforce_square: bool = False,
    max_height: int = None,
    *,
    bucket_name: str,
    file_name: str = None,
    enforce_png: bool = False,
) -> Tuple[List[str], List[Dict[str, Any]], List[str], List[str]]:
    """Copy Slack-hosted files into storage under ``bucket_name`` (a storage directory).

    Returns the stored files' public URLs, email attachments (``content`` and ``meta``),
    the Slack file ids, and the public URLs of the low-resolution copies. A file that
    fails is logged and left out of every list except the Slack file ids, which hold
    every input file. Copies of it already stored are deleted only when ``file_name``
    is unset; under a caller-chosen ``file_name`` they stay, because they replace an
    object a saved URL may point to.
    """
    file_list = []
    file_send_list = []
    file_ids = [file["id"] for file in files]
    low_res_file_list = []
    from PIL import Image

    for file in files or []:
        stored_names = []
        try:
            r_full = requests.get(file["url_private_download"], headers={"Authorization": f"Bearer {client.token}"})
            r_full.raise_for_status()

            file_id = file_name or file["id"]
            current_file_name = f"{file_id}.{file['filetype']}"
            file_mimetype = file["mimetype"]
            content = r_full.content

            # Determine the highest thumbnail size possible
            thumb_sizes = [64, 80, 160, 360, 480, 720, 800, 960, 1024]
            # Find the largest thumbnail that actually exists in the file object
            available_thumbs = [size for size in thumb_sizes if f"thumb_{size}" in file]
            thumb_size = max(available_thumbs) if available_thumbs else None

            low_res_content = None
            if thumb_size is not None:
                # The thumbnail is optional: a failed download still stores the full-size file.
                try:
                    r_low_res = requests.get(
                        file[f"thumb_{thumb_size}"],
                        headers={"Authorization": f"Bearer {client.token}"},
                        params={"width": constants.LOW_REZ_IMAGE_SIZE, "height": constants.LOW_REZ_IMAGE_SIZE},
                    )
                except requests.RequestException as e:
                    logger.error(f"Error downloading thumbnail for file {file['id']}: {e}")
                else:
                    if r_low_res.ok:
                        low_res_content = r_low_res.content
                    else:
                        logger.error(f"Error downloading thumbnail for file {file['id']}: HTTP {r_low_res.status_code}")

            change_to_png = enforce_png and file["filetype"] != "png"
            if enforce_square or max_height or change_to_png:
                img = None
                if file_mimetype.startswith("image/"):
                    try:
                        img = Image.open(io.BytesIO(content))
                    except Exception as e:
                        logger.error(f"Error opening image: {e}")

                # If we have an image, apply enforce_square and max_height
                if img is not None:
                    source_format = img.format
                    # Enforce square if requested
                    if enforce_square:
                        max_side = max(img.width, img.height)
                        new_img = Image.new("RGB", (max_side, max_side), (0, 0, 0))
                        paste_x = (max_side - img.width) // 2
                        paste_y = (max_side - img.height) // 2
                        new_img.paste(img, (paste_x, paste_y))
                        img = new_img
                    # Downscale to max_height if provided (after squaring)
                    if max_height is not None and img.height > max_height:
                        img = img.resize((max_height, max_height), Image.LANCZOS)
                    # Re-encode the possibly modified image
                    img_format = "PNG" if file["filetype"] == "heic" or change_to_png else source_format
                    if img_format == "PNG" and not current_file_name.endswith(".png"):
                        current_file_name = f"{file_id}.png"
                        file_mimetype = "image/png"
                    buffer = io.BytesIO()
                    img.save(buffer, format=img_format, quality=95, optimize=True)
                    content = buffer.getvalue()

            # Nothing is added to the returned lists until every copy is stored, so a
            # failure never returns a thumbnail without its full-size file.
            file_url = storage.write_bytes(bucket_name, current_file_name, content, file_mimetype)
            stored_names.append(current_file_name)
            low_res_url = None
            if low_res_content is not None:
                low_res_name = f"{file_id}_low_res.png"
                low_res_url = storage.write_bytes(bucket_name, low_res_name, low_res_content, "image/png")
                stored_names.append(low_res_name)

            file_list.append(file_url)
            if low_res_url is not None:
                low_res_file_list.append(low_res_url)
            file_send_list.append(
                {
                    "content": content,
                    "meta": {
                        "filename": current_file_name,
                        "maintype": file_mimetype.split("/")[0],
                        "subtype": file_mimetype.split("/")[1],
                    },
                }
            )
        except Exception as e:
            logger.error(f"Error uploading file: {e}")
            # A caller-chosen file_name replaces an object a saved URL may already point
            # to, so only per-upload names (Slack file IDs) are safe to delete.
            for name in stored_names if file_name is None else []:
                try:
                    storage.delete(bucket_name, name)
                except FileNotFoundError:
                    pass
                except Exception as cleanup_error:
                    logger.error(f"Error deleting partially uploaded file {name}: {cleanup_error}")

    return file_list, file_send_list, file_ids, low_res_file_list


def highest_resolution_thumb(file: Dict[str, Any]) -> str:
    thumb_sizes = [64, 80, 160, 360, 480, 720, 800, 960, 1024]
    available_thumbs = [size for size in thumb_sizes if f"thumb_{size}" in file]
    if not available_thumbs:
        return None
    thumb_size = max(available_thumbs)
    return file[f"thumb_{thumb_size}"]


# Helper function to sort by name, ignoring any prefixes we might want to ignore
# Example: The Name, should just be sorted as Name
def sort_by_name(extractor):
    prefixes = ("the ",)
    prefixes = tuple(p.casefold() for p in prefixes)

    def key(obj):
        value = (extractor(obj) or "").strip()
        folded = value.casefold()

        for p in prefixes:
            if folded.startswith(p):
                folded = folded[len(p) :]
                break

        return folded

    return key


def extract_state_values(body: dict) -> dict[str, Any]:
    """Extracts the state values from a Slack view submission payload.

    Args:
        body (dict): The Slack view submission payload.

    Returns:
        dict: A dictionary containing the state values.
    """

    # Extract form values from body
    state_values = safe_get(body, "view", "state", "values") or {}
    form_data: dict[str, Any] = {}
    for block_id, block_values in state_values.items():
        for _, state in block_values.items():
            element_type = state.get("type")
            if element_type in (
                "plain_text_input",
                "email_text_input",
                "url_text_input",
                "number_input",
            ):
                form_data[block_id] = state.get("value")
            # Pickers carry selected_date/selected_time, not value.
            elif element_type == "datepicker":
                form_data[block_id] = state.get("selected_date")
            elif element_type == "timepicker":
                form_data[block_id] = state.get("selected_time")
            elif element_type in ("users_select", "conversations_select", "channels_select"):
                form_data[block_id] = (
                    state.get("selected_user") or state.get("selected_conversation") or state.get("selected_channel")
                )
            elif element_type in ("multi_users_select", "multi_conversations_select", "multi_channels_select"):
                form_data[block_id] = (
                    state.get("selected_users") or state.get("selected_conversations") or state.get("selected_channels")
                )
            elif element_type in ("static_select", "external_select", "radio_buttons"):
                form_data[block_id] = (
                    (state.get("selected_option") or {}).get("value") if state.get("selected_option") else None
                )
            elif element_type in ("multi_static_select", "multi_external_select", "checkboxes"):
                form_data[block_id] = [o.get("value") for o in state.get("selected_options", [])]
            elif element_type == "rich_text_input":
                form_data[block_id] = state.get("rich_text_value")
            elif element_type == "file_input":
                form_data[block_id] = state.get("files")
    return form_data


def error_stack(exc: BaseException) -> str:
    """The five innermost frames as file:line:function, innermost first so `a <- b` reads "a was called from b".

    Never the message: it can carry emails or SQL parameters.
    """
    return " <- ".join(
        f"{os.path.basename(f.filename)}:{f.lineno}:{f.name}"
        for f in reversed(traceback.extract_tb(exc.__traceback__)[-5:])
    )


def _bounded_slack_error(error: SlackApiError) -> str:
    """Slack's short error code, or ``unclassified`` when it doesn't look like one."""
    try:
        code = error.response.get("error")
    except Exception:
        # A missing or unreadable response must not replace the caller's handling with a new failure.
        code = None
    if (
        isinstance(code, str)
        and re.fullmatch(r"[a-z0-9_]{1,64}", code)
        and not code.startswith(("xox", "xapp", "secret"))
    ):
        return code
    return "unclassified"


def log_error_event(
    logger: Logger, event: str, error: BaseException, *, level: int = logging.ERROR, **context: str | int | None
) -> None:
    """Log a caught error as a fixed event with the caller's IDs, at ERROR unless the caller recovers from it.

    The exception message, Slack response and SQL parameters can carry credentials or member data, so only
    the class name, a bounded Slack error code and the frame locations from `error_stack` are kept. Callers
    pass IDs in `context`, never names.
    """
    name = type(error).__name__
    fields: dict[str, Any] = {
        **context,
        "error_type": name if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", name) else "Exception",
    }
    if isinstance(error, SlackApiError):
        fields["slack_error"] = _bounded_slack_error(error)
    message = " ".join([event, *(f"{key}={value}" for key, value in fields.items())])
    logger.log(
        level,
        "%s",
        message,
        extra={"json_fields": {"event": event, **fields, "error_stack": error_stack(error)}},
    )
