"""Which lineups the hourly job posts, and what each covers, for regions sending one lineup per AO."""

from datetime import date, datetime, timedelta
from types import SimpleNamespace

import pytest
import pytz
from f3_data_models.models import Org, Series_Exception, SlackSpace

from scripts import q_lineups

CST = pytz.timezone("US/Central")
REGION_ID = 1
# Saturday 2026-11-28; next week runs Monday 11-30 to Sunday 12-06.
SATURDAY_5PM = CST.localize(datetime(2026, 11, 28, 17))
NEXT_MONDAY = date(2026, 11, 30)


def _region_settings(**overrides):
    settings = {
        "team_id": "T1",
        "org_id": REGION_ID,
        "send_q_lineups": True,
        "send_q_lineups_method": "yes_per_ao",
        "send_q_lineups_day": 5,
        "send_q_lineups_hour_cst": 17,
    }
    settings.update(overrides)
    return settings


def _ao(ao_id, q_lineup=None):
    meta = {"slack_channel_id": f"C{ao_id}"}
    if q_lineup is not None:
        meta["q_lineup"] = q_lineup
    return SimpleNamespace(id=ao_id, name=f"AO {ao_id}", parent_id=REGION_ID, meta=meta, is_active=True)


def _event(ao, event_id, start_date, q_name="Synthetic Q", closed=False, q_user_id=None):
    return SimpleNamespace(
        event=SimpleNamespace(
            id=event_id,
            start_date=start_date,
            start_time="0530",
            series_exception=Series_Exception.closed if closed else None,
        ),
        event_type=SimpleNamespace(name="Bootcamp"),
        org=ao,
        q_name=q_name,
        q_user_id=q_user_id if q_user_id is not None else (1 if q_name else None),
        q_avatar_url=None,
        slack_avatar_url=None,
    )


@pytest.fixture
def lineup_job(monkeypatch):
    """Runs `send_lineups` against the given settings, AOs and events; returns the lineups it posted."""

    def run(region_settings, aos, events, now=SATURDAY_5PM, force=False, region_name="Region"):
        """`region_settings` is one workspace's settings, or a list for a region linked to several."""
        region = SimpleNamespace(id=REGION_ID, name=region_name, meta={}, parent_id=None)

        class FakeDb:
            @staticmethod
            def find_records(cls, filters):
                if cls is SlackSpace:
                    spaces = region_settings if isinstance(region_settings, list) else [region_settings]
                    return [SimpleNamespace(settings=settings) for settings in spaces]
                if cls is Org:
                    return aos
                raise AssertionError(f"unexpected find_records({cls})")

            @staticmethod
            def get(cls, record_id):
                assert (cls, record_id) == (Org, REGION_ID)
                return region

        class FakeEvents:
            def __init__(self):
                self.items = []

            def pull_data(self, filters):
                self.items = list(events)

        posted = []
        run.posted = posted  # readable after a run that raises

        def record_post(org, blocks, slack_settings, week_start=None, week_end=None, **_kwargs):
            event_ids = [
                block["accessory"]["value"] for block in blocks if block.get("accessory", {}).get("type") == "button"
            ]
            posted.append(
                {
                    "org_id": org.id,
                    "week_start": week_start,
                    "week_end": week_end,
                    "header": blocks[0]["text"]["text"],
                    "open_event_ids": event_ids,
                    # send_q_lineup_message adds the calendar button block.
                    "block_count": len(blocks) + 1,
                    "text": " ".join(block.get("text", {}).get("text", "") for block in blocks),
                    "team_id": slack_settings.team_id,
                }
            )

        monkeypatch.setattr(q_lineups, "DbManager", FakeDb)
        monkeypatch.setattr(q_lineups, "PreblastList", FakeEvents)
        monkeypatch.setattr(q_lineups, "send_q_lineup_message", record_post)
        q_lineups.send_lineups(force=force, now=now)
        return posted

    return run


def test_an_ao_without_its_own_settings_posts_on_the_region_schedule_for_one_week(lineup_job):
    ao = _ao(10)
    events = [_event(ao, 1, NEXT_MONDAY), _event(ao, 2, NEXT_MONDAY + timedelta(days=7))]

    posted = lineup_job(_region_settings(), [ao], events)

    assert [(p["org_id"], p["week_start"], p["week_end"]) for p in posted] == [(10, NEXT_MONDAY, date(2026, 12, 6))]
    assert posted[0]["header"] == "*Hello HIMs of AO 10! Here is your Q lineup for the week*"


def test_an_ao_with_its_own_day_and_hour_posts_then_and_not_on_the_region_schedule(lineup_job):
    region_schedule_ao = _ao(10)
    own_schedule_ao = _ao(20, q_lineup={"send": True, "day": 0, "hour_cst": 5})
    events = [_event(region_schedule_ao, 1, NEXT_MONDAY), _event(own_schedule_ao, 2, NEXT_MONDAY)]
    aos = [region_schedule_ao, own_schedule_ao]

    on_region_schedule = lineup_job(_region_settings(), aos, events)
    # A Monday run announces the week that starts the following Monday.
    monday_5am = CST.localize(datetime(2026, 11, 23, 5))
    on_own_schedule = lineup_job(_region_settings(), aos, events, now=monday_5am)

    assert [p["org_id"] for p in on_region_schedule] == [10]
    assert [(p["org_id"], p["week_start"]) for p in on_own_schedule] == [(20, NEXT_MONDAY)]


def test_an_ao_that_turned_lineups_off_gets_none_even_when_an_admin_forces_a_run(lineup_job):
    opted_out = _ao(10, q_lineup={"send": False})
    other = _ao(20)
    events = [_event(opted_out, 1, NEXT_MONDAY), _event(other, 2, NEXT_MONDAY)]

    posted = lineup_job(
        _region_settings(), [opted_out, other], events, now=SATURDAY_5PM + timedelta(hours=3), force=True
    )

    assert [p["org_id"] for p in posted] == [20]


def test_a_region_that_does_not_send_lineups_overrules_an_ao_that_turned_them_on(lineup_job):
    ao = _ao(10, q_lineup={"send": True})

    posted = lineup_job(_region_settings(send_q_lineups=False), [ao], [_event(ao, 1, NEXT_MONDAY)])

    assert posted == []


def test_two_weeks_covers_both_weeks_and_says_so(lineup_job):
    ao = _ao(10)
    events = [
        _event(ao, 1, NEXT_MONDAY, q_name=None),
        _event(ao, 2, NEXT_MONDAY + timedelta(days=13), q_name=None),
        _event(ao, 3, NEXT_MONDAY + timedelta(days=14), q_name=None),
    ]

    posted = lineup_job(_region_settings(send_q_lineups_weeks=2), [ao], events)

    assert [(p["week_start"], p["week_end"], p["open_event_ids"]) for p in posted] == [
        (NEXT_MONDAY, date(2026, 12, 13), ["1", "2"])
    ]
    assert posted[0]["header"] == "*Hello HIMs of AO 10! Here is your Q lineup for the next two weeks*"


def test_an_ao_can_show_one_week_when_the_region_shows_two(lineup_job):
    ao = _ao(10, q_lineup={"send": True, "weeks": 1})

    posted = lineup_job(_region_settings(send_q_lineups_weeks=2), [ao], [_event(ao, 1, NEXT_MONDAY)])

    assert [p["week_end"] for p in posted] == [date(2026, 12, 6)]


def test_open_slots_only_skips_aos_whose_every_open_event_has_a_q(lineup_job):
    covered = _ao(10)
    has_open_slot = _ao(20)
    closed_only = _ao(30)
    events = [
        _event(covered, 1, NEXT_MONDAY),
        _event(has_open_slot, 2, NEXT_MONDAY),
        _event(has_open_slot, 3, NEXT_MONDAY + timedelta(days=2), q_name=None),
        _event(closed_only, 4, NEXT_MONDAY, q_name=None, closed=True),
    ]

    posted = lineup_job(
        _region_settings(send_q_lineups_unfilled_only=True), [covered, has_open_slot, closed_only], events
    )

    assert [p["org_id"] for p in posted] == [20]


def test_an_ao_can_post_every_lineup_when_the_region_posts_only_open_ones(lineup_job):
    covered = _ao(10, q_lineup={"send": True, "unfilled_only": False})

    posted = lineup_job(
        _region_settings(send_q_lineups_unfilled_only=True), [covered], [_event(covered, 1, NEXT_MONDAY)]
    )

    assert [p["org_id"] for p in posted] == [10]


def test_a_region_scheduled_for_monday_midnight_posts_then(lineup_job):
    ao = _ao(10)
    monday_midnight = CST.localize(datetime(2026, 11, 23, 0))

    posted = lineup_job(
        _region_settings(send_q_lineups_day=0, send_q_lineups_hour_cst=0),
        [ao],
        [_event(ao, 1, NEXT_MONDAY)],
        now=monday_midnight,
    )

    assert [p["org_id"] for p in posted] == [10]


def test_a_combined_lineup_ignores_the_per_ao_options(lineup_job):
    covered = _ao(10, q_lineup={"send": False})
    events = [
        _event(covered, 1, NEXT_MONDAY),
        _event(covered, 2, NEXT_MONDAY + timedelta(days=7), q_name=None),
    ]

    posted = lineup_job(
        _region_settings(
            send_q_lineups_method="yes_for_all", send_q_lineups_unfilled_only=True, send_q_lineups_weeks=2
        ),
        [covered],
        events,
    )

    assert [(p["org_id"], p["week_end"], p["open_event_ids"]) for p in posted] == [(REGION_ID, date(2026, 12, 6), [])]


def test_a_combined_lineup_shows_region_and_ao_names_literally(lineup_job):
    ao = _ao(10)
    ao.name = "<!channel> AO"

    (posted,) = lineup_job(
        _region_settings(send_q_lineups_method="yes_for_all"),
        [ao],
        [_event(ao, 1, NEXT_MONDAY)],
        region_name="<!here> Region",
    )

    assert "&lt;!here&gt; Region" in posted["text"]
    assert "&lt;!channel&gt; AO" in posted["text"]
    assert "<!" not in posted["text"]


def test_an_ao_whose_lineup_fails_to_build_does_not_stop_the_next(lineup_job, monkeypatch, caplog):
    broken = _ao(10)
    working = _ao(20)
    real_build = q_lineups.build_lineup_blocks

    def build(org_events, org):
        if org.id == broken.id:
            raise ValueError("synthetic")
        return real_build(org_events, org)

    monkeypatch.setattr(q_lineups, "build_lineup_blocks", build)

    with pytest.raises(RuntimeError, match="skipped for 1 workspace"):
        lineup_job(
            _region_settings(), [broken, working], [_event(broken, 1, NEXT_MONDAY), _event(working, 2, NEXT_MONDAY)]
        )

    assert [
        r.json_fields["org_id"] for r in caplog.records if r.getMessage().startswith("slack.q_lineups.ao_send_failed")
    ] == [10]
    assert [p["org_id"] for p in lineup_job.posted] == [20]


def test_a_lineup_with_more_events_than_fit_in_one_message_posts_the_earliest(lineup_job):
    ao = _ao(10)
    events = [
        _event(ao, event_id, NEXT_MONDAY + timedelta(days=event_id % 14), q_name=None) for event_id in range(1, 61)
    ]

    (posted,) = lineup_job(_region_settings(send_q_lineups_weeks=2), [ao], events)

    assert posted["block_count"] == 50
    assert len(posted["open_event_ids"]) == q_lineups.MAX_AO_LINEUP_EVENTS
    # 44 events fall on Monday 11-30 to Wednesday 12-09, so the last two posted are on Thursday 12-10.
    dates = {str(e.event.id): e.event.start_date for e in events}
    assert max(dates[event_id] for event_id in posted["open_event_ids"]) == date(2026, 12, 10)


def test_open_slots_only_counts_a_q_with_no_name_as_filled(lineup_job):
    ao = _ao(10)
    nameless_q = _event(ao, 1, NEXT_MONDAY, q_name=None, q_user_id=7)

    assert lineup_job(_region_settings(send_q_lineups_unfilled_only=True), [ao], [nameless_q]) == []
    (posted,) = lineup_job(_region_settings(), [ao], [nameless_q])
    assert posted["open_event_ids"] == []
    assert "Q signed up" in posted["text"]


def test_a_closed_event_without_a_q_offers_no_sign_up(lineup_job):
    ao = _ao(10)
    events = [_event(ao, 1, NEXT_MONDAY, q_name=None, closed=True), _event(ao, 2, NEXT_MONDAY, q_name=None)]

    (posted,) = lineup_job(_region_settings(), [ao], events)

    assert posted["open_event_ids"] == ["2"]
    assert "CLOSED" in posted["text"]


def test_a_region_linked_to_two_workspaces_posts_through_the_one_due_now(lineup_job):
    ao = _ao(10)
    due_now = _region_settings(team_id="T_DUE")
    due_later = _region_settings(team_id="T_LATER", send_q_lineups_hour_cst=5)

    posted = lineup_job([due_now, due_later], [ao], [_event(ao, 1, NEXT_MONDAY)])

    assert [(p["org_id"], p["team_id"]) for p in posted] == [(10, "T_DUE")]


def test_an_ao_that_moved_region_after_it_was_picked_is_not_posted_to_its_old_workspace(lineup_job):
    moved = _ao(10)
    stayed = _ao(20)
    moved_now = SimpleNamespace(**{**vars(moved), "parent_id": 99})
    events = [_event(moved_now, 1, NEXT_MONDAY), _event(stayed, 2, NEXT_MONDAY)]

    posted = lineup_job(_region_settings(), [moved, stayed], events)

    assert [p["org_id"] for p in posted] == [20]


def test_events_with_two_event_types_count_once_in_the_more_line(lineup_job):
    ao = _ao(10)
    events = []
    for event_id in range(1, 31):
        start = NEXT_MONDAY + timedelta(days=event_id % 14)
        for event_type in ("Bootcamp", "Run"):
            item = _event(ao, event_id, start, q_name=None)
            item.event_type = SimpleNamespace(name=event_type)
            item.event = events[-1].event if events and events[-1].event.id == event_id else item.event
            events.append(item)

    (posted,) = lineup_job(_region_settings(send_q_lineups_weeks=2), [ao], events)

    # 46 rows show 23 events; the other 7 are counted once each.
    assert "and 7 more" in posted["text"]
