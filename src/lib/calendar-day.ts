// Older forms stored browser-local midnight. Workspace dates use UTC midnight as a date-only value.
export function calendarDay(date: Date | null, timeZone: string | Intl.DateTimeFormat) {
  if (!date) return null;
  const iso = date.toISOString();
  if (iso.endsWith("T00:00:00.000Z")) return iso.slice(0, 10);
  const formatter = typeof timeZone === "string" ? new Intl.DateTimeFormat("sv-SE", { timeZone }) : timeZone;
  return formatter.format(date);
}
