import datetime
import gzip
import ipaddress
import json
import logging
import os
import socket
import ssl
import sys
import threading
import time

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

import pytest
import requests
import urllib3
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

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


def test_weather_lines_show_conditions_and_gmi_below_freezing():
    assert weather.weather_lines(_captured(), pax_count=5) == [
        '*WEATHER*: 🌨️ 28°F, Light Snow, 0.02" precip',
        "*GMI*: 🥶 9 (feels like 4° below freezing + 5 PAX)",
    ]


def test_weather_lines_plain_text_drops_mrkdwn_bold():
    assert weather.weather_lines(_captured(), pax_count=5, bold=False) == [
        'WEATHER: 🌨️ 28°F, Light Snow, 0.02" precip',
        "GMI: 🥶 9 (feels like 4° below freezing + 5 PAX)",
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
    line = weather.weather_lines(_captured(temperature_f=50, description=description), pax_count=3)[0]
    assert line.startswith(f"*WEATHER*: {emoji} 50°F")


def test_weather_lines_hide_zero_precipitation_and_missing_description():
    record = _captured(temperature_f=45.4, description=None, precipitation_last_hour_in=0)
    assert weather.weather_lines(record, pax_count=3) == ["*WEATHER*: 🌡️ 45°F"]


def test_weather_lines_omit_gmi_at_freezing():
    assert weather.weather_lines(_captured(temperature_f=32, description="Clear"), pax_count=8) == [
        '*WEATHER*: ☀️ 32°F, Clear, 0.02" precip'
    ]


def test_weather_lines_show_feels_like_and_base_gmi_on_it():
    assert weather.weather_lines(_captured(feels_like_f=19.4), pax_count=5) == [
        '*WEATHER*: 🌨️ 28°F (feels like 19°F), Light Snow, 0.02" precip',
        "*GMI*: 🥶 18 (feels like 13° below freezing + 5 PAX)",
    ]


def test_gmi_applies_when_only_the_feels_like_is_below_freezing():
    lines = weather.weather_lines(_captured(temperature_f=35, description="Breezy", feels_like_f=27), pax_count=4)
    assert lines == [
        '*WEATHER*: 💨 35°F (feels like 27°F), Breezy, 0.02" precip',
        "*GMI*: 🥶 9 (feels like 5° below freezing + 4 PAX)",
    ]


def test_gmi_is_skipped_when_the_feels_like_is_above_freezing():
    record = _captured(temperature_f=31, description="Clear", feels_like_f=33)
    assert weather.weather_lines(record, pax_count=4) == ['*WEATHER*: ☀️ 31°F (feels like 33°F), Clear, 0.02" precip']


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
    assert weather.weather_lines(record, pax_count=3) == []


LAT, LON = 35.2271, -80.8431
EVENT_DATE = datetime.date(2026, 12, 2)
# 05:30 US/Eastern on 2026-12-02 is 10:30 UTC.
AFTER_START = datetime.datetime(2026, 12, 2, 12, 0, tzinfo=datetime.timezone.utc)
POINTS_URL = "https://api.weather.gov/points/35.2271,-80.8431"
STATIONS_URL = "https://api.weather.gov/gridpoints/GSP/119,65/stations"
OBSERVATIONS_URL = "https://api.weather.gov/stations/KCLT/observations"
OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"


class FakeResponse:
    """A streamed `requests` response whose body is `payload` as JSON."""

    def __init__(self, status_code, payload=None, headers=None):
        self.status_code = status_code
        self._payload = payload
        self.headers = headers or {}

    @property
    def raw(self):
        return self

    def chunks(self):
        yield json.dumps(self._payload).encode()

    def read1(self, amt=None, decode_content=None):
        if not hasattr(self, "_unread"):
            self._unread = self.chunks()
        return next(self._unread, b"")

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False


class FakeHttp:
    """Answers `requests.get` by URL and records every call."""

    def __init__(self, routes):
        self.routes = routes
        self.calls = []

    def __call__(self, url, params=None, headers=None, timeout=None, stream=False):
        self.calls.append({"url": url, "params": params, "headers": headers, "timeout": timeout, "stream": stream})
        route = self.routes.get(url)
        if route is None:
            raise AssertionError(f"Unexpected request to {url}")
        if isinstance(route, Exception):
            raise route
        return route

    def urls(self):
        return [call["url"] for call in self.calls]


def _points():
    return FakeResponse(
        200,
        {"properties": {"timeZone": "America/New_York", "observationStations": STATIONS_URL}},
    )


def _stations():
    return FakeResponse(
        200,
        {
            "features": [
                {"properties": {"stationIdentifier": "KCLT"}},
                {"properties": {"stationIdentifier": "KJQF"}},
            ]
        },
    )


def _observation(timestamp, temperature_c=-2.2, **overrides):
    properties = {
        "timestamp": timestamp,
        "textDescription": "Light Snow",
        "temperature": {"unitCode": "wmoUnit:degC", "value": temperature_c},
        "precipitationLastHour": {"unitCode": "wmoUnit:mm", "value": 0.508},
        "relativeHumidity": {"unitCode": "wmoUnit:percent", "value": 86.2},
        "windSpeed": {"unitCode": "wmoUnit:km_h-1", "value": 14.8},
        "windChill": {"unitCode": "wmoUnit:degC", "value": -7.2},
        "heatIndex": {"unitCode": "wmoUnit:degC", "value": None},
    }
    properties.update(overrides)
    return {"properties": properties}


def _observations(*observations):
    return FakeResponse(200, {"features": list(observations)})


def _unix(utc_hour):
    """An Open-Meteo `timeformat=unixtime` hour from a UTC `YYYY-MM-DDTHH:MM`."""
    return int(datetime.datetime.fromisoformat(utc_hour).replace(tzinfo=datetime.timezone.utc).timestamp())


def _open_meteo(hours=None, **overrides):
    """An Open-Meteo answer; `hours` are UTC. The defaults are 05:00 and 06:00 in New York."""
    hours = hours or ["2026-12-02T10:00", "2026-12-02T11:00"]
    hourly = {
        "time": [_unix(hour) for hour in hours],
        "temperature_2m": [27.9, 29.5][: len(hours)],
        "precipitation": [0.0, 0.01][: len(hours)],
        "weather_code": [71, 3][: len(hours)],
        "relative_humidity_2m": [80, 78][: len(hours)],
        "wind_speed_10m": [6.2, 7.0][: len(hours)],
        "apparent_temperature": [20.1, 22.0][: len(hours)],
    }
    hourly.update(overrides)
    return FakeResponse(200, {"timezone": "America/New_York", "utc_offset_seconds": -18000, "hourly": hourly})


def _as_method(get):
    """A stand-in for `requests.Session.get` that answers through `get`."""

    def session_get(self, url, **kwargs):
        return get(url, **kwargs)

    return session_get


@pytest.fixture
def http(monkeypatch):
    def install(routes):
        fake = FakeHttp(routes)
        monkeypatch.setattr(weather.requests.Session, "get", _as_method(fake))
        return fake

    return install


def _capture(start_time="0530", now=AFTER_START, latitude=LAT, longitude=LON):
    return weather.capture_weather(latitude, longitude, EVENT_DATE, start_time, now=now)


def test_capture_uses_nearest_nws_observation_to_start_time(http):
    fake = http(
        {
            POINTS_URL: _points(),
            STATIONS_URL: _stations(),
            OBSERVATIONS_URL: _observations(
                _observation("2026-12-02T11:51:00+00:00", temperature_c=5.0),
                _observation("2026-12-02T10:51:00+00:00"),
                _observation("2026-12-02T09:51:00+00:00", temperature_c=0.0),
            ),
        }
    )

    assert _capture() == {
        "status": "captured",
        "source": "nws",
        "station_id": "KCLT",
        "observed_at": "2026-12-02T10:51:00Z",
        "temperature_f": 28.0,
        "description": "Light Snow",
        "precipitation_last_hour_in": 0.02,
        "relative_humidity_pct": 86,
        "wind_speed_mph": 9,
        "wind_chill_f": 19.0,
        "feels_like_f": 19.0,
    }
    observations_call = fake.calls[-1]
    assert observations_call["params"] == {"start": "2026-12-02T09:00:00Z", "end": "2026-12-02T12:00:00Z"}
    assert all("User-Agent" in call["headers"] for call in fake.calls)
    assert all(0 < call["timeout"] <= 3 for call in fake.calls)


def test_nws_feels_like_is_the_air_temperature_without_wind_chill(http):
    calm = {"unitCode": "wmoUnit:degC", "value": None}
    http(
        {
            POINTS_URL: _points(),
            STATIONS_URL: _stations(),
            OBSERVATIONS_URL: _observations(_observation("2026-12-02T10:51:00+00:00", windChill=calm)),
        }
    )

    record = _capture()

    assert "wind_chill_f" not in record
    assert record["feels_like_f"] == record["temperature_f"] == 28.0


def test_capture_returns_none_before_the_start_time(http):
    fake = http({POINTS_URL: _points()})
    before_start = datetime.datetime(2026, 12, 2, 10, 0, tzinfo=datetime.timezone.utc)

    assert _capture(now=before_start) is None
    assert fake.urls() == [POINTS_URL]


def test_capture_falls_back_to_open_meteo_outside_nws_coverage(http):
    fake = http(
        {
            POINTS_URL: FakeResponse(404, {"title": "Data Unavailable For Requested Point"}),
            OPEN_METEO_URL: _open_meteo(),
        }
    )

    assert _capture() == {
        "status": "captured",
        "source": "open-meteo",
        "observed_at": "2026-12-02T10:00:00Z",
        "temperature_f": 27.9,
        "description": "Slight Snow",
        "relative_humidity_pct": 80,
        "wind_speed_mph": 6,
        "feels_like_f": 20.1,
        "precipitation_last_hour_in": 0.0,
    }
    params = fake.calls[-1]["params"]
    assert params["start_date"] == params["end_date"] == "2026-12-02"
    assert params["timezone"] == "auto"
    assert params["timeformat"] == "unixtime"
    assert params["temperature_unit"] == "fahrenheit"
    assert params["precipitation_unit"] == "inch"


def test_open_meteo_picks_the_hour_nearest_the_start(http):
    http({POINTS_URL: FakeResponse(404), OPEN_METEO_URL: _open_meteo()})

    record = _capture(start_time="0545")

    assert record["observed_at"] == "2026-12-02T11:00:00Z"
    assert record["temperature_f"] == 29.5
    assert record["description"] == "Overcast"
    assert record["precipitation_last_hour_in"] == 0.01


def test_open_meteo_returns_none_before_the_start_time(http):
    http({POINTS_URL: FakeResponse(404), OPEN_METEO_URL: _open_meteo()})
    before_start = datetime.datetime(2026, 12, 2, 10, 0, tzinfo=datetime.timezone.utc)

    assert _capture(now=before_start) is None


@pytest.mark.parametrize(
    "observations",
    [
        _observations(),
        _observations(_observation("2026-12-02T10:51:00+00:00", temperature_c=None)),
        _observations(_observation("2026-12-02T08:51:00+00:00")),
    ],
    ids=["none_returned", "temperature_missing", "outside_90_minutes"],
)
def test_capture_falls_back_to_open_meteo_without_a_usable_nws_observation(http, observations):
    http(
        {
            POINTS_URL: _points(),
            STATIONS_URL: _stations(),
            OBSERVATIONS_URL: observations,
            OPEN_METEO_URL: _open_meteo(),
        }
    )

    assert _capture()["source"] == "open-meteo"


def test_capture_falls_back_to_open_meteo_when_nws_times_out(http):
    http({POINTS_URL: requests.Timeout("slow"), OPEN_METEO_URL: _open_meteo()})

    assert _capture()["source"] == "open-meteo"


def test_capture_is_unavailable_when_neither_source_has_a_reading(http, caplog):
    http(
        {
            POINTS_URL: FakeResponse(404, {}),
            OPEN_METEO_URL: FakeResponse(400, {"error": True, "reason": "start_date is out of allowed range"}),
        }
    )

    assert _capture() == {"status": "unavailable"}
    assert "slack.backblast.weather_unavailable" in caplog.text


def test_capture_is_unavailable_when_open_meteo_has_no_temperature(http):
    http(
        {
            POINTS_URL: FakeResponse(404, {}),
            OPEN_METEO_URL: _open_meteo(hours=["2026-12-02T10:00"], temperature_2m=[None]),
        }
    )

    assert _capture() == {"status": "unavailable"}


@pytest.mark.parametrize(
    ("nws", "open_meteo"),
    [
        (requests.ConnectionError("down"), FakeResponse(404, {})),
        (FakeResponse(404, {}), requests.ConnectionError("down")),
        (FakeResponse(404, {}), FakeResponse(500, {})),
        (FakeResponse(404, {}), FakeResponse(429, {})),
        (FakeResponse(404, {}), FakeResponse(401, {})),
        (FakeResponse(404, {}), FakeResponse(403, {})),
    ],
    ids=[
        "nws_down",
        "open_meteo_down",
        "open_meteo_5xx",
        "open_meteo_rate_limited",
        "open_meteo_unauthorized",
        "open_meteo_forbidden",
    ],
)
def test_capture_stores_nothing_when_a_source_failed_without_answering(http, nws, open_meteo):
    http({POINTS_URL: nws, OPEN_METEO_URL: open_meteo})

    assert _capture() is None


def test_capture_makes_no_request_for_a_workout_days_away(http):
    fake = http({})
    days_before = datetime.datetime(2026, 11, 30, 12, 0, tzinfo=datetime.timezone.utc)

    assert _capture(now=days_before) is None
    assert fake.calls == []


def test_slow_nws_leaves_time_for_open_meteo(http, monkeypatch):
    clock = {"now": 0.0}
    monkeypatch.setattr(weather.time, "monotonic", lambda: clock["now"])
    fake = http(
        {
            POINTS_URL: _points(),
            STATIONS_URL: _stations(),
            OBSERVATIONS_URL: requests.Timeout("slow"),
            OPEN_METEO_URL: _open_meteo(),
        }
    )
    real_call = fake.__call__

    def slow_call(url, params=None, headers=None, timeout=None, stream=False):
        try:
            return real_call(url, params=params, headers=headers, timeout=timeout, stream=stream)
        finally:
            clock["now"] += timeout

    monkeypatch.setattr(weather.requests.Session, "get", _as_method(slow_call))

    record = _capture()

    assert record["source"] == "open-meteo"
    assert fake.calls[-1]["url"] == OPEN_METEO_URL
    assert fake.calls[-1]["timeout"] == weather.REQUEST_TIMEOUT_SECONDS
    assert clock["now"] <= weather.TOTAL_BUDGET_SECONDS


class TricklingResponse(FakeResponse):
    """Sends its body one byte per second of the patched clock, as a stuck server might."""

    def __init__(self, clock, payload):
        super().__init__(200, payload)
        self._clock = clock

    def chunks(self):
        for byte in json.dumps(self._payload).encode():
            self._clock["now"] += 1.0
            yield bytes([byte])


def test_a_trickling_nws_response_is_cut_off_and_open_meteo_answers(http, monkeypatch):
    clock = {"now": 0.0}
    monkeypatch.setattr(weather.time, "monotonic", lambda: clock["now"])
    points_payload = {"properties": {"timeZone": "America/New_York", "observationStations": STATIONS_URL}}
    fake = http({POINTS_URL: TricklingResponse(clock, points_payload), OPEN_METEO_URL: _open_meteo()})

    record = _capture()

    assert record["source"] == "open-meteo"
    assert fake.urls() == [POINTS_URL, OPEN_METEO_URL]
    assert all(call["stream"] for call in fake.calls)
    assert clock["now"] <= weather.NWS_BUDGET_SECONDS + 1


def test_open_meteo_places_the_start_in_the_workout_dates_offset(http):
    # A July workout in New York runs on daylight time (UTC-4), even when Open-Meteo
    # reports the standard-time offset in force when the request is made.
    http({POINTS_URL: FakeResponse(404), OPEN_METEO_URL: _open_meteo(hours=["2026-07-01T09:00", "2026-07-01T10:00"])})
    after_start = datetime.datetime(2026, 7, 1, 12, 0, tzinfo=datetime.timezone.utc)

    record = weather.capture_weather(LAT, LON, datetime.date(2026, 7, 1), "0530", now=after_start)

    assert record["observed_at"] == "2026-07-01T09:00:00Z"


def test_open_meteo_before_a_daylight_time_start_stores_nothing(http):
    # 05:30 EDT is 09:30 UTC; read with the -5h standard offset it would look like 10:30.
    http({POINTS_URL: FakeResponse(404), OPEN_METEO_URL: _open_meteo(hours=["2026-07-01T09:00", "2026-07-01T10:00"])})
    between = datetime.datetime(2026, 7, 1, 9, 45, tzinfo=datetime.timezone.utc)

    assert weather.capture_weather(LAT, LON, datetime.date(2026, 7, 1), "0530", now=between)["source"] == "open-meteo"
    before = datetime.datetime(2026, 7, 1, 9, 15, tzinfo=datetime.timezone.utc)
    assert weather.capture_weather(LAT, LON, datetime.date(2026, 7, 1), "0530", now=before) is None


def test_open_meteo_reads_the_next_days_midnight_for_a_late_start(http):
    # 23:45 EST on 2026-12-02 is 04:45 UTC on the 3rd; local midnight (05:00 UTC) is nearest.
    fake = http(
        {POINTS_URL: FakeResponse(404), OPEN_METEO_URL: _open_meteo(hours=["2026-12-03T04:00", "2026-12-03T05:00"])}
    )
    after_start = datetime.datetime(2026, 12, 3, 6, 0, tzinfo=datetime.timezone.utc)

    record = _capture(start_time="2345", now=after_start)

    assert record["observed_at"] == "2026-12-03T05:00:00Z"
    params = fake.calls[-1]["params"]
    assert (params["start_date"], params["end_date"]) == ("2026-12-02", "2026-12-03")


class BrokenStreamResponse(FakeResponse):
    def read1(self, amt=None, decode_content=None):
        raise urllib3.exceptions.ReadTimeoutError(None, "/points", "read timed out")


def test_a_read_timeout_mid_body_counts_as_an_outage(http, caplog):
    http({POINTS_URL: BrokenStreamResponse(200), OPEN_METEO_URL: FakeResponse(404, {})})

    assert _capture() is None
    assert "Traceback" not in caplog.text


class GzipResponse(FakeResponse):
    """A gzip body sent one byte per second of the patched clock (or all at once without one)."""

    def __init__(self, payload, clock=None):
        super().__init__(200, payload, headers={"Content-Encoding": "gzip"})
        self._clock = clock

    def chunks(self):
        compressed = gzip.compress(json.dumps(self._payload).encode())
        if self._clock is None:
            yield compressed
            return
        for byte in compressed:
            self._clock["now"] += 1.0
            yield bytes([byte])


def test_requests_ask_for_an_uncompressed_reply(http):
    fake = http({POINTS_URL: FakeResponse(404), OPEN_METEO_URL: _open_meteo()})

    _capture()

    assert all(call["headers"]["Accept-Encoding"] == "identity" for call in fake.calls)


def test_a_compressed_reply_is_decompressed(http):
    open_meteo = _open_meteo()
    http({POINTS_URL: FakeResponse(404), OPEN_METEO_URL: GzipResponse(open_meteo._payload)})

    assert _capture()["temperature_f"] == 27.9


def test_a_trickling_compressed_reply_is_cut_off_at_the_deadline(http, monkeypatch):
    clock = {"now": 0.0}
    monkeypatch.setattr(weather.time, "monotonic", lambda: clock["now"])
    points_payload = {"properties": {"timeZone": "America/New_York", "observationStations": STATIONS_URL}}
    fake = http({POINTS_URL: GzipResponse(points_payload, clock), OPEN_METEO_URL: _open_meteo()})

    assert _capture()["source"] == "open-meteo"
    assert fake.urls() == [POINTS_URL, OPEN_METEO_URL]
    assert clock["now"] <= weather.NWS_BUDGET_SECONDS + 1


class TricklingServer:
    """A local server that sends HTTP headers one byte at a time and never finishes them.

    With a TLS context it completes the handshake first, so the headers trickle over HTTPS.
    """

    def __init__(self, tls_context=None):
        self._listener = socket.create_server(("127.0.0.1", 0))
        self._tls_context = tls_context
        self._stop = threading.Event()
        self.requests_received = 0
        threading.Thread(target=self._serve, daemon=True).start()
        scheme = "https" if tls_context else "http"
        self.url = f"{scheme}://127.0.0.1:{self._listener.getsockname()[1]}"

    def _serve(self):
        while not self._stop.is_set():
            try:
                connection, _ = self._listener.accept()
            except OSError:
                return
            threading.Thread(target=self._trickle, args=(connection,), daemon=True).start()

    def _trickle(self, connection):
        try:
            if self._tls_context:
                connection = self._tls_context.wrap_socket(connection, server_side=True)
            with connection:
                connection.recv(65536)
                self.requests_received += 1
                for byte in b"HTTP/1.1 200 OK\r\n" + b"X-Slow: 1\r\n" * 1000:
                    if self._stop.is_set():
                        return
                    connection.sendall(bytes([byte]))
                    time.sleep(0.05)
        except OSError:
            return

    def stop(self):
        self._stop.set()
        self._listener.close()
        # Let any abandoned lookup see its connection close and finish before the test ends.
        for thread in threading.enumerate():
            if thread.name == "backblast-weather":
                thread.join(timeout=5)


@pytest.fixture
def trickling_server():
    server = TricklingServer()
    yield server
    server.stop()


@pytest.fixture
def trickling_tls_server(tmp_path, monkeypatch):
    """A trickling HTTPS server whose self-signed certificate requests is told to trust."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
    now = datetime.datetime.now(datetime.timezone.utc)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(hours=1))
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), critical=False)
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    cert_path = tmp_path / "cert.pem"
    key_path = tmp_path / "key.pem"
    cert_path.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(
        key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    )
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert_path, key_path)
    monkeypatch.setenv("REQUESTS_CA_BUNDLE", str(cert_path))
    server = TricklingServer(context)
    yield server
    server.stop()


def _point_lookups_at(monkeypatch, url):
    monkeypatch.setattr(weather, "NWS_BASE_URL", url)
    monkeypatch.setattr(weather, "OPEN_METEO_URL", url)
    monkeypatch.setattr(weather, "TOTAL_BUDGET_SECONDS", 1.0)
    monkeypatch.setattr(weather, "NWS_BUDGET_SECONDS", 0.5)


def _lookups_running():
    return any(thread.name == "backblast-weather" for thread in threading.enumerate())


def _assert_the_lookup_stops():
    gives_up_at = time.monotonic() + 1
    while _lookups_running() and time.monotonic() < gives_up_at:
        time.sleep(0.05)
    assert not _lookups_running()


def test_a_service_trickling_its_headers_cannot_hold_the_backblast(trickling_server, monkeypatch):
    _point_lookups_at(monkeypatch, trickling_server.url)

    started = time.monotonic()
    record = _capture()

    assert record is None
    assert time.monotonic() - started < 1.5


def test_the_abandoned_lookup_stops_while_the_service_keeps_trickling(trickling_server, monkeypatch):
    _point_lookups_at(monkeypatch, trickling_server.url)

    assert _capture() is None

    assert trickling_server.requests_received >= 1
    _assert_the_lookup_stops()


def test_an_abandoned_https_lookup_stops_too(trickling_tls_server, monkeypatch):
    _point_lookups_at(monkeypatch, trickling_tls_server.url)

    assert _capture() is None

    # The handshake succeeded, so the lookup was cut off mid-read over TLS.
    assert trickling_tls_server.requests_received >= 1
    _assert_the_lookup_stops()


def test_an_abandoned_lookup_through_a_proxy_stops_too(trickling_server, monkeypatch):
    for variable in ("NO_PROXY", "no_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        monkeypatch.delenv(variable, raising=False)
    monkeypatch.setenv("HTTP_PROXY", trickling_server.url)
    _point_lookups_at(monkeypatch, "http://weather.invalid")

    assert _capture() is None

    # The request reached the proxy rather than failing to resolve the made-up host.
    assert trickling_server.requests_received >= 1
    _assert_the_lookup_stops()


def test_weather_lines_escape_description_for_mrkdwn_only():
    record = _captured(temperature_f=50, description="Rain <!channel> & Wind")
    assert weather.weather_lines(record, pax_count=3)[0].endswith('Rain &lt;!channel&gt; &amp; Wind, 0.02" precip')
    assert weather.weather_lines(record, pax_count=3, bold=False)[0].endswith('Rain <!channel> & Wind, 0.02" precip')


def test_capture_never_raises_on_an_unexpected_response_shape(http, caplog):
    http(
        {
            POINTS_URL: _points(),
            STATIONS_URL: FakeResponse(200, ["not", "an", "object"]),
            OPEN_METEO_URL: FakeResponse(200, {"utc_offset_seconds": 0, "hourly": ["garbage"]}),
        }
    )

    assert _capture() is None
    assert "Traceback" in caplog.text


def _failure_records(caplog):
    return [record for record in caplog.records if record.getMessage() == "slack.backblast.weather_source_failed"]


def test_an_invalid_start_time_stores_nothing_and_makes_no_request(http):
    fake = http({})

    assert _capture(start_time="5:30") is None
    assert fake.calls == []


def test_an_open_meteo_rejection_that_is_not_about_the_date_is_retried(http, caplog):
    reason = "Cannot initialize WeatherVariable from invalid String value apparent_temperature"
    http({POINTS_URL: FakeResponse(404, {}), OPEN_METEO_URL: FakeResponse(400, {"error": True, "reason": reason})})

    assert _capture() is None
    open_meteo = next(record for record in _failure_records(caplog) if record.json_fields["source"] == "open-meteo")
    assert open_meteo.levelno == logging.WARNING
    assert open_meteo.json_fields["status"] == 400
    assert reason in open_meteo.json_fields["reason"]


def test_a_lasting_rejection_is_logged_as_a_warning_with_its_status(http, caplog):
    http({POINTS_URL: FakeResponse(403, {}), OPEN_METEO_URL: FakeResponse(429, {})})

    assert _capture() is None
    records = _failure_records(caplog)
    assert [(r.json_fields["source"], r.levelno, r.json_fields["status"]) for r in records] == [
        ("nws", logging.WARNING, 403),
        ("open-meteo", logging.WARNING, 429),
    ]


def test_a_server_error_stays_at_info(http, caplog):
    http({POINTS_URL: FakeResponse(503, {}), OPEN_METEO_URL: requests.Timeout("slow")})

    assert _capture() is None
    assert [(r.json_fields["source"], r.levelno) for r in _failure_records(caplog)] == [
        ("nws", logging.INFO),
        ("open-meteo", logging.INFO),
    ]


def test_log_lines_carry_the_callers_ids(http, caplog):
    http({POINTS_URL: FakeResponse(404, {}), OPEN_METEO_URL: FakeResponse(500, {})})

    weather.capture_weather(
        LAT, LON, EVENT_DATE, "0530", now=AFTER_START, log_context={"event_instance_id": 42, "location_id": 7}
    )

    records = _failure_records(caplog)
    assert len(records) == 2
    assert all(r.json_fields["event_instance_id"] == 42 and r.json_fields["location_id"] == 7 for r in records)


def test_a_crash_setting_up_the_lookup_is_logged_as_a_bug_not_a_timeout(http, monkeypatch, caplog):
    http({})

    def broken_session(sockets):
        raise RuntimeError("adapter changed")

    monkeypatch.setattr(weather, "_tracked_session", broken_session)

    assert _capture() is None
    [record] = _failure_records(caplog)
    assert record.levelno == logging.WARNING
    assert record.json_fields["error_type"] == "RuntimeError"
    assert "adapter changed" in caplog.text


@pytest.mark.parametrize(
    ("stations_url", "station_id"),
    [
        ("http://169.254.169.254/computeMetadata/v1/", "KCLT"),
        ("https://api.weather.gov.example.com/stations", "KCLT"),
        (STATIONS_URL, "../../internal"),
    ],
    ids=["metadata_server", "lookalike_host", "path_in_station_id"],
)
def test_nws_links_off_its_own_host_are_not_followed(http, stations_url, station_id):
    points = FakeResponse(200, {"properties": {"timeZone": "America/New_York", "observationStations": stations_url}})
    stations = FakeResponse(200, {"features": [{"properties": {"stationIdentifier": station_id}}]})
    fake = http({POINTS_URL: points, STATIONS_URL: stations, OPEN_METEO_URL: _open_meteo()})

    assert _capture()["source"] == "open-meteo"
    assert all(url in (POINTS_URL, STATIONS_URL, OPEN_METEO_URL) for url in fake.urls())


def test_a_workout_east_of_utc_that_has_started_is_captured(http):
    # 05:30 in Berlin in winter is 04:30 UTC, half an hour before "now".
    hourly = {
        "time": [_unix("2026-12-02T04:00")],
        "temperature_2m": [30.0],
        "apparent_temperature": [24.0],
    }
    berlin = FakeResponse(200, {"timezone": "Europe/Berlin", "utc_offset_seconds": 3600, "hourly": hourly})
    http({POINTS_URL: FakeResponse(404, {}), OPEN_METEO_URL: berlin})
    now = datetime.datetime(2026, 12, 2, 5, 0, tzinfo=datetime.timezone.utc)

    result = _capture(start_time="0530", now=now)

    assert result["source"] == "open-meteo"
    assert result["observed_at"] == "2026-12-02T04:00:00Z"


def test_nws_feels_like_is_the_heat_index_on_a_hot_morning(http):
    http(
        {
            POINTS_URL: _points(),
            STATIONS_URL: _stations(),
            OBSERVATIONS_URL: _observations(
                _observation(
                    "2026-12-02T10:51:00+00:00",
                    temperature_c=32.0,
                    windChill={"unitCode": "wmoUnit:degC", "value": None},
                    heatIndex={"unitCode": "wmoUnit:degC", "value": 35.0},
                )
            ),
        }
    )

    result = _capture()

    assert result["temperature_f"] == 89.6
    assert result["feels_like_f"] == result["heat_index_f"] == 95.0
