"""Q lineup settings: the region's, and an AO's own settings that replace them when the region posts per AO.

An AO stores its own settings in ``orgs.meta`` under ``AO_META_KEY``. Without that key the AO uses the
region's. A key missing inside it also falls back to the region's value.
"""

from dataclasses import dataclass

from utilities.database.orm import SlackSettings
from utilities.helper_functions import safe_get

AO_META_KEY = "q_lineup"
PER_AO = "yes_per_ao"
ALL_AOS = "yes_for_all"

DEFAULT_DAY = 6  # Sunday
DEFAULT_HOUR_CST = 17
DEFAULT_WEEKS = 1
WEEKS_OPTIONS = (1, 2)


@dataclass(frozen=True)
class LineupSettings:
    send: bool
    day: int  # 0 = Monday … 6 = Sunday
    hour_cst: int
    unfilled_only: bool
    weeks: int

    def is_due(self, weekday: int, hour: int) -> bool:
        return self.day == weekday and self.hour_cst == hour


def _or_default(value, default):
    return default if value is None else value


def region_lineup_settings(region: SlackSettings) -> LineupSettings:
    weeks = _or_default(region.send_q_lineups_weeks, DEFAULT_WEEKS)
    return LineupSettings(
        send=bool(region.send_q_lineups),
        day=_or_default(region.send_q_lineups_day, DEFAULT_DAY),
        hour_cst=_or_default(region.send_q_lineups_hour_cst, DEFAULT_HOUR_CST),
        unfilled_only=bool(region.send_q_lineups_unfilled_only),
        weeks=weeks if weeks in WEEKS_OPTIONS else DEFAULT_WEEKS,
    )


def ao_own_settings(ao_meta: dict | None) -> dict | None:
    """The AO's own settings as stored, or None when it uses the region's."""
    own = safe_get(ao_meta, AO_META_KEY)
    return own if isinstance(own, dict) else None


def ao_lineup_settings(region: SlackSettings, ao_meta: dict | None) -> LineupSettings:
    """The settings an AO's lineup follows. The region's Send setting turns every AO off when it is off."""
    base = region_lineup_settings(region)
    own = ao_own_settings(ao_meta)
    if own is None:
        return base
    weeks = _or_default(own.get("weeks"), base.weeks)
    return LineupSettings(
        send=base.send and bool(_or_default(own.get("send"), True)),
        day=_or_default(own.get("day"), base.day),
        hour_cst=_or_default(own.get("hour_cst"), base.hour_cst),
        unfilled_only=bool(_or_default(own.get("unfilled_only"), base.unfilled_only)),
        weeks=weeks if weeks in WEEKS_OPTIONS else base.weeks,
    )


def region_posts_per_ao(region: SlackSettings) -> bool:
    return bool(region.send_q_lineups) and region.send_q_lineups_method == PER_AO
