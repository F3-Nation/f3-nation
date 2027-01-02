/**
 * Weather at a workout, looked up once per event when its reading is captured.
 *
 * Looks up the conditions at the event's location and start time from the
 * National Weather Service, falling back to Open-Meteo outside NWS coverage or
 * when NWS has no usable observation. Lookups are best effort: a source failure
 * leaves the weather unset so a later capture tries again, while a confirmed lack
 * of readings is stored as unavailable. Neither is an error to the caller.
 *
 * The record's keys are snake_case because it is stored as JSON in
 * `event_instances.meta.weather`, which the Slack app and analytics read too.
 */
import { ORPCError } from "@orpc/server";

import { logError, logInfo, logWarn } from "../../logger";
import { roundHalfUp } from "./gmi";

const NWS_BASE_URL = "https://api.weather.gov";
const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";
const REQUEST_HEADERS = {
  // NWS asks every client to identify itself in the User-Agent.
  "User-Agent": "F3NationAPI/1.0 (https://github.com/F3-Nation/f3-nation)",
  Accept: "application/geo+json, application/json",
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const REQUEST_TIMEOUT_MS = 3000;
// The longest a capture waits for weather, however a weather service misbehaves.
// At this budget the lookup is aborted, so no request starts and no response is
// read further after it. NWS stops one request timeout early, so the Open-Meteo
// fallback gets its turn unless a stalled NWS read uses up that time.
const TOTAL_BUDGET_MS = 8000;
const NWS_BUDGET_MS = TOTAL_BUDGET_MS - REQUEST_TIMEOUT_MS;
// The furthest ahead of UTC any time zone runs, so a local start more than this
// far past the current UTC time cannot have begun anywhere.
const MAX_UTC_OFFSET_MS = 14 * HOUR_MS;
// Open-Meteo hours are requested this far either side of the start.
const OPEN_METEO_MARGIN_MS = 2 * HOUR_MS;
// An NWS observation further than this from the start time doesn't describe the workout.
const OBSERVATION_WINDOW_MS = 90 * MINUTE_MS;

export type WeatherRecord =
  | ({
      status: "captured";
      source: "nws" | "open-meteo";
      observed_at: string;
      temperature_f: number;
      feels_like_f?: number;
    } & Record<string, unknown>)
  | { status: "unavailable" };

type CapturedRecord = Extract<WeatherRecord, { status: "captured" }>;
type LogContext = Record<string, number | string>;
type FetchImpl = typeof fetch;

// WMO weather interpretation codes, as returned by Open-Meteo.
const WMO_DESCRIPTIONS: Record<number, string> = {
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
};

// The lookup's control flow uses these errors, and `captureWeather` catches
// every one of them. They are BAD_GATEWAY ORPCErrors because each describes a
// weather service's answer (or lack of one); `data.kind` says which:
// - `unavailable`: a source answered and has no usable reading.
// - `request`: a source failed without answering: a timeout, a lost
//   connection or an HTTP error status.
// - `unexpected`: a source answered with something other than its documented
//   shape.
interface WeatherErrorData {
  kind: "unavailable" | "request" | "unexpected";
  errorType: string;
  status?: number;
  // Node's fetch rejects with "fetch failed" and keeps the reason (ENOTFOUND,
  // ECONNREFUSED, a TLS error) in its cause's code.
  causeCode?: string;
}

const weatherError = (message: string, data: WeatherErrorData) =>
  new ORPCError("BAD_GATEWAY", { message, data });
const unavailable = (reason: string) =>
  weatherError(reason, {
    kind: "unavailable",
    errorType: "WeatherUnavailable",
  });
const requestFailed = (
  errorType: string,
  message: string,
  status?: number,
  causeCode?: string,
) => weatherError(message, { kind: "request", errorType, status, causeCode });
const unexpected = (message: string) =>
  weatherError(message, {
    kind: "unexpected",
    errorType: "UnexpectedResponse",
  });

const weatherErrorData = (error: unknown): WeatherErrorData | null =>
  error instanceof ORPCError && error.code === "BAD_GATEWAY"
    ? ((error.data as WeatherErrorData | undefined) ?? null)
    : null;

/**
 * `value` rounded to `digits` decimals the way Python's `round` does it: the
 * nearest decimal to the exact binary value, with exact ties going to the even
 * digit. Readings the Slack app stored before the API captured them were
 * rounded this way, so old and new readings agree.
 */
function roundDecimal(value: number, digits: number): number {
  // An exact tie is value = odd / 2^(digits + 1); scaling by a power of two is exact.
  const doubled = value * 2 ** (digits + 1);
  if (Number.isInteger(doubled) && Math.abs(doubled % 2) === 1) {
    const scaled = value * 10 ** digits;
    const lower = Math.floor(scaled);
    return (lower % 2 === 0 ? lower : lower + 1) / 10 ** digits;
  }
  // toFixed rounds the exact binary value, so only exact ties (handled above) differ.
  return Number(value.toFixed(digits));
}

const round = (value: number | null, digits: number) =>
  value === null ? undefined : roundDecimal(value, digits);
const whole = (value: number | null) =>
  value === null ? undefined : roundHalfUp(value);

/** A UTC instant as `YYYY-MM-DDTHH:MM:SSZ`, dropping fractions of a second. */
function isoZ(instantMs: number): string {
  return `${new Date(instantMs).toISOString().slice(0, 19)}Z`;
}

/** The calendar date of a wall-clock time held as if it were UTC. */
function dateOf(wallClockMs: number): string {
  return new Date(wallClockMs).toISOString().slice(0, 10);
}

/**
 * The event's local date and `HHMM` start as a wall-clock time held in UTC
 * fields, or null when either is invalid. The time accepts one-digit hours
 * ("530" is 05:30, "130" is 01:30), so a stored start time without zero-padding still parses.
 */
function parseLocalStart(startDate: string, startTime: string): number | null {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDate);
  const time = /^(2[0-3]|[01]\d|\d)([0-5]\d)$/.exec(startTime);
  if (!date || !time) return null;
  const [year, month, day] = [
    Number(date[1]),
    Number(date[2]),
    Number(date[3]),
  ];
  const wallClockMs = Date.UTC(
    year,
    month - 1,
    day,
    Number(time[1]),
    Number(time[2]),
  );
  // Rejects dates that roll over, such as 2026-02-30.
  return dateOf(wallClockMs) === startDate ? wallClockMs : null;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function isTimeZone(name: unknown): name is string {
  if (typeof name !== "string" || name === "") return false;
  try {
    zoneFormatter(name);
    return true;
  } catch {
    return false;
  }
}

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** How far `timeZone`'s wall clock runs ahead of UTC at an instant. */
function zoneOffsetMs(timeZone: string, instantMs: number): number {
  const parts = zoneFormatter(timeZone).formatToParts(new Date(instantMs));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  const wallClockMs = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
  return wallClockMs - (instantMs - (((instantMs % 1000) + 1000) % 1000));
}

/**
 * The UTC instant of a wall-clock time in `timeZone`. A time that occurs twice
 * (clocks going back) or not at all (clocks going forward) is read with the
 * zone's standard offset, the smaller of the two.
 */
function localize(wallClockMs: number, timeZone: string): number {
  const nearby = [
    ...new Set(
      [-DAY_MS, 0, DAY_MS].map((shift) =>
        zoneOffsetMs(timeZone, wallClockMs + shift),
      ),
    ),
  ];
  const consistent = nearby.filter(
    (offset) => zoneOffsetMs(timeZone, wallClockMs - offset) === offset,
  );
  const offset = Math.min(...(consistent.length ? consistent : nearby));
  return wallClockMs - offset;
}

/** A response read in full before its time ran out. */
interface Reply {
  status: number;
  body: string;
}

function parseJson(reply: Reply): unknown {
  try {
    return JSON.parse(reply.body) as unknown;
  } catch {
    throw unexpected("the weather source's reply is not JSON");
  }
}

function raiseForStatus(reply: Reply): void {
  if (reply.status >= 400) {
    throw requestFailed(
      "HTTPError",
      `weather source answered ${reply.status}`,
      reply.status,
    );
  }
}

function asObject(value: unknown, what: string): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw unexpected(`${what} is not an object`);
}

/** A list the source may leave out or set to null, which reads as empty. */
function optionalList(value: unknown, what: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value;
  throw unexpected(`${what} is not a list`);
}

function optionalNumber(value: unknown, what: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw unexpected(`${what} is not a number`);
}

const ignore = () => undefined;

/** Settles with `work`, or rejects once `signal` aborts, whichever comes first. */
function untilAborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  // A rejection after the abort has nothing left to report.
  work.catch(ignore);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  });
}

const isAborted = (signal: AbortSignal) => signal.aborted;

/** Requests limited by a deadline shared across one source's lookup. */
class Budget {
  private readonly deadlineMs: number;

  constructor(
    budgetMs: number,
    private readonly lookupSignal: AbortSignal,
    private readonly fetchImpl: FetchImpl,
  ) {
    this.deadlineMs = Date.now() + budgetMs;
  }

  async get(url: string, params?: Record<string, string>): Promise<Reply> {
    const remainingMs = this.deadlineMs - Date.now();
    if (remainingMs <= 0 || this.lookupSignal.aborted) {
      throw requestFailed("BudgetSpent", "the weather lookup ran out of time");
    }
    const limitMs = Math.min(REQUEST_TIMEOUT_MS, remainingMs);
    const timer = new AbortController();
    const handle = setTimeout(() => timer.abort(), limitMs);
    // The signal covers reading the body too, so a reply that trickles in can't outlast it.
    const signal = AbortSignal.any([this.lookupSignal, timer.signal]);
    const target = params ? `${url}?${new URLSearchParams(params)}` : url;
    try {
      return await untilAborted(
        signal,
        (async () => {
          const response = await this.fetchImpl(target, {
            headers: REQUEST_HEADERS,
            signal,
          });
          // A reply that arrives after the abort is dropped unread; its body
          // is cancelled without waiting, so the caller isn't held up.
          if (signal.aborted) {
            response.body?.cancel().catch(ignore);
            throw signal.reason as Error;
          }
          return { status: response.status, body: await response.text() };
        })(),
      );
    } catch (error) {
      // Read through a call: the aborted flag has changed since the check above.
      if (
        isAborted(this.lookupSignal) ||
        (timer.signal.aborted && limitMs < REQUEST_TIMEOUT_MS)
      ) {
        throw requestFailed(
          "BudgetSpent",
          "the weather lookup ran out of time",
        );
      }
      if (
        timer.signal.aborted ||
        (error instanceof Error && error.name === "TimeoutError")
      ) {
        throw requestFailed("Timeout", "the weather source timed out");
      }
      const causeCode = (error as { cause?: { code?: unknown } } | null)?.cause
        ?.code;
      throw requestFailed(
        "ConnectionError",
        error instanceof Error ? error.message : String(error),
        undefined,
        typeof causeCode === "string" ? causeCode : undefined,
      );
    } finally {
      clearTimeout(handle);
    }
  }
}

type NwsConversion = (value: number) => number;
const NWS_CONVERSIONS: Record<string, NwsConversion> = {
  degC: (v) => (v * 9) / 5 + 32,
  degF: (v) => v,
  mm: (v) => v / 25.4,
  m: (v) => v / 0.0254,
  "km_h-1": (v) => v / 1.609344,
  "m_s-1": (v) => v * 2.236936,
  percent: (v) => v,
};

/** An NWS quantity converted to US units, or null when absent or the unit is unknown. */
function nwsQuantity(
  properties: Record<string, unknown>,
  name: string,
): number | null {
  const raw = properties[name];
  if (raw === undefined || raw === null) return null;
  const quantity = asObject(raw, `NWS ${name}`);
  const value = optionalNumber(quantity.value, `NWS ${name} value`);
  if (value === null) return null;
  const unitCode = quantity.unitCode ?? "";
  if (typeof unitCode !== "string") throw unexpected(`NWS ${name} unit`);
  const convert = NWS_CONVERSIONS[unitCode.replace(/^wmoUnit:/, "")];
  return convert ? convert(value) : null;
}

/** An NWS timestamp as a UTC instant; it must name its offset. */
function nwsInstant(value: unknown): number {
  const instantMs =
    typeof value === "string" && /(Z|[+-]\d{2}:?\d{2})$/.test(value)
      ? Date.parse(value)
      : NaN;
  if (Number.isNaN(instantMs)) throw unexpected("unexpected NWS timestamp");
  return instantMs;
}

/** Drops keys whose value is missing, so the stored record only holds what the source gave. */
function withoutEmpty(record: Record<string, unknown>): CapturedRecord {
  return Object.fromEntries(
    Object.entries(record).filter(
      ([, value]) => value !== undefined && value !== null,
    ),
  ) as CapturedRecord;
}

async function fromNws(
  budget: Budget,
  latitude: number,
  longitude: number,
  wallClockMs: number,
  nowMs: number,
): Promise<CapturedRecord | null> {
  const points = await budget.get(
    `${NWS_BASE_URL}/points/${latitude.toFixed(4)},${longitude.toFixed(4)}`,
  );
  if (points.status === 404) throw unavailable("outside NWS coverage");
  raiseForStatus(points);
  const point = asObject(
    asObject(parseJson(points), "NWS points reply").properties,
    "NWS point",
  );

  if (!isTimeZone(point.timeZone)) throw unexpected("unexpected NWS time zone");
  const startMs = localize(wallClockMs, point.timeZone);
  if (startMs > nowMs) return null;

  // The reply names the next URLs; only follow ones on the NWS host, so a
  // changed or spoofed reply can't point the lookup at another address.
  const stationsUrl = point.observationStations;
  if (
    typeof stationsUrl !== "string" ||
    !stationsUrl.startsWith(`${NWS_BASE_URL}/`)
  ) {
    throw unexpected("unexpected NWS stations URL");
  }
  const stations = await budget.get(stationsUrl);
  raiseForStatus(stations);
  const stationFeatures = optionalList(
    asObject(parseJson(stations), "NWS stations reply").features,
    "NWS stations",
  );
  const [firstStation] = stationFeatures;
  if (firstStation === undefined) throw unavailable("no NWS stations");
  const stationId = asObject(
    asObject(firstStation, "NWS station").properties,
    "NWS station properties",
  ).stationIdentifier;
  if (typeof stationId !== "string" || !/^[A-Za-z0-9]+$/.test(stationId)) {
    throw unexpected("unexpected NWS station id");
  }

  const observations = await budget.get(
    `${NWS_BASE_URL}/stations/${stationId}/observations`,
    {
      start: isoZ(startMs - OBSERVATION_WINDOW_MS),
      end: isoZ(startMs + OBSERVATION_WINDOW_MS),
    },
  );
  raiseForStatus(observations);
  let nearest:
    | {
        distanceMs: number;
        observedMs: number;
        properties: Record<string, unknown>;
      }
    | undefined;
  const features = optionalList(
    asObject(parseJson(observations), "NWS observations reply").features,
    "NWS observations",
  );
  for (const feature of features) {
    const properties = asObject(
      asObject(feature, "NWS observation").properties,
      "NWS observation properties",
    );
    const observedMs = nwsInstant(properties.timestamp);
    const distanceMs = Math.abs(observedMs - startMs);
    if (
      distanceMs <= OBSERVATION_WINDOW_MS &&
      nwsQuantity(properties, "temperature") !== null &&
      // Strictly nearer, so the first of equally near observations wins.
      (nearest === undefined || distanceMs < nearest.distanceMs)
    ) {
      nearest = { distanceMs, observedMs, properties };
    }
  }
  if (nearest === undefined) {
    throw unavailable("no NWS observation near the start time");
  }
  const { observedMs, properties } = nearest;
  const temperature = nwsQuantity(properties, "temperature");
  const windChill = nwsQuantity(properties, "windChill");
  const heatIndex = nwsQuantity(properties, "heatIndex");
  // NWS reports wind chill or heat index only when it differs from the air temperature.
  const feelsLike = windChill ?? heatIndex ?? temperature;
  const description = properties.textDescription;

  return withoutEmpty({
    status: "captured",
    source: "nws",
    station_id: stationId,
    observed_at: isoZ(observedMs),
    temperature_f: round(temperature, 1),
    description:
      typeof description === "string" && description !== ""
        ? description
        : undefined,
    precipitation_last_hour_in: round(
      nwsQuantity(properties, "precipitationLastHour"),
      2,
    ),
    relative_humidity_pct: whole(nwsQuantity(properties, "relativeHumidity")),
    wind_speed_mph: whole(nwsQuantity(properties, "windSpeed")),
    wind_chill_f: round(windChill, 1),
    heat_index_f: round(heatIndex, 1),
    feels_like_f: round(feelsLike, 1),
  });
}

/**
 * The UTC instant of the workout's start at the Open-Meteo location.
 *
 * `utc_offset_seconds` is the offset when the request is made, which is wrong
 * for a workout on the other side of a daylight-saving change, so it is only a
 * fallback for a zone name this runtime doesn't know.
 */
function openMeteoStart(
  wallClockMs: number,
  payload: Record<string, unknown>,
): number {
  if (isTimeZone(payload.timezone)) {
    return localize(wallClockMs, payload.timezone);
  }
  const offsetSeconds = optionalNumber(
    payload.utc_offset_seconds,
    "Open-Meteo utc_offset_seconds",
  );
  if (offsetSeconds === null) throw unexpected("no Open-Meteo time zone");
  return wallClockMs - Math.floor(offsetSeconds / 60) * MINUTE_MS;
}

/** Open-Meteo's explanation of a rejected request, or "" when the body has none. */
function openMeteoReason(reply: Reply): string {
  let payload: unknown;
  try {
    payload = parseJson(reply);
  } catch {
    return "";
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return "";
  }
  const reason = (payload as Record<string, unknown>).reason;
  if (reason === undefined) return "";
  return (typeof reason === "string" ? reason : JSON.stringify(reason)).slice(
    0,
    200,
  );
}

async function fromOpenMeteo(
  budget: Budget,
  latitude: number,
  longitude: number,
  wallClockMs: number,
  nowMs: number,
): Promise<CapturedRecord | null> {
  const response = await budget.get(OPEN_METEO_URL, {
    latitude: String(latitude),
    longitude: String(longitude),
    hourly:
      "temperature_2m,precipitation,weather_code,relative_humidity_2m,wind_speed_10m,apparent_temperature",
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    precipitation_unit: "inch",
    timezone: "auto",
    // Hours as UTC instants: local labels use one offset for the whole
    // response, which is an hour off across a daylight-saving change.
    timeformat: "unixtime",
    // Wide enough to hold the nearest hour on either side of midnight.
    start_date: dateOf(wallClockMs - OPEN_METEO_MARGIN_MS),
    end_date: dateOf(wallClockMs + OPEN_METEO_MARGIN_MS),
  });
  // Open-Meteo answers a date outside its range with 400 and a reason naming
  // the date parameter. Any other rejection (a parameter it stopped accepting,
  // a rate limit, an outage) says nothing about the reading, so it is retried.
  if (response.status === 400) {
    const reason = openMeteoReason(response);
    if (reason.includes("start_date") || reason.includes("end_date")) {
      throw unavailable(`Open-Meteo has no readings for the date: ${reason}`);
    }
    throw requestFailed(
      "HTTPError",
      `Open-Meteo rejected the request: ${reason}`,
      400,
    );
  }
  raiseForStatus(response);
  const payload = asObject(parseJson(response), "Open-Meteo reply");
  const startMs = openMeteoStart(wallClockMs, payload);
  if (startMs > nowMs) return null;

  const hourly = asObject(payload.hourly, "Open-Meteo hourly");
  if (!Array.isArray(hourly.time)) throw unexpected("no Open-Meteo hour list");
  const hours = hourly.time.map((hour) => {
    if (typeof hour !== "number" || !Number.isFinite(hour)) {
      throw unexpected("Open-Meteo hour is not a number");
    }
    return hour * 1000;
  });
  if (hours.length === 0) throw unavailable("no Open-Meteo hours");
  // Strictly nearer, so a :30 start reads the hour before.
  let index = 0;
  hours.forEach((hourMs, i) => {
    if (Math.abs(hourMs - startMs) < Math.abs((hours[index] ?? 0) - startMs)) {
      index = i;
    }
  });

  const value = (name: string) =>
    optionalNumber(
      optionalList(hourly[name], `Open-Meteo ${name}`)[index],
      `Open-Meteo ${name}`,
    );

  const temperature = value("temperature_2m");
  if (temperature === null) throw unavailable("no Open-Meteo temperature");
  const code = value("weather_code");
  return withoutEmpty({
    status: "captured",
    source: "open-meteo",
    observed_at: isoZ(hours[index] ?? 0),
    temperature_f: round(temperature, 1),
    description: code === null ? undefined : WMO_DESCRIPTIONS[Math.trunc(code)],
    precipitation_last_hour_in: round(value("precipitation"), 2),
    relative_humidity_pct: whole(value("relative_humidity_2m")),
    wind_speed_mph: whole(value("wind_speed_10m")),
    feels_like_f: round(value("apparent_temperature"), 1),
  });
}

/** Tries each source in turn. Never rejects. */
async function trySources(
  lookupSignal: AbortSignal,
  fetchImpl: FetchImpl,
  latitude: number,
  longitude: number,
  wallClockMs: number,
  nowMs: number,
  context: LogContext,
): Promise<WeatherRecord | null> {
  const sources = [
    {
      source: "nws",
      lookup: fromNws,
      budget: new Budget(NWS_BUDGET_MS, lookupSignal, fetchImpl),
    },
    {
      source: "open-meteo",
      lookup: fromOpenMeteo,
      budget: new Budget(TOTAL_BUDGET_MS, lookupSignal, fetchImpl),
    },
  ] as const;
  let answeredWithoutReading = true;
  for (const { source, lookup, budget } of sources) {
    try {
      return await lookup(budget, latitude, longitude, wallClockMs, nowMs);
    } catch (error) {
      const data = weatherErrorData(error);
      if (data?.kind === "unavailable") {
        logInfo("api.backblast.weather_source_failed", {
          ...context,
          source,
          reason: (error as Error).message,
        });
      } else if (data?.kind === "request") {
        answeredWithoutReading = false;
        const { status, causeCode } = data;
        const ctx = {
          ...context,
          source,
          error_type: data.errorType,
          ...(causeCode !== undefined ? { cause_code: causeCode } : {}),
          ...(status !== undefined ? { status } : {}),
          ...(status === 400 ? { reason: (error as Error).message } : {}),
        };
        // A 4xx (a blocked User-Agent, a rate limit) can last, so it is logged
        // where it will be noticed; timeouts and 5xx are passing outages.
        if (status !== undefined && status >= 400 && status < 500) {
          logWarn("api.backblast.weather_source_failed", ctx);
        } else {
          logInfo("api.backblast.weather_source_failed", ctx);
        }
      } else if (data) {
        // A malformed or changed response from an outside service must never
        // fail the capture. It is logged with the error because it points at an API
        // change rather than a passing outage.
        answeredWithoutReading = false;
        logWarn("api.backblast.weather_source_failed", {
          ...context,
          source,
          error_type: data.errorType,
          err: error,
        });
      } else {
        // Anything else is a bug in this module: reported as an error so it
        // is noticed, while the capture goes on without this source.
        answeredWithoutReading = false;
        logError(
          "api.backblast.weather_source_failed",
          {
            ...context,
            source,
            error_type: error instanceof Error ? error.name : typeof error,
          },
          error,
        );
      }
    }
  }

  if (!answeredWithoutReading) return null;
  logWarn("api.backblast.weather_unavailable", {
    ...context,
    reason: "no_source_had_a_reading",
  });
  return { status: "unavailable" };
}

/**
 * The weather record to store in the event's `meta.weather`, or null to store
 * nothing.
 *
 * `startDate` is the event's local `YYYY-MM-DD` and `startTime` its local
 * `HHMM`. Resolves to a `status: "captured"` record from NWS or Open-Meteo, or
 * `{ status: "unavailable" }` when both sources answered without a reading.
 * Resolves to null, so a later capture tries again, when the workout hasn't
 * started, the start isn't a valid date and `HHMM`, or a source failed without
 * answering (timeout, HTTP error, an unexpected response). Never rejects.
 * `logContext` (ids, never PII) is added to every log line, so a lookup can be
 * traced to its event.
 */
export async function captureWeather(input: {
  latitude: number;
  longitude: number;
  startDate: string;
  startTime: string;
  now?: Date;
  logContext?: LogContext;
  fetchImpl?: FetchImpl;
}): Promise<WeatherRecord | null> {
  const context = { ...input.logContext };
  try {
    const nowMs = (input.now ?? new Date()).getTime();
    const wallClockMs = parseLocalStart(input.startDate, input.startTime);
    if (wallClockMs === null) {
      logWarn("api.backblast.weather_skipped", {
        ...context,
        reason: "invalid_start_time",
      });
      return null;
    }
    if (wallClockMs - MAX_UTC_OFFSET_MS > nowMs) return null;

    const controller = new AbortController();
    let handle: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"deadline">((resolve) => {
      handle = setTimeout(() => {
        controller.abort();
        resolve("deadline");
      }, TOTAL_BUDGET_MS);
    });
    try {
      const outcome = await Promise.race([
        trySources(
          controller.signal,
          input.fetchImpl ?? fetch,
          input.latitude,
          input.longitude,
          wallClockMs,
          nowMs,
          context,
        ),
        deadline,
      ]);
      if (outcome !== "deadline") return outcome;
      logInfo("api.backblast.weather_source_failed", {
        ...context,
        source: "all",
        error_type: "DeadlinePassed",
      });
      return null;
    } finally {
      clearTimeout(handle);
    }
  } catch (error) {
    // Only a bug in this module gets here; report it rather than fail the capture.
    logError(
      "api.backblast.weather_source_failed",
      {
        ...context,
        source: "all",
        error_type: error instanceof Error ? error.name : typeof error,
      },
      error,
    );
    return null;
  }
}
