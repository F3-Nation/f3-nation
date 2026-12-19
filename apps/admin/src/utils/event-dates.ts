/**
 * Formats a stored date for display on the viewer's calendar, or "" when
 * absent. A bare YYYY-MM-DD is read as a local date, so it never shows a
 * day early in time zones behind UTC.
 */
export function formatDateOrEmpty(date: string | null | undefined): string {
  if (!date) return "";
  const [year, month, day] = date.split("-").map(Number);
  return year && month && day
    ? new Date(year, month - 1, day).toLocaleDateString()
    : new Date(date).toLocaleDateString();
}

/** Today's date on the viewer's own calendar, as YYYY-MM-DD. */
export function todayLocalIsoDate(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
