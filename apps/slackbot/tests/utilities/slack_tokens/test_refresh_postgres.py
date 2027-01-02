import base64
import errno
import json
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

import aiohttp
import pytest
from cryptography.fernet import Fernet
from f3_data_models.models import Base, SlackSpace
from slack_sdk.errors import SlackApiError, SlackTokenRotationError
from slack_sdk.oauth.installation_store import Bot
from slack_sdk.web.slack_response import SlackResponse
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from features.achievements import AchievementService
from tests import postgres_fixture
from utilities import constants
from utilities.database.orm import SlackSettings
from utilities.slack_tokens import refresh
from utilities.slack_tokens.crypto import TokenDecryptError, decrypt_refresh_token, encrypt_refresh_token

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

TEAM_ID = "T_ROTATE"
STORED_TOKEN = "xoxb-stored"
STORED_REFRESH = "xoxe-1-stored"
NEW_TOKEN = "xoxb-new"
NEW_REFRESH = "xoxe-1-new"


@pytest.fixture
def postgres_schema():
    def create(engine):
        Base.metadata.tables["slack_spaces"].create(engine)

    return create


@pytest.fixture(autouse=True)
def encryption_key(monkeypatch):
    key = Fernet.generate_key().decode()
    monkeypatch.setenv("SLACK_TOKEN_ENCRYPTION_KEY", key)
    return key


class FakeRotator:
    def __init__(self, delay=0.0, error=None):
        self.calls = 0
        self.received_refresh_tokens = []
        self.delay = delay
        self.error = error
        self._lock = threading.Lock()

    def perform_bot_token_rotation(self, *, bot, minutes_before_expiration):
        with self._lock:
            self.calls += 1
            self.received_refresh_tokens.append(bot.bot_refresh_token)
        time.sleep(self.delay)
        if self.error is not None:
            raise self.error
        return Bot(
            team_id=bot.team_id,
            bot_token=NEW_TOKEN,
            bot_id=bot.bot_id,
            bot_user_id=bot.bot_user_id,
            bot_scopes=bot.bot_scopes,
            bot_refresh_token=NEW_REFRESH,
            bot_token_expires_at=int(time.time()) + 12 * 3600,
            installed_at=bot.installed_at,
        )


@pytest.fixture
def rotator(monkeypatch):
    fake = FakeRotator()
    monkeypatch.setattr(refresh, "_rotator", lambda: fake)
    return fake


def _now():
    return datetime.now(timezone.utc)


def _seed(engine, *, expires_in, refresh_token=STORED_REFRESH, token=STORED_TOKEN, ciphertext=None):
    with Session(engine) as session:
        session.add(
            SlackSpace(
                team_id=TEAM_ID,
                workspace_name="Rotation Test",
                bot_token=token,
                bot_id="B_ROTATE",
                bot_user_id="U_ROTATE",
                bot_scopes="chat:write,users:read",
                bot_token_expires_at=None if expires_in is None else _now() + expires_in,
                bot_refresh_token_encrypted=ciphertext
                if ciphertext is not None
                else (encrypt_refresh_token(refresh_token) if refresh_token is not None else None),
            )
        )
        session.commit()


def _row(engine, team_id=TEAM_ID):
    with Session(engine) as session:
        row = session.scalars(select(SlackSpace).where(SlackSpace.team_id == team_id)).one_or_none()
        if row is None:
            return None
        return {
            "workspace_name": row.workspace_name,
            "bot_token": row.bot_token,
            "bot_id": row.bot_id,
            "bot_user_id": row.bot_user_id,
            "bot_scopes": row.bot_scopes,
            "bot_token_expires_at": row.bot_token_expires_at,
            "bot_refresh_token_encrypted": row.bot_refresh_token_encrypted,
            "bot_refresh_error": row.bot_refresh_error,
            "bot_refresh_blocked_at": row.bot_refresh_blocked_at,
        }


def _offered(*, expires_at, token=NEW_TOKEN, refresh_token=NEW_REFRESH):
    return Bot(
        team_id=TEAM_ID,
        bot_token=token,
        bot_id="B_ROTATE",
        bot_user_id="U_ROTATE",
        bot_scopes="chat:write,users:read",
        bot_refresh_token=refresh_token,
        bot_token_expires_at=None if expires_at is None else int(expires_at.timestamp()),
        installed_at=time.time(),
    )


def _events(caplog):
    return [getattr(r, "json_fields", {}).get("event") for r in caplog.records]


def test_fresh_token_not_refreshed(isolated_postgres, rotator):
    _seed(isolated_postgres, expires_in=timedelta(hours=5))

    bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert rotator.calls == 0
    assert bot.bot_token == STORED_TOKEN


@pytest.mark.parametrize("expires_in", [None, timedelta(hours=5)])
def test_token_not_due_returns_without_taking_the_lock(isolated_postgres, rotator, monkeypatch, expires_in):
    _seed(isolated_postgres, expires_in=expires_in)

    def forbidden(team_id):
        raise AssertionError("a token that isn't due must not take the workspace lock")

    monkeypatch.setattr(refresh, "_locked", forbidden)

    bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert rotator.calls == 0
    assert bot.bot_token == STORED_TOKEN
    assert bot.bot_refresh_token is None


def test_near_expiry_refreshes_and_persists(isolated_postgres, rotator, caplog):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    caplog.set_level(logging.INFO)

    bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert rotator.calls == 1
    assert rotator.received_refresh_tokens == [STORED_REFRESH]
    row = _row(isolated_postgres)
    assert bot.bot_token == row["bot_token"] == NEW_TOKEN
    assert row["bot_token_expires_at"] > _now() + timedelta(hours=11)
    assert bot.bot_token_expires_at == int(row["bot_token_expires_at"].timestamp())
    assert decrypt_refresh_token(row["bot_refresh_token_encrypted"]) == NEW_REFRESH
    assert "slack.token.refreshed" in _events(caplog)
    assert all(NEW_TOKEN not in r.getMessage() and NEW_REFRESH not in r.getMessage() for r in caplog.records)


@pytest.mark.parametrize("lost_response", [False, True])
def test_concurrent_refresh_shares_one_rotation(isolated_postgres, monkeypatch, lost_response):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    monkeypatch.setenv(constants.SLACK_CLIENT_ID, "client-id")
    monkeypatch.setenv(constants.SLACK_CLIENT_SECRET, "client-secret-value")
    requests = []

    def respond(self, url, **kwargs):
        requests.append(kwargs["data"])
        if len(requests) == 1:
            time.sleep(0.2)
            if lost_response:
                raise aiohttp.ServerDisconnectedError()
        return _FakeHttpResponse(
            {
                "ok": True,
                "token_type": "bot",
                "access_token": NEW_TOKEN,
                "refresh_token": NEW_REFRESH,
                "expires_in": 43200,
            }
        )

    monkeypatch.setattr(aiohttp.ClientSession, "post", respond)
    barrier = threading.Barrier(2)
    results = [None, None]
    errors = []

    def run(index):
        try:
            barrier.wait()
            results[index] = refresh.refresh_if_needed(
                TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test"
            )
        except Exception as e:  # surfaced by the assertion below
            errors.append(e)

    threads = [threading.Thread(target=run, args=(i,)) for i in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert errors == []
    assert len(requests) == (2 if lost_response else 1)
    row = _row(isolated_postgres)
    assert row["bot_token"] == NEW_TOKEN
    assert [r.bot_token for r in results] == [NEW_TOKEN, NEW_TOKEN]


def test_save_bot_rejects_earlier_expiry(isolated_postgres):
    _seed(isolated_postgres, expires_in=timedelta(hours=12))
    before = _row(isolated_postgres)

    saved = refresh.save_bot_locked(_offered(expires_at=_now() + timedelta(hours=11)), team_id=TEAM_ID)

    assert saved is False
    assert _row(isolated_postgres) == before


def test_save_bot_rejects_null_over_rotating(isolated_postgres):
    _seed(isolated_postgres, expires_in=timedelta(hours=12))
    before = _row(isolated_postgres)

    saved = refresh.save_bot_locked(_offered(expires_at=None, refresh_token=None), team_id=TEAM_ID)

    assert saved is False
    assert _row(isolated_postgres) == before


def test_write_locked_row_rejects_null_over_rotating(isolated_postgres):
    _seed(isolated_postgres, expires_in=timedelta(hours=12))
    before = _row(isolated_postgres)

    with refresh.locked_row(TEAM_ID) as row:
        written = refresh.write_locked_row(row, _offered(expires_at=None, refresh_token=None), path="test")

    assert written is False
    assert _row(isolated_postgres) == before


def test_write_locked_row_writes_over_null_expiry(isolated_postgres):
    _seed(isolated_postgres, expires_in=None, refresh_token=None)
    expires_at = _now() + timedelta(hours=12)

    with refresh.locked_row(TEAM_ID) as row:
        written = refresh.write_locked_row(row, _offered(expires_at=expires_at), path="test")

    assert written is True
    stored = _row(isolated_postgres)
    assert stored["bot_token"] == NEW_TOKEN
    assert int(stored["bot_token_expires_at"].timestamp()) == int(expires_at.timestamp())
    assert decrypt_refresh_token(stored["bot_refresh_token_encrypted"]) == NEW_REFRESH


def test_save_over_null_expiry_writes_rotating_token(isolated_postgres):
    _seed(isolated_postgres, expires_in=None, refresh_token=None)
    expires_at = _now() + timedelta(hours=12)

    saved = refresh.save_bot_locked(_offered(expires_at=expires_at), team_id=TEAM_ID)

    assert saved is True
    row = _row(isolated_postgres)
    assert row["bot_token"] == NEW_TOKEN
    assert int(row["bot_token_expires_at"].timestamp()) == int(expires_at.timestamp())
    assert decrypt_refresh_token(row["bot_refresh_token_encrypted"]) == NEW_REFRESH
    assert row["workspace_name"] == "Rotation Test"


def test_save_later_expiry_replaces_rotating_token(isolated_postgres):
    _seed(isolated_postgres, expires_in=timedelta(hours=1))

    saved = refresh.save_bot_locked(_offered(expires_at=_now() + timedelta(hours=12)), team_id=TEAM_ID)

    assert saved is True
    row = _row(isolated_postgres)
    assert row["bot_token"] == NEW_TOKEN
    assert decrypt_refresh_token(row["bot_refresh_token_encrypted"]) == NEW_REFRESH


def test_save_creates_row_with_workspace_name(isolated_postgres):
    saved = refresh.save_bot_locked(
        _offered(expires_at=_now() + timedelta(hours=12)), team_id=TEAM_ID, workspace_name="New Workspace"
    )

    assert saved is True
    row = _row(isolated_postgres)
    assert row["workspace_name"] == "New Workspace"
    assert row["bot_token"] == NEW_TOKEN
    assert row["bot_scopes"] == "chat:write,users:read"
    assert decrypt_refresh_token(row["bot_refresh_token_encrypted"]) == NEW_REFRESH


def test_save_does_not_overwrite_workspace_name_on_update(isolated_postgres):
    _seed(isolated_postgres, expires_in=None, refresh_token=None)

    refresh.save_bot_locked(_offered(expires_at=None, refresh_token=None), team_id=TEAM_ID, workspace_name="Renamed")

    assert _row(isolated_postgres)["workspace_name"] == "Rotation Test"


def test_refresh_result_carries_no_refresh_token(isolated_postgres, rotator):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))

    refreshed = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")
    loaded = refresh.load_bot(TEAM_ID)

    assert rotator.calls == 1
    assert refreshed.bot_refresh_token is None
    assert loaded.bot_refresh_token is None
    assert loaded.bot_token == NEW_TOKEN
    assert loaded.bot_token_expires_at == refreshed.bot_token_expires_at
    assert loaded.team_name == "Rotation Test"


def test_null_expiry_never_refreshes(isolated_postgres, rotator):
    _seed(isolated_postgres, expires_in=None, refresh_token=None)

    bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.SWEEP_WINDOW_MINUTES, path="test")

    assert rotator.calls == 0
    assert bot.bot_token == STORED_TOKEN
    assert bot.bot_token_expires_at is None


def test_missing_row_or_token_returns_none(isolated_postgres, rotator):
    assert refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=120, path="test") is None
    assert refresh.load_bot(TEAM_ID) is None
    _seed(isolated_postgres, expires_in=None, token=None, refresh_token=None)
    assert refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=120, path="test") is None
    assert refresh.load_bot(TEAM_ID) is None
    assert rotator.calls == 0


def test_decrypt_failure_leaves_row(isolated_postgres, rotator, caplog):
    other_key = Fernet(Fernet.generate_key())
    _seed(
        isolated_postgres,
        expires_in=timedelta(minutes=30),
        ciphertext=other_key.encrypt(STORED_REFRESH.encode()).decode(),
    )
    before = _row(isolated_postgres)

    with pytest.raises(TokenDecryptError):
        refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.SWEEP_WINDOW_MINUTES, path="test")

    assert rotator.calls == 0
    assert _row(isolated_postgres) == before
    assert "slack.token.decrypt_failed" in _events(caplog)


def _rejection(code, status=200, ok=False):
    response = SlackResponse(
        client=None,
        http_verb="POST",
        api_url="https://slack.com/api/oauth.v2.access",
        req_args={},
        data={"ok": ok, "error": code},
        headers={},
        status_code=status,
    )
    return SlackApiError("oauth failed for xoxe-1-stored", response)


@pytest.mark.parametrize("code", ["invalid_refresh_token", "app_uninstalled", "tokens_revoked"])
def test_terminal_rejection_preserves_credentials_but_stops_reuse(isolated_postgres, monkeypatch, caplog, code):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    before = _row(isolated_postgres)
    api_error = _rejection(code)
    fake = FakeRotator(error=SlackTokenRotationError(api_error))
    monkeypatch.setattr(refresh, "_rotator", lambda: fake)

    with pytest.raises(SlackTokenRotationError):
        refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    after = _row(isolated_postgres)
    assert after["bot_refresh_blocked_at"] is not None
    assert after == {**before, "bot_refresh_error": code, "bot_refresh_blocked_at": after["bot_refresh_blocked_at"]}
    failed = [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_failed"]
    assert len(failed) == 1
    assert failed[0].json_fields["error_code"] == code
    assert refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=120, path="getter") is None
    assert refresh.load_bot(TEAM_ID) is None
    assert fake.calls == 1
    assert failed[0].json_fields["team_id"] == TEAM_ID
    assert all(STORED_REFRESH not in r.getMessage() for r in caplog.records)


class _FakeHttpResponse:
    def __init__(self, body: dict, status=200):
        self._body = json.dumps(body).encode()
        self.status = status

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        pass

    async def read(self):
        return self._body


@pytest.mark.parametrize(
    "exclusion, bypass",
    [("slack.com", True), ("slack.com:8443", True), ("slack.com:8080", False), ("other.test", False)],
)
def test_renewal_proxy_exclusions(monkeypatch, exclusion, bypass):
    proxy = "http://proxy.test:8080"
    monkeypatch.setenv("HTTPS_PROXY", proxy)
    monkeypatch.delenv("no_proxy", raising=False)
    monkeypatch.setenv("NO_PROXY", exclusion)
    routes = []

    def respond(self, url, **kwargs):
        routes.append(kwargs["proxy"])
        return _FakeHttpResponse({})

    monkeypatch.setattr(aiohttp.ClientSession, "post", respond)
    client = refresh._RenewalClient()
    client.deadline = time.monotonic() + 2.5
    client._perform_urllib_http_request(
        url="https://slack.com:8443/api/oauth.v2.access", args={"headers": {}, "params": {}}
    )
    assert routes == [None if bypass else proxy]


@pytest.mark.parametrize(
    "first, attempts, failure",
    [
        ("late_internal_error", 1, refresh.IncompleteRotation),
        ("late_fatal_error", 1, refresh.IncompleteRotation),
        ("disconnect_then_unreadable", 2, SlackTokenRotationError),
        ("internal_error", 2, None),
        ("fatal_error", 2, None),
        ("service_unavailable", 1, SlackTokenRotationError),
        ("request_timeout", 1, SlackTokenRotationError),
        ("ratelimited", 1, SlackTokenRotationError),
        ("limited_internal", 1, SlackTokenRotationError),
        ("deep", 2, None),
        ("deep_twice", 2, refresh.IncompleteRotation),
        ("reject_missing", 1, SlackTokenRotationError),
        ("reject_blank", 1, SlackTokenRotationError),
        ("unreadable", 2, None),
        ("disconnect", 2, None),
        ("gateway", 2, None),
        ("server_error", 2, None),
        ("bad_status", 2, None),
        ("blank_access", 2, None),
        ("blank_refresh", 2, None),
        ("fractional", 2, None),
        ("overflow", 2, None),
        ("reset", 2, None),
        ("dns", 1, refresh.SlackClientError),
        ("tls", 1, refresh.SlackClientError),
        ("proxy", 1, refresh.SlackClientError),
        ("proxy_refused", 1, refresh.SlackClientError),
        ("bad_request", 1, SlackTokenRotationError),
        ("truncated_twice", 2, refresh.IncompleteRotation),
        ("slow", 1, refresh.IncompleteRotation),
        ("twice_disconnected", 2, refresh.IncompleteRotation),
        ("missing_access", 2, None),
        ("missing_refresh", 2, None),
        ("missing_expiry", 2, None),
        ("invalid_expiry", 2, None),
        ("missing_type", 2, None),
        ("repeated", 2, SlackTokenRotationError),
        ("invalid_refresh_token", 1, SlackTokenRotationError),
        ("disconnect_then_revoked", 2, SlackTokenRotationError),
        ("rate_limit", 1, SlackTokenRotationError),
        ("rate_limit_bad_encoding", 1, refresh.SlackClientError),
        ("rate_limit_timeout", 1, refresh.SlackClientError),
        ("array", 2, None),
        ("empty_array_twice", 2, SlackTokenRotationError),
    ],
)
def test_renewal_http_outcomes(isolated_postgres, monkeypatch, caplog, first, attempts, failure):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    before = _row(isolated_postgres)
    monkeypatch.setenv(constants.SLACK_CLIENT_ID, "client-id")
    monkeypatch.setenv(constants.SLACK_CLIENT_SECRET, "client-secret-value")
    requests = []

    def respond(self, url, **kwargs):
        requests.append(kwargs["data"])
        body = {
            "ok": True,
            "token_type": "bot",
            "access_token": NEW_TOKEN,
            "refresh_token": NEW_REFRESH,
            "expires_in": 43200,
        }
        if first == "deep_twice" or (first == "deep" and len(requests) == 1):
            response = _FakeHttpResponse({})
            response._body = b'{"value":' + b"[" * 50000 + b"]" * 50000 + b"}"
            return response
        if first.startswith("reject_"):
            return _FakeHttpResponse({"ok": False} if first == "reject_missing" else {"ok": False, "error": ""})
        if first == "empty_array_twice" or (first == "array" and len(requests) == 1):
            response = _FakeHttpResponse({})
            response._body = b"[]" if first == "empty_array_twice" else b"[1]"
            return response
        if first in ("rate_limit_bad_encoding", "rate_limit_timeout"):

            class LimitedBody(_FakeHttpResponse):
                async def read(self):
                    if first == "rate_limit_timeout":
                        raise TimeoutError()
                    return b"\xff"

            return LimitedBody({}, 429)
        if first == "truncated_twice":
            raise aiohttp.ClientPayloadError("private-marker")
        if first == "twice_disconnected":
            raise aiohttp.ServerDisconnectedError("private-marker")
        if first.startswith("late_"):
            monkeypatch.setattr(refresh, "_MIN_RETRY_SECONDS", 3)
            return _FakeHttpResponse({"ok": False, "error": first.removeprefix("late_")})
        if first == "disconnect_then_revoked":
            if len(requests) == 1:
                raise aiohttp.ServerDisconnectedError("private-marker")
            return _FakeHttpResponse({"ok": False, "error": "tokens_revoked"})
        if first == "disconnect_then_unreadable" and len(requests) == 1:
            raise aiohttp.ServerDisconnectedError("private-marker")
        if first in ("repeated", "disconnect_then_unreadable") or (len(requests) == 1 and first == "unreadable"):
            response = _FakeHttpResponse({})
            response._body = b"<html>private-marker"
            return response
        if len(requests) == 1:
            if first == "reset":
                raise aiohttp.ClientOSError(errno.ECONNRESET, "private-marker")
            if first == "dns":
                raise aiohttp.ClientConnectorDNSError(None, OSError("private-marker"))
            if first == "tls":
                raise aiohttp.ClientSSLError(None, OSError("private-marker"))
            if first == "proxy":
                raise aiohttp.ClientProxyConnectionError(None, OSError("private-marker"))
            if first == "proxy_refused":
                raise aiohttp.ClientHttpProxyError(None, (), status=407, message="private-marker")
            if first == "bad_request":
                return _FakeHttpResponse({}, 400)
            if first == "slow":
                time.sleep(1.6)
                raise TimeoutError()
            if first == "bad_status":
                raise aiohttp.ClientResponseError(None, (), status=400)
            if first == "server_error":
                return _FakeHttpResponse({}, 500)
            if first == "gateway":
                return _FakeHttpResponse({}, 502)
            if first == "disconnect":
                raise aiohttp.ServerDisconnectedError("private-marker")
            if first == "rate_limit":
                return _FakeHttpResponse({}, 429)
            if first == "limited_internal":
                return _FakeHttpResponse({"ok": False, "error": "internal_error"}, 429)
            if first in (
                "invalid_refresh_token",
                "internal_error",
                "fatal_error",
                "request_timeout",
                "ratelimited",
                "service_unavailable",
            ):
                status = {"fatal_error": 500, "service_unavailable": 503}.get(first, 200)
                return _FakeHttpResponse({"ok": False, "error": first}, status)
            if first in ("blank_access", "blank_refresh"):
                body["access_token" if first == "blank_access" else "refresh_token"] = "   "
            elif first in ("fractional", "overflow"):
                body["expires_in"] = 43200.5 if first == "fractional" else 10**30
            elif first == "invalid_expiry":
                body["expires_in"] = -1
            else:
                del body[
                    {
                        "missing_access": "access_token",
                        "missing_refresh": "refresh_token",
                        "missing_expiry": "expires_in",
                        "missing_type": "token_type",
                    }[first]
                ]
        return _FakeHttpResponse(body)

    monkeypatch.setattr(aiohttp.ClientSession, "post", respond)
    caplog.set_level(logging.DEBUG)
    if failure:
        with pytest.raises(failure):
            refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=180, path="sweep")
        after = _row(isolated_postgres)
        if first in ("invalid_refresh_token", "disconnect_then_revoked"):
            code = "tokens_revoked" if first == "disconnect_then_revoked" else first
            assert after["bot_refresh_blocked_at"] is not None
            assert after == {
                **before,
                "bot_refresh_error": code,
                "bot_refresh_blocked_at": after["bot_refresh_blocked_at"],
            }
            assert _events(caplog).count("slack.token.refresh_blocked") == 1
            assert refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=180, path="getter") is None
        else:
            assert after == before
        [final] = [
            r.json_fields
            for r in caplog.records
            if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_failed"
        ]
        if first.startswith("late_"):
            assert final["error_code"] == first.removeprefix("late_")
            assert final["reason"] == "server_error"
            assert final["retry_skipped"] == "insufficient_time"
        elif first in ("repeated", "empty_array_twice", "disconnect_then_unreadable"):
            assert final["reason"] == "unreadable"
        elif first in ("dns", "tls", "proxy", "proxy_refused"):
            assert (
                final["connection_error_type"]
                == {
                    "dns": "ClientConnectorDNSError",
                    "tls": "ClientSSLError",
                    "proxy": "ClientProxyConnectionError",
                    "proxy_refused": "ClientHttpProxyError",
                }[first]
            )
            assert "reason" not in final
            if first == "proxy_refused":
                assert final["proxy_status"] == 407
            else:
                assert "proxy_status" not in final
            assert "private-marker" not in str(final)
        elif first in ("rate_limit", "bad_request"):
            assert final["http_status"] == (429 if first == "rate_limit" else 400)
            assert "reason" not in final
        elif first in ("invalid_refresh_token", "disconnect_then_revoked"):
            assert final["error_code"] == after["bot_refresh_error"]
            assert "reason" not in final
        elif first in ("reject_missing", "reject_blank"):
            assert "reason" not in final
    else:
        bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=180, path="sweep")
        row = _row(isolated_postgres)
        assert bot.bot_token == row["bot_token"] == NEW_TOKEN
        assert decrypt_refresh_token(row["bot_refresh_token_encrypted"]) == NEW_REFRESH
        assert row["bot_token_expires_at"] > before["bot_token_expires_at"]
        assert "slack.token.refresh_failed" not in _events(caplog)
    assert len(requests) == attempts
    assert _events(caplog).count("slack.token.refresh_retry") == attempts - 1
    reasons = {
        "internal_error": "server_error",
        "fatal_error": "server_error",
        "disconnect": "transport",
        "reset": "transport",
        "bad_status": "unreadable",
        "disconnect_then_unreadable": "transport",
        "disconnect_then_revoked": "transport",
        "unreadable": "unreadable",
        "missing_refresh": "incomplete",
        "slow": "transport",
        "deep": "unreadable",
    }
    if first in reasons:
        event = "slack.token.refresh_failed" if first == "slow" else "slack.token.refresh_retry"
        [fields] = [r.json_fields for r in caplog.records if getattr(r, "json_fields", {}).get("event") == event]
        assert fields["reason"] == reasons[first]
        if first == "slow":
            assert fields["retry_skipped"] == "insufficient_time"
    assert all(request["refresh_token"] == STORED_REFRESH for request in requests)
    for secret in (STORED_REFRESH, NEW_TOKEN, NEW_REFRESH, "client-secret-value", "private-marker"):
        assert secret not in caplog.text


def test_refresh_at_debug_logging_never_logs_tokens(isolated_postgres, monkeypatch, caplog):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    monkeypatch.setenv(constants.SLACK_CLIENT_ID, "client-id")
    monkeypatch.setenv(constants.SLACK_CLIENT_SECRET, "client-secret-value")
    requests = []

    def respond(self, url, **kwargs):
        requests.append(kwargs["data"])
        return _FakeHttpResponse(
            {
                "ok": True,
                "token_type": "bot",
                "access_token": NEW_TOKEN,
                "refresh_token": NEW_REFRESH,
                "expires_in": 43200,
            }
        )

    monkeypatch.setattr(aiohttp.ClientSession, "post", respond)
    caplog.set_level(logging.DEBUG)

    bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert bot.bot_token == NEW_TOKEN
    assert len(requests) == 1
    assert requests[0]["refresh_token"] == STORED_REFRESH
    for secret in (STORED_REFRESH, NEW_TOKEN, NEW_REFRESH, "client-secret-value"):
        assert secret not in caplog.text


def test_lock_timeout_returns_stored_token(isolated_postgres, rotator, caplog):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    with isolated_postgres.connect() as holder:
        holder.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": "slack_token:" + TEAM_ID})

        bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

        holder.rollback()

    assert rotator.calls == 0
    assert bot.bot_token == STORED_TOKEN
    assert "slack.token.lock_timeout" in _events(caplog)


def _exception_chain_text(error):
    parts = []
    while error is not None:
        parts.append(str(error))
        error = error.__cause__ or error.__context__
    return " ".join(parts)


@contextmanager
def _row_lock_held(engine):
    # A writer that skips the advisory lock holds the row lock, so the token
    # UPDATE waits past `lock_timeout` and the database rejects it.
    with engine.connect() as holder:
        holder.execute(text("SELECT 1 FROM slack_spaces WHERE team_id = :t FOR UPDATE"), {"t": TEAM_ID})
        try:
            yield
        finally:
            holder.rollback()


def test_refresh_save_failure_is_logged_and_sanitized(isolated_postgres, rotator, caplog):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    before = _row(isolated_postgres)

    with _row_lock_held(isolated_postgres):
        with pytest.raises(refresh.TokenSaveError) as raised:
            refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert rotator.calls == 1
    assert _row(isolated_postgres) == before
    chain = _exception_chain_text(raised.value)
    assert NEW_TOKEN not in chain and "gAAAA" not in chain
    assert raised.value.__cause__ is None and raised.value.__context__ is None
    failed = [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_failed"]
    # The first save and each retry of the rotated tokens.
    assert len(failed) == 1 + refresh.ROTATED_SAVE_RETRIES
    assert all(r.json_fields["error_type"] == "OperationalError" for r in failed)
    assert len(_lost_rotations(caplog)) == 1
    assert all(NEW_TOKEN not in r.getMessage() and NEW_TOKEN not in str(r.json_fields) for r in failed)
    assert all(NEW_TOKEN not in r.getMessage() for r in caplog.records)


def test_save_bot_failure_is_logged_and_sanitized(isolated_postgres, caplog):
    _seed(isolated_postgres, expires_in=None, refresh_token=None)
    before = _row(isolated_postgres)

    with _row_lock_held(isolated_postgres):
        with pytest.raises(refresh.TokenSaveError) as raised:
            refresh.save_bot_locked(_offered(expires_at=_now() + timedelta(hours=12)), team_id=TEAM_ID)

    assert _row(isolated_postgres) == before
    assert NEW_TOKEN not in _exception_chain_text(raised.value)
    assert raised.value.__cause__ is None and raised.value.__context__ is None
    assert "slack.token.refresh_failed" in _events(caplog)
    assert all(NEW_TOKEN not in r.getMessage() for r in caplog.records)


def _fail_token_commits(patched, failures):
    """Fail the commits of the next `failures` token writes, or of every one with None.

    Commits with no token write pending, such as the unlocked read's, go through.
    Returns the list of failed commits.
    """
    written, failed = [], []
    original_write, original_commit = refresh._write, Session.commit

    def recording_write(row, bot):
        original_write(row, bot)
        written.append(True)

    def failing_commit(self):
        if written and (failures is None or len(failed) < failures):
            written.clear()
            failed.append(True)
            raise OperationalError("COMMIT", {}, Exception("connection dropped"))
        written.clear()
        original_commit(self)

    patched.setattr(refresh, "_write", recording_write)
    patched.setattr(Session, "commit", failing_commit)
    return failed


def _lost_rotations(caplog):
    return [
        r.json_fields
        for r in caplog.records
        if getattr(r, "json_fields", {}).get("event") == "slack.token.rotation_lost"
    ]


def test_refresh_commit_failure_every_time_reports_a_lost_rotation(isolated_postgres, rotator, monkeypatch, caplog):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    before = _row(isolated_postgres)
    caplog.set_level(logging.INFO)

    with monkeypatch.context() as patched:
        failed = _fail_token_commits(patched, failures=None)
        with pytest.raises(refresh.TokenSaveError) as raised:
            refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert rotator.calls == 1
    assert len(failed) == 1 + refresh.ROTATED_SAVE_RETRIES
    assert raised.value.__cause__ is None and raised.value.__context__ is None
    assert _row(isolated_postgres) == before
    events = _events(caplog)
    assert "slack.token.refreshed" not in events
    assert "slack.token.refresh_failed" in events
    assert _lost_rotations(caplog) == [{"event": "slack.token.rotation_lost", "team_id": TEAM_ID, "path": "test"}]
    assert all(NEW_TOKEN not in r.getMessage() and NEW_REFRESH not in r.getMessage() for r in caplog.records)


def test_refresh_commit_failure_once_is_saved_by_the_retry(isolated_postgres, rotator, monkeypatch, caplog):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    caplog.set_level(logging.INFO)

    with monkeypatch.context() as patched:
        failed = _fail_token_commits(patched, failures=1)
        bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert rotator.calls == 1
    assert len(failed) == 1
    assert bot.bot_token == NEW_TOKEN and bot.bot_refresh_token is None
    row = _row(isolated_postgres)
    assert row["bot_token"] == NEW_TOKEN
    assert decrypt_refresh_token(row["bot_refresh_token_encrypted"]) == NEW_REFRESH
    assert "slack.token.refreshed" in _events(caplog)
    assert _lost_rotations(caplog) == []


def test_refresh_save_retry_keeps_a_token_another_process_saved(isolated_postgres, rotator, monkeypatch, caplog):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    caplog.set_level(logging.INFO)
    real_save = refresh.save_bot_locked

    def save_after_another_process(bot, **kwargs):
        with Session(isolated_postgres) as session:
            session.execute(text("UPDATE slack_spaces SET bot_token = 'xoxb-other' WHERE team_id = :t"), {"t": TEAM_ID})
            session.commit()
        return real_save(bot, **kwargs)

    with monkeypatch.context() as patched:
        _fail_token_commits(patched, failures=1)
        patched.setattr(refresh, "save_bot_locked", save_after_another_process)
        bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert bot.bot_token == "xoxb-other"
    assert _row(isolated_postgres)["bot_token"] == "xoxb-other"
    assert "slack.token.refreshed" not in _events(caplog)
    assert _lost_rotations(caplog) == []


class _ScriptedRotator(FakeRotator):
    """Returns `result(bot)` instead of a full rotation."""

    def __init__(self, result):
        super().__init__()
        self.result = result

    def perform_bot_token_rotation(self, *, bot, minutes_before_expiration):
        self.calls += 1
        return self.result(bot)


def _rotated(bot, *, refresh_token, expires_at):
    return Bot(
        team_id=bot.team_id,
        bot_token=NEW_TOKEN,
        bot_id=bot.bot_id,
        bot_user_id=bot.bot_user_id,
        bot_scopes=bot.bot_scopes,
        bot_refresh_token=refresh_token,
        bot_token_expires_at=int(expires_at.timestamp()),
        installed_at=bot.installed_at,
    )


def test_incomplete_rotation_never_pairs_new_access_with_old_refresh(isolated_postgres, monkeypatch):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    before = _row(isolated_postgres)
    fake = _ScriptedRotator(lambda bot: _rotated(bot, refresh_token=None, expires_at=_now() + timedelta(hours=12)))
    monkeypatch.setattr(refresh, "_rotator", lambda: fake)

    with pytest.raises(refresh.IncompleteRotation):
        refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert fake.calls == 2
    assert _row(isolated_postgres) == before


def test_no_rotation_returns_stored_bot_and_leaves_row(isolated_postgres, monkeypatch):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    before = _row(isolated_postgres)
    fake = _ScriptedRotator(lambda bot: None)
    monkeypatch.setattr(refresh, "_rotator", lambda: fake)

    bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert fake.calls == 1
    assert bot.bot_token == STORED_TOKEN
    assert _row(isolated_postgres) == before


def test_rotated_token_refused_by_guard_leaves_row(isolated_postgres, monkeypatch, caplog):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    before = _row(isolated_postgres)
    fake = _ScriptedRotator(
        lambda bot: _rotated(bot, refresh_token=NEW_REFRESH, expires_at=_now() + timedelta(minutes=10))
    )
    monkeypatch.setattr(refresh, "_rotator", lambda: fake)

    bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert bot.bot_token == STORED_TOKEN
    assert _row(isolated_postgres) == before
    assert "slack.token.save_refused" in _events(caplog)


@pytest.mark.parametrize("mode", ["delayed", "trickle", "retry_trickle", "garbled", "redirect"])
def test_renewal_deadline(isolated_postgres, monkeypatch, caplog, mode):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    before = _row(isolated_postgres)
    monkeypatch.setenv(constants.SLACK_CLIENT_ID, "client-id")
    monkeypatch.setenv(constants.SLACK_CLIENT_SECRET, "client-secret")
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            requests.append((self.path, self.headers, self.rfile.read(int(self.headers["Content-Length"]))))
            if mode == "garbled" and len(requests) == 1:
                self.wfile.write(b"garbage\r\n\r\n")
                return
            if mode == "redirect" and len(requests) == 1:
                self.send_response(307)
                self.send_header("Location", "/elsewhere")
                self.end_headers()
                return
            if mode == "retry_trickle" and len(requests) == 1:
                time.sleep(0.8)
                return
            if mode == "delayed":
                time.sleep(1.15)
            self.send_response(200)
            self.end_headers()
            if mode in ("delayed", "garbled", "redirect"):
                self.wfile.write(
                    json.dumps(
                        {
                            "ok": True,
                            "token_type": "bot",
                            "access_token": NEW_TOKEN,
                            "refresh_token": NEW_REFRESH,
                            "expires_in": 43200,
                        }
                    ).encode()
                )
                return
            try:
                for _ in range(9):
                    self.wfile.write(b" ")
                    time.sleep(0.4)
            except ConnectionError:
                return

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        worker = threading.Thread(target=server.serve_forever)
        worker.start()
        try:
            rotator = refresh._rotator()
            rotator.client.base_url = f"http://127.0.0.1:{server.server_port}/"
            rotator.client.proxy = None
            monkeypatch.setattr(refresh, "_rotator", lambda: rotator)
            start = time.monotonic()
            if mode in ("delayed", "garbled"):
                assert (
                    refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=180, path="test").bot_token
                    == NEW_TOKEN
                )
                row = _row(isolated_postgres)
                assert row["bot_token"] == NEW_TOKEN
                assert decrypt_refresh_token(row["bot_refresh_token_encrypted"]) == NEW_REFRESH
                if mode == "garbled":
                    [retry] = [
                        r.json_fields
                        for r in caplog.records
                        if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_retry"
                    ]
                    assert retry["reason"] == "unreadable"
                else:
                    [(path, headers, body)] = requests
                    assert path == "/oauth.v2.access"
                    assert headers["Content-Type"] == "application/x-www-form-urlencoded"
                    assert headers["Authorization"] == "Basic " + base64.b64encode(b"client-id:client-secret").decode()
                    assert parse_qs(body.decode()) == {
                        "grant_type": ["refresh_token"],
                        "refresh_token": [STORED_REFRESH],
                    }
            elif mode == "redirect":
                with pytest.raises(SlackTokenRotationError):
                    refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=180, path="test")
                assert _row(isolated_postgres) == before
            else:
                with pytest.raises(refresh.IncompleteRotation):
                    refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=180, path="test")
                assert 2.2 < time.monotonic() - start < 2.95
                assert _row(isolated_postgres) == before
            assert len(requests) == (2 if mode in ("retry_trickle", "garbled") else 1)
        finally:
            server.shutdown()
            worker.join()


def test_refresh_during_an_award_keeps_the_stored_token(isolated_postgres, rotator, caplog):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    before = _row(isolated_postgres)

    with AchievementService.workspace_held(SlackSettings(team_id=TEAM_ID, org_id=1)):
        bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert rotator.calls == 0
    assert bot.bot_token == STORED_TOKEN
    assert _row(isolated_postgres) == before
    assert _events(caplog) == ["slack.token.lock_timeout"]


def test_award_waits_for_a_refresh_without_blocking_its_save(isolated_postgres):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    held = threading.Event()

    def award():
        with AchievementService.workspace_held(SlackSettings(team_id=TEAM_ID, org_id=1)):
            held.set()

    thread = threading.Thread(target=award)
    with refresh.locked_row(TEAM_ID) as row:
        thread.start()
        deadline = time.monotonic() + 10
        with isolated_postgres.connect() as connection:
            while not connection.scalar(text("SELECT count(*) FROM pg_locks WHERE NOT granted")):
                assert time.monotonic() < deadline, "the award never waited for the token lock"
                time.sleep(0.02)
        assert not held.is_set()
        refresh.write_locked_row(row, _offered(expires_at=_now() + timedelta(hours=12)), path="test")
    thread.join(timeout=30)

    assert held.is_set()
    assert _row(isolated_postgres)["bot_token"] == NEW_TOKEN


@pytest.mark.parametrize(
    "code,status,ok",
    [
        ("invalid_refresh_token", 429, False),
        ("tokens_revoked", 503, False),
        ("invalid_refresh_token", 200, None),
        ("account_inactive", 200, False),
        ("internal_error", 200, False),
        ("invalid_client_id", 200, False),
    ],
)
def test_unconfirmed_rejection_allows_next_renewal(isolated_postgres, rotator, code, status, ok):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    rotator.error = _rejection(code, status, ok)
    with pytest.raises(SlackApiError):
        refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=120, path="getter")
    rotator.error = None
    assert refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=120, path="getter").bot_token == NEW_TOKEN
    assert rotator.calls == 2


def test_reinstall_waiting_on_rejection_restores_access(isolated_postgres, rotator, monkeypatch):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    with Session(isolated_postgres) as session:
        row = session.scalars(select(SlackSpace)).one()
        row.settings = {"example": True}
        original_id = row.id
        session.commit()
    started = threading.Event()
    release = threading.Event()

    def reject(**kwargs):
        started.set()
        assert release.wait(10)
        raise _rejection("invalid_refresh_token")

    monkeypatch.setattr(rotator, "perform_bot_token_rotation", reject)
    replacement = _offered(expires_at=_now() + timedelta(hours=12))
    with ThreadPoolExecutor(max_workers=2) as pool:
        renewal = pool.submit(refresh.refresh_if_needed, TEAM_ID, minutes_before_expiration=120, path="sweep")
        assert started.wait(10)
        install = pool.submit(refresh.save_bot_locked, replacement, team_id=TEAM_ID)
        try:
            deadline = time.monotonic() + 4
            waiting = text(
                "SELECT EXISTS (SELECT FROM pg_locks WHERE locktype = 'advisory' AND NOT granted "
                "AND database = (SELECT oid FROM pg_database WHERE datname = current_database()))"
            )
            with isolated_postgres.connect() as connection:
                while not connection.scalar(waiting):
                    assert time.monotonic() < deadline, "reinstall never waited for the renewal lock"
                    time.sleep(0.02)
        finally:
            release.set()
        with pytest.raises(SlackApiError):
            renewal.result(timeout=10)
        assert install.result(timeout=10)
    assert refresh.load_bot(TEAM_ID).bot_token == NEW_TOKEN
    with Session(isolated_postgres) as session:
        row = session.get(SlackSpace, original_id)
        assert row.settings == {"example": True}
        assert row.bot_refresh_blocked_at is None
        assert row.bot_refresh_error is None


def test_rejected_or_failed_reinstall_keeps_block(isolated_postgres, rotator, monkeypatch):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    rotator.error = _rejection("tokens_revoked")
    with pytest.raises(SlackApiError):
        refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=120, path="sweep")
    before = _row(isolated_postgres)
    assert not refresh.save_bot_locked(_offered(expires_at=_now()), team_id=TEAM_ID)
    expiry = _now() + timedelta(hours=12)
    assert not refresh.save_bot_locked(_offered(expires_at=expiry, refresh_token=None), team_id=TEAM_ID)
    assert not refresh.save_bot_locked(_offered(expires_at=expiry, token=""), team_id=TEAM_ID)
    assert not refresh.save_bot_locked(_offered(expires_at=expiry, token=STORED_TOKEN), team_id=TEAM_ID)
    _fail_token_commits(monkeypatch, 1)
    with pytest.raises(refresh.TokenSaveError):
        refresh.save_bot_locked(_offered(expires_at=expiry), team_id=TEAM_ID)
    assert _row(isolated_postgres) == before
    assert refresh.load_bot(TEAM_ID) is None
    with Session(isolated_postgres) as session:
        assert session.scalars(select(SlackSpace.bot_refresh_error)).one() == "tokens_revoked"


def test_waiting_renewal_rechecks_block_under_lock(isolated_postgres, rotator, monkeypatch):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    rotator.error = _rejection("app_uninstalled")
    barrier = threading.Barrier(2)
    load = refresh.load_bot

    def read_before_lock(team_id):
        bot = load(team_id)
        barrier.wait(timeout=10)
        return bot

    monkeypatch.setattr(refresh, "load_bot", read_before_lock)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [
            pool.submit(refresh.refresh_if_needed, TEAM_ID, minutes_before_expiration=120, path=path)
            for path in ("sweep", "getter")
        ]
    assert sum(isinstance(f.exception(), SlackApiError) for f in results) == 1
    assert [f.result() for f in results if not f.exception()] == [None]
    assert rotator.calls == 1


def test_failed_block_commit_surfaces_database_failure_without_marking_row(
    isolated_postgres, rotator, monkeypatch, caplog
):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    rotator.error = _rejection("invalid_refresh_token")
    commit = Session.commit

    def fail_block(session):
        if any(isinstance(row, SlackSpace) and row.bot_refresh_blocked_at for row in session.dirty):
            raise OperationalError("COMMIT", {}, Exception("connection dropped"))
        commit(session)

    monkeypatch.setattr(Session, "commit", fail_block)
    with pytest.raises(refresh.TokenSaveError) as error:
        refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=120, path="sweep")
    assert "slack.token.refresh_blocked" not in _events(caplog)
    assert error.value.__context__ is None
    assert refresh.load_bot(TEAM_ID).bot_token == STORED_TOKEN
    rotator.error = None
    assert refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=120, path="sweep").bot_token == NEW_TOKEN


def test_save_retry_respects_newer_block(isolated_postgres, rotator, monkeypatch, caplog):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    caplog.set_level(logging.INFO)
    real_save = refresh.save_bot_locked

    def save_after_rejection(bot, **kwargs):
        rotator.error = _rejection("tokens_revoked")
        with pytest.raises(SlackApiError):
            refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=120, path="sweep")
        return real_save(bot, **kwargs)

    _fail_token_commits(monkeypatch, failures=1)
    monkeypatch.setattr(refresh, "save_bot_locked", save_after_rejection)
    with pytest.raises(refresh.TokenSaveError):
        refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=120, path="store")
    assert _lost_rotations(caplog) == [{"event": "slack.token.rotation_lost", "team_id": TEAM_ID, "path": "store"}]
    row = _row(isolated_postgres)
    assert row["bot_token"] == STORED_TOKEN
    assert row["bot_refresh_error"] == "tokens_revoked"
    assert refresh.load_bot(TEAM_ID) is None
    assert "slack.token.refreshed" not in _events(caplog)
