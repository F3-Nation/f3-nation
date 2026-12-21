"""Backblast lines for the weather the F3 API captured at a workout.

The API stores one final reading per event in its `meta["weather"]`: a capture
reuses a final reading when one is there, and never replaces one another capture
stored. These helpers only render a reading. The bot works out the GMI it shows
from the capture's reading and the submitted PAX count; the save works out the
GMI it stores, with the same formula, from the reading stored when it saves.
"""

import math
from typing import Optional

from utilities.helper_functions import escape_mrkdwn

FREEZING_F = 32


def round_half_up(value: float) -> int:
    return int(math.floor(value + 0.5))


def feels_like_f(weather: Optional[dict]) -> Optional[float]:
    """The captured feels-like temperature, or the air temperature when the source gave none."""
    if not weather or weather.get("status") != "captured":
        return None
    feels_like = weather.get("feels_like_f")
    return feels_like if feels_like is not None else weather.get("temperature_f")


def gloom_misery_index(temperature_f: Optional[float], pax_count: int) -> Optional[int]:
    """Degrees below freezing (whole °F, as displayed) plus the PAX count; None at or above freezing.

    Pass the feels-like temperature (`feels_like_f`): the GMI measures how cold it felt.
    """
    if temperature_f is None:
        return None
    degrees_below = FREEZING_F - round_half_up(temperature_f)
    if degrees_below <= 0:
        return None
    return degrees_below + pax_count


# Checked in order, so "Freezing Rain" reads as snow/ice and "Partly Cloudy" before "Cloudy".
_EMOJI_BY_KEYWORD = [
    (("thunder",), "⛈️"),
    (("snow", "sleet", "ice", "freezing", "flurr", "hail", "blizzard"), "🌨️"),
    (("rain", "drizzle", "shower"), "🌧️"),
    (("fog", "mist", "haze", "smoke"), "🌫️"),
    (("wind", "breez", "blustery"), "💨"),
    (("partly", "few clouds"), "⛅"),
    (("cloud", "overcast"), "☁️"),
    (("clear", "sunny", "fair"), "☀️"),
]
_DEFAULT_EMOJI = "🌡️"


def _emoji_for(description: Optional[str]) -> str:
    text = (description or "").lower()
    for keywords, emoji in _EMOJI_BY_KEYWORD:
        if any(keyword in text for keyword in keywords):
            return emoji
    return _DEFAULT_EMOJI


def weather_lines(weather: Optional[dict], pax_count: int, *, show_gloom_index: bool, bold: bool = True) -> list[str]:
    """Backblast lines for a captured weather record: conditions, plus the Gloom Misery Index below freezing.

    `show_gloom_index` adds the Gloom Misery Index line when it applies. `bold` wraps the labels in
    Slack mrkdwn and escapes the description; pass False for plain text.
    """
    if not weather or weather.get("status") != "captured" or weather.get("temperature_f") is None:
        return []

    def label(name: str) -> str:
        return f"*{name}*" if bold else name

    temperature = round_half_up(weather["temperature_f"])
    raw_feels_like = weather.get("feels_like_f")
    feels_like = temperature if raw_feels_like is None else round_half_up(raw_feels_like)
    reading = f"{temperature}°F" if feels_like == temperature else f"{temperature}°F (feels like {feels_like}°F)"
    parts = [f"{_emoji_for(weather.get('description'))} {reading}"]
    if weather.get("description"):
        parts.append(escape_mrkdwn(weather["description"]) if bold else weather["description"])
    precipitation = weather.get("precipitation_last_hour_in")
    if precipitation is not None and round(precipitation, 2) > 0:
        parts.append(f'{precipitation:.2f}" precip')
    lines = [f"{label('WEATHER')}: {', '.join(parts)}"]

    gmi = gloom_misery_index(feels_like, pax_count) if show_gloom_index else None
    if gmi is not None:
        lines.append(f"{label('GLOOM MISERY INDEX')}: 🥶 {gmi}")
    return lines
