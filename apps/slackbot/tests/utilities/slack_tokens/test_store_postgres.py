import logging
import time
from contextlib import contextmanager
from datetime import timedelta
from unittest.mock import MagicMock

import pytest
from slack_bolt.authorization.authorize import InstallationStoreAuthorize
from slack_bolt.context import BoltContext
from slack_bolt.error import BoltError
from slack_sdk.oauth.installation_store import Installation
from slack_sdk.oauth.token_rotation import TokenRotator
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from tests import postgres_fixture
from tests.utilities.slack_tokens.test_refresh_postgres import (
    NEW_REFRESH,
    NEW_TOKEN,
    STORED_REFRESH,
    STORED_TOKEN,
    TEAM_ID,
    FakeRotator,
    _rejection,
    _row,
    _seed,
    encryption_key,  # noqa: F401  (autouse fixture)
    postgres_schema,  # noqa: F401  (fixture used by isolated_postgres)
    rotator,  # noqa: F401
)
from utilities.slack_tokens import refresh, store
from utilities.slack_tokens.crypto import TokenDecryptError, decrypt_refresh_token
from utilities.slack_tokens.store import SlackSpaceInstallationStore

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres


def _installation(**overrides):
    fields = {
        "app_id": "A1",
        "enterprise_id": None,
        "team_id": TEAM_ID,
        "team_name": "Installed Team",
        "user_id": "U_INSTALLER",
        "bot_token": NEW_TOKEN,
        "bot_id": "B_NEW",
        "bot_user_id": "U_BOT_NEW",
        "bot_scopes": ["chat:write"],
        "bot_refresh_token": NEW_REFRESH,
        "bot_token_expires_at": int(time.time()) + 12 * 3600,
        "user_token": "xoxp-user",
        "installed_at": time.time(),
    }
    fields.update(overrides)
    return Installation(**fields)


def test_save_installation_writes_row_without_settings_token(isolated_postgres):
    installation = _installation()
    SlackSpaceInstallationStore().save(installation)

    row = _row(isolated_postgres)
    assert row["workspace_name"] == "Installed Team"
    assert row["bot_token"] == NEW_TOKEN
    assert row["bot_token_expires_at"] is not None
    assert int(row["bot_token_expires_at"].timestamp()) == installation.bot_token_expires_at
    assert decrypt_refresh_token(row["bot_refresh_token_encrypted"]) == NEW_REFRESH
    with Session(isolated_postgres) as session:
        settings = session.execute(
            refresh.text("SELECT settings::text FROM slack_spaces WHERE team_id = :t"), {"t": TEAM_ID}
        ).scalar()
    assert settings is None or "xoxb" not in settings


def test_save_keeps_existing_workspace_name(isolated_postgres):
    _seed(isolated_postgres, expires_in=None, refresh_token=None)
    SlackSpaceInstallationStore().save(_installation(bot_refresh_token=None, bot_token_expires_at=None))
    row = _row(isolated_postgres)
    assert row["workspace_name"] == "Rotation Test"
    assert row["bot_token"] == NEW_TOKEN


def test_find_bot_refreshes_near_expiry(isolated_postgres, rotator):  # noqa: F811
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    bot = SlackSpaceInstallationStore().find_bot(enterprise_id=None, team_id=TEAM_ID)

    assert rotator.calls == 1
    assert rotator.received_refresh_tokens == [STORED_REFRESH]
    assert bot.bot_token == NEW_TOKEN
    assert bot.bot_token_expires_at is None
    assert bot.bot_refresh_token is None
    assert _row(isolated_postgres)["bot_token"] == NEW_TOKEN


def test_find_bot_returns_none_for_unknown_workspace(isolated_postgres, rotator):  # noqa: F811
    assert SlackSpaceInstallationStore().find_bot(enterprise_id=None, team_id="T_NONE") is None


def test_find_bot_returns_stored_token_on_transient_slack_error(isolated_postgres, monkeypatch):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    failing = FakeRotator(error=_rejection("internal_error"))
    monkeypatch.setattr(refresh, "_rotator", lambda: failing)

    bot = SlackSpaceInstallationStore().find_bot(enterprise_id=None, team_id=TEAM_ID)

    assert failing.calls == 1
    assert bot.bot_token == STORED_TOKEN
    assert bot.bot_token_expires_at is None
    assert bot.bot_refresh_token is None


@pytest.mark.parametrize(
    "error, attempts",
    [
        (refresh.SlackClientError("unreachable"), 1),
        (refresh.IncompleteRotation("transport"), 2),
        (refresh.IncompleteRotation(), 2),
    ],
)
def test_find_bot_returns_stored_token_when_renewal_fails(isolated_postgres, monkeypatch, error, attempts):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    failing = FakeRotator(error=error)
    monkeypatch.setattr(refresh, "_rotator", lambda: failing)

    bot = SlackSpaceInstallationStore().find_bot(enterprise_id=None, team_id=TEAM_ID)

    assert failing.calls == attempts
    assert bot.bot_token == STORED_TOKEN
    assert bot.bot_token_expires_at is None
    assert bot.bot_refresh_token is None


def test_find_bot_returns_stored_token_when_decrypt_fails(isolated_postgres, rotator):  # noqa: F811
    _seed(isolated_postgres, expires_in=timedelta(minutes=30), ciphertext="not-a-valid-ciphertext")
    bot = SlackSpaceInstallationStore().find_bot(enterprise_id=None, team_id=TEAM_ID)
    assert rotator.calls == 0
    assert bot.bot_token == STORED_TOKEN
    assert bot.bot_token_expires_at is None


def test_find_bot_logs_and_raises_unexpected_errors(isolated_postgres, monkeypatch, caplog):
    def broken(team_id, **kwargs):
        raise RuntimeError(f"unexpected failure carrying {STORED_TOKEN}")

    monkeypatch.setattr(store, "refresh_if_needed", broken)

    with pytest.raises(RuntimeError):
        SlackSpaceInstallationStore().find_bot(enterprise_id=None, team_id=TEAM_ID)

    [record] = [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_failed"]
    assert record.levelno == logging.ERROR
    assert record.json_fields == {
        "event": "slack.token.refresh_failed",
        "team_id": TEAM_ID,
        "path": "authorize",
        "error_type": "RuntimeError",
    }
    assert STORED_TOKEN not in caplog.text


def test_save_refused_by_guard_logs_warning_and_raises_bolt_error(isolated_postgres, caplog):
    _seed(isolated_postgres, expires_in=timedelta(hours=11))
    before = _row(isolated_postgres)

    # Bolt's OAuthFlow answers a BoltError from the store with its storage-error page, not success.
    with pytest.raises(BoltError):
        SlackSpaceInstallationStore().save(_installation(bot_token_expires_at=int(time.time()) + 3600))

    assert _row(isolated_postgres) == before
    [record] = [
        r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.install_refused"
    ]
    assert record.levelno == logging.WARNING
    assert record.json_fields == {"event": "slack.token.install_refused", "team_id": TEAM_ID}


@pytest.mark.parametrize(
    "error, logged_here",
    [
        (refresh.TokenLockTimeout(TEAM_ID), True),
        (TokenDecryptError("SLACK_TOKEN_ENCRYPTION_KEY is not set"), True),
        # `save_bot_locked` logs its own save failures before raising.
        (refresh.TokenSaveError("saving the bot token failed with OperationalError"), False),
    ],
)
def test_save_failure_raises_bolt_error(monkeypatch, caplog, error, logged_here):
    def failing_save(*args, **kwargs):
        raise error

    monkeypatch.setattr(store, "save_bot_locked", failing_save)

    # Bolt's OAuthFlow shows its storage-error page only for a BoltError; anything else is a bare 500.
    with pytest.raises(BoltError) as raised:
        SlackSpaceInstallationStore().save(_installation())

    assert raised.value.__cause__ is None
    failed = [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_failed"]
    if logged_here:
        [record] = failed
        assert record.levelno == logging.ERROR
        assert record.json_fields == {
            "event": "slack.token.refresh_failed",
            "team_id": TEAM_ID,
            "path": "install",
            "error_type": type(error).__name__,
        }
    else:
        assert failed == []


def test_save_commit_failure_raises_bolt_error(isolated_postgres, monkeypatch, caplog):
    _seed(isolated_postgres, expires_in=None)
    before = _row(isolated_postgres)

    # Fail only the commit of the token write, through the real save path.
    written = []
    original_write, original_commit = refresh._write, Session.commit

    def recording_write(row, bot):
        original_write(row, bot)
        written.append(True)

    def failing_commit(self):
        if written:
            written.clear()
            raise OperationalError("COMMIT", {}, Exception("connection dropped"))
        original_commit(self)

    with monkeypatch.context() as patched:
        patched.setattr(refresh, "_write", recording_write)
        patched.setattr(Session, "commit", failing_commit)
        with pytest.raises(BoltError) as raised:
            SlackSpaceInstallationStore().save(_installation())

    assert raised.value.__cause__ is None
    assert _row(isolated_postgres) == before
    [record] = [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_failed"]
    assert record.levelno == logging.ERROR
    assert record.json_fields == {
        "event": "slack.token.refresh_failed",
        "team_id": TEAM_ID,
        "path": "save_bot_locked",
        "error_type": "OperationalError",
    }
    for text_ in (caplog.text, str(raised.value)):
        assert NEW_TOKEN not in text_ and NEW_REFRESH not in text_


def test_save_without_encryption_key_raises_bolt_error(isolated_postgres, monkeypatch, caplog):
    monkeypatch.delenv("SLACK_TOKEN_ENCRYPTION_KEY")

    with pytest.raises(BoltError):
        SlackSpaceInstallationStore().save(_installation())

    assert _row(isolated_postgres) is None
    [record] = [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.refresh_failed"]
    assert record.json_fields["path"] == "install"
    assert record.json_fields["error_type"] == "TokenDecryptError"


def test_delete_bot_clears_credentials(isolated_postgres):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    SlackSpaceInstallationStore().delete_bot(enterprise_id=None, team_id=TEAM_ID)

    row = _row(isolated_postgres)
    assert row is not None
    assert row["workspace_name"] == "Rotation Test"
    assert row["bot_token"] is None
    assert row["bot_token_expires_at"] is None
    assert row["bot_refresh_token_encrypted"] is None


def test_delete_installation_clears_credentials(isolated_postgres):
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    SlackSpaceInstallationStore().delete_installation(enterprise_id=None, team_id=TEAM_ID)
    row = _row(isolated_postgres)
    assert row["bot_token"] is None
    assert row["bot_refresh_token_encrypted"] is None


def test_deleting_one_users_installation_keeps_the_bot(isolated_postgres):
    # Bolt's tokens_revoked listener deletes each revoked user token this way.
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    before = _row(isolated_postgres)

    SlackSpaceInstallationStore().delete_installation(enterprise_id=None, team_id=TEAM_ID, user_id="U_REVOKED")

    assert _row(isolated_postgres) == before


def test_save_bot_refused_by_guard_logs_warning(isolated_postgres, caplog):
    _seed(isolated_postgres, expires_in=timedelta(hours=11))
    before = _row(isolated_postgres)

    SlackSpaceInstallationStore().save_bot(_installation(bot_token_expires_at=int(time.time()) + 3600).to_bot())

    assert _row(isolated_postgres) == before
    [record] = [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") == "slack.token.save_refused"]
    assert record.levelno == logging.WARNING
    assert record.json_fields == {"event": "slack.token.save_refused", "team_id": TEAM_ID}


def test_find_installation_is_not_implemented():
    with pytest.raises(NotImplementedError):
        SlackSpaceInstallationStore().find_installation(enterprise_id=None, team_id=TEAM_ID)


@pytest.mark.parametrize("lock_times_out", [False, True])
def test_bolt_authorize_never_rotates(isolated_postgres, monkeypatch, lock_times_out):
    """Bolt's own rotation path would save without the lock; the store keeps it from ever running."""
    bolt_rotations = []
    monkeypatch.setattr(
        TokenRotator,
        "perform_bot_token_rotation",
        lambda self, **kwargs: bolt_rotations.append(kwargs),
    )
    save_bot_calls = []
    monkeypatch.setattr(SlackSpaceInstallationStore, "save_bot", lambda self, bot: save_bot_calls.append(bot))
    fake = FakeRotator()
    monkeypatch.setattr(refresh, "_rotator", lambda: fake)

    if lock_times_out:
        _seed(isolated_postgres, expires_in=timedelta(minutes=1))

        @contextmanager
        def timed_out(team_id):
            raise refresh.TokenLockTimeout(team_id)
            yield  # pragma: no cover

        monkeypatch.setattr(refresh, "_locked", timed_out)
        expected_token = STORED_TOKEN
    else:
        _seed(isolated_postgres, expires_in=timedelta(minutes=30))
        expected_token = NEW_TOKEN

    client = MagicMock()
    client.auth_test.return_value = {
        "ok": True,
        "url": "https://x.slack.com/",
        "team": "T",
        "user": "bot",
        "team_id": TEAM_ID,
        "user_id": "U_ROTATE",
        "bot_id": "B_ROTATE",
    }
    context = BoltContext()
    context["client"] = client
    authorize = InstallationStoreAuthorize(
        logger=MagicMock(),
        installation_store=store.SlackSpaceInstallationStore(),
        client_id="x",
        client_secret="y",
        bot_only=True,
    )

    result = authorize(context=context, enterprise_id=None, team_id=TEAM_ID, user_id="U1")

    assert result is not None
    assert result.bot_token == expected_token
    assert bolt_rotations == []
    assert save_bot_calls == []
    assert fake.calls == (0 if lock_times_out else 1)


def test_authorize_reports_a_committed_block_once(isolated_postgres, rotator, caplog):  # noqa: F811
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    rotator.error = _rejection("invalid_refresh_token")
    installations = SlackSpaceInstallationStore()
    for _ in range(2):
        assert installations.find_bot(enterprise_id=None, team_id=TEAM_ID) is None
    assert rotator.calls == 1
    blocked = [r for r in caplog.records if r.msg == "slack.token.refresh_blocked"]
    assert len(blocked) == 1
    assert blocked[0].levelno == logging.ERROR
    assert blocked[0].json_fields == {
        "event": "slack.token.refresh_blocked",
        "team_id": TEAM_ID,
        "path": "authorize",
        "error_code": "invalid_refresh_token",
    }


def test_oauth_reinstall_after_delete(isolated_postgres, rotator):  # noqa: F811
    _seed(isolated_postgres, expires_in=timedelta(minutes=30))
    rotator.error = _rejection("app_uninstalled")
    installations = SlackSpaceInstallationStore()
    assert installations.find_bot(enterprise_id=None, team_id=TEAM_ID) is None
    installations.delete_bot(enterprise_id=None, team_id=TEAM_ID)
    installations.save_bot(_installation().to_bot())
    assert _row(isolated_postgres)["bot_refresh_error"] == "app_uninstalled"

    with pytest.raises(BoltError):
        installations.save(_installation(bot_refresh_token=None))
    assert _row(isolated_postgres)["bot_refresh_error"] == "app_uninstalled"

    installations.save(_installation(bot_refresh_token=None, bot_token_expires_at=None))
    row = _row(isolated_postgres)
    assert row["bot_refresh_error"] is None
    assert row["bot_refresh_blocked_at"] is None
    assert installations.find_bot(enterprise_id=None, team_id=TEAM_ID).bot_token == NEW_TOKEN
