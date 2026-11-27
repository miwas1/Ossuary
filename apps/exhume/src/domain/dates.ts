// Dates as printed in quotes to ISO dates, and whole-day differences. Pure: no I/O.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const valid = (y: number, m: number, d: number): string | null => {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};
const PATTERNS: readonly [RegExp, (m: RegExpExecArray) => string | null][] = [
  [/(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g, (m) => valid(Number(m[1]), Number(m[2]), Number(m[3]))],
  [/(?<!\d)(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?!\d)/g, (m) => valid(Number(m[3]), Number(m[2]), Number(m[1]))],
  [/(?<!\d)(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})(?!\d)/g, (m) => monthDate(m[2]!, m[1]!, m[3]!)],
  [/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?!\d)/g, (m) => monthDate(m[1]!, m[2]!, m[3]!)],
];
function monthDate(month: string, day: string, year: string): string | null {
  const mi = MONTHS.indexOf(month.slice(0, 3).toLowerCase());
  return mi >= 0 ? valid(Number(year), mi + 1, Number(day)) : null;
}
/** "2026-12-15", "15/12/2026", "15-12-2026", "15 Dec 2026", "December 15, 2026" to an ISO date, or null. Day first for numeric dates. */
export function parseDate(text: string): string | null {
  const s = text.trim();
  for (const [re, read] of PATTERNS) {
    const m = new RegExp(re.source).exec(s);
    if (m) return read(m);
  }
  return null;
}
/** Every date printed in `text`, as ISO dates, so a cited date is compared whole (day, month and year), never by its first number. */
export function datesIn(text: string): string[] {
  const out = new Set<string>();
  for (const [re, read] of PATTERNS) for (const m of text.matchAll(re)) {
    const d = read(m as RegExpExecArray);
    if (d) out.add(d);
  }
  return [...out];
}
/** Whole days from `from` to `to` (both ISO dates); negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
