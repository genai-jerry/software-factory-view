/**
 * Time waiting on a Planner row (epic #279, Task 1; design D1–D3).
 *
 * A New item shows how long it has waited since its Reported date: a band
 * (7–29 days, 30–89 days, 90 days and over) and words ("2 weeks waiting",
 * "3 months waiting"). The wait is worked out in the browser, in the viewer's
 * own time zone (D1), and "today" is an argument so the grid, the phone rows,
 * the side panel and the tests all agree on it (D2). A Reported date after
 * today counts as 0 days, and a date that cannot be read shows no wait (D3).
 */
import type { PlannerItem } from "../types.js";
import { isCalendarDate } from "./planner-filters.js";

export type WaitBand = 1 | 2 | 3;
export interface TimeWaiting {
  days: number;
  band: WaitBand;
  text: string;
}

const DAY_MS = 86_400_000;

/** The viewer's date today as YYYY-MM-DD, read from the local clock (D1). */
export function localToday(now: Date = new Date()): string {
  const y = String(now.getFullYear()).padStart(4, "0");
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Whole calendar days from `from` to `to`, both YYYY-MM-DD. Both sides go
 * through `Date.UTC`, so a summer-time change never makes a day 23 or 25
 * hours long. Null when either date is not a real calendar date.
 */
function daysBetween(from: string, to: string): number | null {
  if (!isCalendarDate(from) || !isCalendarDate(to)) return null;
  const utc = (v: string): number => {
    const [y, m, d] = v.split("-").map(Number) as [number, number, number];
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((utc(to) - utc(from)) / DAY_MS);
}

function bandFor(days: number): WaitBand | null {
  if (days < 7) return null;
  if (days < 30) return 1;
  if (days < 90) return 2;
  return 3;
}

function wordsFor(days: number): string {
  const [n, unit] = days < 90 ? [Math.floor(days / 7), "week"] : [Math.floor(days / 30), "month"];
  return `${n} ${unit}${n === 1 ? "" : "s"} waiting`;
}

/** Null for any status other than "new", for under 7 days, or for an unreadable date (D3). */
export function timeWaiting(item: Pick<PlannerItem, "status" | "reportedOn">, today: string): TimeWaiting | null {
  if (item.status !== "new") return null;
  const raw = daysBetween(item.reportedOn, today);
  if (raw === null) return null;
  const days = Math.max(0, raw);
  const band = bandFor(days);
  if (band === null) return null;
  return { days, band, text: wordsFor(days) };
}

/** The three key labels, in band order. */
export const WAIT_BANDS: ReadonlyArray<{ band: WaitBand; label: string }> = [
  { band: 1, label: "1 to 4 weeks" },
  { band: 2, label: "1 to 3 months" },
  { band: 3, label: "Over 3 months" },
];
