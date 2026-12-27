import pytest
from f3_data_models.models import Base, Org, Org_Type, Org_x_SlackSpace, SlackSpace, SlackUser, User
from sqlalchemy import text
from sqlalchemy.orm import Session

from infrastructure.api_client.exceptions import F3ApiError
from scripts import update_slack_users
from tests import postgres_fixture

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

PATH = "/v1/user/home-region/backfill"


class FakeApi:
    """Answers the backfill endpoint; `failures` maps a call's position to the error it raises."""

    def __init__(self):
        self.batches = []
        self.failures = {}

    def post(self, path, json=None, timeout_seconds=None):
        assert path == PATH
        assert timeout_seconds == update_slack_users.HOME_REGION_TIMEOUT_SECONDS
        self.batches.append(json["users"])
        error = self.failures.get(len(self.batches) - 1)
        if error:
            raise error
        return {
            "assigned": [
                {"userId": user["userId"], "homeRegionId": 1, "source": "attendance"} for user in json["users"][:1]
            ],
            "ineligibleFallbackUserIds": [user["userId"] for user in json["users"][1:]],
            "unauthorizedRegionUserIds": [user["userId"] for user in json["users"][:1]],
        }

    @property
    def sent(self):
        return {user["userId"]: user["fallbackRegionIds"] for batch in self.batches for user in batch}


@pytest.fixture
def api(monkeypatch):
    fake = FakeApi()
    monkeypatch.setattr(update_slack_users, "get_f3_api_client", lambda: fake)
    return fake


@pytest.fixture(autouse=True)
def bind_candidate_database(monkeypatch, isolated_postgres):
    monkeypatch.setattr(update_slack_users, "get_session", lambda: Session(isolated_postgres))


@pytest.fixture
def postgres_schema():
    def create(engine):
        with engine.begin() as connection:
            connection.execute(text("CREATE EXTENSION IF NOT EXISTS citext"))
            connection.execute(text("CREATE SCHEMA IF NOT EXISTS slackbot"))
        Base.metadata.create_all(engine)

    return create


def _slack_user(record_id, user_id, team_id, slack_updated):
    return SlackUser(
        id=record_id,
        slack_id=f"U{record_id}",
        user_name="Synthetic PAX",
        email=f"slack-{record_id}@example.invalid",
        is_admin=False,
        is_owner=False,
        is_bot=False,
        user_id=user_id,
        slack_team_id=team_id,
        slack_updated=slack_updated,
    )


def _seed(engine, *, users, slack_users=()):
    """Regions 1-4; workspace T1 serves regions 2 and 1, T2 serves region 3, and T3 serves none."""
    with Session(engine) as session:
        session.add_all(
            [Org(id=i, name=f"Synthetic region {i}", org_type=Org_Type.region, is_active=True) for i in range(1, 5)]
        )
        session.add_all([SlackSpace(id=i, team_id=f"T{i}", workspace_name=f"Workspace {i}") for i in (1, 2, 3)])
        session.flush()
        session.add_all([Org_x_SlackSpace(org_id=org, slack_space_id=space) for org, space in ((2, 1), (1, 1), (3, 2))])
        session.add_all(
            [
                User(id=user_id, email=f"backfill-{user_id}@example.invalid", home_region_id=home)
                for user_id, home in users.items()
            ]
        )
        session.flush()
        session.add_all(slack_users)
        session.commit()


def test_sends_only_users_without_a_home_region_and_writes_nothing_itself(isolated_postgres, api):
    _seed(isolated_postgres, users={1: None, 2: 4}, slack_users=[_slack_user(1, 1, "T2", 5)])

    update_slack_users.update_home_regions()

    assert api.sent == {1: [3]}
    with Session(isolated_postgres) as session:
        assert session.get(User, 1).home_region_id is None


def test_fallbacks_follow_the_latest_slack_account_then_the_lowest_region(isolated_postgres, api):
    _seed(
        isolated_postgres,
        users={1: None, 2: None, 3: None, 4: None, 5: None, 6: None},
        slack_users=[
            _slack_user(1, 1, "T1", 5),
            _slack_user(2, 1, "T2", 9),
            _slack_user(3, 2, "T2", None),
            _slack_user(4, 2, "T1", 1),
            # The newest account's workspace serves no region, so it adds nothing.
            _slack_user(5, 3, "T3", 9),
            _slack_user(6, 3, "T2", 1),
            # Updated at the same moment: the lowest record ID wins, whatever order they were stored in.
            _slack_user(8, 5, "T1", 7),
            _slack_user(7, 5, "T2", 7),
            # Two accounts in one workspace send its regions once.
            _slack_user(9, 6, "T2", 9),
            _slack_user(10, 6, "T2", 1),
        ],
    )

    update_slack_users.update_home_regions()

    assert api.sent == {1: [3, 1, 2], 2: [1, 2, 3], 3: [3], 4: [], 5: [3, 1, 2], 6: [3]}


def test_sends_no_more_fallbacks_than_the_api_accepts(isolated_postgres, api, monkeypatch):
    monkeypatch.setattr(update_slack_users, "HOME_REGION_MAX_FALLBACKS", 2)
    _seed(
        isolated_postgres,
        users={1: None},
        slack_users=[_slack_user(1, 1, "T1", 5), _slack_user(2, 1, "T2", 1)],
    )

    update_slack_users.update_home_regions()

    assert api.sent == {1: [1, 2]}


def test_sends_at_most_20_fallbacks_by_default(isolated_postgres, api):
    _seed(isolated_postgres, users={1: None}, slack_users=[_slack_user(1, 1, "T3", 5)])
    with Session(isolated_postgres) as session:
        session.add_all(
            [Org(id=i, name=f"Synthetic region {i}", org_type=Org_Type.region, is_active=True) for i in range(101, 122)]
        )
        session.flush()
        session.add_all([Org_x_SlackSpace(org_id=i, slack_space_id=3) for i in range(101, 122)])
        session.commit()

    update_slack_users.update_home_regions()

    assert api.sent == {1: list(range(101, 121))}


def test_a_workspace_link_to_an_org_that_is_not_a_region_takes_no_fallback_slot(isolated_postgres, api, monkeypatch):
    monkeypatch.setattr(update_slack_users, "HOME_REGION_MAX_FALLBACKS", 1)
    _seed(
        isolated_postgres,
        users={1: None, 2: None},
        slack_users=[_slack_user(1, 1, "T1", 5), _slack_user(2, 2, "T3", 5)],
    )
    with Session(isolated_postgres) as session:
        session.get(Org, 1).org_type = Org_Type.area
        session.add(Org_x_SlackSpace(org_id=1, slack_space_id=3))
        session.commit()

    update_slack_users.update_home_regions()

    assert api.sent == {1: [2], 2: []}


def test_makes_no_call_when_everyone_has_a_home_region(isolated_postgres, api):
    _seed(isolated_postgres, users={1: 4})

    update_slack_users.update_home_regions()

    assert api.batches == []


def test_a_failed_batch_does_not_stop_the_rest_and_fails_the_job(isolated_postgres, api, monkeypatch, caplog):
    caplog.set_level("INFO")
    monkeypatch.setattr(update_slack_users, "HOME_REGION_BATCH_SIZE", 2)
    _seed(isolated_postgres, users=dict.fromkeys(range(1, 7)))
    api.failures = {0: F3ApiError(500, "secret response detail"), 1: F3ApiError(0, "secret network detail")}

    with pytest.raises(RuntimeError, match=r"^Home-region backfill failed for 2 of 3 batches$"):
        update_slack_users.update_home_regions()

    assert [[user["userId"] for user in batch] for batch in api.batches] == [[1, 2], [3, 4], [5, 6]]
    failures = [r.json_fields for r in caplog.records if r.levelname == "ERROR"]
    assert failures == [
        {
            "event": "slack.home_region.refresh_failed",
            "error_type": "F3ApiError",
            "status": status,
            "first_user_id": first,
            "last_user_id": last,
        }
        for status, first, last in (("500", 1, 2), ("0", 3, 4))
    ]
    summary = [r.json_fields for r in caplog.records if "summary" in getattr(r, "json_fields", {}).get("event", "")]
    assert summary == [
        {
            "event": "slack.home_region.refresh_summary",
            "candidates": 6,
            "assigned": 1,
            "ineligible_fallbacks": 1,
            "unauthorized_regions": 1,
        }
    ]
    assert "secret" not in caplog.text


def test_batches_stay_within_the_api_limit(isolated_postgres, api):
    _seed(isolated_postgres, users=dict.fromkeys(range(1, 502)))

    update_slack_users.update_home_regions()

    assert [len(batch) for batch in api.batches] == [500, 1]
