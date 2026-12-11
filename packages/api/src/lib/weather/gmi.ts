/**
 * The Gloom Misery Index: how far below freezing a workout felt, plus the
 * number of PAX who showed up anyway. The Slack bot shows the same number in
 * the backblast text with its own copy of this formula, so the two must agree.
 */

const FREEZING_F = 32;

/** Rounds .5 up, as the displayed whole degrees do. */
export const roundHalfUp = (value: number): number => Math.floor(value + 0.5);

/**
 * The captured reading's feels-like temperature, or its air temperature when
 * the source reported none. Null for anything but a captured reading.
 */
export function feelsLikeF(weather: unknown): number | null {
  if (typeof weather !== "object" || weather === null) return null;
  const record = weather as Record<string, unknown>;
  if (record.status !== "captured") return null;
  const value = record.feels_like_f ?? record.temperature_f;
  return typeof value === "number" ? value : null;
}

/**
 * Whole degrees °F below freezing plus the PAX count; null at or above
 * freezing. Pass the feels-like temperature: the index measures how cold it
 * felt.
 */
export function gloomMiseryIndex(
  temperatureF: number | null,
  paxCount: number,
): number | null {
  if (temperatureF == null) return null;
  const degreesBelow = FREEZING_F - roundHalfUp(temperatureF);
  return degreesBelow > 0 ? degreesBelow + paxCount : null;
}
