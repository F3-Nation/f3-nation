import io
import json
import logging
import os
import sys
from copy import copy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
import requests
from google.cloud.logging_v2.handlers import StructuredLogHandler
from slack_sdk.errors import SlackApiError
from slack_sdk.web import SlackResponse
from sqlalchemy.exc import OperationalError

sys.path.append(os.path.join(os.path.dirname(__file__), "..", ".."))
from infrastructure.api_client.exceptions import F3ApiError
from tests.log_privacy import SENSITIVE_MARKERS, SENSITIVE_TEXT, database_error
from utilities import helper_functions
from utilities.database import orm
from utilities.database.orm import SlackSettings
from utilities.helper_functions import is_deactivated_slack_user, safe_get, usable_invite_link


@pytest.fixture(autouse=True)
def _reset_unknown_settings_key_warnings():
    orm._warned_unknown_keys.clear()


def test_safe_get():
    assert safe_get({"a": {"b": {"c": 1}}}, "a", "b", "c") == 1
    assert safe_get({"a": {"b": {"c": 1}}}, "a", "b", "d") is None


def test_is_deactivated_slack_user():
    assert is_deactivated_slack_user({"deleted": True}) is True
    assert is_deactivated_slack_user({"deleted": False}) is False
    assert is_deactivated_slack_user({}) is False


@pytest.mark.parametrize(
    "settings",
    [
        {"team_id": "T_VALID", "workspace_name": "Valid workspace"},
        '{"team_id": "T_VALID", "workspace_name": "Valid workspace"}',
    ],
)
def test_update_local_region_records_accepts_mapping_and_json(monkeypatch, settings):
    monkeypatch.setattr(
        helper_functions.DbManager,
        "find_records",
        lambda *_args, **_kwargs: [SimpleNamespace(team_id="T_VALID", settings=settings)],
    )
    helper_functions.REGION_RECORDS.clear()

    helper_functions.update_local_region_records()

    assert helper_functions.REGION_RECORDS["T_VALID"].workspace_name == "Valid workspace"


@pytest.mark.parametrize(
    ("team_id", "settings"),
    [
        ("T_NULL", None),
        ("T_INVALID_JSON", '{"bot_token":"synthetic-token"'),
        ("T_SCALAR", '"scalar"'),
        ("T_LIST", '[{"team_id":"T_LIST"}]'),
        ("T_MISSING_ID", {"workspace_name": "Malformed"}),
        ("T_MISMATCH", {"team_id": "T_OTHER"}),
    ],
)
def test_update_local_region_records_skips_malformed_settings(monkeypatch, caplog, team_id, settings):
    monkeypatch.setattr(
        helper_functions.DbManager,
        "find_records",
        lambda *_args, **_kwargs: [SimpleNamespace(team_id=team_id, settings=settings)],
    )
    helper_functions.REGION_RECORDS.clear()

    helper_functions.update_local_region_records()

    assert helper_functions.REGION_RECORDS == {}
    assert "Skipping Slack workspace with invalid settings" in caplog.text
    assert "synthetic-token" not in caplog.text


@pytest.mark.parametrize(
    "settings",
    [
        {"team_id": "T_NEWER", "editing_locked": 1, "some_future_setting": False},
        '{"team_id": "T_NEWER", "editing_locked": 1, "some_future_setting": false}',
    ],
)
def test_update_local_region_records_ignores_unknown_settings_keys(monkeypatch, caplog, settings):
    monkeypatch.setattr(
        helper_functions.DbManager,
        "find_records",
        lambda *_args, **_kwargs: [SimpleNamespace(team_id="T_NEWER", settings=settings)],
    )
    helper_functions.REGION_RECORDS.clear()

    with caplog.at_level(logging.WARNING):
        helper_functions.update_local_region_records()

    assert helper_functions.REGION_RECORDS["T_NEWER"].editing_locked == 1
    assert not hasattr(helper_functions.REGION_RECORDS["T_NEWER"], "some_future_setting")
    assert "Skipping Slack workspace with invalid settings" not in caplog.text
    unknown = [r for r in caplog.records if r.getMessage() == "slack.settings.unknown_keys"]
    assert [r.json_fields["unknown_keys"] for r in unknown] == [["some_future_setting"]]
    assert unknown[0].json_fields["team_id"] == "T_NEWER"


def test_parse_stored_settings_ignores_unknown_settings_keys(caplog):
    slack_space = SimpleNamespace(settings={"team_id": "T_NEWER", "editing_locked": 1, "some_future_setting": False})

    with caplog.at_level(logging.WARNING):
        parsed = helper_functions.parse_stored_settings(slack_space, "T_NEWER")

    assert parsed is not None
    assert parsed.team_id == "T_NEWER"
    assert parsed.editing_locked == 1
    assert "slack.settings.invalid" not in caplog.text
    assert "slack.settings.unknown_keys" in caplog.text


def test_from_stored_warns_once_per_workspace_and_unknown_keys(caplog):
    settings = {"team_id": "T_NEWER", "editing_locked": 1, "some_future_setting": False}

    with caplog.at_level(logging.WARNING):
        SlackSettings.from_stored(settings)
        SlackSettings.from_stored(settings)

    assert [r.getMessage() for r in caplog.records].count("slack.settings.unknown_keys") == 1


def test_settings_readers_use_from_stored():
    slackbot_root = Path(__file__).resolve().parents[2]
    offenders = []
    for directory in ("features", "scripts", "utilities"):
        for path in sorted((slackbot_root / directory).rglob("*.py")):
            for line_number, line in enumerate(path.read_text().splitlines(), start=1):
                if "SlackSettings(**" in line.replace("SlackSettings(**settings_starters)", ""):
                    offenders.append(f"{path.relative_to(slackbot_root)}:{line_number}")
    assert offenders == [], "Build stored settings with SlackSettings.from_stored: " + ", ".join(offenders)


def test_get_region_record_creates_workspace_when_unrelated_settings_are_malformed(monkeypatch):
    created_records = []
    monkeypatch.setattr(
        helper_functions.DbManager,
        "find_records",
        lambda *_args, **_kwargs: [SimpleNamespace(team_id="T_BAD", settings="not-json")],
    )
    monkeypatch.setattr(helper_functions.DbManager, "find_first_record", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(
        helper_functions.DbManager,
        "create_record",
        lambda record: created_records.append(record) or record,
    )
    monkeypatch.setattr(helper_functions, "populate_users", lambda *_args, **_kwargs: None)
    helper_functions.REGION_RECORDS.clear()

    region = helper_functions.get_region_record(
        "T_NEW",
        {"team": {"domain": "new-workspace"}},
        {"bot_token": "synthetic-token"},
        SimpleNamespace(team_info=lambda: {"team": {"name": "New workspace"}}),
        None,
    )

    assert region.team_id == "T_NEW"
    assert len(created_records) == 1
    assert created_records[0].team_id == "T_NEW"


class _FakeSession:
    def __init__(self, existing_slack_user=None, after_lock=None):
        self.records = []
        self.expunged = []
        self.expired_on_commit = []
        self.lock_calls = []
        self.events = []
        self.lookup_count = 0
        self.next_id = 101
        self.database_slack_user = existing_slack_user
        self.after_lock = after_lock

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        self.expired_on_commit = [record for record in self.records if record not in self.expunged]
        return False

    def add(self, record):
        self.events.append(("add", record))
        self.records.append(record)
        if getattr(record, "id", None) is None:
            record.id = self.next_id
            self.next_id += 1
        if isinstance(record, helper_functions.SlackUser):
            self.database_slack_user = record

    def flush(self):
        self.events.append(("flush",))

    def expunge(self, record):
        self.events.append(("expunge", record))
        self.expunged.append(record)

    def execute(self, statement, parameters=None):
        if getattr(statement, "is_insert", False):
            values = statement.compile().params
            self.database_slack_user = helper_functions.SlackUser(id=self.next_id, **values)
            self.next_id += 1
            self.events.append(("insert",))
            return
        self.events.append(("lock",))
        self.lock_calls.append((str(statement), parameters))
        if self.after_lock:
            self.after_lock(self)

    def scalars(self, query):
        self.events.append(("select",))
        self.lookup_count += 1
        if self.database_slack_user:
            params = query.compile().params
            if (
                self.database_slack_user.slack_id != params["slack_id_1"]
                or self.database_slack_user.slack_team_id != params["slack_team_id_1"]
            ):
                return SimpleNamespace(first=lambda: None)
            loaded_slack_user = copy(self.database_slack_user)
            self.records.append(loaded_slack_user)
            return SimpleNamespace(first=lambda: loaded_slack_user, one=lambda: loaded_slack_user)
        return SimpleNamespace(first=lambda: None)


def _use_fake_nonproduction_db(monkeypatch, slack_users=None, after_lock=None):
    slack_users = slack_users or {}
    session = _FakeSession(slack_users.get("record"), after_lock=after_lock)
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: False)
    monkeypatch.setattr(
        helper_functions.DbManager,
        "find_records",
        lambda model, *_args, **_kwargs: (
            [session.database_slack_user] if model is helper_functions.SlackUser and session.database_slack_user else []
        ),
    )
    monkeypatch.setattr(helper_functions, "session_scope", lambda: session)
    session.api_calls = _use_fake_user_api(monkeypatch)
    helper_functions.SLACK_USERS.clear()
    return session


def _use_fake_user_api(monkeypatch, user_id=901):
    """Answer the API's find-or-create call with one user, and record what was sent."""
    calls = []

    def find_or_create_user(user):
        calls.append(user)
        return {"userId": user_id, "created": len(calls) == 1}

    monkeypatch.setattr(helper_functions, "find_or_create_user", find_or_create_user)
    return calls


def test_nonproduction_unknown_user_is_synthetic_and_repeatable(monkeypatch):
    session = _use_fake_nonproduction_db(monkeypatch)
    client = SimpleNamespace(users_info=lambda **_kwargs: pytest.fail("users_info must not be called"))

    region = SimpleNamespace(org_id=9, team_id="T_SYNTH")
    slack_user = helper_functions.get_user("U_SYNTHETIC", region, client, None)
    same_slack_user = helper_functions.get_user("U_SYNTHETIC", region, client, None)

    assert same_slack_user.id == slack_user.id
    assert same_slack_user.user_id == slack_user.user_id == 901
    # The second lookup finds the link, so it doesn't call the API again.
    assert session.api_calls == [
        {
            "email": "dev.staging-email-sink+slack-0a6f520e64dd@f3nation.com",
            "f3Name": "F3 0a6f52",
            "homeRegionId": 9,
        }
    ]
    assert slack_user.slack_id == "U_SYNTHETIC"
    assert slack_user.user_name == "F3 0a6f52"
    assert slack_user.email == "dev.staging-email-sink+slack-0a6f520e64dd@f3nation.com"
    assert slack_user.avatar_url is None
    assert slack_user.slack_team_id == "T_SYNTH"
    assert slack_user.is_admin is False
    assert slack_user.is_owner is False
    assert slack_user.is_bot is False
    assert slack_user in session.expunged
    assert session.expired_on_commit == []


def test_nonproduction_known_user_preserves_link_without_slack_lookup(monkeypatch):
    known = SimpleNamespace(
        slack_id="U_KNOWN", slack_team_id="T_KNOWN", user_id=77, user_name="Existing", email="existing@f3nation.com"
    )
    _use_fake_nonproduction_db(monkeypatch, {"record": known})
    client = SimpleNamespace(users_info=lambda **_kwargs: pytest.fail("users_info must not be called"))

    result = helper_functions.get_user("U_KNOWN", SimpleNamespace(org_id=9, team_id="T_KNOWN"), client, None)

    assert result is known
    assert result.user_id == 77


def test_nonproduction_get_user_preloads_complete_cache_for_positions(monkeypatch):
    from features import positions

    first = SimpleNamespace(slack_id="U_FIRST", user_id=78, slack_team_id="T_CACHE")
    second = SimpleNamespace(slack_id="U_SECOND", user_id=79, slack_team_id="T_CACHE")
    session = _use_fake_nonproduction_db(monkeypatch, {"record": first})
    monkeypatch.setattr(
        helper_functions.DbManager,
        "find_records",
        lambda model, *_args, **_kwargs: [first, second] if model is helper_functions.SlackUser else [],
    )

    result = helper_functions.get_user(
        first.slack_id,
        SimpleNamespace(org_id=9, team_id="T_CACHE"),
        SimpleNamespace(users_info=lambda **_kwargs: pytest.fail("users_info must not be called")),
        None,
    )

    assert result is first
    assert positions._user_id_to_slack_id_map("T_CACHE") == {78: "U_FIRST", 79: "U_SECOND"}
    assert session.lookup_count == 0


def test_nonproduction_get_user_returns_linked_cache_without_database_lookup(monkeypatch):
    cached = SimpleNamespace(slack_id="U_CACHED", user_id=78, user_name="Existing", email="existing@f3nation.com")
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: False)
    helper_functions.SLACK_USERS.clear()
    helper_functions.SLACK_USERS[("T_CACHED", cached.slack_id)] = cached
    monkeypatch.setattr(
        helper_functions,
        "create_user",
        lambda *_args, **_kwargs: pytest.fail("linked cache hit must not call create_user"),
    )
    monkeypatch.setattr(
        helper_functions,
        "session_scope",
        lambda: pytest.fail("linked cache hit must not open a database session"),
    )

    result = helper_functions.get_user(
        cached.slack_id,
        SimpleNamespace(org_id=9, team_id="T_CACHED"),
        SimpleNamespace(users_info=lambda **_kwargs: pytest.fail("users_info must not be called")),
        None,
    )

    assert result is cached


def test_nonproduction_direct_create_links_unlinked_row_without_email_matching(monkeypatch):
    old_slack_user = SimpleNamespace(
        id=44,
        slack_id="U_UNLINKED",
        user_id=None,
        email="retained-profile@example.invalid",
        user_name="Retained profile",
        avatar_url="https://example.invalid/avatar",
        slack_team_id="T_STORED",
        is_admin=True,
        is_owner=True,
        is_bot=True,
    )
    session = _use_fake_nonproduction_db(monkeypatch, {"record": old_slack_user})

    result = helper_functions.create_user(
        {
            "id": "U_UNLINKED",
            "profile": {
                "email": "fabricated@example.invalid",
                "real_name": "Fabricated Name",
                "image_192": "https://example.invalid/fabricated-avatar",
            },
        },
        home_region_id=12,
        team_id="T_STORED",
    )

    assert session.api_calls == [
        {
            "email": "dev.staging-email-sink+slack-717a33718586@f3nation.com",
            "f3Name": "F3 717a33",
            "homeRegionId": 12,
        }
    ]
    assert result.id == old_slack_user.id
    assert result is not old_slack_user
    assert result.user_id == 901
    assert result.email == "dev.staging-email-sink+slack-717a33718586@f3nation.com"
    assert result.user_name == "F3 717a33"
    assert result.avatar_url is None
    assert result.slack_team_id == "T_STORED"
    assert result.is_admin is True
    assert result.is_owner is True
    assert result.is_bot is True
    assert result in session.expunged
    assert session.expired_on_commit == []


def test_nonproduction_get_user_links_cached_orphan(monkeypatch):
    orphan = SimpleNamespace(
        id=45,
        slack_id="U_CACHED_ORPHAN",
        user_id=None,
        email="retained-profile@example.invalid",
        user_name="Retained profile",
        avatar_url="https://example.invalid/avatar",
        slack_team_id="T_CACHED",
    )
    session = _use_fake_nonproduction_db(monkeypatch, {"record": orphan})
    helper_functions.SLACK_USERS[("T_CACHED", orphan.slack_id)] = orphan

    result = helper_functions.get_user(
        orphan.slack_id,
        SimpleNamespace(org_id=13, team_id="T_CACHED"),
        SimpleNamespace(users_info=lambda **_kwargs: pytest.fail("users_info must not be called")),
        None,
    )

    assert result.id == orphan.id
    assert result is not orphan
    assert result.user_id == 901
    assert result.email == "dev.staging-email-sink+slack-078ee696d48a@f3nation.com"
    assert result.user_name == "F3 078ee6"
    assert result.avatar_url is None
    assert result.slack_team_id == "T_CACHED"
    assert [event[0] for event in session.events] == ["select", "expunge", "lock", "select", "flush", "expunge"]
    assert result in session.expunged


def test_nonproduction_requeries_after_advisory_lock_and_uses_worker_created_row(monkeypatch):
    created_by_worker = SimpleNamespace(
        id=501, slack_id="U_LOCKED", user_id=601, email="canonical@example.invalid", slack_team_id="T_LOCK"
    )
    session = _use_fake_nonproduction_db(
        monkeypatch,
        after_lock=lambda locked_session: setattr(locked_session, "database_slack_user", created_by_worker),
    )

    result = helper_functions.create_user(
        {"id": "U_LOCKED", "profile": {"email": "ignored@example.invalid"}}, team_id="T_LOCK"
    )

    assert result.id == created_by_worker.id
    assert result is not created_by_worker
    assert result.user_id == created_by_worker.user_id
    assert result.email == "canonical@example.invalid"
    assert session.lookup_count == 2
    assert [event[0] for event in session.events[:3]] == ["select", "lock", "select"]
    assert len(session.lock_calls) == 1
    statement, parameters = session.lock_calls[0]
    assert "pg_advisory_xact_lock(:lock_key)" in statement
    assert set(parameters) == {"lock_key"}


def test_nonproduction_requeries_orphan_linked_by_worker_without_creating_user(monkeypatch):
    orphan = SimpleNamespace(
        id=45,
        slack_id="U_ORPHAN_RACE",
        user_id=None,
        email="old@example.invalid",
        user_name="Old name",
        avatar_url="https://example.invalid/old",
        slack_team_id="T_ORPHAN",
    )

    def another_worker_links(session):
        orphan.user_id = 777
        session.database_slack_user = orphan

    session = _use_fake_nonproduction_db(monkeypatch, after_lock=another_worker_links)

    result = helper_functions.create_user({"id": orphan.slack_id}, team_id="T_ORPHAN")

    assert result.id == orphan.id
    assert result is not orphan
    assert result.user_id == 777
    assert result.user_name == "Old name"
    assert session.lookup_count == 2


def test_nonproduction_create_user_does_not_read_profile_before_lookup(monkeypatch):
    known = SimpleNamespace(slack_id="U_LINKED", slack_team_id="T_LINKED", user_id=99, email="existing@example.invalid")
    _use_fake_nonproduction_db(monkeypatch, {"record": known})

    class ProfileGuard(dict):
        def __getitem__(self, key):
            if key == "profile":
                raise AssertionError("profile must not be accessed")
            return super().__getitem__(key)

    result = helper_functions.create_user(
        ProfileGuard(id="U_LINKED", profile={"email": "must-not-be-read@example.invalid"}), team_id="T_LINKED"
    )

    assert result.slack_id == known.slack_id
    assert result.user_id == known.user_id


def test_production_get_user_keeps_slack_profile_lookup(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    monkeypatch.setattr(helper_functions, "update_local_slack_users", lambda: None)
    helper_functions.SLACK_USERS.clear()
    expected = SimpleNamespace(slack_id="U_PROD", user_id=88)
    client = SimpleNamespace(users_info=lambda **kwargs: {"user": {"id": kwargs["user"]}})
    monkeypatch.setattr(helper_functions, "create_user", lambda *_args, **_kwargs: expected)

    result = helper_functions.get_user("U_PROD", SimpleNamespace(org_id=1, team_id="T_PROD"), client, None)

    assert result is expected
    assert helper_functions.SLACK_USERS[("T_PROD", "U_PROD")] is expected


def test_production_get_user_returns_linked_cache_without_slack_lookup(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    helper_functions.SLACK_USERS.clear()
    cached = SimpleNamespace(slack_id="U_PROD", user_id=88)
    helper_functions.SLACK_USERS[("T_PROD", cached.slack_id)] = cached
    monkeypatch.setattr(helper_functions, "create_user", lambda *_args: pytest.fail("must not call create_user"))
    client = SimpleNamespace(users_info=lambda **_kwargs: pytest.fail("users_info must not be called"))

    assert helper_functions.get_user("U_PROD", SimpleNamespace(org_id=1, team_id="T_PROD"), client, None) is cached


def test_production_get_user_links_cached_user_without_f3_user(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    helper_functions.SLACK_USERS.clear()
    helper_functions.SLACK_USERS[("T_PROD", "U_PROD")] = SimpleNamespace(slack_id="U_PROD", user_id=None)
    linked = SimpleNamespace(slack_id="U_PROD", user_id=88)
    looked_up = []
    client = SimpleNamespace(users_info=lambda **kwargs: looked_up.append(kwargs["user"]) or {"user": {"id": "U_PROD"}})
    monkeypatch.setattr(helper_functions, "create_user", lambda *_args, **_kwargs: linked)

    result = helper_functions.get_user("U_PROD", SimpleNamespace(org_id=1, team_id="T_PROD"), client, None)

    assert looked_up == ["U_PROD"]
    assert result is linked
    assert helper_functions.SLACK_USERS[("T_PROD", "U_PROD")] is linked


def test_production_get_user_matches_unlinked_cache_by_its_email_when_slack_omits_it(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    helper_functions.SLACK_USERS.clear()
    helper_functions.SLACK_USERS[("T_PROD", "U_PROD")] = SimpleNamespace(
        slack_id="U_PROD", user_id=None, is_bot=False, email="member@example.invalid"
    )
    passed = []
    linked = SimpleNamespace(slack_id="U_PROD", user_id=88)
    client = SimpleNamespace(users_info=lambda **_kwargs: {"user": {"id": "U_PROD", "profile": {}}})
    monkeypatch.setattr(helper_functions, "create_user", lambda info, *_args, **_kwargs: passed.append(info) or linked)

    result = helper_functions.get_user("U_PROD", SimpleNamespace(org_id=1, team_id="T_PROD"), client, None)

    assert passed[0]["profile"]["email"] == "member@example.invalid"
    assert result is linked
    assert helper_functions.SLACK_USERS[("T_PROD", "U_PROD")] is linked


def test_production_get_user_fills_email_when_slack_sends_a_null_profile(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    helper_functions.SLACK_USERS.clear()
    helper_functions.SLACK_USERS[("T_PROD", "U_PROD")] = SimpleNamespace(
        slack_id="U_PROD", user_id=None, is_bot=False, email="member@example.invalid"
    )
    passed = []
    linked = SimpleNamespace(slack_id="U_PROD", user_id=88)
    client = SimpleNamespace(users_info=lambda **_kwargs: {"user": {"id": "U_PROD", "profile": None}})
    monkeypatch.setattr(helper_functions, "create_user", lambda info, *_args, **_kwargs: passed.append(info) or linked)

    assert helper_functions.get_user("U_PROD", SimpleNamespace(org_id=1, team_id="T_PROD"), client, None) is linked
    assert passed[0]["profile"]["email"] == "member@example.invalid"


def test_production_get_user_keeps_slack_profile_email_over_cached_email(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    helper_functions.SLACK_USERS.clear()
    helper_functions.SLACK_USERS[("T_PROD", "U_PROD")] = SimpleNamespace(
        slack_id="U_PROD", user_id=None, is_bot=False, email="stale@example.invalid"
    )
    passed = []
    client = SimpleNamespace(
        users_info=lambda **_kwargs: {"user": {"id": "U_PROD", "profile": {"email": "current@example.invalid"}}}
    )
    monkeypatch.setattr(
        helper_functions,
        "create_user",
        lambda info, *_args, **_kwargs: passed.append(info) or SimpleNamespace(user_id=88),
    )

    helper_functions.get_user("U_PROD", SimpleNamespace(org_id=1, team_id="T_PROD"), client, None)

    assert passed[0]["profile"]["email"] == "current@example.invalid"


def test_production_get_user_does_not_fill_email_for_cached_bot(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    helper_functions.SLACK_USERS.clear()
    helper_functions.SLACK_USERS[("T_PROD", "B_PROD")] = SimpleNamespace(
        slack_id="B_PROD", user_id=None, is_bot=True, email="b_prod"
    )
    passed = []
    client = SimpleNamespace(users_info=lambda **_kwargs: {"user": {"id": "B_PROD", "profile": {}}})
    monkeypatch.setattr(
        helper_functions, "create_user", lambda info, *_args, **_kwargs: passed.append(info) or SimpleNamespace()
    )

    with pytest.raises(helper_functions.UnlinkedSlackIdentityError):
        helper_functions.get_user("B_PROD", SimpleNamespace(org_id=1, team_id="T_PROD"), client, None)

    assert "email" not in passed[0]["profile"]


def test_production_get_user_retains_unlinked_cache_but_rejects_interaction_when_linking_fails(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    helper_functions.SLACK_USERS.clear()
    cached = SimpleNamespace(slack_id="U_PROD", user_id=None, is_bot=False, email="member@example.invalid")
    helper_functions.SLACK_USERS[("T_PROD", "U_PROD")] = cached
    client = SimpleNamespace(users_info=lambda **_kwargs: {"user": {"id": "U_PROD", "profile": {}}})

    def create_user(*_args, **_kwargs):
        raise RuntimeError("db down")

    monkeypatch.setattr(helper_functions, "create_user", create_user)

    with pytest.raises(helper_functions.UnlinkedSlackIdentityError):
        helper_functions.get_user("U_PROD", SimpleNamespace(org_id=1, team_id="T_PROD"), client, None)
    assert helper_functions.SLACK_USERS[("T_PROD", "U_PROD")] is cached


def test_production_get_user_raises_when_create_user_fails_for_an_uncached_user(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    monkeypatch.setattr(helper_functions, "update_local_slack_users", lambda: None)
    helper_functions.SLACK_USERS.clear()
    client = SimpleNamespace(users_info=lambda **_kwargs: {"user": {"id": "U_NEW", "profile": {}}})

    def create_user(*_args, **_kwargs):
        raise RuntimeError("db down")

    monkeypatch.setattr(helper_functions, "create_user", create_user)

    with pytest.raises(RuntimeError):
        helper_functions.get_user("U_NEW", SimpleNamespace(org_id=1, team_id="T_PROD"), client, None)


def test_production_get_user_preserves_cache_but_rejects_unlinked_interaction_when_slack_fails(monkeypatch, caplog):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    helper_functions.SLACK_USERS.clear()
    cached = SimpleNamespace(slack_id="U_PROD", user_id=None, is_bot=False, email="member@example.invalid")
    helper_functions.SLACK_USERS[("T_PROD", "U_PROD")] = cached

    def users_info(**_kwargs):
        raise RuntimeError("fabricated-token member@example.invalid U_PROD SQL parameters")

    monkeypatch.setattr(helper_functions, "create_user", lambda *_args: pytest.fail("must not call create_user"))

    with (
        caplog.at_level("WARNING", logger=helper_functions.__name__),
        pytest.raises(helper_functions.UnlinkedSlackIdentityError),
    ):
        helper_functions.get_user(
            "U_PROD", SimpleNamespace(org_id=1, team_id="T_PROD"), SimpleNamespace(users_info=users_info), None
        )

    assert helper_functions.SLACK_USERS[("T_PROD", "U_PROD")] is cached
    assert "slack.identity.cached_link_failed" in caplog.text
    assert all(
        value not in caplog.text for value in ["fabricated-token", "member@example.invalid", "U_PROD", "SQL parameters"]
    )
    assert all(record.exc_info is None for record in caplog.records)


def test_production_get_user_raises_when_slack_lookup_fails_for_an_uncached_user(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    monkeypatch.setattr(helper_functions, "update_local_slack_users", lambda: None)
    helper_functions.SLACK_USERS.clear()

    def users_info(**_kwargs):
        raise RuntimeError("slack down")

    with pytest.raises(RuntimeError):
        helper_functions.get_user(
            "U_NEW", SimpleNamespace(org_id=1, team_id="T_PROD"), SimpleNamespace(users_info=users_info), None
        )


@pytest.mark.parametrize(
    "slack_error,expected_code",
    [
        ("invalid_auth", "invalid_auth"),
        ("token_revoked", "token_revoked"),
        ("ratelimited", "ratelimited"),
        ("missing_scope", "missing_scope"),
        ("user_not_found", "user_not_found"),
        ("account_inactive", "account_inactive"),
        ("not_authed", "not_authed"),
        ("unknown_error", "other"),
        ("private-member@f3local.dev fabricated-token U_PRIVATE SQL parameters", "other"),
        ({"private": "private-member@f3local.dev"}, "other"),
        (["fabricated-token"], "other"),
        (None, "other"),
        (123, "other"),
    ],
    ids=[
        "auth",
        "revoked",
        "rate",
        "scope",
        "missing",
        "inactive",
        "unauthenticated",
        "unknown",
        "private",
        "map",
        "list",
        "null",
        "number",
    ],
)
def test_cached_link_failure_logs_safe_context_for_both_handlers(monkeypatch, caplog, slack_error, expected_code):
    error = SlackApiError(
        "fabricated-token private-member@f3local.dev U_PRIVATE SQL parameters",
        response={"error": slack_error, "user": {"id": "U_PRIVATE", "name": "Private Member"}},
    )
    _assert_cached_failure_logs(monkeypatch, caplog, error, "SlackApiError", expected_code, fail_at="slack")


def test_cached_database_failure_logs_class_without_sql_or_parameters(monkeypatch, caplog):
    error = OperationalError(
        "SELECT private_email FROM users WHERE slack_id = 'U_PRIVATE'",
        {"email": "private-member@f3local.dev", "token": "fabricated-token"},
        SimpleNamespace(pgcode="23505", diag=SimpleNamespace(constraint_name="uq_slack_users_slack_id_team_id")),
    )
    _assert_cached_failure_logs(
        monkeypatch,
        caplog,
        error,
        "OperationalError",
        "none",
        fail_at="database",
        expected_sqlstate="23505",
        expected_constraint="uq_slack_users_slack_id_team_id",
    )


@pytest.mark.parametrize("team_id", ["T" * 65, "T_PRIVATE\nprivate-member@f3local.dev"])
def test_cached_failure_bounds_untrusted_team_context(monkeypatch, caplog, team_id):
    _assert_cached_failure_logs(
        monkeypatch,
        caplog,
        RuntimeError("fabricated-token"),
        "RuntimeError",
        "none",
        fail_at="database",
        team_id=team_id,
        expected_team="other",
    )


def _assert_cached_failure_logs(
    monkeypatch,
    caplog,
    error,
    expected_type,
    expected_code,
    *,
    fail_at,
    team_id="T_DIAGNOSTIC",
    expected_team="T_DIAGNOSTIC",
    expected_sqlstate="none",
    expected_constraint="none",
):
    cache = helper_functions.SLACK_USERS
    previous = cache.copy()
    cached = SimpleNamespace(slack_id="U_PRIVATE", user_id=None, is_bot=False, email="private-member@f3local.dev")
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)

    def unexpected_boundary(*_args, **_kwargs):
        pytest.fail("unexpected database or Slack boundary")

    monkeypatch.setattr(helper_functions, "session_scope", unexpected_boundary)
    monkeypatch.setattr(helper_functions, "update_local_slack_users", unexpected_boundary)
    for method in ("find_records", "find_first_record", "find_join_records2", "update_record", "create_record"):
        monkeypatch.setattr(helper_functions.DbManager, method, unexpected_boundary)

    def users_info(**_kwargs):
        if fail_at == "slack":
            raise error
        return {"user": {"id": "U_PRIVATE", "profile": {}}}

    def create_user(*_args, **_kwargs):
        if fail_at == "database":
            raise error
        unexpected_boundary()

    monkeypatch.setattr(helper_functions, "create_user", create_user)
    cache.clear()
    cache[(team_id, "U_PRIVATE")] = cached
    try:
        with (
            caplog.at_level(logging.WARNING, logger=helper_functions.__name__),
            pytest.raises(helper_functions.UnlinkedSlackIdentityError),
        ):
            helper_functions.get_user(
                "U_PRIVATE", SimpleNamespace(org_id=1, team_id=team_id), SimpleNamespace(users_info=users_info), None
            )
        assert cache[(team_id, "U_PRIVATE")] is cached
        assert helper_functions.SLACK_USERS is cache
        record = next(record for record in caplog.records if record.name == helper_functions.__name__)
        assert record.json_fields == {
            "event": "slack.identity.cached_link_failed",
            "team_id": expected_team,
            "error_type": expected_type,
            "slack_error": expected_code,
            "sqlstate": expected_sqlstate,
            "constraint": expected_constraint,
        }
        assert record.levelno == (logging.WARNING if isinstance(error, SlackApiError) else logging.ERROR)
        expected_message = (
            f"slack.identity.cached_link_failed team_id={expected_team} "
            f"error_type={expected_type} slack_error={expected_code} "
            f"sqlstate={expected_sqlstate} constraint={expected_constraint}"
        )
        stream = io.StringIO()
        local_handler = logging.StreamHandler(stream)
        structured_handler = StructuredLogHandler()
        try:
            local_handler.handle(record)
            assert stream.getvalue().strip() == expected_message
            assert structured_handler.filter(record)
            serialized = structured_handler.format(record)
        finally:
            local_handler.close()
            structured_handler.close()
        payload = json.loads(serialized)
        assert payload["message"] == expected_message
        assert {key: payload[key] for key in record.json_fields} == record.json_fields
        assert record.exc_info is None and record.stack_info is None
        recorded = json.dumps(record.__dict__, default=str)
        for private in (
            "fabricated-token",
            "private-member@f3local.dev",
            "U_PRIVATE",
            "Private Member",
            "SQL parameters",
            "SELECT private_email",
        ):
            assert private not in stream.getvalue() + serialized + recorded + caplog.text
    finally:
        cache.clear()
        cache.update(previous)


def test_nonproduction_populate_users_does_not_enumerate_members(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: False)
    client = SimpleNamespace(users_list=lambda: pytest.fail("users_list must not be called"))

    helper_functions.populate_users(client, "T_TEST", 9)


@pytest.mark.parametrize("production", [False, True])
def test_get_user_selects_only_requested_workspace(monkeypatch, production):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: production)
    helper_functions.SLACK_USERS.clear()
    first = SimpleNamespace(slack_id="USHARED", slack_team_id="T_FIRST", user_id=11)
    second = SimpleNamespace(slack_id="USHARED", slack_team_id="T_SECOND", user_id=22)
    helper_functions.SLACK_USERS.update({("T_FIRST", "USHARED"): first, ("T_SECOND", "USHARED"): second})
    monkeypatch.setattr(helper_functions, "create_user", lambda *_a, **_k: pytest.fail("linked pair must be reused"))
    client = SimpleNamespace(users_info=lambda **_k: pytest.fail("linked pair must not fetch profile"))
    assert helper_functions.get_user("USHARED", SimpleNamespace(team_id="T_SECOND", org_id=9), client, None) is second


@pytest.mark.parametrize("return_urls", [False, True])
def test_names_and_avatars_are_workspace_scoped_with_raw_id_fallback(return_urls):
    helper_functions.SLACK_USERS.clear()
    helper_functions.SLACK_USERS.update(
        {
            ("T_FIRST", "USHARED"): SimpleNamespace(user_name="First Name", avatar_url="first-avatar"),
            ("T_SECOND", "USHARED"): SimpleNamespace(user_name="Second Name", avatar_url="second-avatar"),
        }
    )
    result = helper_functions.get_user_names(["USHARED", "UMISSING"], None, None, return_urls, team_id="T_SECOND")
    assert (
        result == (["Second Name", "UMISSING"], ["second-avatar", None])
        if return_urls
        else result == ["Second Name", "UMISSING"]
    )


def test_refresh_retains_pairs_and_deterministically_selects_legacy_duplicates(monkeypatch):
    from features import positions

    cache = helper_functions.SLACK_USERS
    rows = [
        SimpleNamespace(id=4, slack_team_id="T_FIRST", slack_id="USHARED", user_id=11, slack_updated=None),
        SimpleNamespace(id=3, slack_team_id="T_FIRST", slack_id="USHARED", user_id=12, slack_updated=0),
        SimpleNamespace(id=2, slack_team_id="T_FIRST", slack_id="USHARED", user_id=13, slack_updated=0),
        SimpleNamespace(id=5, slack_team_id="T_SECOND", slack_id="USHARED", user_id=22, slack_updated=10),
    ]
    monkeypatch.setattr(helper_functions.DbManager, "find_records", lambda *_a, **_k: rows)
    helper_functions.update_local_slack_users()
    assert helper_functions.SLACK_USERS is cache is positions.SLACK_USERS
    assert cache == {("T_FIRST", "USHARED"): rows[2], ("T_SECOND", "USHARED"): rows[3]}
    assert positions._user_id_to_slack_id_map("T_FIRST") == {13: "USHARED"}
    assert positions._user_id_to_slack_id_map("T_SECOND") == {22: "USHARED"}
    helper_functions.update_local_slack_users(rows[0])
    assert cache[("T_FIRST", "USHARED")] is rows[0]
    assert cache[("T_SECOND", "USHARED")] is rows[3]


@pytest.mark.parametrize("production", [False, True])
@pytest.mark.parametrize("payload,team,error", [({}, "T", "Slack user ID"), ({"id": "U"}, None, "Slack team ID")])
def test_create_rejects_missing_identity_before_database(monkeypatch, production, payload, team, error):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: production)
    monkeypatch.setattr(helper_functions, "session_scope", lambda: pytest.fail("no DB before identity validation"))
    monkeypatch.setattr(helper_functions.DbManager, "find_records", lambda *_a, **_k: pytest.fail("no DB"))
    with pytest.raises(ValueError, match=error):
        helper_functions.create_user(payload, team_id=team)


@pytest.mark.parametrize("production", [False, True])
def test_get_user_rejects_missing_team_before_cache_refresh(monkeypatch, production):
    helper_functions.SLACK_USERS.clear()
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: production)
    monkeypatch.setattr(helper_functions, "update_local_slack_users", lambda: pytest.fail("no DB without workspace"))
    with pytest.raises(ValueError, match="Slack team ID"):
        helper_functions.get_user("U", SimpleNamespace(org_id=1), None, None)


def test_text_and_rich_text_names_use_workspace_context():
    helper_functions.SLACK_USERS.clear()
    helper_functions.SLACK_USERS.update(
        {
            ("T_FIRST", "USHARED"): SimpleNamespace(user_name="First Name", avatar_url="first-avatar"),
            ("T_SECOND", "USHARED"): SimpleNamespace(user_name="Second Name", avatar_url="second-avatar"),
        }
    )
    region = SimpleNamespace(team_id="T_SECOND")
    client = SimpleNamespace(conversations_list=lambda: {"channels": []})
    assert helper_functions.replace_user_channel_ids("Hello <@USHARED>", region, client, None) == "Hello Second Name"
    block = {
        "type": "rich_text",
        "elements": [
            {"type": "rich_text_section", "elements": [{"type": "user", "user_id": "USHARED"}]},
            {
                "type": "rich_text_list",
                "style": "bullet",
                "elements": [{"type": "rich_text_section", "elements": [{"type": "user", "user_id": "USHARED"}]}],
            },
        ],
    }
    result = helper_functions.replace_rich_text_user_channel(block, region, None, None)
    named = [{"type": "text", "text": "@Second Name"}]
    assert result["elements"][0]["elements"] == named
    assert result["elements"][1]["elements"][0]["elements"] == named
    assert block["elements"][0]["elements"][0]["type"] == "user"


@pytest.mark.parametrize(
    "text",
    [
        "Repeat {round 1}",
        "Keep {} and {{double}} braces",
        "Lone { and } braces",
        "Pairs {first} and {second} stay",
        "Strong work :fire: — {round 1}!",
        "  ",
    ],
    ids=["single", "empty_and_doubled", "lone", "paired", "emoji_and_punctuation", "whitespace"],
)
def test_replace_user_channel_ids_keeps_literal_braces(text):
    region = SimpleNamespace(team_id="T_TEXT")
    client = SimpleNamespace(conversations_list=lambda: {"channels": []})

    assert helper_functions.replace_user_channel_ids(text, region, client, None) == text


def test_replace_user_channel_ids_resolves_repeated_mentions_without_formatting_names(monkeypatch):
    monkeypatch.setitem(
        helper_functions.SLACK_USERS,
        ("T_MENTIONS", "UONE"),
        SimpleNamespace(user_name="Alpha {not-a-field}", avatar_url=None),
    )
    monkeypatch.setitem(
        helper_functions.SLACK_USERS, ("T_MENTIONS", "UTWO"), SimpleNamespace(user_name="Beta", avatar_url=None)
    )
    region = SimpleNamespace(team_id="T_MENTIONS")
    client = SimpleNamespace(
        conversations_list=lambda: {"channels": [{"id": "CONE", "name": "general"}]},
        conversations_info=lambda channel: {"channel": {}},
    )
    text = "Repeat {round 1}: <@UONE>, <@UTWO>, <@UONE> in <#CONE|general> and <#CMISSING> — {{round 2}} :fire:"

    assert helper_functions.replace_user_channel_ids(text, region, client, None) == (
        "Repeat {round 1}: Alpha {not-a-field}, Beta, Alpha {not-a-field} in general and CMISSING — {{round 2}} :fire:"
    )


def test_replace_user_channel_ids_keeps_id_when_channel_lookup_fails():
    region = SimpleNamespace(team_id="T_PRIVATE")
    logger = MagicMock()
    client = SimpleNamespace(
        conversations_list=lambda: {"channels": []},
        conversations_info=MagicMock(
            side_effect=SlackApiError("not found", {"ok": False, "error": "channel_not_found"})
        ),
    )

    assert helper_functions.replace_user_channel_ids("Meet at <#CPRIVATE>", region, client, logger) == (
        "Meet at CPRIVATE"
    )
    logger.warning.assert_called_once_with(
        "slack.channel_name_lookup_failed team_id=%s channel_id=%s error=%s",
        "T_PRIVATE",
        "CPRIVATE",
        "channel_not_found",
    )


def test_replace_user_channel_ids_lists_channels_once_for_several_mentions():
    region = SimpleNamespace(team_id="T_MULTI")
    logger = MagicMock()
    client = SimpleNamespace(
        conversations_list=MagicMock(return_value={"channels": [{"id": "CONE", "name": "one"}]}),
        conversations_info=MagicMock(
            side_effect=[
                {"channel": {"name": "two"}},
                SlackApiError("not found", {"ok": False, "error": "channel_not_found"}),
            ]
        ),
    )

    assert (
        helper_functions.replace_user_channel_ids(
            "See <#CONE>, <#CTWO>, <#CPRIVATE> and <#CONE> again", region, client, logger
        )
        == "See one, two, CPRIVATE and one again"
    )
    client.conversations_list.assert_called_once_with()
    assert client.conversations_info.call_count == 2
    logger.warning.assert_called_once_with(
        "slack.channel_name_lookup_failed team_id=%s channel_id=%s error=%s",
        "T_MULTI",
        "CPRIVATE",
        "channel_not_found",
    )


def test_replace_user_channel_ids_keeps_ids_when_channel_list_fails():
    region = SimpleNamespace(team_id="T_LIST")
    logger = MagicMock()
    client = SimpleNamespace(
        conversations_list=MagicMock(
            side_effect=SlackApiError("not found", {"ok": False, "error": "channel_not_found"})
        )
    )

    assert helper_functions.replace_user_channel_ids("Meet at <#CONE> or <#CTWO>", region, client, logger) == (
        "Meet at CONE or CTWO"
    )
    assert logger.warning.call_count == 2


def test_replace_rich_text_user_channel_keeps_id_when_channel_lookup_fails():
    region = SimpleNamespace(team_id="T_PRIVATE")
    client = SimpleNamespace(
        conversations_list=lambda: {"channels": []},
        conversations_info=MagicMock(
            side_effect=SlackApiError("not found", {"ok": False, "error": "channel_not_found"})
        ),
    )
    block = {
        "type": "rich_text",
        "elements": [{"type": "rich_text_section", "elements": [{"type": "channel", "channel_id": "CPRIVATE"}]}],
    }

    result = helper_functions.replace_rich_text_user_channel(block, region, client, None)

    assert result["elements"][0]["elements"] == [{"type": "text", "text": "#CPRIVATE"}]
    assert block["elements"][0]["elements"][0]["type"] == "channel"


def test_text_names_every_channel_mention_in_order_including_repeats():
    client = MagicMock()
    client.conversations_list.return_value = {"channels": [{"id": "CA", "name": "ao-a"}, {"id": "CB", "name": "ao-b"}]}

    text = helper_functions.replace_user_channel_ids("<#CB> <#CA> <#CB>", SimpleNamespace(team_id="T"), client, None)

    assert text == "ao-b ao-a ao-b"


def test_rich_text_channels_are_named_with_one_list_request():
    client = MagicMock()
    client.conversations_list.return_value = {
        "channels": [{"id": "C_A", "name": "ao-a"}, {"id": "C_B", "name": "ao-b"}]
    }
    client.conversations_info.return_value = {"channel": {}}

    def section(*channel_ids):
        return {"type": "rich_text_section", "elements": [{"type": "channel", "channel_id": i} for i in channel_ids]}

    block = {
        "type": "rich_text",
        "elements": [
            section("C_NAMELESS", "C_B", "C_NAMELESS"),
            {"type": "rich_text_list", "style": "bullet", "elements": [section("C_A"), section("C_B")]},
        ],
    }

    result = helper_functions.replace_rich_text_user_channel(block, SimpleNamespace(team_id="T"), client, None)

    client.conversations_list.assert_called_once_with()
    client.conversations_info.assert_called_once_with(channel="C_NAMELESS")
    nameless, b, repeated = result["elements"][0]["elements"]
    assert nameless == repeated == {"type": "text", "text": "#C_NAMELESS"}
    assert b == {"type": "text", "text": "#ao-b"}
    assert [s["elements"][0]["text"] for s in result["elements"][1]["elements"]] == ["#ao-a", "#ao-b"]


@pytest.mark.parametrize("production", [False, True])
@pytest.mark.parametrize(
    "explicit_team,payload_team", [("T_CONTEXT", None), ("T_CONTEXT", "T_OTHER"), (None, "T_CONTEXT")]
)
def test_creation_resolves_context_before_payload_and_preserves_link(
    monkeypatch, production, explicit_team, payload_team
):
    linked = SimpleNamespace(id=901, slack_id="U_CONTEXT", slack_team_id="T_CONTEXT", user_id=123)
    session = _use_fake_nonproduction_db(monkeypatch, {"record": linked})
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: production)

    class ProfileGuard(dict):
        def __getitem__(self, key):
            if key == "profile":
                raise AssertionError("linked identity must not inspect profile")
            return super().__getitem__(key)

    result = helper_functions.create_user(
        ProfileGuard(id="U_CONTEXT", team_id=payload_team, profile={}), team_id=explicit_team
    )
    assert result.id == 901 and result.user_id == 123
    assert session.api_calls == []
    assert helper_functions.SLACK_USERS[("T_CONTEXT", "U_CONTEXT")] is result


def test_nonproduction_new_identity_never_inspects_profile(monkeypatch):
    session = _use_fake_nonproduction_db(monkeypatch)

    class ProfileGuard(dict):
        def __getitem__(self, key):
            if key == "profile":
                raise AssertionError("nonproduction must not inspect profile")
            return super().__getitem__(key)

    result = helper_functions.create_user(ProfileGuard(id="U_PRIVATE", profile={}), team_id="T_PRIVATE")
    [sent] = session.api_calls
    assert result.email == sent["email"] == "dev.staging-email-sink+slack-1ef52fbfb472@f3nation.com"
    assert result.user_name == sent["f3Name"] == "F3 1ef52f"
    assert result.avatar_url is None


@pytest.mark.parametrize("production", [False, True])
def test_get_user_passes_caller_team_when_payload_omits_or_disagrees(monkeypatch, production):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: production)
    helper_functions.SLACK_USERS.clear()
    helper_functions.SLACK_USERS[("T_OTHER", "U_CONTEXT")] = SimpleNamespace(user_id=99)
    captured = []
    expected = SimpleNamespace(user_id=42)

    def create(payload, org_id, *, team_id, **_kwargs):
        captured.append((payload["id"], org_id, team_id))
        return expected

    monkeypatch.setattr(helper_functions, "create_user", create)
    monkeypatch.setattr(helper_functions, "session_scope", lambda: pytest.fail("no DB in caller test"))
    client = SimpleNamespace(users_info=lambda **_k: {"user": {"id": "U_CONTEXT", "team_id": "T_OTHER"}})
    result = helper_functions.get_user("U_CONTEXT", SimpleNamespace(team_id="T_ACTIVE", org_id=3), client, None)
    assert result is expected
    assert captured == [("U_CONTEXT", 3, "T_ACTIVE")]


@pytest.mark.parametrize("return_urls", [False, True])
def test_names_empty_cache_keeps_raw_id_and_null_avatar(return_urls):
    helper_functions.SLACK_USERS.clear()
    result = helper_functions.get_user_names(["U_UNKNOWN"], None, None, return_urls, team_id="T_ACTIVE")
    assert result == (["U_UNKNOWN"], [None]) if return_urls else result == ["U_UNKNOWN"]


def test_production_populate_generates_only_eligible_workspace_pairs(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    member = {
        "id": "U_IMPORT",
        "updated": 42,
        "profile": {
            "email": "member@example.invalid",
            "display_name": "Import Display",
            "real_name": "Import Real",
            "image_192": "import-avatar",
        },
    }
    members = [
        member,
        {**member, "id": "U_BOT", "is_bot": True},
        {**member, "id": "USLACKBOT"},
        {**member, "id": "U_DELETED", "deleted": True},
        {**member, "id": None},
    ]
    client = SimpleNamespace(users_list=lambda: {"members": members})
    batches, sent = [], []
    monkeypatch.setattr(
        helper_functions.DbManager, "create_or_ignore", lambda model, rows: batches.append((model, rows))
    )
    monkeypatch.setattr(helper_functions, "find_or_create_users", lambda users: sent.append(users) or [73, 73])
    monkeypatch.setattr(helper_functions, "update_local_slack_users", lambda: None)
    helper_functions.populate_users(client, "T_ACTIVE", 6)
    imported = {
        "email": "member@example.invalid",
        "f3Name": "Import Display",
        "avatarUrl": "import-avatar",
        "homeRegionId": 6,
    }
    assert sent == [[imported, imported]]
    assert [model for model, _ in batches] == [helper_functions.SlackUser]
    identities = batches[0][1]
    assert {(row.slack_team_id, row.slack_id, row.user_id) for row in identities} == {
        ("T_ACTIVE", "U_IMPORT", 73),
        ("T_ACTIVE", "U_BOT", 73),
    }
    assert all(
        row.slack_updated == 42 and row.user_name == "Import Display" and row.avatar_url == "import-avatar"
        for row in identities
    )


@pytest.mark.parametrize("data", [b"fabricated-token", [], "fabricated-token", 123, None])
@pytest.mark.parametrize("wrapped", [False, True], ids=["raw-response", "sdk-response"])
def test_cached_link_failure_survives_non_mapping_slack_responses(monkeypatch, caplog, data, wrapped):
    response = (
        SlackResponse(
            client=None,
            http_verb="GET",
            api_url="https://slack.invalid",
            req_args={},
            data=data,
            headers={},
            status_code=500,
        )
        if wrapped
        else data
    )
    error = SlackApiError("fabricated-token", response={})
    error.response = response
    _assert_cached_failure_logs(monkeypatch, caplog, error, "SlackApiError", "other", fail_at="slack")


def test_identity_error_context_survives_response_inspection_failure():
    class BrokenResponse:
        @property
        def data(self):
            raise ValueError("fabricated-token")

    error = SlackApiError("fabricated-token", response=BrokenResponse())
    assert helper_functions.slack_identity_error_context("T_TEST", error) == {
        "team_id": "T_TEST",
        "error_type": "SlackApiError",
        "slack_error": "response_inspection_failed",
    }


@pytest.mark.parametrize("cached", [False, True])
def test_production_identity_insert_and_cached_email_normalization(monkeypatch, cached):
    existing = (
        helper_functions.SlackUser(
            id=12, slack_id="U_P", slack_team_id="T_P", user_id=None, is_bot=False, email="Member@Example.invalid"
        )
        if cached
        else None
    )
    session = _FakeSession(existing)
    api_calls = _use_fake_user_api(monkeypatch, user_id=42)
    monkeypatch.setattr(helper_functions, "session_scope", lambda: session)
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    helper_functions.SLACK_USERS.clear()
    profile = {"display_name": "D", "image_192": "a"}
    if not cached:
        profile["email"] = "New@Example.invalid"
    result = helper_functions.create_user({"id": "U_P", "updated": 7, "profile": profile}, 5, team_id="T_P")
    assert result.user_id == 42
    assert api_calls == [
        {"email": "member@example.invalid" if cached else "new@example.invalid", "f3Name": "D", "homeRegionId": 5}
    ]
    assert helper_functions.SLACK_USERS[("T_P", "U_P")] is result
    if not cached:
        assert result.slack_updated == 7
        assert result.user_name == "D" and result.avatar_url == "a"


def test_production_populate_keeps_no_email_member_unlinked(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    member = {
        "id": "U_NOEMAIL",
        "is_bot": True,
        "updated": 1,
        "profile": {"display_name": "B", "real_name": "", "image_192": None},
    }
    batches = []
    monkeypatch.setattr(helper_functions.DbManager, "create_or_ignore", lambda model, rows: batches.append(rows))
    monkeypatch.setattr(
        helper_functions, "find_or_create_users", lambda _users: pytest.fail("a member with no email has no F3 user")
    )
    monkeypatch.setattr(helper_functions, "update_local_slack_users", lambda: None)
    helper_functions.populate_users(SimpleNamespace(users_list=lambda: {"members": [member]}), "T_ACTIVE")
    [identities] = batches
    assert {(row.slack_team_id, row.slack_id, row.user_id) for row in identities} == {("T_ACTIVE", "U_NOEMAIL", None)}


def test_import_skips_only_the_members_of_a_failed_batch(monkeypatch, caplog):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    monkeypatch.setattr(helper_functions, "MAX_USERS_PER_CALL", 2)

    def member(slack_id, **profile):
        return {"id": slack_id, "profile": {"display_name": slack_id, "real_name": "", "image_192": None, **profile}}

    members = [member(f"U_{i}", email=f"member{i}@example.invalid") for i in range(5)] + [member("U_NO_EMAIL")]
    calls, stored = [], []

    def find_or_create_users(users):
        calls.append([user["email"] for user in users])
        if len(calls) == 2:
            raise F3ApiError(503, "member2@example.invalid could not be saved")
        return [int(user["email"][len("member")]) + 100 for user in users]

    monkeypatch.setattr(helper_functions, "find_or_create_users", find_or_create_users)
    monkeypatch.setattr(helper_functions.DbManager, "create_or_ignore", lambda _model, rows: stored.extend(rows))
    monkeypatch.setattr(helper_functions, "update_local_slack_users", lambda: None)

    helper_functions.populate_users(SimpleNamespace(users_list=lambda: {"members": members}), "T_IMPORT")

    assert [len(call) for call in calls] == [2, 2, 1]
    # A member stored unlinked here would look like one with no email; leaving them out lets the sync add them.
    assert [(row.slack_id, row.user_id) for row in stored] == [
        ("U_0", 100),
        ("U_1", 101),
        ("U_4", 104),
        ("U_NO_EMAIL", None),
    ]
    [failure] = [r for r in caplog.records if getattr(r, "json_fields", {}).get("event") is not None]
    assert failure.levelno == logging.ERROR
    assert {k: v for k, v in failure.json_fields.items() if k != "error_stack"} == {
        "event": "slack.identity.import_failed",
        "team_id": "T_IMPORT",
        "status": "503",
        "members": 2,
        "error_type": "F3ApiError",
    }
    assert "example.invalid" not in caplog.text


def _refusing_client(monkeypatch, members, refused):
    """Answer bulk calls as the API does: refuse the whole batch if any email in it is refused."""
    calls, stored = [], []

    def find_or_create_users(users):
        emails = [user["email"] for user in users]
        calls.append(len(emails))
        if refused.intersection(emails):
            raise F3ApiError(400, f"{emails} refused")
        return [int(email.partition("@")[0]) for email in emails]

    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    monkeypatch.setattr(helper_functions, "find_or_create_users", find_or_create_users)
    monkeypatch.setattr(helper_functions.DbManager, "create_or_ignore", lambda _model, rows: stored.extend(rows))
    monkeypatch.setattr(helper_functions, "update_local_slack_users", lambda: None)
    return SimpleNamespace(users_list=lambda: {"members": members}), calls, stored


def test_import_links_everyone_but_the_member_the_api_refuses(monkeypatch, caplog):
    members = [
        {
            "id": f"U_{i}",
            "profile": {
                "email": f"{i}@example.invalid",
                "display_name": f"Name {i}",
                "real_name": "",
                "image_192": None,
            },
        }
        for i in range(8)
    ]
    client, calls, stored = _refusing_client(monkeypatch, members, {"5@example.invalid"})

    helper_functions.populate_users(client, "T_IMPORT")

    assert [(row.slack_id, row.user_id) for row in stored] == [(f"U_{i}", None if i == 5 else i) for i in range(8)]
    assert calls == [8, 4, 4, 2, 1, 1, 2]
    events = [r.json_fields for r in caplog.records if getattr(r, "json_fields", {}).get("event")]
    assert [(e["event"], e["status"]) for e in events] == [("slack.identity.member_refused", "400")]
    assert [r.levelno for r in caplog.records if hasattr(r, "json_fields")] == [logging.WARNING]
    assert "example.invalid" not in caplog.text


def test_member_with_a_refused_email_is_stored_unlinked(monkeypatch, caplog):
    session = _use_fake_nonproduction_db(monkeypatch)
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)

    def refuse(_user):
        raise F3ApiError(400, "odd@example.invalid refused")

    monkeypatch.setattr(helper_functions, "find_or_create_user", refuse)

    result = helper_functions.create_user(
        {"id": "U_ODD", "profile": {"email": "odd@example.invalid", "display_name": "Odd"}}, team_id="T_ODD"
    )

    assert result.user_id is None and result.user_name == "Odd"
    assert session.database_slack_user.slack_id == "U_ODD"
    assert "slack.identity.member_refused" in caplog.text
    assert "example.invalid" not in caplog.text


def test_cached_unlinked_member_sees_an_api_outage_when_the_link_is_needed(monkeypatch):
    cached = SimpleNamespace(slack_id="U_C", slack_team_id="T_C", user_id=None, is_bot=False, email=None)
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    monkeypatch.setattr(helper_functions, "SLACK_USERS", {("T_C", "U_C"): cached})
    monkeypatch.setattr(helper_functions, "create_user", MagicMock(side_effect=F3ApiError(503, "down")))
    client = SimpleNamespace(users_info=lambda **_k: {"user": {"id": "U_C", "profile": {}}})

    with pytest.raises(F3ApiError):
        helper_functions.get_user("U_C", SimpleNamespace(org_id=1, team_id="T_C"), client, None)


@pytest.mark.parametrize("production", [False, True])
def test_api_failure_reaches_the_caller_and_stores_no_identity(monkeypatch, production):
    session = _use_fake_nonproduction_db(monkeypatch)
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: production)

    def fail(_user):
        raise F3ApiError(503, "down")

    monkeypatch.setattr(helper_functions, "find_or_create_user", fail)
    member = {"id": "U_DOWN", "profile": {"email": "down@example.invalid", "display_name": "Down"}}
    client = SimpleNamespace(users_info=lambda **_k: {"user": member})
    region = SimpleNamespace(org_id=9, team_id="T_DOWN")

    with pytest.raises(F3ApiError):
        helper_functions.get_user("U_DOWN", region, client, None)

    assert session.database_slack_user is None
    assert session.lock_calls == []
    assert helper_functions.SLACK_USERS == {}


@pytest.mark.parametrize("production", [False, True])
def test_uncached_member_can_use_unlinked_features_while_the_api_is_down(monkeypatch, caplog, production):
    session = _use_fake_nonproduction_db(monkeypatch)
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: production)
    find_or_create_user = helper_functions.find_or_create_user
    monkeypatch.setattr(
        helper_functions, "find_or_create_user", MagicMock(side_effect=F3ApiError(503, "new@example.invalid"))
    )
    profile = {"email": "new@example.invalid", "display_name": "New"}
    client = SimpleNamespace(users_info=lambda **_k: {"user": {"id": "U_NEW", "profile": dict(profile)}})
    region = SimpleNamespace(org_id=9, team_id="T_NEW")

    unlinked = helper_functions.get_user("U_NEW", region, client, None, require_link=False)

    assert unlinked.user_id is None
    assert unlinked.id == session.database_slack_user.id
    [record] = [r for r in caplog.records if hasattr(r, "json_fields")]
    assert (record.json_fields["event"], record.json_fields["status"]) == ("slack.identity.link_failed", "503")
    assert "example.invalid" not in caplog.text

    caplog.clear()
    again = helper_functions.get_user("U_NEW", region, client, None, require_link=False)
    assert (again.id, again.user_id) == (unlinked.id, None)
    [record] = [r for r in caplog.records if hasattr(r, "json_fields")]
    assert (record.json_fields["event"], record.json_fields["status"]) == ("slack.identity.link_failed", "503")

    monkeypatch.setattr(helper_functions, "find_or_create_user", find_or_create_user)
    linked = helper_functions.get_user("U_NEW", region, client, None)
    assert (linked.id, linked.user_id) == (unlinked.id, 901)


def test_no_transaction_is_open_during_the_api_call(monkeypatch):
    session = _use_fake_nonproduction_db(monkeypatch)
    open_sessions = []

    class TrackedScope:
        def __enter__(self):
            open_sessions.append(session)
            return session

        def __exit__(self, *_args):
            open_sessions.pop()
            return False

    def find_or_create_user(_user):
        assert open_sessions == []
        return {"userId": 5, "created": True}

    monkeypatch.setattr(helper_functions, "session_scope", TrackedScope)
    monkeypatch.setattr(helper_functions, "find_or_create_user", find_or_create_user)

    assert helper_functions.create_user({"id": "U_OPEN"}, team_id="T_OPEN").user_id == 5


@pytest.mark.parametrize("cached_email", [None, "U_NOEMAIL", "u_noemail"])
def test_production_no_email_does_not_create_or_link_f3_user(monkeypatch, cached_email):
    existing = (
        helper_functions.SlackUser(
            id=12, slack_id="U_NOEMAIL", slack_team_id="T_P", user_id=None, is_bot=False, email=cached_email
        )
        if cached_email
        else None
    )
    session = _FakeSession(existing)
    api_calls = _use_fake_user_api(monkeypatch)
    monkeypatch.setattr(helper_functions, "session_scope", lambda: session)
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    helper_functions.SLACK_USERS.clear()
    result = helper_functions.create_user(
        {"id": "U_NOEMAIL", "profile": {"display_name": "Visible Name", "image_192": "avatar"}}, team_id="T_P"
    )
    assert result.user_id is None
    assert api_calls == []
    assert helper_functions.SLACK_USERS[("T_P", "U_NOEMAIL")] is result
    if existing is None:
        assert result.user_name == "Visible Name" and result.avatar_url == "avatar"


def test_interaction_rejects_unlinked_identity_before_returning_it(monkeypatch):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    monkeypatch.setattr(helper_functions, "update_local_slack_users", lambda: None)
    helper_functions.SLACK_USERS.clear()
    identity = helper_functions.SlackUser(slack_id="U_HIDDEN", slack_team_id="T_P", user_id=None)
    monkeypatch.setattr(helper_functions, "create_user", lambda *_a, **_k: identity)
    client = SimpleNamespace(users_info=lambda **_k: {"user": {"id": "U_HIDDEN", "profile": {}}})
    with pytest.raises(ValueError, match="could not be verified"):
        helper_functions.get_user("U_HIDDEN", SimpleNamespace(org_id=1, team_id="T_P"), client, None)
    assert helper_functions.SLACK_USERS[("T_P", "U_HIDDEN")] is identity


@pytest.mark.parametrize("team", [None, ""])
def test_production_populate_rejects_missing_team_before_enumeration(monkeypatch, team):
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    client = SimpleNamespace(users_list=lambda: pytest.fail("enumerated members without a team"))
    monkeypatch.setattr(helper_functions.DbManager, "find_records", lambda *_a, **_k: pytest.fail("database read"))
    with pytest.raises(ValueError, match="Slack team ID"):
        helper_functions.populate_users(client, team)


@pytest.mark.parametrize("diagnostic", ["unsafe", "throws"])
def test_cached_database_diagnostic_extraction_cannot_leak_or_raise(monkeypatch, caplog, diagnostic):
    class BrokenDiagnostic:
        @property
        def pgcode(self):
            raise ValueError("private-member@f3local.dev")

    orig = (
        BrokenDiagnostic()
        if diagnostic == "throws"
        else SimpleNamespace(
            pgcode="private-member@f3local.dev", diag=SimpleNamespace(constraint_name="private-member@f3local.dev")
        )
    )
    error = OperationalError("SELECT private_email", {}, orig)
    _assert_cached_failure_logs(
        monkeypatch,
        caplog,
        error,
        "OperationalError",
        "none",
        fail_at="database",
        expected_sqlstate="none" if diagnostic == "throws" else "other",
        expected_constraint="none" if diagnostic == "throws" else "other",
    )


INVITE_URL = "https://join.slack.com/t/f3boone/shared_invite/zt-abc"


@pytest.mark.parametrize(
    "saved, expected",
    [
        (INVITE_URL, INVITE_URL),
        (f"  {INVITE_URL}  ", INVITE_URL),
        (
            f"Join me on Slack -- it\u2019s a faster, simpler way to work. Sign up here, from any device: {INVITE_URL}",
            INVITE_URL,
        ),
        (f"Join us ({INVITE_URL}).", INVITE_URL),
        ("Join me on Slack -- sign up here", None),
        ("join.slack.com/t/f3boone", None),
        ("https://", None),
        ("https://[::1", None),
        ("https:///join.slack.com/t/f3boone", None),
        ("Sign up: https://.", None),
        ("", None),
        ("   ", None),
        (None, None),
    ],
)
def test_usable_invite_link_keeps_only_the_url(saved, expected):
    assert usable_invite_link(saved) == expected


def _raise_through(depth: int) -> None:
    if depth == 0:
        raise ValueError("bob@example.com")
    _raise_through(depth - 1)


def _caught(depth: int) -> BaseException:
    try:
        _raise_through(depth)
    except ValueError as exc:
        return exc
    raise AssertionError("expected ValueError")


def test_error_stack_lists_innermost_frame_first_without_the_message():
    def _inner():
        raise ValueError("bob@example.com")

    def _middle():
        _inner()

    def _outer():
        _middle()

    try:
        _outer()
    except ValueError as exc:
        stack = helper_functions.error_stack(exc)

    frames = [frame.rsplit(":", 1)[1] for frame in stack.split(" <- ")]
    assert frames == ["_inner", "_middle", "_outer", "test_error_stack_lists_innermost_frame_first_without_the_message"]
    assert all(frame.startswith("test_helper_functions.py:") for frame in stack.split(" <- "))
    assert "bob@example.com" not in stack


def test_error_stack_keeps_only_the_five_innermost_frames():
    stack = helper_functions.error_stack(_caught(depth=10))

    frames = [frame.rsplit(":", 1)[1] for frame in stack.split(" <- ")]
    assert frames == ["_raise_through"] * 5
    assert "_caught" not in stack
    assert "bob@example.com" not in stack


class _NeverEmptyDict(dict):
    def clear(self):
        raise AssertionError("cache must not be cleared in place")

    def pop(self, key, *args):
        result = super().pop(key, *args)
        assert len(self) > 0, "cache became empty during in-place replacement"
        return result


def test_update_local_slack_users_replaces_in_place_without_emptying_cache(monkeypatch):
    stale = SimpleNamespace(id=1, slack_team_id="T_STALE", slack_id="U_STALE", user_id=10, slack_updated=1)
    kept_old = SimpleNamespace(id=2, slack_team_id="T_KEEP", slack_id="U_KEEP", user_id=20, slack_updated=1)
    kept_new = SimpleNamespace(id=2, slack_team_id="T_KEEP", slack_id="U_KEEP", user_id=21, slack_updated=2)
    added = SimpleNamespace(id=3, slack_team_id="T_NEW", slack_id="U_NEW", user_id=30, slack_updated=3)

    guarded_cache = _NeverEmptyDict({("T_STALE", "U_STALE"): stale, ("T_KEEP", "U_KEEP"): kept_old})
    monkeypatch.setattr(helper_functions, "SLACK_USERS", guarded_cache)
    monkeypatch.setattr(helper_functions.DbManager, "find_records", lambda *_a, **_k: [kept_new, added])

    helper_functions.update_local_slack_users()

    assert helper_functions.SLACK_USERS is guarded_cache
    assert dict(guarded_cache) == {("T_KEEP", "U_KEEP"): kept_new, ("T_NEW", "U_NEW"): added}


def test_update_local_region_records_replaces_in_place_without_emptying_cache(monkeypatch):
    stale_settings = helper_functions.SlackSettings(team_id="T_STALE", workspace_name="Stale")
    guarded_cache = _NeverEmptyDict({"T_STALE": stale_settings})
    fresh_row = SimpleNamespace(team_id="T_FRESH", settings={"team_id": "T_FRESH", "workspace_name": "Fresh"})

    monkeypatch.setattr(helper_functions, "REGION_RECORDS", guarded_cache)
    monkeypatch.setattr(helper_functions.DbManager, "find_records", lambda *_a, **_k: [fresh_row])

    helper_functions.update_local_region_records()

    assert helper_functions.REGION_RECORDS is guarded_cache
    assert list(guarded_cache.keys()) == ["T_FRESH"]
    assert guarded_cache["T_FRESH"].workspace_name == "Fresh"


def test_ensure_slack_users_loaded_coalesces_concurrent_cold_starts(monkeypatch):
    fresh_row = SimpleNamespace(id=1, slack_team_id="T_CONC", slack_id="U_CONC", user_id=42, slack_updated=1)

    calls, _results = _run_cold_cache_threads(
        monkeypatch,
        fresh_row,
        helper_functions.ensure_slack_users_loaded,
        cache_name="SLACK_USERS",
    )

    assert calls == 1
    assert helper_functions.SLACK_USERS == {("T_CONC", "U_CONC"): fresh_row}


def test_ensure_region_records_loaded_coalesces_concurrent_cold_starts(monkeypatch):
    fresh_row = SimpleNamespace(team_id="T_CONC", settings={"team_id": "T_CONC", "workspace_name": "Concurrent"})

    calls, _results = _run_cold_cache_threads(
        monkeypatch,
        fresh_row,
        helper_functions.ensure_region_records_loaded,
        cache_name="REGION_RECORDS",
    )

    assert calls == 1
    assert list(helper_functions.REGION_RECORDS.keys()) == ["T_CONC"]


def _run_cold_cache_threads(monkeypatch, row, target, *, cache_name, extra_cache_modules=()):
    """Start four threads on an empty cache whose first DB load blocks, and return the query count."""
    import threading
    import time

    calls = 0
    in_query = threading.Event()
    release_query = threading.Event()
    ready = threading.Barrier(4)

    def slow_find_records(*_args, **_kwargs):
        nonlocal calls
        calls += 1
        in_query.set()
        release_query.wait(timeout=5)
        return [row]

    cache = {}
    monkeypatch.setattr(helper_functions, cache_name, cache)
    for module in extra_cache_modules:
        monkeypatch.setattr(module, cache_name, cache)
    monkeypatch.setattr(helper_functions.DbManager, "find_records", slow_find_records)

    results = []

    def worker():
        ready.wait(timeout=5)
        results.append(target())

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for t in threads:
        t.start()
    assert in_query.wait(timeout=5)
    # Let every thread reach its cache check before the first load finishes.
    time.sleep(0.2)
    release_query.set()
    for t in threads:
        t.join(timeout=5)
        assert not t.is_alive()
    return calls, results


def test_get_user_cold_cache_runs_one_slack_user_query_for_concurrent_requests(monkeypatch):
    row = SimpleNamespace(id=1, slack_team_id="T_CONC", slack_id="U_CONC", user_id=42, slack_updated=1)
    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    client = SimpleNamespace(users_info=lambda **_kwargs: pytest.fail("users_info must not be called"))

    calls, results = _run_cold_cache_threads(
        monkeypatch,
        row,
        lambda: helper_functions.get_user("U_CONC", SimpleNamespace(org_id=9, team_id="T_CONC"), client, None),
        cache_name="SLACK_USERS",
    )

    assert calls == 1
    assert results == [row] * 4


def test_get_region_record_cold_cache_runs_one_slack_space_query_for_concurrent_requests(monkeypatch):
    from unittest.mock import MagicMock

    row = SimpleNamespace(team_id="T_CONC", settings={"team_id": "T_CONC", "workspace_name": "Concurrent"})

    calls, results = _run_cold_cache_threads(
        monkeypatch,
        row,
        lambda: helper_functions.get_region_record("T_CONC", {}, {}, MagicMock(), MagicMock()),
        cache_name="REGION_RECORDS",
    )

    assert calls == 1
    assert [(r.team_id, r.workspace_name) for r in results] == [("T_CONC", "Concurrent")] * 4


def test_positions_user_map_loads_an_empty_slack_user_cache(monkeypatch):
    from features import positions

    row = SimpleNamespace(id=1, slack_team_id="T_POS", slack_id="U_POS", user_id=42, slack_updated=1)

    calls, results = _run_cold_cache_threads(
        monkeypatch,
        row,
        lambda: positions._user_id_to_slack_id_map("T_POS"),
        cache_name="SLACK_USERS",
        extra_cache_modules=(positions,),
    )

    assert calls == 1
    assert results == [{42: "U_POS"}] * 4


@pytest.mark.parametrize(
    ("refresh_name", "cache_name", "row"),
    [
        (
            "update_local_slack_users",
            "SLACK_USERS",
            SimpleNamespace(id=1, slack_team_id="T_LOCK", slack_id="U_LOCK", user_id=42, slack_updated=1),
        ),
        (
            "update_local_region_records",
            "REGION_RECORDS",
            SimpleNamespace(team_id="T_LOCK", settings={"team_id": "T_LOCK", "workspace_name": "Lock"}),
        ),
    ],
)
def test_overlapping_full_refreshes_run_one_at_a_time(monkeypatch, refresh_name, cache_name, row):
    import threading
    import time

    events = []
    first_in_query = threading.Event()
    release_first = threading.Event()

    def recording_find_records(*_args, **_kwargs):
        name = threading.current_thread().name
        events.append(f"{name}-enter")
        if name == "A":
            first_in_query.set()
            release_first.wait(timeout=5)
        events.append(f"{name}-exit")
        return [row]

    monkeypatch.setattr(helper_functions, cache_name, {})
    monkeypatch.setattr(helper_functions.DbManager, "find_records", recording_find_records)
    refresh = getattr(helper_functions, refresh_name)

    first = threading.Thread(target=refresh, name="A")
    first.start()
    assert first_in_query.wait(timeout=5)
    second = threading.Thread(target=refresh, name="B")
    second.start()
    time.sleep(0.1)
    assert events == ["A-enter"]

    release_first.set()
    for t in (first, second):
        t.join(timeout=5)
        assert not t.is_alive()
    assert events == ["A-enter", "A-exit", "B-enter", "B-exit"]


def _raise_and_catch(error: BaseException) -> BaseException:
    try:
        raise error
    except BaseException as caught:
        return caught


def _log_and_capture(error: BaseException, structured: bool, **context):
    """Logs through both a real handler and caplog, returning (formatted output, record)."""
    stream = io.StringIO()
    handler = StructuredLogHandler(stream=stream) if structured else logging.StreamHandler(stream)
    logger = logging.getLogger("tests.log_error_event")
    logger.addHandler(handler)
    records = []

    class _Collect(logging.Handler):
        def emit(self, record):
            records.append(record)

    collector = _Collect()
    logger.addHandler(collector)
    try:
        helper_functions.log_error_event(logger, "slack.test.operation_failed", error, **context)
    finally:
        logger.removeHandler(handler)
        logger.removeHandler(collector)
        handler.close()
    assert len(records) == 1
    return stream.getvalue(), records[0]


def _structured_payload(output: str) -> dict:
    payloads = [json.loads(line) for line in output.splitlines() if line.strip()]
    return next(payload for payload in payloads if payload.get("event") == "slack.test.operation_failed")


@pytest.mark.parametrize("structured", [False, True])
def test_log_error_event_keeps_context_and_drops_the_message(structured):
    error = _raise_and_catch(RuntimeError(SENSITIVE_TEXT))

    output, record = _log_and_capture(error, structured, team_id="T123", org_id=42)

    for marker in SENSITIVE_MARKERS:
        assert marker not in output
        assert marker not in repr(record.__dict__)
    assert record.levelno == logging.ERROR
    assert record.exc_info is None
    assert record.json_fields["event"] == "slack.test.operation_failed"
    assert record.json_fields["team_id"] == "T123"
    assert record.json_fields["org_id"] == 42
    assert record.json_fields["error_type"] == "RuntimeError"
    assert record.json_fields["error_stack"].startswith("test_helper_functions.py:")
    assert record.json_fields["error_stack"].endswith(":_raise_and_catch")
    assert "slack_error" not in record.json_fields
    if structured:
        payload = _structured_payload(output)
        assert payload["severity"] == "ERROR"
        assert payload["event"] == "slack.test.operation_failed"
        assert payload["org_id"] == 42
    else:
        assert output.strip() == "slack.test.operation_failed team_id=T123 org_id=42 error_type=RuntimeError"


def test_log_error_event_drops_sqlalchemy_statement_and_parameters():
    error = _raise_and_catch(database_error())

    output, record = _log_and_capture(error, True, region_id=7)

    for marker in SENSITIVE_MARKERS:
        assert marker not in output
    assert record.json_fields["error_type"] == "StatementError"


@pytest.mark.parametrize(
    "response_data,expected",
    [
        ({"ok": False, "error": "channel_not_found", "token": "xoxb-synthetic-token"}, "channel_not_found"),
        ({"ok": False, "error": "token_revoked"}, "token_revoked"),
        ({"ok": False, "error": "token_expired"}, "token_expired"),
        ({"ok": False, "error": "xoxb_synthetic"}, "unclassified"),
        ({"ok": False, "error": "xapp_synthetic"}, "unclassified"),
        ({"ok": False, "error": "xoxb-synthetic-token"}, "unclassified"),
        ({"ok": False, "error": "member@example.invalid"}, "unclassified"),
        ({"ok": False, "error": "x" * 65}, "unclassified"),
        ({"ok": False}, "unclassified"),
    ],
)
def test_log_error_event_keeps_only_a_bounded_slack_error_code(response_data, expected):
    response = SlackResponse(
        client=None,
        http_verb="POST",
        api_url="https://slack.com/api/chat.postMessage",
        req_args={"json": {"text": SENSITIVE_TEXT}},
        data=response_data,
        headers={},
        status_code=200,
    )
    error = _raise_and_catch(SlackApiError(SENSITIVE_TEXT, response))

    output, record = _log_and_capture(error, True, team_id="T123")

    for marker in SENSITIVE_MARKERS:
        assert marker not in output
    assert record.json_fields["slack_error"] == expected
    assert _structured_payload(output)["slack_error"] == expected


class _UnreadableResponse:
    def get(self, key):
        raise RuntimeError(SENSITIVE_TEXT)


@pytest.mark.parametrize("response", [None, _UnreadableResponse()])
def test_log_error_event_classifies_a_missing_or_unreadable_slack_response(response):
    error = _raise_and_catch(SlackApiError(SENSITIVE_TEXT, response))

    output, record = _log_and_capture(error, False, team_id="T123")

    assert record.json_fields["slack_error"] == "unclassified"
    for marker in SENSITIVE_MARKERS:
        assert marker not in output


@pytest.mark.parametrize("name,expected", [("member@example.invalid", "Exception"), ("_Err2", "_Err2")])
def test_log_error_event_bounds_the_exception_class_name(name, expected):
    error = _raise_and_catch(type(name, (Exception,), {})(SENSITIVE_TEXT))

    output, record = _log_and_capture(error, False)

    assert record.json_fields["error_type"] == expected
    assert "member@example.invalid" not in output


def test_log_error_event_logs_at_the_requested_level():
    error = _raise_and_catch(RuntimeError(SENSITIVE_TEXT))
    logger = logging.getLogger("tests.log_error_event.level")
    records = []

    class _Collect(logging.Handler):
        def emit(self, record):
            records.append(record)

    collector = _Collect()
    logger.addHandler(collector)
    try:
        helper_functions.log_error_event(logger, "slack.test.retrying", error, level=logging.WARNING, org_id=3)
    finally:
        logger.removeHandler(collector)

    (record,) = records
    assert record.levelno == logging.WARNING
    assert record.json_fields["event"] == "slack.test.retrying"
    assert SENSITIVE_TEXT not in repr(record.__dict__)


@pytest.mark.parametrize("status", [503, None])
def test_map_refresh_warning_identifies_failed_event_without_request_details(monkeypatch, caplog, status):
    monkeypatch.setenv("MAP_REVALIDATION_URL", "https://example.invalid/refresh")
    monkeypatch.setenv("MAP_REVALIDATION_KEY", SENSITIVE_TEXT)

    def fail(**kwargs):
        if status is None:
            raise requests.ConnectionError(SENSITIVE_TEXT)
        response = requests.Response()
        response.status_code = status
        response.reason = SENSITIVE_TEXT
        return response

    monkeypatch.setattr(requests, "post", fail)
    logger = logging.getLogger("test.map.refresh")
    with caplog.at_level(logging.WARNING, logger=logger.name):
        assert not helper_functions.trigger_map_revalidation(
            logger=logger, action="map.created", map_update_data=helper_functions.MapUpdateData(eventId=42)
        )
    reason = "HTTPError" if status else "ConnectionError"
    assert caplog.messages == [f"slack.map.revalidation_failed event_id=42 reason={reason} status={status}"]
    assert SENSITIVE_TEXT not in caplog.text


def test_inactive_user_names_asks_only_for_the_given_users_who_are_not_active(monkeypatch):
    find_records = MagicMock(
        return_value=[SimpleNamespace(id=2, f3_name="Stored Two"), SimpleNamespace(id=1, f3_name="Stored One")]
    )
    monkeypatch.setattr(helper_functions.DbManager, "find_records", find_records)
    users = [
        SimpleNamespace(user_id=1, user_name="Synthetic One"),
        SimpleNamespace(user_id=2, user_name=None),
        SimpleNamespace(user_id=None, user_name="Unlinked"),
    ]

    assert helper_functions.inactive_user_names(users) == ["Stored Two", "Synthetic One"]

    model, filters = find_records.call_args.args
    assert model is helper_functions.User
    assert [str(f.compile(compile_kwargs={"literal_binds": True})) for f in filters] == [
        "users.id IN (1, 2)",
        "users.status != 'active'",
    ]


def test_inactive_user_names_skips_the_lookup_without_linked_users(monkeypatch):
    find_records = MagicMock()
    monkeypatch.setattr(helper_functions.DbManager, "find_records", find_records)

    assert helper_functions.inactive_user_names([SimpleNamespace(user_id=None, user_name="Unlinked")]) == []
    find_records.assert_not_called()


@pytest.mark.parametrize(
    "names,limit,expected",
    [
        ([], 20, ""),
        (["One", "Two", "Six"], 13, "One, Two, Six"),
        (["One", "Two", "Six"], 12, "One, Two and 1 more"),
        (["<A>", "Two"], 9, "&lt;A&gt; and 1 more"),
    ],
)
def test_listed_names_names_as_many_as_fit_and_counts_the_rest(names, limit, expected):
    assert helper_functions.listed_names(names, limit) == expected
