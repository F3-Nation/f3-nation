/**
 * The Gloom Misery Index: how far below freezing the air was at a workout, plus
 * the number of PAX who showed up anyway. F3 defines it on the actual
 * temperature, so wind chill and heat index never count. The Slack bot shows the
 * same number in the backblast text with its own copy of this formula, so the
 * two must agree.
 */

const FREEZING_F = 32;

/** Rounds .5 up, as the displayed whole degrees do. */
export const roundHalfUp = (value: number): number => Math.floor(value + 0.5);

/**
 * The captured reading's air temperature. Null for anything but a captured
 * reading.
 */
export function airTemperatureF(weather: unknown): number | null {
  if (typeof weather !== "object" || weather === null) return null;
  const record = weather as Record<string, unknown>;
  if (record.status !== "captured") return null;
  const value = record.temperature_f;
  return typeof value === "number" ? value : null;
}

/**
 * Whole degrees °F below freezing plus the PAX count, so at exactly freezing it
 * is the PAX count alone; null above freezing. Pass the air temperature.
 */
export function gloomMiseryIndex(
  temperatureF: number | null,
  paxCount: number,
): number | null {
  if (temperatureF == null) return null;
  const degreesBelow = FREEZING_F - roundHalfUp(temperatureF);
  return degreesBelow >= 0 ? degreesBelow + paxCount : null;
}
