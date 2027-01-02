import json
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from http.client import HTTPMessage

import pytest
from cryptography.fernet import Fernet
from f3_data_models.models import Base, SlackSpace
from slack_sdk.errors import SlackApiError, SlackTokenRotationError
from slack_sdk.oauth.installation_store import Bot
from slack_sdk.web import base_client as slack_base_client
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


def test_concurrent_refresh_calls_slack_once(isolated_postgres, monkeypatch):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    fake = FakeRotator(delay=0.5)
    monkeypatch.setattr(refresh, "_rotator", lambda: fake)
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
    assert fake.calls == 1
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
    """Stands in for `urlopen`'s response so the real slack_sdk HTTP path runs."""

    code = 200

    def __init__(self, body: dict):
        self._body = json.dumps(body).encode()
        self.headers = HTTPMessage()
        self.headers["Content-Type"] = "application/json; charset=utf-8"

    def read(self):
        return self._body


def test_refresh_at_debug_logging_never_logs_tokens(isolated_postgres, monkeypatch, caplog):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    monkeypatch.setenv(constants.SLACK_CLIENT_ID, "client-id")
    monkeypatch.setenv(constants.SLACK_CLIENT_SECRET, "client-secret-value")
    requests = []

    def fake_urlopen(request, **kwargs):
        requests.append(request)
        return _FakeHttpResponse(
            {
                "ok": True,
                "token_type": "bot",
                "access_token": NEW_TOKEN,
                "refresh_token": NEW_REFRESH,
                "expires_in": 43200,
            }
        )

    monkeypatch.setattr(slack_base_client, "urlopen", fake_urlopen)
    caplog.set_level(logging.DEBUG)

    bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    assert bot.bot_token == NEW_TOKEN
    assert len(requests) == 1
    assert STORED_REFRESH in requests[0].data.decode()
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


def test_rotation_without_new_refresh_token_keeps_the_stored_one(isolated_postgres, monkeypatch):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    fake = _ScriptedRotator(lambda bot: _rotated(bot, refresh_token=None, expires_at=_now() + timedelta(hours=12)))
    monkeypatch.setattr(refresh, "_rotator", lambda: fake)

    bot = refresh.refresh_if_needed(TEAM_ID, minutes_before_expiration=refresh.STORE_WINDOW_MINUTES, path="test")

    row = _row(isolated_postgres)
    assert bot.bot_token == row["bot_token"] == NEW_TOKEN
    assert decrypt_refresh_token(row["bot_refresh_token_encrypted"]) == STORED_REFRESH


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


def test_rotation_client_times_out_before_the_lock(monkeypatch):
    monkeypatch.setenv(constants.SLACK_CLIENT_ID, "client-id")
    monkeypatch.setenv(constants.SLACK_CLIENT_SECRET, "client-secret")

    assert refresh._rotator().client.timeout == 3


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
