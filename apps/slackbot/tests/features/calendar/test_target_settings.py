from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from features.calendar import nearby_events
from utilities.database.orm import SlackSettings


@pytest.fixture
def brook_space(monkeypatch):
    """Brook's saved settings turn Take Q off; this process still caches the older settings with it on."""
    database = MagicMock()
    database.find_first_record.return_value = SimpleNamespace(slack_space_id=5)
    database.get.return_value = SimpleNamespace(
        team_id="T_200", settings={"team_id": "T_200", "downrange_allow_take_q": False}
    )
    monkeypatch.setattr(nearby_events, "DbManager", database)
    cached = SlackSettings(team_id="T_200", downrange_allow_take_q=True)
    monkeypatch.setitem(nearby_events.REGION_RECORDS, "T_200", cached)
    return cached


def test_target_settings_prefer_this_processs_cache_by_default(brook_space):
    assert nearby_events.get_target_settings(200) is brook_space


def test_stored_target_settings_read_the_saved_row_over_the_cache(brook_space):
    assert nearby_events.get_target_settings(200, stored=True).downrange_allow_take_q is False


def test_unparseable_saved_settings_fall_back_to_the_cache_and_are_logged(brook_space, monkeypatch, caplog):
    nearby_events.DbManager.get.return_value = SimpleNamespace(team_id="T_200", settings="not json")

    with caplog.at_level("ERROR"):
        settings = nearby_events.get_target_settings(200, stored=True)

    assert settings is brook_space
    assert "slack.settings.invalid" in caplog.text


@pytest.mark.parametrize(
    ("meta", "expected"),
    [
        # The channel the preblast was last posted in wins over one a Q has since asked to move it to.
        ({"preblast_post_channel_id": "C_POSTED", "preblast_channel_id": "C_PREBLAST"}, "C_POSTED"),
        ({"preblast_channel_id": "C_PREBLAST", "slack_channel_id": "C_EVENT"}, "C_PREBLAST"),
        ({"slack_channel_id": "C_EVENT"}, "C_EVENT"),
        (None, "C_ORG"),
    ],
)
def test_a_nearby_hc_announces_where_the_events_preblast_was_posted(meta, expected):
    # A region-level event's org is the region, which usually has no channel of its own.
    event = SimpleNamespace(meta=meta, org=SimpleNamespace(meta={"slack_channel_id": "C_ORG"}))
    target = SlackSettings(team_id="T_400", default_preblast_destination="ao_channel")

    assert nearby_events._get_event_preblast_channel(target, event) == expected
