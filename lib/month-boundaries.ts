/**
 * Returns YYYY-MM-DD boundaries for the current month in the given IANA
 * timezone (defaults to UTC when null/undefined). Using the user's timezone
 * prevents a UTC-5 user at 11pm May 31 from having "June" month boundaries
 * on their dashboard while their calendar still shows May.
 */
export function getMonthBoundaries(timezone?: string | null) {
  const tz = timezone ?? "UTC";
  const now = new Date();

  // en-CA locale formats as YYYY-MM — reliable, no regex games.
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
  });
  const [year, month] = fmt.format(now).split("-").map(Number) as [number, number];

  const monthStart = `${year}-${String(month).padStart(2, "0")}-01`;
  // month is 1-indexed here; new Date(year, month, 0) resolves to the last
  // day of month `month` because JS months are 0-indexed (month=5 → June day 0 = May 31).
  const lastDay = new Date(year, month, 0).getDate();
  const monthEnd = `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  const monthLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    month: "long",
    year: "numeric",
  }).format(now);

  return { monthStart, monthEnd, monthLabel };
}
