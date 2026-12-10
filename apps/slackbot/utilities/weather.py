"""Weather at a workout, captured once when its backblast is saved.

Looks up the conditions at the event's location and start time from the
National Weather Service, falling back to Open-Meteo outside NWS coverage or
when NWS has no usable observation. Lookups are best effort: a source failure
leaves the weather unset for a later save, while a confirmed lack of readings is
stored as unavailable. Neither stops the backblast from posting.
"""

import datetime
import json
import logging
import math
import re
import socket
import threading
import time
import zlib
from typing import Any, Optional

import pytz
import requests
import requests.adapters
import urllib3
import urllib3.connection

from utilities.helper_functions import escape_mrkdwn

FREEZING_F = 32

NWS_BASE_URL = "https://api.weather.gov"
OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
# NWS asks every client to identify itself in the User-Agent.
USER_AGENT = "F3NationSlackbot/1.0 (https://github.com/F3-Nation/f3-nation)"
REQUEST_TIMEOUT_SECONDS = 3.0
# The longest a backblast waits for weather. The lookup (NWS plus the Open-Meteo
# fallback) runs in a worker thread, so this holds however a weather service
# misbehaves, including headers or framing sent a byte at a time. At this budget the
# worker's connections are broken, so it ends rather than piling up across saves.
# Inside the lookup no request starts and no response is read further after it.
# NWS stops one request timeout early, so the fallback gets its turn unless a stalled
# NWS read uses up that time.
TOTAL_BUDGET_SECONDS = 8.0
NWS_BUDGET_SECONDS = TOTAL_BUDGET_SECONDS - REQUEST_TIMEOUT_SECONDS
# The furthest ahead of UTC any time zone runs, so a local start more than this far
# past the current UTC time cannot have begun anywhere.
_MAX_UTC_OFFSET = datetime.timedelta(hours=14)
# Open-Meteo hours are requested this far either side of the start.
_OPEN_METEO_MARGIN = datetime.timedelta(hours=2)
# An NWS observation further than this from the start time doesn't describe the workout.
OBSERVATION_WINDOW = datetime.timedelta(minutes=90)

_logger = logging.getLogger(__name__)


class WeatherUnavailable(Exception):
    """A source answered and has no usable reading for this place and time."""


class _BudgetSpent(Exception):
    """The lookup ran out of time before a source could answer."""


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


def weather_lines(weather: Optional[dict], pax_count: int, bold: bool = True) -> list[str]:
    """Backblast lines for a captured weather record: conditions, plus the GMI below freezing.

    `bold` wraps the labels in Slack mrkdwn and escapes the description; pass False for plain text.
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

    gmi = gloom_misery_index(feels_like, pax_count)
    if gmi is not None:
        degrees = FREEZING_F - feels_like
        lines.append(f"{label('GMI')}: 🥶 {gmi} (feels like {degrees}° below freezing + {pax_count} PAX)")
    return lines


# WMO weather interpretation codes, as returned by Open-Meteo.
_WMO_DESCRIPTIONS = {
    0: "Clear",
    1: "Mostly Clear",
    2: "Partly Cloudy",
    3: "Overcast",
    45: "Fog",
    48: "Freezing Fog",
    51: "Light Drizzle",
    53: "Drizzle",
    55: "Heavy Drizzle",
    56: "Light Freezing Drizzle",
    57: "Freezing Drizzle",
    61: "Light Rain",
    63: "Rain",
    65: "Heavy Rain",
    66: "Light Freezing Rain",
    67: "Freezing Rain",
    71: "Slight Snow",
    73: "Snow",
    75: "Heavy Snow",
    77: "Snow Grains",
    80: "Light Rain Showers",
    81: "Rain Showers",
    82: "Heavy Rain Showers",
    85: "Light Snow Showers",
    86: "Heavy Snow Showers",
    95: "Thunderstorm",
    96: "Thunderstorm with Hail",
    99: "Thunderstorm with Heavy Hail",
}


class _Reply:
    """A response read in full before the budget ran out."""

    def __init__(self, status_code: int, body: bytes):
        self.status_code = status_code
        self._body = body

    def json(self) -> Any:
        return json.loads(self._body)

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise _http_error(self.status_code, f"weather source answered {self.status_code}")


class _Sockets:
    """Handles on the connections one lookup opens, so another thread can cut it off.

    Each handle is a duplicate of the connection's socket. TLS wrapping detaches the
    original socket object, but shutting down any duplicate still breaks the connection
    that the wrapped socket is reading from.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._handles: list[socket.socket] = []
        self.cancelled = False

    def add(self, sock: socket.socket) -> None:
        handle = sock.dup()
        with self._lock:
            self._handles.append(handle)
            if self.cancelled:
                _shut(handle)

    def cancel(self) -> None:
        """Break every connection, so a read in progress fails at once."""
        with self._lock:
            self.cancelled = True
            for handle in self._handles:
                _shut(handle)

    def close(self) -> None:
        """Release the handles once the lookup has finished with its connections."""
        with self._lock:
            for handle in self._handles:
                handle.close()
            self._handles.clear()


def _shut(handle: socket.socket) -> None:
    try:
        handle.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass  # Already closed.


# The lookup's sockets, set in its worker thread only.
_thread_sockets = threading.local()


class _TrackedHTTPConnection(urllib3.connection.HTTPConnection):
    def _new_conn(self) -> socket.socket:
        sock = super()._new_conn()
        _thread_sockets.tracker.add(sock)
        return sock


class _TrackedHTTPSConnection(urllib3.connection.HTTPSConnection):
    def _new_conn(self) -> socket.socket:
        sock = super()._new_conn()
        _thread_sockets.tracker.add(sock)
        return sock


class _TrackedHTTPConnectionPool(urllib3.HTTPConnectionPool):
    ConnectionCls = _TrackedHTTPConnection


class _TrackedHTTPSConnectionPool(urllib3.HTTPSConnectionPool):
    ConnectionCls = _TrackedHTTPSConnection


_TRACKED_POOLS = {"http": _TrackedHTTPConnectionPool, "https": _TrackedHTTPSConnectionPool}


class _TrackedAdapter(requests.adapters.HTTPAdapter):
    """Opens tracked connections, directly or through an HTTP(S) proxy from the environment."""

    def init_poolmanager(self, *args: Any, **kwargs: Any) -> None:
        super().init_poolmanager(*args, **kwargs)
        self.poolmanager.pool_classes_by_scheme = _TRACKED_POOLS

    def proxy_manager_for(self, proxy: str, **proxy_kwargs: Any) -> Any:
        manager = super().proxy_manager_for(proxy, **proxy_kwargs)
        # A SOCKS proxy has pool classes of its own; its lookups rely on the wait limit alone.
        if not proxy.lower().startswith("socks"):
            manager.pool_classes_by_scheme = _TRACKED_POOLS
        return manager


def _tracked_session(sockets: _Sockets) -> requests.Session:
    """A session whose connections `sockets.cancel()` can break. Call from the worker thread."""
    _thread_sockets.tracker = sockets
    adapter = _TrackedAdapter()
    session = requests.Session()
    session.mount("http://", adapter)
    session.mount("https://", adapter)
    return session


class _Budget:
    def __init__(self, seconds: float, session: requests.Session, sockets: _Sockets):
        self._deadline = time.monotonic() + seconds
        self._session = session
        self._sockets = sockets

    def get(self, url: str, params: Optional[dict] = None) -> _Reply:
        remaining = self._deadline - time.monotonic()
        if remaining <= 0 or self._sockets.cancelled:
            raise _BudgetSpent()
        # Streamed so the deadline is checked as data arrives: the requests timeout
        # bounds each wait for data, not a response that keeps trickling in. Raw
        # read1 returns whatever has arrived; reading decoded content instead keeps
        # reading inside urllib3 until the decoder has output, past the deadline.
        with self._session.get(
            url,
            params=params,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/geo+json, application/json",
                # The replies are small, and an uncompressed body needs no decoding here.
                "Accept-Encoding": "identity",
            },
            timeout=min(REQUEST_TIMEOUT_SECONDS, remaining),
            stream=True,
        ) as response:
            body = bytearray()
            while True:
                try:
                    chunk = response.raw.read1(8192, decode_content=False)
                except urllib3.exceptions.HTTPError as error:
                    # Raw reads raise urllib3's errors; report them as the outage they are.
                    raise requests.ConnectionError(error) from error
                if not chunk:
                    encoding = response.headers.get("Content-Encoding", "")
                    return _Reply(response.status_code, _decompressed(bytes(body), encoding))
                body.extend(chunk)
                if time.monotonic() > self._deadline:
                    raise _BudgetSpent()


def _decompressed(body: bytes, encoding: str) -> bytes:
    """The body as sent before compression, for a server that compresses anyway."""
    encoding = encoding.strip().lower()
    if encoding in ("", "identity"):
        return body
    if encoding in ("gzip", "x-gzip", "deflate"):
        # Accepts both gzip and zlib framing.
        return zlib.decompress(body, wbits=zlib.MAX_WBITS | 32)
    raise ValueError(f"unsupported Content-Encoding {encoding!r}")


def _iso_z(moment: datetime.datetime) -> str:
    return moment.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_local_start(start_date: datetime.date, start_time: str) -> datetime.datetime:
    return datetime.datetime.combine(start_date, datetime.datetime.strptime(start_time, "%H%M").time())


def _quantity(properties: dict, name: str) -> Optional[float]:
    """An NWS quantity converted to US units, or None when absent or the unit is unknown."""
    quantity = properties.get(name) or {}
    value = quantity.get("value")
    if value is None:
        return None
    unit = (quantity.get("unitCode") or "").removeprefix("wmoUnit:")
    conversions = {
        "degC": lambda v: v * 9 / 5 + 32,
        "degF": lambda v: v,
        "mm": lambda v: v / 25.4,
        "m": lambda v: v / 0.0254,
        "km_h-1": lambda v: v / 1.609344,
        "m_s-1": lambda v: v * 2.236936,
        "percent": lambda v: v,
    }
    convert = conversions.get(unit)
    return convert(value) if convert else None


def _without_none(record: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in record.items() if value is not None}


def _round(value: Optional[float], digits: int) -> Optional[float]:
    return None if value is None else round(value, digits)


def _whole(value: Optional[float]) -> Optional[int]:
    return None if value is None else round_half_up(value)


def _from_nws(
    budget: _Budget, latitude: float, longitude: float, local_start: datetime.datetime, now: datetime.datetime
) -> Optional[dict]:
    points = budget.get(f"{NWS_BASE_URL}/points/{latitude:.4f},{longitude:.4f}")
    if points.status_code == 404:
        raise WeatherUnavailable("outside NWS coverage")
    points.raise_for_status()
    point = points.json()["properties"]

    start = pytz.timezone(point["timeZone"]).localize(local_start).astimezone(datetime.timezone.utc)
    if start > now:
        return None

    # The reply names the next URLs; only follow ones on the NWS host, so a changed or
    # spoofed reply can't point the bot at another address.
    stations_url = point["observationStations"]
    if not isinstance(stations_url, str) or not stations_url.startswith(f"{NWS_BASE_URL}/"):
        raise ValueError("unexpected NWS stations URL")
    stations = budget.get(stations_url)
    stations.raise_for_status()
    station_features = stations.json().get("features") or []
    if not station_features:
        raise WeatherUnavailable("no NWS stations")
    station_id = station_features[0]["properties"]["stationIdentifier"]
    if not isinstance(station_id, str) or not re.fullmatch(r"[A-Za-z0-9]+", station_id):
        raise ValueError("unexpected NWS station id")

    observations = budget.get(
        f"{NWS_BASE_URL}/stations/{station_id}/observations",
        params={"start": _iso_z(start - OBSERVATION_WINDOW), "end": _iso_z(start + OBSERVATION_WINDOW)},
    )
    observations.raise_for_status()
    candidates = []
    for feature in observations.json().get("features") or []:
        properties = feature["properties"]
        observed_at = datetime.datetime.fromisoformat(properties["timestamp"])
        if abs(observed_at - start) <= OBSERVATION_WINDOW and _quantity(properties, "temperature") is not None:
            candidates.append((abs(observed_at - start), observed_at, properties))
    if not candidates:
        raise WeatherUnavailable("no NWS observation near the start time")
    _, observed_at, properties = min(candidates, key=lambda candidate: candidate[0])
    temperature = _quantity(properties, "temperature")
    wind_chill = _quantity(properties, "windChill")
    heat_index = _quantity(properties, "heatIndex")
    # NWS reports wind chill or heat index only when it differs from the air temperature.
    feels_like = next((value for value in (wind_chill, heat_index, temperature) if value is not None), None)

    return _without_none(
        {
            "status": "captured",
            "source": "nws",
            "station_id": station_id,
            "observed_at": _iso_z(observed_at),
            "temperature_f": _round(temperature, 1),
            "description": properties.get("textDescription") or None,
            "precipitation_last_hour_in": _round(_quantity(properties, "precipitationLastHour"), 2),
            "relative_humidity_pct": _whole(_quantity(properties, "relativeHumidity")),
            "wind_speed_mph": _whole(_quantity(properties, "windSpeed")),
            "wind_chill_f": _round(wind_chill, 1),
            "heat_index_f": _round(heat_index, 1),
            "feels_like_f": _round(feels_like, 1),
        }
    )


def _open_meteo_zone(payload: dict) -> Any:
    """The location's time zone, to place the workout's local start on its own date.

    `utc_offset_seconds` is the offset when the request is made, which is wrong for a
    workout on the other side of a daylight-saving change, so it is only a fallback.
    """
    name = payload.get("timezone")
    if name in pytz.all_timezones_set:
        return pytz.timezone(name)
    return pytz.FixedOffset(payload["utc_offset_seconds"] // 60)


def _open_meteo_reason(response: _Reply) -> str:
    """Open-Meteo's explanation of a rejected request, or "" when the body has none."""
    try:
        reason = response.json().get("reason", "")
    except (ValueError, AttributeError):
        return ""
    return str(reason)[:200]


def _http_error(status_code: int, message: str) -> requests.HTTPError:
    error = requests.HTTPError(message)
    error.status_code = status_code  # type: ignore[attr-defined]
    return error


def _from_open_meteo(
    budget: _Budget, latitude: float, longitude: float, local_start: datetime.datetime, now: datetime.datetime
) -> Optional[dict]:
    response = budget.get(
        OPEN_METEO_URL,
        params={
            "latitude": latitude,
            "longitude": longitude,
            "hourly": "temperature_2m,precipitation,weather_code,relative_humidity_2m,wind_speed_10m,"
            "apparent_temperature",
            "temperature_unit": "fahrenheit",
            "wind_speed_unit": "mph",
            "precipitation_unit": "inch",
            "timezone": "auto",
            # Hours as UTC instants: local labels use one offset for the whole response,
            # which is an hour off across a daylight-saving change.
            "timeformat": "unixtime",
            # Wide enough to hold the nearest hour on either side of midnight.
            "start_date": (local_start - _OPEN_METEO_MARGIN).date().isoformat(),
            "end_date": (local_start + _OPEN_METEO_MARGIN).date().isoformat(),
        },
    )
    # Open-Meteo answers a date outside its range with 400 and a reason naming the date
    # parameter. Any other rejection (a parameter it stopped accepting, a rate limit, an
    # outage) says nothing about the reading, so it is retried.
    if response.status_code == 400:
        reason = _open_meteo_reason(response)
        if "start_date" in reason or "end_date" in reason:
            raise WeatherUnavailable(f"Open-Meteo has no readings for the date: {reason}")
        raise _http_error(400, f"Open-Meteo rejected the request: {reason}")
    response.raise_for_status()
    payload = response.json()
    zone = _open_meteo_zone(payload)
    start = zone.localize(local_start).astimezone(datetime.timezone.utc)
    if start > now:
        return None

    hourly = payload["hourly"]
    hours = [datetime.datetime.fromtimestamp(hour, datetime.timezone.utc) for hour in hourly["time"]]
    if not hours:
        raise WeatherUnavailable("no Open-Meteo hours")
    # min() keeps the first of equally near hours, so a :30 start reads the hour before.
    index = min(range(len(hours)), key=lambda i: abs(hours[i] - start))

    def value(name: str) -> Optional[float]:
        values = hourly.get(name) or []
        return values[index] if index < len(values) else None

    temperature = value("temperature_2m")
    if temperature is None:
        raise WeatherUnavailable("no Open-Meteo temperature")
    code = value("weather_code")
    return _without_none(
        {
            "status": "captured",
            "source": "open-meteo",
            "observed_at": _iso_z(hours[index]),
            "temperature_f": _round(temperature, 1),
            "description": _WMO_DESCRIPTIONS.get(int(code)) if code is not None else None,
            "precipitation_last_hour_in": _round(value("precipitation"), 2),
            "relative_humidity_pct": _whole(value("relative_humidity_2m")),
            "wind_speed_mph": _whole(value("wind_speed_10m")),
            "feels_like_f": _round(value("apparent_temperature"), 1),
        }
    )


def capture_weather(
    latitude: float,
    longitude: float,
    start_date: datetime.date,
    start_time: str,
    now: Optional[datetime.datetime] = None,
    log_context: Optional[dict] = None,
) -> Optional[dict]:
    """The weather record to store in the event's `meta["weather"]`, or None to store nothing.

    `start_time` is the event's local `HHMM`. Returns a `status: "captured"` record
    from NWS or Open-Meteo, or `{"status": "unavailable"}` when both sources answered
    without a reading. Returns None, so a later save tries again, when the workout
    hasn't started, the start time isn't a valid `HHMM`, or a source failed without
    answering (timeout, server error, an unexpected response). Never raises.
    `log_context` (ids, never PII) is added to every log line, so a lookup can be traced
    to its event.
    """
    now = now or datetime.datetime.now(datetime.timezone.utc)
    context = dict(log_context or {})
    try:
        local_start = _parse_local_start(start_date, start_time)
    except ValueError:
        _logger.warning(
            "slack.backblast.weather_skipped", extra={"json_fields": {**context, "reason": "invalid_start_time"}}
        )
        return None
    if local_start - _MAX_UTC_OFFSET > now.replace(tzinfo=None):
        return None

    result: list[Optional[dict]] = []
    sockets = _Sockets()
    worker = threading.Thread(
        target=lambda: result.append(_look_up(latitude, longitude, local_start, now, sockets, context)),
        name="backblast-weather",
        # A worker still stuck on a weather service must not hold up shutdown.
        daemon=True,
    )
    worker.start()
    worker.join(TOTAL_BUDGET_SECONDS)
    if worker.is_alive():
        # Ends the worker too: its read fails and it starts no new request.
        sockets.cancel()
        _logger.info(
            "slack.backblast.weather_source_failed",
            extra={"json_fields": {**context, "source": "all", "error_type": "DeadlinePassed"}},
        )
        return None
    return result[0] if result else None


def _look_up(
    latitude: float,
    longitude: float,
    local_start: datetime.datetime,
    now: datetime.datetime,
    sockets: _Sockets,
    context: dict,
) -> Optional[dict]:
    """Try each source in turn; the record `capture_weather` returns. Never raises."""
    try:
        with _tracked_session(sockets) as session:
            return _try_sources(session, sockets, latitude, longitude, local_start, now, context)
    # Setting up or closing the session failing is a bug, not an outage: log it with its
    # stack rather than let the thread die and the wait end looking like a timeout.
    except Exception as error:
        _logger.warning(
            "slack.backblast.weather_source_failed",
            extra={"json_fields": {**context, "source": "all", "error_type": type(error).__name__}},
            exc_info=True,
        )
        return None
    finally:
        sockets.close()


def _try_sources(
    session: requests.Session,
    sockets: _Sockets,
    latitude: float,
    longitude: float,
    local_start: datetime.datetime,
    now: datetime.datetime,
    context: dict,
) -> Optional[dict]:
    total_budget = _Budget(TOTAL_BUDGET_SECONDS, session, sockets)
    sources = (
        ("nws", _from_nws, _Budget(NWS_BUDGET_SECONDS, session, sockets)),
        ("open-meteo", _from_open_meteo, total_budget),
    )
    answered_without_reading = True
    for source, lookup, budget in sources:
        try:
            return lookup(budget, latitude, longitude, local_start, now)
        except WeatherUnavailable as error:
            _logger.info(
                "slack.backblast.weather_source_failed",
                extra={"json_fields": {**context, "source": source, "reason": str(error)}},
            )
        except (requests.RequestException, _BudgetSpent) as error:
            answered_without_reading = False
            status = getattr(error, "status_code", None)
            # A 4xx (a blocked User-Agent, a rate limit) can last, so it is logged where
            # it will be noticed; timeouts and 5xx are passing outages.
            _logger.log(
                logging.WARNING if status is not None and 400 <= status < 500 else logging.INFO,
                "slack.backblast.weather_source_failed",
                extra={
                    "json_fields": {
                        **context,
                        "source": source,
                        "error_type": type(error).__name__,
                        **({"status": status} if status is not None else {}),
                        **({"reason": str(error)} if status == 400 else {}),
                    }
                },
            )
        # Broad on purpose: a malformed or changed response from an outside service must
        # never stop a backblast from posting. It is logged with its stack because it
        # points at a bug or an API change rather than a passing outage.
        except Exception as error:
            answered_without_reading = False
            _logger.warning(
                "slack.backblast.weather_source_failed",
                extra={"json_fields": {**context, "source": source, "error_type": type(error).__name__}},
                exc_info=True,
            )

    if not answered_without_reading:
        return None
    _logger.warning(
        "slack.backblast.weather_unavailable", extra={"json_fields": {**context, "reason": "no_source_had_a_reading"}}
    )
    return {"status": "unavailable"}
