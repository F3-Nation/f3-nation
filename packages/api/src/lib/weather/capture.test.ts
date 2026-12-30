import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { logError, logInfo, logWarn } = vi.hoisted(() => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock("../../logger", () => ({ logError, logInfo, logWarn }));

import { captureWeather } from "./capture";

const LAT = 35.2271;
const LON = -80.8431;
const EVENT_DATE = "2026-12-02";
// 05:30 US/Eastern on 2026-12-02 is 10:30 UTC.
const AFTER_START = new Date("2026-12-02T12:00:00Z");
const POINTS_URL = "https://api.weather.gov/points/35.2271,-80.8431";
const STATIONS_URL = "https://api.weather.gov/gridpoints/GSP/119,65/stations";
const OBSERVATIONS_URL = "https://api.weather.gov/stations/KCLT/observations";
const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";

type Answer = () => Response | Promise<Response>;
type Route = Answer | Error;

interface Call {
  url: string;
  params: Record<string, string>;
  headers: Headers;
  signal: AbortSignal | undefined;
  at: number;
}

const reply =
  (status: number, payload: unknown = null): Answer =>
  () =>
    new Response(JSON.stringify(payload), { status });

/** A fake `fetch` that answers by URL (without its query) and records every call. */
function fakeHttp(routes: Record<string, Route>) {
  const calls: Call[] = [];
  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    const key = `${url.origin}${url.pathname}`;
    calls.push({
      url: key,
      params: Object.fromEntries(url.searchParams),
      headers: new Headers(init?.headers),
      signal: init?.signal ?? undefined,
      at: Date.now(),
    });
    const route = routes[key];
    if (route === undefined) throw new Error(`Unexpected request to ${key}`);
    if (route instanceof Error) throw route;
    return route();
  }) as typeof fetch;
  return { fetchImpl, calls, urls: () => calls.map((call) => call.url) };
}

const points = (stationsUrl = STATIONS_URL) =>
  reply(200, {
    properties: {
      timeZone: "America/New_York",
      observationStations: stationsUrl,
    },
  });

const stations = (...ids: string[]) =>
  reply(200, {
    features: (ids.length ? ids : ["KCLT", "KJQF"]).map((id) => ({
      properties: { stationIdentifier: id },
    })),
  });

function observation(
  timestamp: string,
  temperatureC: number | null = -2.2,
  overrides: Record<string, unknown> = {},
) {
  return {
    properties: {
      timestamp,
      textDescription: "Light Snow",
      temperature: { unitCode: "wmoUnit:degC", value: temperatureC },
      precipitationLastHour: { unitCode: "wmoUnit:mm", value: 0.508 },
      relativeHumidity: { unitCode: "wmoUnit:percent", value: 86.2 },
      windSpeed: { unitCode: "wmoUnit:km_h-1", value: 14.8 },
      windChill: { unitCode: "wmoUnit:degC", value: -7.2 },
      heatIndex: { unitCode: "wmoUnit:degC", value: null },
      ...overrides,
    },
  };
}

const observations = (...features: unknown[]) => reply(200, { features });

/** An Open-Meteo `timeformat=unixtime` hour from a UTC `YYYY-MM-DDTHH:MM`. */
const unix = (utcHour: string) => Date.parse(`${utcHour}:00Z`) / 1000;

/** An Open-Meteo answer; `hours` are UTC. The defaults are 05:00 and 06:00 in New York. */
function openMeteo(
  hours: string[] = ["2026-12-02T10:00", "2026-12-02T11:00"],
  overrides: Record<string, unknown> = {},
  zone: Record<string, unknown> = {
    timezone: "America/New_York",
    utc_offset_seconds: -18000,
  },
) {
  const n = hours.length;
  return reply(200, {
    ...zone,
    hourly: {
      time: hours.map(unix),
      temperature_2m: [27.9, 29.5].slice(0, n),
      precipitation: [0.0, 0.01].slice(0, n),
      weather_code: [71, 3].slice(0, n),
      relative_humidity_2m: [80, 78].slice(0, n),
      wind_speed_10m: [6.2, 7.0].slice(0, n),
      apparent_temperature: [20.1, 22.0].slice(0, n),
      ...overrides,
    },
  });
}

const never = <T>() => new Promise<T>(() => undefined);
const after = (ms: number, answer: Answer) =>
  new Promise<Response>((resolve) => setTimeout(() => resolve(answer()), ms));

function capture(
  http: ReturnType<typeof fakeHttp>,
  overrides: Partial<Parameters<typeof captureWeather>[0]> = {},
) {
  return captureWeather({
    latitude: LAT,
    longitude: LON,
    startDate: EVENT_DATE,
    startTime: "0530",
    now: AFTER_START,
    fetchImpl: http.fetchImpl,
    ...overrides,
  });
}

/** The ctx of every `weather_source_failed` line, with the level it was logged at. */
function failureLines() {
  const lines: { level: "info" | "warn"; ctx: Record<string, unknown> }[] = [];
  for (const [level, mock] of [
    ["info", logInfo],
    ["warn", logWarn],
  ] as const) {
    for (const call of mock.mock.calls as [string, Record<string, unknown>][]) {
      if (call[0] === "api.backblast.weather_source_failed") {
        lines.push({ level, ctx: call[1] });
      }
    }
  }
  return lines;
}

const lineFor = (source: string) =>
  failureLines().find((line) => line.ctx.source === source);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("captureWeather from NWS", () => {
  it("uses the nearest NWS observation to the start time", async () => {
    const http = fakeHttp({
      [POINTS_URL]: points(),
      [STATIONS_URL]: stations(),
      [OBSERVATIONS_URL]: observations(
        observation("2026-12-02T11:51:00+00:00", 5.0),
        observation("2026-12-02T10:51:00+00:00"),
        observation("2026-12-02T09:51:00+00:00", 0.0),
      ),
    });

    await expect(capture(http)).resolves.toEqual({
      status: "captured",
      source: "nws",
      station_id: "KCLT",
      observed_at: "2026-12-02T10:51:00Z",
      temperature_f: 28.0,
      description: "Light Snow",
      precipitation_last_hour_in: 0.02,
      relative_humidity_pct: 86,
      wind_speed_mph: 9,
      wind_chill_f: 19.0,
      feels_like_f: 19.0,
    });
    expect(http.urls()).toEqual([POINTS_URL, STATIONS_URL, OBSERVATIONS_URL]);
    expect(http.calls.at(-1)?.params).toEqual({
      start: "2026-12-02T09:00:00Z",
      end: "2026-12-02T12:00:00Z",
    });
    for (const call of http.calls) {
      expect(call.headers.get("User-Agent")).toBe(
        "F3NationAPI/1.0 (https://github.com/F3-Nation/f3-nation)",
      );
      expect(call.headers.get("Accept")).toBe(
        "application/geo+json, application/json",
      );
      expect(call.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("uses the air temperature as feels-like without a wind chill", async () => {
    const calm = { unitCode: "wmoUnit:degC", value: null };
    const http = fakeHttp({
      [POINTS_URL]: points(),
      [STATIONS_URL]: stations(),
      [OBSERVATIONS_URL]: observations(
        observation("2026-12-02T10:51:00+00:00", -2.2, { windChill: calm }),
      ),
    });

    const record = await capture(http);

    expect(record).not.toHaveProperty("wind_chill_f");
    expect(record).toMatchObject({ temperature_f: 28.0, feels_like_f: 28.0 });
  });

  it("uses the heat index as feels-like on a hot morning", async () => {
    const http = fakeHttp({
      [POINTS_URL]: points(),
      [STATIONS_URL]: stations(),
      [OBSERVATIONS_URL]: observations(
        observation("2026-12-02T10:51:00+00:00", 32.0, {
          windChill: { unitCode: "wmoUnit:degC", value: null },
          heatIndex: { unitCode: "wmoUnit:degC", value: 35.0 },
        }),
      ),
    });

    await expect(capture(http)).resolves.toMatchObject({
      temperature_f: 89.6,
      heat_index_f: 95.0,
      feels_like_f: 95.0,
    });
  });

  it("stores nothing before the start time and asks NWS nothing further", async () => {
    const http = fakeHttp({ [POINTS_URL]: points() });

    await expect(
      capture(http, { now: new Date("2026-12-02T10:00:00Z") }),
    ).resolves.toBeNull();
    expect(http.urls()).toEqual([POINTS_URL]);
  });

  it.each([
    ["metadata_server", "http://169.254.169.254/computeMetadata/v1/", "KCLT"],
    ["lookalike_host", "https://api.weather.gov.example.com/stations", "KCLT"],
    ["path_in_station_id", STATIONS_URL, "../../internal"],
  ])(
    "does not follow NWS links off its own host (%s)",
    async (_, stationsUrl, stationId) => {
      const http = fakeHttp({
        [POINTS_URL]: points(stationsUrl),
        [STATIONS_URL]: stations(stationId),
        [OPEN_METEO_URL]: openMeteo(),
      });

      await expect(capture(http)).resolves.toMatchObject({
        source: "open-meteo",
      });
      for (const url of http.urls()) {
        expect([POINTS_URL, STATIONS_URL, OPEN_METEO_URL]).toContain(url);
      }
      expect(lineFor("nws")).toMatchObject({
        level: "warn",
        ctx: { error_type: "UnexpectedResponse" },
      });
    },
  );

  it("converts each NWS unit and drops a quantity in an unknown unit", async () => {
    const http = fakeHttp({
      [POINTS_URL]: points(),
      [STATIONS_URL]: stations(),
      [OBSERVATIONS_URL]: observations(
        observation("2026-12-02T10:51:00Z", null, {
          textDescription: "",
          temperature: { unitCode: "wmoUnit:degF", value: 41.04 },
          precipitationLastHour: { unitCode: "wmoUnit:m", value: 0.0127 },
          windSpeed: { unitCode: "wmoUnit:m_s-1", value: 4.4704 },
          relativeHumidity: { unitCode: "wmoUnit:furlong", value: 50 },
          windChill: null,
        }),
      ),
    });

    await expect(capture(http)).resolves.toEqual({
      status: "captured",
      source: "nws",
      station_id: "KCLT",
      observed_at: "2026-12-02T10:51:00Z",
      temperature_f: 41.0,
      precipitation_last_hour_in: 0.5,
      wind_speed_mph: 10,
      feels_like_f: 41.0,
    });
  });

  it("falls back to Open-Meteo when NWS lists no stations", async () => {
    const http = fakeHttp({
      [POINTS_URL]: points(),
      [STATIONS_URL]: reply(200, { features: null }),
      [OPEN_METEO_URL]: openMeteo(),
    });

    await expect(capture(http)).resolves.toMatchObject({
      source: "open-meteo",
    });
    expect(lineFor("nws")).toEqual({
      level: "info",
      ctx: { source: "nws", reason: "no NWS stations" },
    });
  });

  it.each([
    [
      "an unknown time zone",
      {
        [POINTS_URL]: reply(200, {
          properties: {
            timeZone: "Mars/Olympus",
            observationStations: STATIONS_URL,
          },
        }),
      },
    ],
    [
      "a timestamp without an offset",
      {
        [POINTS_URL]: points(),
        [STATIONS_URL]: stations(),
        [OBSERVATIONS_URL]: observations(observation("2026-12-02T10:51:00")),
      },
    ],
    [
      "a unit code that isn't text",
      {
        [POINTS_URL]: points(),
        [STATIONS_URL]: stations(),
        [OBSERVATIONS_URL]: observations(
          observation("2026-12-02T10:51:00Z", -2.2, {
            temperature: { unitCode: 7, value: -2.2 },
          }),
        ),
      },
    ],
  ])(
    "treats %s from NWS as an unexpected response",
    async (_, nwsRoutes: Record<string, Route>) => {
      const http = fakeHttp({ ...nwsRoutes, [OPEN_METEO_URL]: openMeteo() });

      await expect(capture(http)).resolves.toMatchObject({
        source: "open-meteo",
      });
      expect(lineFor("nws")).toMatchObject({
        level: "warn",
        ctx: { error_type: "UnexpectedResponse" },
      });
    },
  );
});

describe("captureWeather from Open-Meteo", () => {
  it("is unavailable when Open-Meteo returns no hours", async () => {
    const http = fakeHttp({
      [POINTS_URL]: reply(404),
      [OPEN_METEO_URL]: openMeteo([]),
    });

    await expect(capture(http)).resolves.toEqual({ status: "unavailable" });
  });

  it.each([
    ["no zone at all", { hourly: { time: [] } }],
    ["hours that aren't numbers", { timezone: "UTC", hourly: { time: ["x"] } }],
    ["no hour list", { timezone: "UTC", hourly: {} }],
    [
      "a reading that isn't a number",
      { timezone: "UTC", hourly: { time: [0], temperature_2m: ["cold"] } },
    ],
    [
      "readings that aren't a list",
      { timezone: "UTC", hourly: { time: [0], temperature_2m: 30 } },
    ],
  ])("stores nothing for an Open-Meteo reply with %s", async (_, payload) => {
    const http = fakeHttp({
      [POINTS_URL]: reply(404),
      [OPEN_METEO_URL]: reply(200, payload),
    });

    await expect(capture(http)).resolves.toBeNull();
    expect(lineFor("open-meteo")).toMatchObject({
      level: "warn",
      ctx: { error_type: "UnexpectedResponse" },
    });
  });

  it.each([
    ["a body that isn't JSON", "Bad Request", ""],
    ["a body that isn't an object", "[]", ""],
    ["a reason that isn't text", '{"reason": {"code": 1}}', '{"code":1}'],
    ["no reason", "{}", ""],
  ])("retries a 400 with %s", async (_, body, reason) => {
    const http = fakeHttp({
      [POINTS_URL]: reply(404),
      [OPEN_METEO_URL]: () => new Response(body, { status: 400 }),
    });

    await expect(capture(http)).resolves.toBeNull();
    expect(lineFor("open-meteo")?.ctx.reason).toBe(
      `Open-Meteo rejected the request: ${reason}`,
    );
  });

  it("falls back to Open-Meteo outside NWS coverage", async () => {
    const http = fakeHttp({
      [POINTS_URL]: reply(404, {
        title: "Data Unavailable For Requested Point",
      }),
      [OPEN_METEO_URL]: openMeteo(),
    });

    await expect(capture(http)).resolves.toEqual({
      status: "captured",
      source: "open-meteo",
      observed_at: "2026-12-02T10:00:00Z",
      temperature_f: 27.9,
      description: "Slight Snow",
      relative_humidity_pct: 80,
      wind_speed_mph: 6,
      feels_like_f: 20.1,
      precipitation_last_hour_in: 0.0,
    });
    expect(http.calls.at(-1)?.params).toEqual({
      latitude: "35.2271",
      longitude: "-80.8431",
      hourly:
        "temperature_2m,precipitation,weather_code,relative_humidity_2m,wind_speed_10m,apparent_temperature",
      temperature_unit: "fahrenheit",
      wind_speed_unit: "mph",
      precipitation_unit: "inch",
      timezone: "auto",
      timeformat: "unixtime",
      start_date: "2026-12-02",
      end_date: "2026-12-02",
    });
    expect(lineFor("nws")).toEqual({
      level: "info",
      ctx: { source: "nws", reason: "outside NWS coverage" },
    });
  });

  it("picks the hour nearest the start", async () => {
    const http = fakeHttp({
      [POINTS_URL]: reply(404),
      [OPEN_METEO_URL]: openMeteo(),
    });

    await expect(capture(http, { startTime: "0545" })).resolves.toMatchObject({
      observed_at: "2026-12-02T11:00:00Z",
      temperature_f: 29.5,
      description: "Overcast",
      precipitation_last_hour_in: 0.01,
    });
  });

  it("stores nothing before the start time", async () => {
    const http = fakeHttp({
      [POINTS_URL]: reply(404),
      [OPEN_METEO_URL]: openMeteo(),
    });

    await expect(
      capture(http, { now: new Date("2026-12-02T10:00:00Z") }),
    ).resolves.toBeNull();
  });

  it("places the start in the workout date's offset", async () => {
    // A July workout in New York runs on daylight time (UTC-4), even when
    // Open-Meteo reports the standard-time offset in force at request time.
    const http = fakeHttp({
      [POINTS_URL]: reply(404),
      [OPEN_METEO_URL]: openMeteo(["2026-07-01T09:00", "2026-07-01T10:00"]),
    });

    await expect(
      capture(http, {
        startDate: "2026-07-01",
        now: new Date("2026-07-01T12:00:00Z"),
      }),
    ).resolves.toMatchObject({ observed_at: "2026-07-01T09:00:00Z" });
  });

  it("stores nothing before a daylight-time start", async () => {
    // 05:30 EDT is 09:30 UTC; read with the -5h standard offset it would look like 10:30.
    const http = fakeHttp({
      [POINTS_URL]: reply(404),
      [OPEN_METEO_URL]: openMeteo(["2026-07-01T09:00", "2026-07-01T10:00"]),
    });
    const july = { startDate: "2026-07-01" };

    await expect(
      capture(http, { ...july, now: new Date("2026-07-01T09:45:00Z") }),
    ).resolves.toMatchObject({ source: "open-meteo" });
    await expect(
      capture(http, { ...july, now: new Date("2026-07-01T09:15:00Z") }),
    ).resolves.toBeNull();
  });

  it.each([
    // 01:30 happens twice in New York on 2026-11-01; standard time puts it at 06:30 UTC.
    ["repeated", "2026-11-01", "0130", "2026-11-01", "06:00"],
    // 02:30 is skipped on 2026-03-08; read on standard time it is 07:30 UTC.
    ["skipped", "2026-03-08", "0230", "2026-03-08", "07:00"],
  ])(
    "reads a %s wall-clock time on standard time",
    async (_, startDate, startTime, day, expectedHour) => {
      const http = fakeHttp({
        [POINTS_URL]: reply(404),
        [OPEN_METEO_URL]: openMeteo(
          ["05:00", "06:00", "07:00", "08:00"].map((h) => `${day}T${h}`),
          { temperature_2m: [40, 41, 42, 43] },
        ),
      });

      await expect(
        capture(http, {
          startDate,
          startTime,
          now: new Date(`${day}T12:00:00Z`),
        }),
      ).resolves.toMatchObject({
        observed_at: `${day}T${expectedHour}:00Z`,
      });
    },
  );

  it.each([
    // 030 on 2026-07-01 (EDT, UTC-4) is 00:30 AM -> 04:30 UTC (nearest hour 04:00).
    ["030", "2026-07-01", "04:00"],
    // 130 on 2026-07-01 (EDT, UTC-4) is 01:30 AM -> 05:30 UTC (nearest hour 05:00), not 13:00 EDT.
    ["130", "2026-07-01", "05:00"],
    // 215 on 2026-07-01 (EDT, UTC-4) is 02:15 AM -> 06:15 UTC (nearest hour 06:00), not 21:05 EDT.
    ["215", "2026-07-01", "06:00"],
    // 239 on 2026-07-01 (EDT, UTC-4) is 02:39 AM -> 06:39 UTC (nearest hour 07:00), not 23:09 EDT.
    ["239", "2026-07-01", "07:00"],
  ])(
    "parses unpadded 3-digit start time %j without matching a two-digit hour",
    async (startTime, day, expectedHour) => {
      const http = fakeHttp({
        [POINTS_URL]: reply(404),
        [OPEN_METEO_URL]: openMeteo(
          ["04:00", "05:00", "06:00", "07:00", "08:00"].map(
            (h) => `${day}T${h}`,
          ),
          { temperature_2m: [39, 40, 41, 42, 43] },
        ),
      });

      await expect(
        capture(http, {
          startDate: day,
          startTime,
          now: new Date(`${day}T12:00:00Z`),
        }),
      ).resolves.toMatchObject({
        observed_at: `${day}T${expectedHour}:00Z`,
      });
    },
  );

  it("falls back to utc_offset_seconds for a zone name it doesn't know", async () => {
    const http = fakeHttp({
      [POINTS_URL]: reply(404),
      [OPEN_METEO_URL]: openMeteo(
        ["2026-12-02T10:00", "2026-12-02T11:00"],
        {},
        { timezone: "Not/A_Zone", utc_offset_seconds: -18000 },
      ),
    });

    await expect(capture(http, { startTime: "0545" })).resolves.toMatchObject({
      observed_at: "2026-12-02T11:00:00Z",
    });
  });

  it("reads the next day's midnight for a late start", async () => {
    // 23:45 EST on 2026-12-02 is 04:45 UTC on the 3rd; local midnight (05:00 UTC) is nearest.
    const http = fakeHttp({
      [POINTS_URL]: reply(404),
      [OPEN_METEO_URL]: openMeteo(["2026-12-03T04:00", "2026-12-03T05:00"]),
    });

    await expect(
      capture(http, {
        startTime: "2345",
        now: new Date("2026-12-03T06:00:00Z"),
      }),
    ).resolves.toMatchObject({ observed_at: "2026-12-03T05:00:00Z" });
    const { start_date, end_date } = http.calls.at(-1)?.params ?? {};
    expect([start_date, end_date]).toEqual(["2026-12-02", "2026-12-03"]);
  });

  it("captures a workout east of UTC that has started", async () => {
    // 05:30 in Berlin in winter is 04:30 UTC, half an hour before "now".
    const http = fakeHttp({
      [POINTS_URL]: reply(404, {}),
      [OPEN_METEO_URL]: reply(200, {
        timezone: "Europe/Berlin",
        utc_offset_seconds: 3600,
        hourly: {
          time: [unix("2026-12-02T04:00")],
          temperature_2m: [30.0],
          apparent_temperature: [24.0],
        },
      }),
    });

    await expect(
      capture(http, { now: new Date("2026-12-02T05:00:00Z") }),
    ).resolves.toEqual({
      status: "captured",
      source: "open-meteo",
      observed_at: "2026-12-02T04:00:00Z",
      temperature_f: 30.0,
      feels_like_f: 24.0,
    });
  });

  it("rounds exact ties to even decimals and whole numbers half up", async () => {
    const http = fakeHttp({
      [POINTS_URL]: reply(404),
      [OPEN_METEO_URL]: openMeteo(["2026-12-02T10:00"], {
        temperature_2m: [28.25],
        apparent_temperature: [20.75],
        precipitation: [0.125],
        relative_humidity_2m: [80.5],
        wind_speed_10m: [6.49],
      }),
    });

    await expect(capture(http)).resolves.toMatchObject({
      temperature_f: 28.2,
      feels_like_f: 20.8,
      precipitation_last_hour_in: 0.12,
      relative_humidity_pct: 81,
      wind_speed_mph: 6,
    });
  });
});

describe("captureWeather fallback and retry rules", () => {
  it.each([
    ["none_returned", observations()],
    [
      "temperature_missing",
      observations(observation("2026-12-02T10:51:00+00:00", null)),
    ],
    [
      "outside_90_minutes",
      observations(observation("2026-12-02T08:51:00+00:00")),
    ],
  ])(
    "falls back to Open-Meteo without a usable NWS observation (%s)",
    async (_, nwsObservations) => {
      const http = fakeHttp({
        [POINTS_URL]: points(),
        [STATIONS_URL]: stations(),
        [OBSERVATIONS_URL]: nwsObservations,
        [OPEN_METEO_URL]: openMeteo(),
      });

      await expect(capture(http)).resolves.toMatchObject({
        source: "open-meteo",
      });
    },
  );

  it("falls back to Open-Meteo when NWS times out", async () => {
    const http = fakeHttp({
      [POINTS_URL]: new DOMException("slow", "TimeoutError"),
      [OPEN_METEO_URL]: openMeteo(),
    });

    await expect(capture(http)).resolves.toMatchObject({
      source: "open-meteo",
    });
    expect(lineFor("nws")).toEqual({
      level: "info",
      ctx: { source: "nws", error_type: "Timeout" },
    });
  });

  it("is unavailable when neither source has a reading", async () => {
    const http = fakeHttp({
      [POINTS_URL]: reply(404, {}),
      [OPEN_METEO_URL]: reply(400, {
        error: true,
        reason: "start_date is out of allowed range",
      }),
    });

    await expect(capture(http)).resolves.toEqual({ status: "unavailable" });
    expect(logWarn).toHaveBeenCalledWith("api.backblast.weather_unavailable", {
      reason: "no_source_had_a_reading",
    });
  });

  it("is unavailable when Open-Meteo has no temperature", async () => {
    const http = fakeHttp({
      [POINTS_URL]: reply(404, {}),
      [OPEN_METEO_URL]: openMeteo(["2026-12-02T10:00"], {
        temperature_2m: [null],
      }),
    });

    await expect(capture(http)).resolves.toEqual({ status: "unavailable" });
  });

  it.each([
    ["nws_down", new TypeError("fetch failed"), reply(404, {})],
    ["open_meteo_down", reply(404, {}), new TypeError("fetch failed")],
    ["open_meteo_5xx", reply(404, {}), reply(500, {})],
    ["open_meteo_rate_limited", reply(404, {}), reply(429, {})],
    ["open_meteo_unauthorized", reply(404, {}), reply(401, {})],
    ["open_meteo_forbidden", reply(404, {}), reply(403, {})],
  ])(
    "stores nothing when a source failed without answering (%s)",
    async (_, nws, openMeteoRoute) => {
      const http = fakeHttp({
        [POINTS_URL]: nws,
        [OPEN_METEO_URL]: openMeteoRoute,
      });

      await expect(capture(http)).resolves.toBeNull();
      expect(logWarn).not.toHaveBeenCalledWith(
        "api.backblast.weather_unavailable",
        expect.anything(),
      );
    },
  );

  it("makes no request for a workout days away", async () => {
    const http = fakeHttp({});

    await expect(
      capture(http, { now: new Date("2026-11-30T12:00:00Z") }),
    ).resolves.toBeNull();
    expect(http.calls).toEqual([]);
  });

  it("measures the start against the current time when none is given", async () => {
    const http = fakeHttp({});

    await expect(
      capture(http, { now: undefined, startDate: "2999-01-01" }),
    ).resolves.toBeNull();
    expect(http.calls).toEqual([]);
  });

  it.each(["5:30", "53", "175", "2400", "0560", "", "0", "05300"])(
    "stores nothing and makes no request for the invalid start time %j",
    async (startTime) => {
      const http = fakeHttp({});

      await expect(capture(http, { startTime })).resolves.toBeNull();
      expect(http.calls).toEqual([]);
      expect(logWarn).toHaveBeenCalledWith("api.backblast.weather_skipped", {
        reason: "invalid_start_time",
      });
    },
  );

  it("stores nothing and makes no request for an invalid start date", async () => {
    const http = fakeHttp({});

    await expect(
      capture(http, { startDate: "2026-02-30" }),
    ).resolves.toBeNull();
    expect(http.calls).toEqual([]);
  });

  it("counts a body that fails mid-read as an outage, logged without the error", async () => {
    const http = fakeHttp({
      [POINTS_URL]: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("read timed out"));
            },
          }),
        ),
      [OPEN_METEO_URL]: reply(404, {}),
    });

    await expect(capture(http)).resolves.toBeNull();
    expect(lineFor("nws")).toEqual({
      level: "info",
      ctx: { source: "nws", error_type: "ConnectionError" },
    });
  });

  it("logs the network error's cause code when a source can't be reached", async () => {
    const http = fakeHttp({
      [POINTS_URL]: Object.assign(new TypeError("fetch failed"), {
        cause: { code: "ENOTFOUND" },
      }),
      [OPEN_METEO_URL]: reply(404, {}),
    });

    await expect(capture(http)).resolves.toBeNull();
    expect(lineFor("nws")).toEqual({
      level: "info",
      ctx: {
        source: "nws",
        error_type: "ConnectionError",
        cause_code: "ENOTFOUND",
      },
    });
  });

  it("never rejects on an unexpected response shape and logs the error", async () => {
    const http = fakeHttp({
      [POINTS_URL]: points(),
      [STATIONS_URL]: reply(200, ["not", "an", "object"]),
      [OPEN_METEO_URL]: reply(200, {
        utc_offset_seconds: 0,
        hourly: ["garbage"],
      }),
    });

    await expect(capture(http)).resolves.toBeNull();
    const lines = failureLines();
    expect(lines.map((line) => [line.ctx.source, line.level])).toEqual([
      ["nws", "warn"],
      ["open-meteo", "warn"],
    ]);
    for (const line of lines) {
      expect(line.ctx.error_type).toBe("UnexpectedResponse");
      expect(line.ctx.err).toBeInstanceOf(Error);
    }
  });

  it("treats a body that isn't JSON as an unexpected response", async () => {
    const http = fakeHttp({
      [POINTS_URL]: () => new Response("<html>", { status: 200 }),
      [OPEN_METEO_URL]: openMeteo(),
    });

    await expect(capture(http)).resolves.toMatchObject({
      source: "open-meteo",
    });
    expect(lineFor("nws")).toMatchObject({
      level: "warn",
      ctx: { error_type: "UnexpectedResponse" },
    });
  });

  it("retries an Open-Meteo rejection that is not about the date", async () => {
    const reason =
      "Cannot initialize WeatherVariable from invalid String value apparent_temperature";
    const http = fakeHttp({
      [POINTS_URL]: reply(404, {}),
      [OPEN_METEO_URL]: reply(400, { error: true, reason }),
    });

    await expect(capture(http)).resolves.toBeNull();
    expect(lineFor("open-meteo")).toEqual({
      level: "warn",
      ctx: {
        source: "open-meteo",
        error_type: "HTTPError",
        status: 400,
        reason: `Open-Meteo rejected the request: ${reason}`,
      },
    });
  });

  it("logs a lasting rejection as a warning with its status", async () => {
    const http = fakeHttp({
      [POINTS_URL]: reply(403, {}),
      [OPEN_METEO_URL]: reply(429, {}),
    });

    await expect(capture(http)).resolves.toBeNull();
    expect(
      failureLines().map(({ level, ctx }) => [ctx.source, level, ctx.status]),
    ).toEqual([
      ["nws", "warn", 403],
      ["open-meteo", "warn", 429],
    ]);
  });

  it("keeps a server error and a timeout at info", async () => {
    const http = fakeHttp({
      [POINTS_URL]: reply(503, {}),
      [OPEN_METEO_URL]: new DOMException("slow", "TimeoutError"),
    });

    await expect(capture(http)).resolves.toBeNull();
    expect(failureLines().map(({ level, ctx }) => [ctx.source, level])).toEqual(
      [
        ["nws", "info"],
        ["open-meteo", "info"],
      ],
    );
  });

  it("adds the caller's ids to every log line", async () => {
    const http = fakeHttp({
      [POINTS_URL]: reply(404, {}),
      [OPEN_METEO_URL]: reply(500, {}),
    });

    await capture(http, {
      logContext: { event_instance_id: 42, location_id: 7 },
    });

    const lines = failureLines();
    expect(lines).toHaveLength(2);
    for (const { ctx } of lines) {
      expect(ctx).toMatchObject({ event_instance_id: 42, location_id: 7 });
    }
  });
});

describe("captureWeather time budget", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-02T12:00:00Z") });
  });

  it("stops a slow NWS early enough for Open-Meteo to answer", async () => {
    const slow = (answer: Answer) => () => after(2900, answer);
    const http = fakeHttp({
      [POINTS_URL]: slow(points()),
      [STATIONS_URL]: slow(stations()),
      [OBSERVATIONS_URL]: slow(observations()),
      [OPEN_METEO_URL]: openMeteo(),
    });
    const started = Date.now();

    const result = capture(http);
    await vi.advanceTimersByTimeAsync(8000);

    await expect(result).resolves.toMatchObject({ source: "open-meteo" });
    // Points answers at 2.9 s; the stations request is cut at NWS's 5 s budget.
    expect(http.urls()).toEqual([POINTS_URL, STATIONS_URL, OPEN_METEO_URL]);
    expect(http.calls.at(-1)?.at).toBe(started + 5000);
    expect(lineFor("nws")).toEqual({
      level: "info",
      ctx: { source: "nws", error_type: "BudgetSpent" },
    });
  });

  it("aborts a body that never arrives and still asks Open-Meteo", async () => {
    const http = fakeHttp({
      [POINTS_URL]: () => new Response(new ReadableStream()),
      [OPEN_METEO_URL]: openMeteo(),
    });
    const started = Date.now();

    const result = capture(http);
    await vi.advanceTimersByTimeAsync(8000);

    await expect(result).resolves.toMatchObject({ source: "open-meteo" });
    expect(http.calls[0]?.signal?.aborted).toBe(true);
    expect(http.calls.at(-1)?.at).toBe(started + 3000);
    expect(lineFor("nws")).toEqual({
      level: "info",
      ctx: { source: "nws", error_type: "Timeout" },
    });
  });

  it("never reads the body of a reply that arrives after its request timed out", async () => {
    const late = new Response(JSON.stringify({ properties: {} }));
    const text = vi.spyOn(late, "text");
    const cancel = vi.spyOn(late.body!, "cancel");
    const http = fakeHttp({
      // Ignores the abort signal and answers after the 3 s request timeout.
      [POINTS_URL]: () =>
        new Promise<Response>((resolve) =>
          setTimeout(() => resolve(late), 4000),
        ),
      [OPEN_METEO_URL]: openMeteo(),
    });

    const result = capture(http);
    await vi.advanceTimersByTimeAsync(8000);

    await expect(result).resolves.toMatchObject({ source: "open-meteo" });
    expect(text).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("returns null by the total budget when both sources hang", async () => {
    const http = fakeHttp({
      [POINTS_URL]: () => after(2900, points()),
      // Neither respects the abort signal, so only the lookup's own race ends them.
      [STATIONS_URL]: () => never(),
      [OPEN_METEO_URL]: () => never(),
    });
    let settledAt: number | undefined;
    const started = Date.now();

    const result = capture(http).then((record) => {
      settledAt = Date.now();
      return record;
    });
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(result).resolves.toBeNull();
    expect(settledAt).toBe(started + 8000);
    expect(http.urls()).toEqual([POINTS_URL, STATIONS_URL, OPEN_METEO_URL]);
    expect(http.calls.every((call) => call.signal?.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
