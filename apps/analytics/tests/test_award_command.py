from __future__ import annotations

import json
import sys
from datetime import date, datetime, timedelta, timezone

import pytest
from achievement_data import OTHER_AO_ID, PAX, Q, add_event, source_database
from test_f3_api import api  # noqa: F401 - a fixture
from test_publication import Blob, Storage, Stored, reset, settings

from analytics import cli, pipeline

# 1:30 AM on March 1 in UTC is still February 28 in US Central time.
NOW = datetime(2026, 3, 1, 1, 30, tzinfo=timezone.utc)
FEBRUARY, JANUARY, DECEMBER = "2026-02-01", "2026-01-01", "2025-12-01"


def rule(achievement_id, **changes):
    return {
        "id": achievement_id,
        "name": "Private Achievement",
        "autoCadence": "monthly",
        "autoThresholdType": "posts",
        "autoThreshold": 1,
        "autoFilters": {},
    } | changes


def saved(*user_ids):
    return (200, {"awardedUserIds": list(user_ids), "alreadyAwardedUserIds": [], "skippedUserIds": []})


@pytest.fixture
def publish(tmp_path, monkeypatch):
    """Publish a release with the real pipeline: the datasets' SQL, manifests and pointer, in a fake bucket."""
    reset()
    etl_settings = settings(tmp_path)
    monkeypatch.setattr(pipeline, "attach_postgres", lambda *_args: None)

    def run(add_events, created_at=NOW):
        def connect(_settings):
            db = source_database()
            add_events(db)
            return db

        pipeline.run(etl_settings, Storage(), connection_factory=connect, now=lambda: created_at, product="analytics")

    return run


@pytest.fixture
def award(api, monkeypatch, capsys):  # noqa: F811
    """Run the command; returns its exit code and its log records."""
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "local")
    monkeypatch.setenv("F3_API_BASE_URL", api.url)
    monkeypatch.setenv("F3_API_KEY", "test-key")
    monkeypatch.setattr(cli, "_storage_client", Storage)
    monkeypatch.setattr(cli, "utc_now", lambda: NOW)

    def run(*arguments):
        capsys.readouterr()
        monkeypatch.setattr(sys, "argv", ["analytics-etl", "award-achievements", *arguments])
        code = cli.main()
        output = capsys.readouterr()
        text = output.out + output.err
        assert "Private" not in text and "test-key" not in text
        return code, [json.loads(line) for line in text.splitlines()]

    return run


def posts(api):  # noqa: F811
    """What was sent to save awards: (achievement path, user ids, date, source)."""
    return [
        (path, body["userIds"], body["earnedOn"], body["source"])
        for method, path, _, body in api.requests
        if method == "POST"
    ]


def contexts(records, event):
    return [record["context"] for record in records if record["event"] == event]


PATH_7, PATH_8, PATH_9 = (f"/v1/achievement/id/{id}/award-bulk" for id in (7, 8, 9))


def winter_events(db):
    add_event(db, 1, date(2025, 12, 31), {PAX: "pax"})
    add_event(db, 2, date(2026, 1, 24), {PAX: "pax", Q: "q"})
    add_event(db, 3, date(2026, 2, 28), {Q: "q"})
    # March has started in UTC but not in US Central time.
    add_event(db, 4, date(2026, 3, 1), {PAX: "pax"})


def test_current_and_recently_ended_periods_are_awarded(api, publish, award):  # noqa: F811
    publish(winter_events)
    api.responses = [(200, {"achievements": [rule(7)]}), saved(PAX, Q), saved(Q)]

    code, records = award()

    assert code == 0
    # December ended more than 35 days before February 28.
    assert posts(api) == [(PATH_7, [PAX, Q], JANUARY, "auto"), (PATH_7, [Q], FEBRUARY, "auto")]
    assert contexts(records, "analytics.achievements.achievement_completed") == [
        {
            "achievement_id": 7,
            "met_count": 3,
            "awarded_count": 3,
            "already_awarded_count": 0,
            "skipped_count": 0,
            "periods": [{"earned_on": JANUARY, "met_count": 2}, {"earned_on": FEBRUARY, "met_count": 1}],
        }
    ]


@pytest.mark.parametrize(("day", "is_awarded"), [(1, True), (2, False)])
def test_a_week_is_rechecked_until_35_days_after_it_ends(api, publish, award, monkeypatch, day, is_awarded):  # noqa: F811
    # The week ends on Sunday January 25, which is 35 days before March 1.
    now = datetime(2026, 3, day, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(cli, "utc_now", lambda: now)
    publish(lambda db: add_event(db, 1, date(2026, 1, 24), {PAX: "pax"}), now)
    api.responses = [(200, {"achievements": [rule(7, autoCadence="weekly")]}), saved(PAX)]

    assert award()[0] == 0
    assert posts(api) == ([(PATH_7, [PAX], "2026-01-19", "auto")] if is_awarded else [])


def test_a_late_backblast_for_the_week_across_new_year_is_awarded(api, publish, award, monkeypatch):  # noqa: F811
    now = datetime(2027, 1, 20, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(cli, "utc_now", lambda: now)

    def events(db):
        add_event(db, 1, date(2026, 12, 30), {PAX: "pax"})
        add_event(db, 2, date(2027, 1, 2), {PAX: "pax"})

    publish(events, now)
    api.responses = [(200, {"achievements": [rule(7, autoCadence="weekly", autoThreshold=2)]}), saved(PAX)]

    assert award()[0] == 0
    assert posts(api) == [(PATH_7, [PAX], "2026-12-28", "auto")]


def test_lifetime_awards_are_dated_today(api, publish, award):  # noqa: F811
    publish(winter_events)
    api.responses = [(200, {"achievements": [rule(7, autoCadence="lifetime", autoThreshold=2)]}), saved(PAX, Q)]

    assert award()[0] == 0
    assert posts(api) == [(PATH_7, [PAX, Q], "2026-02-28", "auto")]


def test_from_reaches_back_to_an_earlier_period_as_a_backfill(api, publish, award):  # noqa: F811
    publish(winter_events)
    api.responses = [(200, {"achievements": [rule(7)]}), saved(PAX), saved(PAX, Q), saved(Q)]

    assert award("--from", "2025-12-31", "--source", "backfill")[0] == 0
    assert posts(api) == [
        (PATH_7, [PAX], DECEMBER, "backfill"),
        (PATH_7, [PAX, Q], JANUARY, "backfill"),
        (PATH_7, [Q], FEBRUARY, "backfill"),
    ]


def test_a_dry_run_reports_who_met_each_rule_and_saves_nothing(api, publish, award):  # noqa: F811
    publish(winter_events)
    api.responses = [(200, {"achievements": [rule(7)]})]

    code, records = award("--dry-run", "--from", "2025-12-01")

    assert code == 0
    assert posts(api) == []
    (started,) = contexts(records, "analytics.achievements.started")
    assert started["dry_run"] is True
    (completed,) = contexts(records, "analytics.achievements.achievement_completed")
    assert completed == {
        "achievement_id": 7,
        "met_count": 4,
        "periods": [
            {"earned_on": DECEMBER, "met_count": 1},
            {"earned_on": JANUARY, "met_count": 2},
            {"earned_on": FEBRUARY, "met_count": 1},
        ],
    }


def test_one_achievement_can_be_awarded_alone(api, publish, award):  # noqa: F811
    publish(winter_events)
    api.responses = [(200, {"achievements": [rule(7), rule(8, autoThresholdType="qs")]}), saved(Q), saved(Q)]

    code, records = award("--achievement-id", "8")

    assert code == 0
    assert posts(api) == [(PATH_8, [Q], JANUARY, "auto"), (PATH_8, [Q], FEBRUARY, "auto")]
    (started,) = contexts(records, "analytics.achievements.started")
    assert started["achievement_id"] == 8


def test_a_retried_call_is_logged(api, publish, award, monkeypatch):  # noqa: F811
    monkeypatch.setattr("analytics.f3_api._RETRY_WAITS_SECONDS", (0,))
    publish(winter_events)
    api.responses = [(503, {"message": "Private detail"}), (200, {"achievements": []})]

    code, records = award()

    assert code == 0
    assert contexts(records, "analytics.achievements.api_retried") == [
        {"reason": "http_error", "status": 503, "wait_seconds": 0}
    ]


def test_an_achievement_that_is_not_listed_fails_the_run(api, publish, award):  # noqa: F811
    publish(winter_events)
    api.responses = [(200, {"achievements": [rule(7)]})]

    code, records = award("--achievement-id", "99")

    assert code == 1
    assert posts(api) == []
    assert contexts(records, "analytics.achievements.achievement_not_listed") == [{"achievement_id": 99}]


def test_users_are_sent_in_batches_of_500(api, publish, award):  # noqa: F811
    user_ids = list(range(1000, 1501))
    publish(lambda db: add_event(db, 1, date(2026, 2, 2), dict.fromkeys(user_ids, "pax")))
    api.responses = [
        (200, {"achievements": [rule(7)]}),
        (200, {"awardedUserIds": user_ids[:498], "alreadyAwardedUserIds": [1498], "skippedUserIds": [1499]}),
        saved(1500),
    ]

    code, records = award()

    assert code == 0
    assert [ids for _, ids, _, _ in posts(api)] == [user_ids[:500], [1500]]
    (completed,) = contexts(records, "analytics.achievements.achievement_completed")
    assert {key: value for key, value in completed.items() if key != "periods"} == {
        "achievement_id": 7,
        "met_count": 501,
        "awarded_count": 499,
        "already_awarded_count": 1,
        "skipped_count": 1,
    }


def test_a_failed_achievement_does_not_stop_the_others_but_fails_the_run(api, publish, award):  # noqa: F811
    publish(winter_events)
    api.responses = [
        (
            200,
            {
                "achievements": [
                    # The id is too large for the datasets' integer columns, so the query itself fails.
                    rule(5, autoFilters={"include": [{"event_type_id": [2**40]}]}),
                    rule(6, autoCadence=None),
                    rule(7),
                    rule(8),
                    rule(9, autoThresholdType="qs"),
                ]
            },
        ),
        # 7: saves January, then February is refused.
        (200, {"awardedUserIds": [PAX], "alreadyAwardedUserIds": [Q], "skippedUserIds": []}),
        (400, {"message": "Private detail"}),
        # 8 and 9 are awarded in full.
        *(saved(Q),) * 4,
    ]

    code, records = award()

    assert code == 1
    assert [path for path, *_ in posts(api)] == [PATH_7, PATH_7, PATH_8, PATH_8, PATH_9, PATH_9]
    not_sent = {"earned_on": None, "awarded_count": 0, "already_awarded_count": 0, "skipped_count": 0}
    assert contexts(records, "analytics.achievements.achievement_failed") == [
        {"achievement_id": 5, "reason": "query_failed", "status": None} | not_sent,
        {"achievement_id": 6, "reason": "unsupported_cadence", "status": None} | not_sent,
        {
            "achievement_id": 7,
            "reason": "http_error",
            "status": 400,
            "earned_on": FEBRUARY,
            "awarded_count": 1,
            "already_awarded_count": 1,
            "skipped_count": 0,
        },
    ]
    (finished,) = contexts(records, "analytics.achievements.finished")
    assert (finished["achievement_count"], finished["failed_count"]) == (5, 3)


def test_a_stale_release_awards_nothing(api, publish, award):  # noqa: F811
    publish(winter_events, NOW - timedelta(hours=36, seconds=1))

    code, records = award()

    assert code == 1
    assert api.requests == []
    assert contexts(records, "analytics.achievements.release_refused") == [{"reason": "release_too_old"}]


def change_dataset(name):
    Blob.objects[name] = Stored(Blob.objects[name].content, Blob.objects[name].generation + 1000)


def break_pointer(_name):
    Blob.objects["analytics/current.json"] = Stored(b"{", 1)


@pytest.mark.parametrize(
    ("damage", "reason", "error_type"),
    [
        (break_pointer, "release_invalid", "JSONDecodeError"),
        (change_dataset, "release_invalid", "ValueError"),
        (lambda name: Blob.objects.pop(name), "release_unavailable", "NotFound"),
    ],
)
def test_a_release_that_cannot_be_read_awards_nothing(api, publish, award, damage, reason, error_type):  # noqa: F811
    publish(winter_events)
    damage(next(name for name in Blob.objects if "/event_info/partitions/" in name))

    code, records = award()

    assert code == 1
    assert api.requests == []
    (refused,) = [record for record in records if record["event"] == "analytics.achievements.release_refused"]
    assert (refused["context"], refused["error"]["type"]) == ({"reason": reason}, error_type)


def test_a_release_at_the_age_limit_is_used(api, publish, award):  # noqa: F811
    publish(winter_events, NOW - timedelta(hours=36))
    api.responses = [(200, {"achievements": []})]

    assert award()[0] == 0


def test_a_refused_key_fails_the_run(api, publish, award):  # noqa: F811
    publish(winter_events)
    api.responses = [(401, {})]

    code, records = award()

    assert code == 1
    assert contexts(records, "analytics.achievements.rules_unavailable") == [{"reason": "http_error", "status": 401}]


@pytest.mark.parametrize(
    "arguments",
    [
        # Awards saved as `auto` can be announced, so reaching back must say which source it means.
        ("--from", "2026-01-01"),
        ("--from", "2026-03-01", "--source", "backfill"),
        ("--from", "2000-12-31", "--source", "backfill"),
        ("--from", "January", "--dry-run"),
        ("--source", "manual"),
        ("--achievement-id", "0"),
    ],
)
def test_unusable_options_are_refused_before_anything_is_read(api, award, arguments):  # noqa: F811
    with pytest.raises(SystemExit) as raised:
        award(*arguments)
    assert raised.value.code == 2
    assert api.requests == []


@pytest.mark.parametrize(
    "environment",
    [
        {"F3_API_KEY": ""},
        {"F3_API_KEY": "two\nlines"},
        {"F3_API_BASE_URL": ""},
        {"F3_API_BASE_URL": "https://api.f3nation.com"},
        {"F3_API_BASE_URL": "http://localhost.example.com"},
        {"ANALYTICS_ENVIRONMENT": "nonprod", "F3_API_BASE_URL": "https://api.f3nation.com"},
        {"ANALYTICS_ENVIRONMENT": "production", "F3_API_BASE_URL": "https://staging.api.f3nation.com"},
        {"ANALYTICS_ENVIRONMENT": "elsewhere"},
    ],
)
def test_settings_that_could_reach_the_wrong_api_are_refused(api, publish, award, monkeypatch, environment):  # noqa: F811
    publish(winter_events)
    for name, value in environment.items():
        monkeypatch.setenv(name, value)

    code, records = award()

    assert code == 1
    assert [record["error"]["type"] for record in records] == ["SettingsError"]
    assert api.requests == []


@pytest.mark.parametrize(
    ("environment", "url", "bucket"),
    [
        ("nonprod", "https://staging.api.f3nation.com", "f3-analytics-nonprod"),
        ("production", "https://api.f3nation.com", "f3-analytics"),
    ],
)
def test_a_deployed_environment_reads_and_writes_only_its_own_services(environment, url, bucket):
    from analytics.publication import GcsPublisher
    from analytics.settings import AwardSettings

    class Client:
        def bucket(self, name):
            return name

    award_settings = AwardSettings.from_env({"ANALYTICS_ENVIRONMENT": environment, "F3_API_KEY": "key"})

    assert award_settings.api_base_url == url
    assert GcsPublisher(Client(), award_settings, product="analytics").bucket_name == bucket


def test_the_command_changes_nothing_in_the_bucket(api, publish, award):  # noqa: F811
    publish(winter_events)
    before = {name: stored.generation for name, stored in Blob.objects.items()}
    api.responses = [(200, {"achievements": [rule(7, autoFilters={"include": [{"ao_org_id": OTHER_AO_ID}]})]})]

    assert award()[0] == 0
    assert {name: stored.generation for name, stored in Blob.objects.items()} == before
    assert posts(api) == []
