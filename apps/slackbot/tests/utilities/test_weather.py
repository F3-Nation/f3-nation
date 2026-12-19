import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

import pytest

from utilities import weather


@pytest.mark.parametrize(
    ("temperature_f", "pax_count", "expected"),
    [
        (28, 5, 9),
        (31, 1, 2),
        (31.4, 3, 4),
        (31.6, 3, None),
        (-4, 10, 46),
        (32, 5, None),
        (33, 5, None),
        (None, 5, None),
    ],
)
def test_gloom_misery_index_counts_degrees_below_freezing_plus_pax(temperature_f, pax_count, expected):
    assert weather.gloom_misery_index(temperature_f, pax_count) == expected


def _captured(**overrides):
    record = {
        "status": "captured",
        "source": "nws",
        "temperature_f": 28,
        "description": "Light Snow",
        "precipitation_last_hour_in": 0.02,
    }
    record.update(overrides)
    return record


def test_weather_lines_show_conditions_and_gloom_index_below_freezing():
    assert weather.weather_lines(_captured(), pax_count=5, show_gloom_index=True) == [
        '*WEATHER*: 🌨️ 28°F, Light Snow, 0.02" precip',
        "*GLOOM MISERY INDEX*: 🥶 9",
    ]


def test_weather_lines_leave_out_the_gloom_index_when_not_shown():
    assert weather.weather_lines(_captured(), pax_count=5, show_gloom_index=False) == [
        '*WEATHER*: 🌨️ 28°F, Light Snow, 0.02" precip',
    ]


def test_weather_lines_plain_text_drops_mrkdwn_bold():
    assert weather.weather_lines(_captured(), pax_count=5, show_gloom_index=True, bold=False) == [
        'WEATHER: 🌨️ 28°F, Light Snow, 0.02" precip',
        "GLOOM MISERY INDEX: 🥶 9",
    ]


@pytest.mark.parametrize(
    ("description", "emoji"),
    [
        ("Clear", "☀️"),
        ("Sunny", "☀️"),
        ("Partly Cloudy", "⛅"),
        ("Mostly Cloudy", "☁️"),
        ("Overcast", "☁️"),
        ("Light Rain", "🌧️"),
        ("Drizzle", "🌧️"),
        ("Thunderstorms and Rain", "⛈️"),
        ("Heavy Snow", "🌨️"),
        ("Freezing Rain", "🌨️"),
        ("Fog", "🌫️"),
        ("Breezy", "💨"),
        ("Something Unexpected", "🌡️"),
        (None, "🌡️"),
    ],
)
def test_weather_line_emoji_follows_description(description, emoji):
    line = weather.weather_lines(
        _captured(temperature_f=50, description=description), pax_count=3, show_gloom_index=True
    )[0]
    assert line.startswith(f"*WEATHER*: {emoji} 50°F")


def test_weather_lines_hide_zero_precipitation_and_missing_description():
    record = _captured(temperature_f=45.4, description=None, precipitation_last_hour_in=0)
    assert weather.weather_lines(record, pax_count=3, show_gloom_index=True) == ["*WEATHER*: 🌡️ 45°F"]


def test_weather_lines_omit_gmi_at_freezing():
    assert weather.weather_lines(
        _captured(temperature_f=32, description="Clear"), pax_count=8, show_gloom_index=True
    ) == ['*WEATHER*: ☀️ 32°F, Clear, 0.02" precip']


def test_weather_lines_show_feels_like_and_base_gmi_on_it():
    assert weather.weather_lines(_captured(feels_like_f=19.4), pax_count=5, show_gloom_index=True) == [
        '*WEATHER*: 🌨️ 28°F (feels like 19°F), Light Snow, 0.02" precip',
        "*GLOOM MISERY INDEX*: 🥶 18",
    ]


def test_gmi_applies_when_only_the_feels_like_is_below_freezing():
    lines = weather.weather_lines(
        _captured(temperature_f=35, description="Breezy", feels_like_f=27), pax_count=4, show_gloom_index=True
    )
    assert lines == [
        '*WEATHER*: 💨 35°F (feels like 27°F), Breezy, 0.02" precip',
        "*GLOOM MISERY INDEX*: 🥶 9",
    ]


def test_gmi_is_skipped_when_the_feels_like_is_above_freezing():
    record = _captured(temperature_f=31, description="Clear", feels_like_f=33)
    assert weather.weather_lines(record, pax_count=4, show_gloom_index=True) == [
        '*WEATHER*: ☀️ 31°F (feels like 33°F), Clear, 0.02" precip'
    ]


@pytest.mark.parametrize(
    ("record", "expected"),
    [
        (_captured(feels_like_f=19.4), 19.4),
        (_captured(), 28),
        (None, None),
        ({"status": "unavailable"}, None),
    ],
    ids=["feels_like", "air_temperature_fallback", "no_record", "unavailable"],
)
def test_feels_like_falls_back_to_air_temperature(record, expected):
    assert weather.feels_like_f(record) == expected


@pytest.mark.parametrize("record", [None, {"status": "unavailable"}])
def test_weather_lines_empty_without_a_capture(record):
    assert weather.weather_lines(record, pax_count=3, show_gloom_index=True) == []


def test_weather_lines_escape_description_for_mrkdwn_only():
    record = _captured(temperature_f=50, description="Rain <!channel> & Wind")
    assert weather.weather_lines(record, pax_count=3, show_gloom_index=True)[0].endswith(
        'Rain &lt;!channel&gt; &amp; Wind, 0.02" precip'
    )
    assert weather.weather_lines(record, pax_count=3, show_gloom_index=True, bold=False)[0].endswith(
        'Rain <!channel> & Wind, 0.02" precip'
    )
