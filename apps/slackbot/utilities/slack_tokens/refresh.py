"""Refreshes Slack bot tokens and guards every write to a workspace's token fields.

Write the token columns only through `save_bot_locked` or `locked_row`, so every
write runs in one transaction holding a per-workspace `pg_advisory_xact_lock`.
Slack revokes access tokens from earlier refreshes and accepts concurrent
refreshes, so two unserialized refreshes can each save a token the other just
revoked. The transaction-scoped lock is released by commit or rollback, so a
pooled connection never keeps it after an exception.

Decrypt the refresh token only where it is sent to Slack or re-encrypted. Every
`Bot` this module returns has `bot_refresh_token=None`, so Bolt and callers never
hold it.
"""

import asyncio
import json
import logging
import os
import re
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Iterator, Literal, Optional, Tuple
from urllib.parse import urlsplit
from urllib.request import proxy_bypass_environment

import aiohttp
from f3_data_models.models import SlackSpace
from f3_data_models.utils import session_scope
from slack_sdk import WebClient
from slack_sdk.errors import SlackApiError, SlackClientError, SlackTokenRotationError
from slack_sdk.oauth.installation_store import Bot
from slack_sdk.oauth.token_rotation import TokenRotator
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError, SQLAlchemyError
from sqlalchemy.orm import Session, object_session

from utilities import constants
from utilities.slack_tokens.crypto import TokenDecryptError, decrypt_refresh_token, encrypt_refresh_token

logger = logging.getLogger(__name__)

STORE_WINDOW_MINUTES = 120
SWEEP_WINDOW_MINUTES = 180
# Fresh-transaction save attempts after the first save of newly rotated tokens fails.
ROTATED_SAVE_RETRIES = 2

_AMBIGUOUS_STATUSES = (200, 500, 502, 503, 504)
# Slack documents possible partial success for these oauth.v2.access errors.
_PARTIAL_SUCCESS_CODES = ("internal_error", "fatal_error")
_RetryReason = Literal["transport", "unreadable", "incomplete", "server_error"]
_MIN_RETRY_SECONDS = 1
# Renewal holds the workspace lock and a pooled connection. Leave room for the save
# and acknowledgment inside Slack's three-second request window.
_RENEWAL_BUDGET_SECONDS = 2.5

_LOCK_TIMEOUT_PGCODE = "55P03"


class _RenewalConnectionError(SlackClientError):
    def __init__(self, error: aiohttp.ClientError):
        super().__init__("Slack connection failed")
        self.connection_error_type = type(error).__name__
        self.proxy_status = error.status if isinstance(error, aiohttp.ClientHttpProxyError) else None


class IncompleteRotation(SlackClientError):
    """Slack did not supply a usable replacement token pair."""

    def __init__(
        self, reason: _RetryReason = "incomplete", *, insufficient_time: bool = False, server_code: Optional[str] = None
    ):
        super().__init__(reason)
        self.reason = reason
        self.insufficient_time = insufficient_time
        self.server_code = server_code


class TokenLockTimeout(Exception):
    """Another process held the workspace's token lock past `lock_timeout`."""


class TokenSaveError(Exception):
    """The database rejected a token write; the transaction rolled back."""


class TokenChanged(Exception):
    """The expected credential was replaced, removed or blocked; nothing was written."""


class _TokenBlocked(TokenChanged):
    """A terminal rejection blocked the same credential before a save retry."""


# slack_sdk logs every request and response body at DEBUG; for `oauth.v2.access`
# and `oauth.v2.exchange` those hold the refresh token and the new tokens. The
# SDK checks its logger's own level, so this logger is pinned above DEBUG
# whatever `LOG_LEVEL` sets.
_oauth_http_logger = logging.getLogger(__name__ + ".oauth_http")
_oauth_http_logger.setLevel(logging.INFO)

_UNDECODABLE_BODY_PREFIX = "Failed to decode Slack API response"


class _RedactOAuthErrors(logging.Filter):
    """Strip response bodies and transport exception details from SDK errors.

    `BaseClient` logs the start of an undecodable body at ERROR, which the
    level pin above doesn't stop, and an OAuth response body can hold tokens.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        for prefix in (_UNDECODABLE_BODY_PREFIX, "Failed to send a request to Slack API server"):
            if isinstance(record.msg, str) and record.msg.startswith(prefix):
                record.msg = prefix
                record.args = None
        return True


_oauth_http_logger.addFilter(_RedactOAuthErrors())


def oauth_web_client(**kwargs) -> WebClient:
    """A `WebClient` for token-issuing OAuth calls, whose HTTP bodies are never logged."""
    return WebClient(logger=_oauth_http_logger, **kwargs)


class _RenewalClient(WebClient):
    """Validate the raw response before TokenRotator coerces expiry or treats a missing token type as no rotation."""

    deadline: float

    async def _post(self, url, args):
        # A socket inactivity timeout restarts on each read. Bound headers and the entire body together.
        async with asyncio.timeout(self.deadline - time.monotonic()), aiohttp.ClientSession() as session:
            # Let aiohttp label the form body instead of forwarding the SDK's JSON default.
            headers = {name: value for name, value in args["headers"].items() if name.lower() != "content-type"}
            proxy = self.proxy
            if proxy and proxy_bypass_environment(urlsplit(url).netloc):
                proxy = None
            async with session.post(
                url, data=args["params"], headers=headers, proxy=proxy, allow_redirects=False
            ) as response:
                if response.status not in _AMBIGUOUS_STATUSES:
                    return {"status": response.status, "headers": {}, "body": "{}"}
                body = await response.read()
                return {"status": response.status, "headers": {}, "body": body.decode("utf-8")}

    def _perform_urllib_http_request(self, *, url, args):
        # Close the loop without waiting for an outstanding DNS lookup. No HTTP task outlives the lock.
        loop = asyncio.new_event_loop()
        try:
            response = loop.run_until_complete(self._post(url, args))
        except (
            aiohttp.ClientSSLError,
            aiohttp.ClientConnectorDNSError,
            aiohttp.ClientProxyConnectionError,
            aiohttp.ClientHttpProxyError,
        ) as error:
            raise _RenewalConnectionError(error) from None
        except (aiohttp.ClientConnectionError, TimeoutError):
            raise IncompleteRotation("transport") from None
        except (aiohttp.ClientPayloadError, aiohttp.ClientResponseError, UnicodeDecodeError):
            # A parser error can carry status 400 even when no HTTP status arrived from Slack.
            raise IncompleteRotation("unreadable") from None
        except aiohttp.ClientError:
            raise SlackClientError("Slack renewal failed") from None
        finally:
            loop.close()
        # SlackResponse expects an object. Keep unreadable responses distinct from a decoded rejection.
        try:
            decoded = json.loads(response["body"])
        except json.JSONDecodeError:
            decoded = None
        if not isinstance(decoded, dict):
            response["body"] = "{}"
        return response

    def oauth_v2_access(self, **kwargs):
        try:
            response = super().oauth_v2_access(**kwargs)
        except (RecursionError, ValueError):
            raise IncompleteRotation("unreadable") from None
        lifetime = response.get("expires_in")
        if (
            response.get("ok") is not True
            or response.get("token_type") != "bot"
            or type(lifetime) is not int
            or not 0 < lifetime <= datetime.max.replace(tzinfo=timezone.utc).timestamp() - time.time() - 1
        ):
            raise IncompleteRotation()
        return response


def _rotator() -> TokenRotator:
    client = _RenewalClient(logger=_oauth_http_logger, retry_handlers=[])
    client.deadline = time.monotonic() + _RENEWAL_BUDGET_SECONDS
    return TokenRotator(
        client_id=os.environ[constants.SLACK_CLIENT_ID],
        client_secret=os.environ[constants.SLACK_CLIENT_SECRET],
        client=client,
    )


def _log(level: int, event: str, team_id: str, **fields) -> None:
    logger.log(level, event, extra={"json_fields": {"event": event, "team_id": team_id, **fields}})


def _rotation_reason(error: SlackTokenRotationError) -> Optional[_RetryReason]:
    """Classify either attempt without treating explicit rejections as unreadable."""
    response = error.api_error.response
    if getattr(response, "status_code", None) not in _AMBIGUOUS_STATUSES:
        return None
    code = response.get("error")
    if code in _PARTIAL_SUCCESS_CODES:
        return "server_error"
    if response.get("ok") is False or code:
        return None
    return "unreadable"


def _terminal_refresh_error(error: Exception) -> Optional[str]:
    api_error = error.api_error if isinstance(error, SlackTokenRotationError) else error
    if not isinstance(api_error, SlackApiError):
        return None
    response = api_error.response
    if getattr(response, "status_code", None) != 200 or response.get("ok") is not False:
        return None
    code = response.get("error")
    return code if code in ("invalid_refresh_token", "app_uninstalled", "tokens_revoked") else None


def _error_fields(error: Exception) -> dict:
    """Only structured failure fields: slack_sdk messages can embed request data."""
    name = type(error).__name__
    fields = {"error_type": name if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", name) else "Exception"}
    if isinstance(error, _RenewalConnectionError) and re.fullmatch(
        r"[A-Za-z_][A-Za-z0-9_]{0,63}", error.connection_error_type
    ):
        fields["connection_error_type"] = error.connection_error_type
        if isinstance(error.proxy_status, int) and 100 <= error.proxy_status <= 599:
            fields["proxy_status"] = error.proxy_status
    if isinstance(error, IncompleteRotation):
        fields["reason"] = error.reason
        if error.server_code in _PARTIAL_SUCCESS_CODES:
            fields["error_code"] = error.server_code
        if error.insufficient_time:
            fields["retry_skipped"] = "insufficient_time"
    if isinstance(error, SlackTokenRotationError) and (reason := _rotation_reason(error)):
        fields["reason"] = reason
    api_error = error.api_error if isinstance(error, SlackTokenRotationError) else error
    if isinstance(api_error, SlackApiError):
        status = getattr(api_error.response, "status_code", None)
        if isinstance(status, int) and status != 200:
            fields["http_status"] = status
        code = getattr(api_error.response, "get", lambda _key: None)("error")
        if isinstance(code, str) and re.fullmatch(r"[a-z0-9_]{1,64}", code):
            fields["error_code"] = code
    return fields


_LOGGED_ATTR = "_slack_token_logged"


def _mark_logged(error: Exception) -> None:
    try:
        setattr(error, _LOGGED_ATTR, True)
    except AttributeError:
        pass


def failure_already_logged(error: Exception) -> bool:
    """Whether this module already logged a failure event for `error`."""
    return isinstance(error, TokenSaveError) or bool(getattr(error, _LOGGED_ATTR, False))


def log_refresh_failure(team_id: str, error: Exception, *, path: str) -> None:
    """Log `slack.token.refresh_failed` at ERROR without exception messages or response bodies."""
    _log(logging.ERROR, "slack.token.refresh_failed", team_id, path=path, **_error_fields(error))
    _mark_logged(error)


def _to_epoch(value: Optional[datetime]) -> Optional[int]:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return int(value.timestamp())


def _to_datetime(epoch: Optional[int]) -> Optional[datetime]:
    return None if epoch is None else datetime.fromtimestamp(epoch, tz=timezone.utc)


def _lock_key(team_id: str) -> str:
    return "slack_token:" + team_id


def _bot_from_row(row: SlackSpace) -> Bot:
    created = row.created or datetime.now(timezone.utc)
    if created.tzinfo is None:
        # `created` is stored as naive UTC.
        created = created.replace(tzinfo=timezone.utc)
    return Bot(
        team_id=row.team_id,
        team_name=row.workspace_name,
        bot_token=row.bot_token,
        bot_id=row.bot_id,
        bot_user_id=row.bot_user_id,
        bot_scopes=row.bot_scopes or "",
        bot_refresh_token=None,
        bot_token_expires_at=_to_epoch(row.bot_token_expires_at),
        installed_at=created,
    )


def share_token_lock(session: Session, team_id: str) -> None:
    """Keep the workspace's token from being refreshed until this transaction ends.

    Take it before locking a `slack_spaces` row across a slow call. Otherwise a
    refresh gets new tokens from Slack, which revokes the stored ones, and then
    can't save them while the row is locked.
    """
    session.execute(
        text("SELECT pg_advisory_xact_lock_shared(hashtextextended(:k, 0))"),
        {"k": _lock_key(team_id)},
    )


@contextmanager
def _locked(team_id: str) -> Iterator[Tuple[Session, Optional[SlackSpace]]]:
    with session_scope() as session:
        session.execute(text("SET LOCAL lock_timeout = '5s'"))
        try:
            session.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"),
                {"k": _lock_key(team_id)},
            )
        except OperationalError as e:
            if getattr(e.orig, "pgcode", None) == _LOCK_TIMEOUT_PGCODE:
                raise TokenLockTimeout(team_id) from None
            raise
        row = session.scalars(select(SlackSpace).where(SlackSpace.team_id == team_id)).one_or_none()
        yield session, row


@contextmanager
def locked_row(team_id: str) -> Iterator[Optional[SlackSpace]]:
    """Yield the workspace row inside a transaction holding its token lock.

    Changes to the row commit when the block exits normally and roll back if it
    raises. Raises `TokenLockTimeout` if the lock isn't acquired in time.
    """
    with _locked(team_id) as (_session, row):
        yield row


def _guard_allows(row: SlackSpace, bot: Bot, *, oauth_install: bool = False) -> bool:
    """Protect blocked credentials and never move a rotating token's expiry backwards."""
    if row.bot_refresh_blocked_at is not None:
        if not bot.bot_token or bot.bot_token == row.bot_token:
            return False
        if row.bot_token is None and not oauth_install:
            return False
        if not bot.bot_refresh_token and not (oauth_install and bot.bot_token_expires_at is None):
            return False
    stored = _to_epoch(row.bot_token_expires_at)
    if stored is None:
        return True
    return bot.bot_token_expires_at is not None and bot.bot_token_expires_at >= stored


def _write(row: SlackSpace, bot: Bot) -> None:
    row.bot_token = bot.bot_token
    row.bot_refresh_error = None
    row.bot_refresh_blocked_at = None
    # Keep stored IDs and scopes when the offered bot lacks them, as one rebuilt from a row that never stored them does.
    if bot.bot_id:
        row.bot_id = bot.bot_id
    if bot.bot_user_id:
        row.bot_user_id = bot.bot_user_id
    if bot.bot_scopes:
        row.bot_scopes = ",".join(bot.bot_scopes)
    row.bot_token_expires_at = _to_datetime(bot.bot_token_expires_at)
    row.bot_refresh_token_encrypted = (
        encrypt_refresh_token(bot.bot_refresh_token) if bot.bot_refresh_token is not None else None
    )


def _flush(session: Session, team_id: str, path: str, *, commit: bool = False) -> None:
    """Send the token write now (and commit it, with `commit`), so a database failure is logged and sanitized here.

    The bound parameters are the token and refresh-token ciphertext. The
    replacement error carries only the exception type and is raised outside the
    `except` block, so the original is neither its cause nor its context,
    whatever the engine's parameter-hiding setting.
    """
    failure = None
    try:
        if commit:
            session.commit()
        else:
            session.flush()
    except SQLAlchemyError as e:
        failure = _error_fields(e)
    if failure is not None:
        _log(logging.ERROR, "slack.token.refresh_failed", team_id, path=path, **failure)
        err = TokenSaveError(f"saving the bot token failed with {failure['error_type']}")
        _mark_logged(err)
        raise err


def write_locked_row(row: SlackSpace, bot: Bot, *, path: str) -> bool:
    """Write the bot's token fields to a row yielded by `locked_row` and flush them.

    For callers that must call Slack while holding the lock, so they can't use
    `save_bot_locked`, which takes the lock itself. Returns False without
    writing when the save guard rejects the token. Raises `TokenSaveError` if
    the database rejects the write; the change commits only when the
    `locked_row` block exits.
    """
    session = object_session(row)
    if session is None:
        raise ValueError("write_locked_row needs a row yielded by locked_row")
    if not _guard_allows(row, bot):
        return False
    _write(row, bot)
    _flush(session, row.team_id, path)
    return True


_ANY_TOKEN = object()


def save_bot_locked(
    bot: Bot,
    *,
    team_id: str,
    workspace_name: Optional[str] = None,
    expected_token: object = _ANY_TOKEN,
    oauth_install: bool = False,
) -> bool:
    """Write the bot's token fields under the workspace lock, creating the row if needed.

    Returns False without writing when the save guard rejects the token.
    With `expected_token` (a token string),
    raises `TokenChanged` without writing if the row no longer holds it or is blocked.
    Raises `TokenSaveError` if the database rejects the write or its commit.
    `workspace_name` is written only when the row is created.
    """
    with _locked(team_id) as (session, row):
        if expected_token is not _ANY_TOKEN:
            if row is None or row.bot_token != expected_token:
                raise TokenChanged(team_id)
            if row.bot_refresh_blocked_at is not None:
                raise _TokenBlocked(team_id)
        if row is None:
            new_row = SlackSpace(team_id=team_id, workspace_name=workspace_name)
            session.add(new_row)
            row = new_row
        elif not _guard_allows(row, bot, oauth_install=oauth_install):
            return False
        _write(row, bot)
        # Commit here, not when `_locked` exits, so a failed commit is sanitized and logged too.
        _flush(session, team_id, "save_bot_locked", commit=True)
        return True


def load_bot(team_id: str) -> Optional[Bot]:
    """Read an unblocked token without locking, refreshing or decrypting."""
    with session_scope() as session:
        row = session.scalars(select(SlackSpace).where(SlackSpace.team_id == team_id)).one_or_none()
        if row is None or not row.bot_token or row.bot_refresh_blocked_at is not None:
            return None
        return _bot_from_row(row)


def _due(bot: Bot, minutes_before_expiration: int) -> bool:
    """Whether a rotating token expires within the window; a null expiry never does."""
    expires_at = bot.bot_token_expires_at
    return expires_at is not None and expires_at <= time.time() + minutes_before_expiration * 60


def _rotate(bot: Bot, minutes: int, path: str) -> Optional[Bot]:
    """Retry once under the workspace lock while Slack may still accept the original refresh token."""
    started = time.monotonic()
    rotator = _rotator()

    def attempt() -> Optional[Bot]:
        rotated = rotator.perform_bot_token_rotation(bot=bot, minutes_before_expiration=minutes)
        if rotated is not None and not all(
            isinstance(token, str) and token.strip() for token in (rotated.bot_token, rotated.bot_refresh_token)
        ):
            raise IncompleteRotation()
        return rotated

    server_code = None
    try:
        return attempt()
    except SlackTokenRotationError as error:
        reason = _rotation_reason(error)
        if reason is None:
            raise
        if reason == "server_error":
            server_code = error.api_error.response.get("error")
    except IncompleteRotation as error:
        reason = error.reason

    if time.monotonic() - started + _MIN_RETRY_SECONDS > _RENEWAL_BUDGET_SECONDS:
        raise IncompleteRotation(reason, insufficient_time=True, server_code=server_code)
    _log(logging.WARNING, "slack.token.refresh_retry", bot.team_id, path=path, reason=reason)
    return attempt()


def refresh_if_needed(team_id: str, *, minutes_before_expiration: int, path: str) -> Optional[Bot]:
    """Return the workspace's bot, refreshing it first if it expires within the window.

    A token with no expiry or outside the window is returned from an unlocked
    read, so most calls never wait on the lock. Otherwise lock, re-read,
    refresh if still due, write and commit all happen in one transaction, so a
    process that waited on the lock sees the token the other one saved and
    doesn't call Slack again.

    Return None if the token is missing or blocked. A terminal rejection
    commits the block before propagating Slack's error. A failed block write
    raises TokenSaveError without reporting a lost rotation.

    Slack revokes the stored credentials when it issues new ones. If saving
    them fails, retry in fresh transactions. Keep a concurrent replacement;
    if the rotation is lost, log `slack.token.rotation_lost` and raise TokenSaveError.
    """
    unlocked = load_bot(team_id)
    if unlocked is None or not _due(unlocked, minutes_before_expiration):
        return unlocked
    unsaved: Optional[Tuple[Bot, str]] = None
    try:
        with _locked(team_id) as (session, row):
            if row is None or not row.bot_token or row.bot_refresh_blocked_at is not None:
                return None
            stored = _bot_from_row(row)
            if not _due(stored, minutes_before_expiration):
                return stored

            try:
                if row.bot_refresh_token_encrypted is None:
                    raise TokenDecryptError("no refresh token is stored for a rotating bot token")
                refresh_token = decrypt_refresh_token(row.bot_refresh_token_encrypted)
            except TokenDecryptError as e:
                _log(logging.ERROR, "slack.token.decrypt_failed", team_id, path=path)
                _mark_logged(e)
                raise

            rotating = _bot_from_row(row)
            rotating.bot_refresh_token = refresh_token
            rejection = None
            try:
                rotated = _rotate(rotating, minutes_before_expiration, path)
            except Exception as e:
                code = _terminal_refresh_error(e)
                log_refresh_failure(team_id, e, path=path)
                if code is None:
                    raise
                row.bot_refresh_blocked_at = datetime.now(timezone.utc)
                row.bot_refresh_error = code
                rejection = e
            if rejection is not None:
                # Commit under the lock, outside the handler so a save error cannot chain Slack's response.
                _flush(session, team_id, path, commit=True)
                _log(logging.ERROR, "slack.token.refresh_blocked", team_id, path=path, error_code=code)
                raise rejection
            if rotated is None:
                return stored
            if not _guard_allows(row, rotated):
                _log(logging.WARNING, "slack.token.save_refused", team_id, path=path)
                return stored
            # Slack has issued new tokens and revoked the stored ones, so a failed save
            # is retried below, once this transaction has rolled back and released the lock.
            unsaved = (rotated, row.bot_token)
            _write(row, rotated)
            _flush(session, team_id, path)
            result = _bot_from_row(row)
            # Commit before logging success, so a failed commit is reported as `TokenSaveError`
            # with `refresh_failed`, never as a refresh.
            _flush(session, team_id, path, commit=True)
            _log(logging.INFO, "slack.token.refreshed", team_id, path=path)
            return result
    except TokenLockTimeout:
        _log(logging.WARNING, "slack.token.lock_timeout", team_id, path=path)
        return load_bot(team_id)
    except TokenSaveError:
        if unsaved is None:
            raise
    # Outside the `except`, so a final `TokenSaveError` carries no context.
    return _save_rotated(team_id, *unsaved, path=path)


def _save_rotated(team_id: str, rotated: Bot, old_token: str, *, path: str) -> Optional[Bot]:
    """Retry saving tokens Slack issued whose first save failed, each in a fresh transaction.

    Saves only while the row is unblocked and holds `old_token`; if another process has
    saved since, its token is kept. If every retry fails, logs
    `slack.token.rotation_lost`: the stored tokens are revoked, so the
    workspace needs a reinstall. Raises `TokenSaveError` then.
    """
    for _ in range(ROTATED_SAVE_RETRIES):
        try:
            saved = save_bot_locked(rotated, team_id=team_id, expected_token=old_token)
        except _TokenBlocked:
            # No replacement was stored, so report the lost rotation without retrying the blocked token.
            break
        except TokenChanged:
            return load_bot(team_id)
        except (TokenSaveError, TokenLockTimeout) as e:
            # `save_bot_locked` already logged a save failure; a lock timeout isn't logged there.
            if isinstance(e, TokenLockTimeout):
                _log(logging.WARNING, "slack.token.lock_timeout", team_id, path=path)
            continue
        if not saved:
            # The guard refused it: the row holds a token expiring later, saved by another process.
            return load_bot(team_id)
        _log(logging.INFO, "slack.token.refreshed", team_id, path=path)
        return load_bot(team_id)
    _log(logging.ERROR, "slack.token.rotation_lost", team_id, path=path)
    err = TokenSaveError("saving the rotated bot token failed")
    _mark_logged(err)
    raise err
