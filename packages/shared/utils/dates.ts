/**
 * Date helpers for API date strings. The API uses two formats:
 *   • "YYYY-MM-DD" for transaction/posting dates (timezone-less)
 *   • ISO timestamps for createdAt/updatedAt
 * Plain date strings are parsed as LOCAL dates (never `new Date("YYYY-MM-DD")`,
 * which parses as UTC midnight and shifts a day in western timezones).
 */

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parse "YYYY-MM-DD" as a local date; ISO timestamps via Date. */
export function parseApiDate(value: string): Date {
  const m = DATE_ONLY.exec(value);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(value);
}

export type DateStyle = "short" | "medium" | "long";

/** "2026-06-09" → "Jun 9" (short) / "Jun 9, 2026" (medium) / "June 9, 2026" (long). */
export function formatDate(value: string | Date, style: DateStyle = "medium"): string {
  const date = typeof value === "string" ? parseApiDate(value) : value;
  if (Number.isNaN(date.getTime())) return "";
  const opts: Intl.DateTimeFormatOptions =
    style === "short"  ? { month: "short", day: "numeric" } :
    style === "medium" ? { month: "short", day: "numeric", year: "numeric" } :
                         { month: "long", day: "numeric", year: "numeric" };
  return new Intl.DateTimeFormat("en-US", opts).format(date);
}

/** "2026-06" → "June 2026". */
export function monthLabel(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return month;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, 1);
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(date);
}

/** Current month as the API's "YYYY-MM" key (device-local). */
export function currentMonthKey(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** 1 → "1st", 2 → "2nd", 11 → "11th", 21 → "21st", 23 → "23rd". */
export function ordinal(day: number): string {
  // 11/12/13 take "th" despite ending in 1/2/3.
  if (day % 100 >= 11 && day % 100 <= 13) return `${day}th`;
  if (day % 10 === 1) return `${day}st`;
  if (day % 10 === 2) return `${day}nd`;
  if (day % 10 === 3) return `${day}rd`;
  return `${day}th`;
}

export interface DateGroup<T> {
  /** "YYYY-MM-DD" key the items share. */
  date:  string;
  items: T[];
}

/**
 * Group a date-descending list (e.g. transactions) into per-day sections
 * for a SectionList/FlashList. Preserves input order; groups appear in
 * first-seen order.
 */
export function groupByDate<T>(items: readonly T[], getDate: (item: T) => string): DateGroup<T>[] {
  const groups: DateGroup<T>[] = [];
  const index = new Map<string, DateGroup<T>>();
  for (const item of items) {
    const date = getDate(item);
    let group = index.get(date);
    if (!group) {
      group = { date, items: [] };
      index.set(date, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}
