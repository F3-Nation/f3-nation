/**
 * Parses a `timestamp(..., { mode: "string" })` column holding UTC. The
 * database driver returns "YYYY-MM-DD HH:MM:SS[.mmm]" with no offset, which
 * `new Date()` reads as the host's local time. ISO strings pass through.
 */
export function parseUtcTimestamp(value: string): Date {
  return new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
}
