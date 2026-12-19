/**
 * Formats an ISO date string for table display, or "" when absent — the
 * shared pattern behind the admin tables' date columns.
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
