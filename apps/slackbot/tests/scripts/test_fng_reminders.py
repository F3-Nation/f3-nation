import json
import os
import sys
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import ANY, MagicMock, call

import pytest
import pytz
from sqlalchemy.exc import NoResultFound

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from infrastructure.api_client.exceptions import F3ApiAuthError, F3ApiError, F3ApiNotFoundError
from scripts import fng_reminders

NOW = pytz.timezone("US/Central").localize(datetime(2026, 10, 26, 17, 0))
INVITE_LINK = "https://join.slack.com/t/f3boone/shared_invite/abc"


def fng_created_days_ago(days, **overrides):
    created = NOW.astimezone(pytz.utc).replace(tzinfo=None) - timedelta(days=days)
    fields = {"id": 42, "first_name": "John", "last_name": "Smith", "f3_name": "Chip", "created": created}
    fields.update(phone="828-555-0100", email="john@example.com")
    fields.update({"meta": {"battle_buddy": 7}}, **overrides)
    return SimpleNamespace(**fields)


def space(team_id="T1", **settings):
    return SimpleNamespace(
        team_id=team_id,
        settings={"team_id": team_id, "bot_token": "xoxb", "downrange_invite_link": INVITE_LINK, **settings},
    )


ONE_FNG = "0 region(s) and 1 FNG(s)"
ONE_REGION = "1 region(s) and 0 FNG(s)"
CLAIM = "/v1/reminder/fng_followup/claim"
RELEASE = "/v1/reminder/fng_followup/release"
NOT_FOUND = F3ApiNotFoundError(404, json.dumps({"code": "NOT_FOUND", "message": "User not found"}))


def reminder(*contact_ids, step=1, days=3):
    """What the API returns for a claim. Claim ids differ from user ids, so a test fails if the two are mixed up."""
    return {
        "step": step,
        "isLast": step == 3,
        "daysSinceAdded": days,
        "claims": [{"id": 1000 + contact_id, "userId": contact_id} for contact_id in contact_ids],
    }


def run(
    monkeypatch,
    fngs,
    claimed=None,
    release_error=None,
    joined=False,
    force=False,
    now=NOW,
    delivered=(7,),
    spaces=None,
    dm_side_effect=None,
    fails=None,
    current=None,
    **settings,
):
    """Runs the job. ``claimed`` is the API's answer to each claim in turn, or one answer for all of them. ``fails`` is
    the failure the job must report at the end; without it, the job must report none. ``current`` is
    the FNGs by id as saved now, when that differs from what the job read at the start."""

    class FakeDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz) if tz else now.replace(tzinfo=None)

    spaces = spaces or [space(**settings)]
    monkeypatch.setattr(fng_reminders, "datetime", FakeDatetime)
    monkeypatch.setattr(
        fng_reminders.DbManager,
        "find_join_records2",
        MagicMock(return_value=[(s, SimpleNamespace(org_id=8)) for s in spaces]),
    )
    monkeypatch.setattr(fng_reminders.DbManager, "find_records", MagicMock(return_value=fngs))
    monkeypatch.setattr(
        fng_reminders.DbManager, "update_record", MagicMock(side_effect=AssertionError("wrote to users"))
    )

    saved = {fng.id: fng for fng in fngs} if current is None else current

    def find_first(model, filters):
        if model is fng_reminders.SlackUser:
            return SimpleNamespace() if joined else None
        (by_id,) = filters
        return saved.get(by_id.right.value)

    monkeypatch.setattr(fng_reminders.DbManager, "find_first_record", MagicMock(side_effect=find_first))
    # Like the real one, which raises for a missing row.
    monkeypatch.setattr(fng_reminders.DbManager, "get", MagicMock(side_effect=NoResultFound))

    def next_outcome(outcomes):
        outcome = outcomes.pop(0) if isinstance(outcomes, list) else outcomes
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    def post(path, json):
        if path == CLAIM:
            return {"reminder": next_outcome(claimed)}
        assert path == RELEASE
        if release_error:
            raise release_error
        return {"releasedClaimIds": json["claimIds"]}

    def send(*args, contact_ids):
        outcome = next_outcome(dm_side_effect)
        return [contact_id for contact_id in contact_ids if contact_id in delivered] if outcome is None else outcome

    api = MagicMock()
    api.post.side_effect = post
    monkeypatch.setattr(fng_reminders, "get_f3_api_client", lambda: api)
    dm = MagicMock(side_effect=send)
    dm.api = api
    monkeypatch.setattr(fng_reminders, "dm_fng_contacts", dm)
    monkeypatch.setattr(fng_reminders, "slack_client_for_team", MagicMock())
    monkeypatch.setattr(fng_reminders, "logger", MagicMock())
    if fails is None:
        fng_reminders.send_fng_reminders(force=force)
    else:
        with pytest.raises(RuntimeError) as raised:
            fng_reminders.send_fng_reminders(force=force)
        assert str(raised.value) == f"FNG reminders failed for {fails}"
    return dm


def released(dm):
    """The claim ids handed back, one list per release call."""
    return [c.kwargs["json"]["claimIds"] for c in dm.api.post.call_args_list if c.args[0] == RELEASE]


def contacted(dm):
    return [c.kwargs["contact_ids"] for c in dm.call_args_list]


def logged(level):
    return [c.kwargs["extra"]["json_fields"] for c in getattr(fng_reminders.logger, level).call_args_list]


def test_reminder_is_claimed_then_sent(monkeypatch):
    dm = run(monkeypatch, [fng_created_days_ago(3)], reminder(7, days=6))

    # The bot sends the region's interval and leaves everything else about who is due to the API.
    assert dm.api.post.call_args_list == [call(CLAIM, json={"subjectId": 42, "intervalDays": 3})]
    assert contacted(dm) == [[7]]
    text = dm.call_args.args[3]
    assert "*Chip (John S.)* hasn't joined Slack with the email from /fng yet, 6 days later." in text
    assert INVITE_LINK in text and "last reminder" not in text
    assert "A text or call from you might help: 828-555-0100 · john@example.com." in text
    fng_reminders.logger.warning.assert_not_called()
    fng_reminders.logger.error.assert_not_called()


def test_reminder_without_contact_details_leaves_them_out(monkeypatch):
    text = run(monkeypatch, [fng_created_days_ago(3, phone=None, email=None)], reminder(7)).call_args.args[3]
    assert "A text from you might help. Here's the invite link" in text


def test_last_reminder_says_so(monkeypatch):
    text = run(monkeypatch, [fng_created_days_ago(9)], reminder(7, step=3)).call_args.args[3]
    assert "This is the last reminder." in text


def test_reminder_uses_a_profile_edit_made_after_the_job_started(monkeypatch):
    edited = fng_created_days_ago(3, f3_name="Edited", phone="828-555-0199")

    text = run(monkeypatch, [fng_created_days_ago(3)], reminder(7), current={42: edited}).call_args.args[3]

    assert text.startswith("*Edited (John S.)*") and "828-555-0199" in text


def test_fng_deleted_after_the_claim_is_skipped(monkeypatch):
    run(monkeypatch, [fng_created_days_ago(3)], reminder(7), current={}).assert_not_called()


def test_nothing_is_sent_when_nothing_is_due(monkeypatch):
    dm = run(monkeypatch, [fng_created_days_ago(3)], claimed=None)

    dm.assert_not_called()
    assert released(dm) == []


def test_undelivered_reminder_is_handed_back(monkeypatch):
    dm = run(monkeypatch, [fng_created_days_ago(3)], reminder(7, 9, step=2), delivered=())

    assert dm.api.post.call_args == call(RELEASE, json={"subjectId": 42, "claimIds": [1007, 1009]})
    assert logged("warning") == [
        {"event": "fng.reminder_undeliverable", "team_id": "T1", "user_id": 42, "due": 2},
    ]


def test_only_the_contact_whose_dm_failed_is_handed_back(monkeypatch):
    dm = run(monkeypatch, [fng_created_days_ago(3)], reminder(7, 9), delivered=(9,))

    assert contacted(dm) == [[7], [9]]
    assert released(dm) == [[1007]]
    fng_reminders.logger.warning.assert_not_called()


@pytest.mark.parametrize(
    "dms, sent_to, handed_back",
    [
        ([TimeoutError("read timed out")], [[7]], [[1009]]),
        # 7 got it and 9 was in flight: losing 9's reminder beats repeating 7's.
        ([[7], TimeoutError("read timed out")], [[7], [9]], []),
        # Slack refused 7's, so he can be retried.
        ([[], TimeoutError("read timed out")], [[7], [9]], [[1007]]),
    ],
    ids=["first DM", "second DM", "second DM after a refused one"],
)
def test_send_error_keeps_only_the_claims_that_may_have_been_delivered(monkeypatch, dms, sent_to, handed_back):
    dm = run(monkeypatch, [fng_created_days_ago(3)], reminder(7, 9), dm_side_effect=dms, fails=ONE_FNG)

    assert contacted(dm) == sent_to
    assert released(dm) == handed_back
    (error,) = logged("error")
    assert (error["event"], error["error_type"]) == ("fng.reminder_failed", "TimeoutError")


def test_error_before_sending_hands_back_everyone(monkeypatch):
    monkeypatch.setattr(fng_reminders, "fng_display_name", MagicMock(side_effect=ValueError))

    dm = run(monkeypatch, [fng_created_days_ago(3)], reminder(7, 9), fails=ONE_FNG)

    dm.assert_not_called()
    assert released(dm) == [[1007, 1009]]


@pytest.mark.parametrize(
    "dm_error, claim_ids",
    [(None, [1007, 1009]), (RuntimeError("slack timeout"), [1009])],
    ids=["undelivered", "send raised"],
)
def test_failed_hand_back_is_logged_without_hiding_the_send_error(monkeypatch, dm_error, claim_ids):
    run(
        monkeypatch,
        [fng_created_days_ago(3)],
        reminder(7, 9),
        delivered=(),
        dm_side_effect=dm_error,
        release_error=F3ApiError(409, "{}"),
        fails=ONE_FNG,
    )

    errors = logged("error")
    assert errors[0] == {
        "event": "fng.reminder_hand_back_failed",
        "team_id": "T1",
        "user_id": 42,
        "claim_ids": claim_ids,
        "error_type": "F3ApiError",
        "status": 409,
        "error_stack": ANY,
    }
    assert [e["error_type"] for e in errors[1:]] == (["RuntimeError"] if dm_error else [])
    # The contacts stay counted as reminded, so saying the next run will retry them would be wrong.
    fng_reminders.logger.warning.assert_not_called()


def test_deleted_fng_is_skipped(monkeypatch):
    dm = run(monkeypatch, [fng_created_days_ago(3)], claimed=NOT_FOUND)

    dm.assert_not_called()
    fng_reminders.logger.error.assert_not_called()


def test_fng_deleted_while_his_reminder_is_sent_is_not_an_error(monkeypatch):
    run(monkeypatch, [fng_created_days_ago(3)], reminder(7), delivered=(), release_error=NOT_FOUND)

    fng_reminders.logger.error.assert_not_called()


@pytest.mark.parametrize(
    "error",
    [
        F3ApiError(409, json.dumps({"code": "CONFLICT", "message": "try again"})),
        F3ApiAuthError(403, "{}"),
        F3ApiNotFoundError(404, "404 Not Found"),
        F3ApiError(0, "network"),
    ],
    ids=["conflict", "forbidden", "missing route", "network"],
)
def test_failed_claim_sends_nothing_and_does_not_stop_the_next_fng(monkeypatch, error):
    fngs = [fng_created_days_ago(3), fng_created_days_ago(3, id=43)]

    dm = run(monkeypatch, fngs, claimed=[error, reminder(7)], fails=ONE_FNG)

    assert [c.args[2].id for c in dm.call_args_list] == [43]
    (logged_error,) = logged("error")
    assert (logged_error["event"], logged_error["user_id"]) == ("fng.reminder_failed", 42)
    assert logged_error["status"] == error.status_code


def test_a_failing_send_does_not_stop_the_next_fng(monkeypatch):
    fngs = [fng_created_days_ago(3), fng_created_days_ago(3, id=43)]

    dm = run(monkeypatch, fngs, reminder(7), dm_side_effect=[RuntimeError("slack timeout"), [7]], fails=ONE_FNG)

    assert [c.args[2].id for c in dm.call_args_list] == [42, 43]


def test_region_frequency_is_used(monkeypatch):
    dm = run(monkeypatch, [fng_created_days_ago(7)], reminder(7), fng_reminder_days=7)

    assert dm.api.post.call_args_list[0].kwargs["json"]["intervalDays"] == 7


def test_off_claims_nothing(monkeypatch):
    dm = run(monkeypatch, [fng_created_days_ago(3)], reminder(7), fng_reminder_days=0)

    dm.api.post.assert_not_called()
    dm.assert_not_called()


@pytest.mark.parametrize(
    "created, included",
    [
        # Every 3 days on Oct 26: first due for anyone created Oct 23, and the third retried through day 16, Oct 10.
        ((24, 0, 0), False),
        ((23, 23, 59), True),
        ((10, 0, 0), True),
        ((9, 23, 59), False),
    ],
)
def test_looks_for_fngs_from_the_first_due_day_through_the_last_catch_up_day(monkeypatch, created, included):
    day, hour, minute = created
    central = pytz.timezone("US/Central")
    created_utc = central.localize(datetime(2026, 10, day, hour, minute)).astimezone(pytz.utc).replace(tzinfo=None)

    run(monkeypatch, [])

    _, oldest, newest = fng_reminders.DbManager.find_records.call_args.kwargs["filters"]
    assert (oldest.operator(created_utc, oldest.right.value) and newest.operator(created_utc, newest.right.value)) is (
        included
    )


def test_first_due_day_is_a_central_day_across_a_dst_change(monkeypatch):
    # Created 23:30 CST the night before DST starts; the run's CDT offset would put him a day later.
    central = pytz.timezone("US/Central")
    created = central.localize(datetime(2026, 3, 7, 23, 30)).astimezone(pytz.utc).replace(tzinfo=None)

    run(monkeypatch, [], now=central.localize(datetime(2026, 3, 10, 17, 0)))

    _, _, newest = fng_reminders.DbManager.find_records.call_args.kwargs["filters"]
    assert created < newest.right.value


def test_no_reminder_is_claimed_once_he_joined(monkeypatch):
    dm = run(monkeypatch, [fng_created_days_ago(3)], reminder(7), joined=True)

    dm.api.post.assert_not_called()
    dm.assert_not_called()


def test_joined_means_a_slack_user_in_this_workspace(monkeypatch):
    run(monkeypatch, [fng_created_days_ago(3)], reminder(7))

    model, filters = (c := fng_reminders.DbManager.find_first_record.call_args_list[0]).args[0], c.kwargs["filters"]
    assert model is fng_reminders.SlackUser
    assert [f.right.value for f in filters] == [42, "T1"]


def test_a_failing_region_does_not_stop_the_next_one(monkeypatch):
    broken = SimpleNamespace(team_id="T0", settings={"not_a_team_id": "T0"})

    dm = run(monkeypatch, [fng_created_days_ago(3)], reminder(7), spaces=[broken, space()], fails=ONE_REGION)

    dm.assert_called_once()
    assert dm.call_args.args[1] == "T1"
    assert logged("error")[0]["event"] == "fng.reminders_region_failed"


def test_users_not_added_with_fng_are_ignored(monkeypatch):
    dm = run(monkeypatch, [fng_created_days_ago(3, meta=None)], reminder(7))

    dm.api.post.assert_not_called()
    dm.assert_not_called()


def test_runs_only_at_the_reminder_hour_unless_forced(monkeypatch):
    morning = NOW.replace(hour=9)
    run(monkeypatch, [fng_created_days_ago(3)], reminder(7), now=morning).assert_not_called()
    assert run(monkeypatch, [fng_created_days_ago(3)], reminder(7), now=morning, force=True).called


def test_without_invite_link_the_reminder_still_goes_out(monkeypatch):
    text = run(monkeypatch, [fng_created_days_ago(3)], reminder(7), downrange_invite_link=None).call_args.args[3]
    assert text.endswith("might help: 828-555-0100 · john@example.com.")


def test_reminder_sends_only_the_url_from_a_saved_share_message(monkeypatch):
    saved = f"Join me on Slack -- sign up here, from any device: {INVITE_LINK}"
    text = run(monkeypatch, [fng_created_days_ago(3)], reminder(7), downrange_invite_link=saved).call_args.args[3]
    assert text.endswith(f"Here's the invite link to send him: {INVITE_LINK}")


def test_reminder_leaves_out_a_saved_link_with_no_url(monkeypatch):
    fngs = [fng_created_days_ago(3)]
    text = run(monkeypatch, fngs, reminder(7), downrange_invite_link="Join me on Slack").call_args.args[3]
    assert "invite link" not in text


@pytest.mark.parametrize("failing", ["region", "fng"])
def test_failure_logs_carry_no_traceback(monkeypatch, failing):
    # A traceback renders the exception message, and a Postgres IntegrityError's names the email.
    error = RuntimeError("Key (email)=(john@example.com) already exists")
    if failing == "region":
        monkeypatch.setattr(fng_reminders, "_remind_space", MagicMock(side_effect=error))
        run(monkeypatch, [], fails=ONE_REGION)
    else:
        run(monkeypatch, [fng_created_days_ago(3)], reminder(7), dm_side_effect=error, fails=ONE_FNG)

    logged_call = fng_reminders.logger.error.call_args
    assert "exc_info" not in logged_call.kwargs and "john@example.com" not in repr(logged_call)
    assert "fng_reminders.py:" in logged_call.kwargs["extra"]["json_fields"]["error_stack"]
