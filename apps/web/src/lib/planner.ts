import type { PlannerKind, PlannerPriority, PlannerStatus } from "../types.js";

/**
 * Planner words (epic #210, design "Data model"). The API sends codes; the
 * page shows these labels. They mirror the code lists in packages/db/src/planner.ts,
 * in the same order, which the web app cannot import.
 */

export const PLANNER_KIND_LABEL: Record<PlannerKind, string> = { idea: "Idea", bug: "Bug", query: "Query" };

export const PLANNER_PRIORITY_LABEL: Record<PlannerPriority, string> = { urgent: "Urgent", high: "High", medium: "Medium", low: "Low" };

/** Lifecycle order: the status filter lists them this way. */
export const PLANNER_STATUSES: ReadonlyArray<{ code: PlannerStatus; label: string }> = [
  { code: "new", label: "New" },
  { code: "shaping", label: "Shaping" },
  { code: "in_progress", label: "In progress" },
  { code: "needs_confirmation", label: "Needs confirmation" },
  { code: "closed", label: "Closed" },
];

export function plannerStatusLabel(code: string): string {
  return PLANNER_STATUSES.find((s) => s.code === code)?.label ?? code;
}

/** The list's status filter: open (everything but Closed, the default), one status, or all (design D4). */
export type PlannerStatusFilter = "open" | "all" | PlannerStatus;

export function parseStatusFilter(v: string | null): PlannerStatusFilter {
  if (v === "all" || PLANNER_STATUSES.some((s) => s.code === v)) return v as PlannerStatusFilter;
  return "open";
}

export type PlannerSort = "priority" | "status" | "reported";

export const PLANNER_SORTS: Array<{ id: PlannerSort; label: string }> = [
  { id: "priority", label: "Priority" },
  { id: "status", label: "Status" },
  { id: "reported", label: "Reported date" },
];

export function parseSort(v: string | null): PlannerSort {
  return PLANNER_SORTS.some((s) => s.id === v) ? (v as PlannerSort) : "priority";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * `2026-11-16` → `16 Nov 2026`. Read as a calendar date, never through `Date`,
 * so a reader west of UTC does not see the day before.
 */
export function formatReportedOn(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  if (!m || !month) return isoDate;
  return `${Number(m[3])} ${month} ${m[1]}`;
}
