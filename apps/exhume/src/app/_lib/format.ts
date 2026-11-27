// Display text shared by the screens and the routes. Pure: no I/O, no React.

const MB = 1024 * 1024;

/** A file size precise enough to tell it apart from `limit` (so "10.000001 MB" is never shown as the limit itself). */
export function sizeText(bytes: number, limit?: number): string {
  if (bytes < MB) return `${Math.max(0.1, Math.round(bytes / 102.4) / 10)} KB`;
  for (const places of [1, 2, 3, 4, 5, 6]) {
    const shown = (bytes / MB).toFixed(places);
    if (limit === undefined || shown !== (limit / MB).toFixed(places)) return `${Number(shown)} MB`;
  }
  return `${bytes.toLocaleString("en-GB")} bytes`;
}

/** Why a file is refused for size, in the words the Upload screen and the upload route both use. */
export const tooLargeText = (name: string, bytes: number, limit: number) => `${name} is ${sizeText(bytes, limit)}, over the limit of ${sizeText(limit)}.`;

/** "1 day", "3 days". */
export const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** A comparison flag's detail in plain words: "expires today" rather than "valid for 0 more day(s)". */
export function flagText(kind: string, detail: string): string {
  if (kind === "expiring") {
    const left = /valid for (\d+) more day/.exec(detail);
    if (left) return Number(left[1]) === 0 ? "expires today" : `valid for ${Number(left[1])} more ${Number(left[1]) === 1 ? "day" : "days"}`;
  }
  if (kind === "expired") {
    const ago = /expired (\d+) day/.exec(detail);
    if (ago) return Number(ago[1]) === 0 ? "expired today" : `expired ${days(Number(ago[1]))} ago`;
  }
  return detail.replace(/(\d+) (\w+)\(s\)/g, (_, n: string, word: string) => `${n} ${word}${Number(n) === 1 ? "" : "s"}`);
}

/** A comparison's status for a list or heading. */
export const STATUS_TEXT: Record<string, string> = { running: "running", ready: "ready", needs_review: "needs review", failed: "failed" };
export const statusText = (s: string) => STATUS_TEXT[s] ?? s.replace(/_/g, " ");

/** The message inside an error a route returned: a string, or an object with a message (a task's `{ class, message }`). */
export function errorText(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") return (error as { message: string }).message;
  return fallback;
}
