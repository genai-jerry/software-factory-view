import type { PlannerKind, PlannerPriority, PlannerStatus } from "../types.js";
import { PLANNER_KINDS, PLANNER_PRIORITIES, PLANNER_STATUSES } from "./planner.js";

/**
 * The Planner's page address (epic #252, Task 5; design D8): the project, the area tab,
 * the page, each header filter and the search term. Lists repeat their key
 * (`status=new&status=closed`), so a reporter name with a comma stays whole.
 * A shared address opens the same view; the list route scopes the rows to
 * the receiver's own organisations, so the address carries no organisation.
 *
 * Reading drops what the list route would refuse (an unknown status, a date
 * that is not a calendar date), so a hand-edited address still loads.
 * Writing any filter drops `page`, so every filter change returns the grid
 * to page 1.
 */
export interface PlannerFilters {
  /** A project id, NO_PROJECT, or null for every project the person sees. */
  project: string | null;
  /** null = All (no `area`); "" = No area. */
  area: string | null;
  /** 1-based. */
  page: number;
  status: PlannerStatus[];
  kind: PlannerKind[];
  priority: PlannerPriority[];
  by: string[];
  /** `YYYY-MM-DD`, or "" for none. */
  from: string;
  to: string;
  q: string;
}

/** The `project` value for items in no project (admins only). */
export const NO_PROJECT = "none";

/** The filter fields a header controls; `project`, `area` and `page` are not header filters. */
export type HeaderFilterKey = "status" | "kind" | "priority" | "by" | "reported";

export const EMPTY_FILTERS: PlannerFilters = { project: null, area: null, page: 1, status: [], kind: [], priority: [], by: [], from: "", to: "", q: "" };

const STATUS_CODES = new Set<string>(PLANNER_STATUSES.map((s) => s.code));
const KIND_CODES = new Set<string>(PLANNER_KINDS.map((k) => k.code));
const PRIORITY_CODES = new Set<string>(PLANNER_PRIORITIES.map((p) => p.code));

/** The list route refuses longer names and terms (design "API contract"). */
const MAX_TEXT = 200;

/** A real calendar date in `YYYY-MM-DD`, read without `Date`'s time zone. */
export function isCalendarDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const days = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]!;
  return d <= days;
}

function uniq<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

function pickCodes<T extends string>(params: URLSearchParams, key: string, codes: Set<string>): T[] {
  return uniq(params.getAll(key).filter((v) => codes.has(v))) as T[];
}

export function readFilters(params: URLSearchParams): PlannerFilters {
  const page = params.get("page");
  const area = params.get("area");
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const q = (params.get("q") ?? "").trim();
  const project = params.get("project");
  return {
    project: project !== null && /^[\w-]{1,64}$/.test(project) ? project : null,
    area: area !== null && area.length <= MAX_TEXT ? area : null,
    page: page !== null && /^\d+$/.test(page) && Number(page) >= 1 ? Number(page) : 1,
    status: pickCodes<PlannerStatus>(params, "status", STATUS_CODES),
    kind: pickCodes<PlannerKind>(params, "kind", KIND_CODES),
    priority: pickCodes<PlannerPriority>(params, "priority", PRIORITY_CODES),
    by: uniq(params.getAll("by").filter((v) => v !== "" && v.length <= MAX_TEXT)),
    from: isCalendarDate(from) ? from : "",
    to: isCalendarDate(to) ? to : "",
    q: q.length <= MAX_TEXT ? q : "",
  };
}

/**
 * The page address for `filters`, in a fixed order: project, area, the header
 * filters, the term, then the page (left out on page 1).
 */
export function writeFilters(filters: PlannerFilters): URLSearchParams {
  const out = new URLSearchParams();
  if (filters.project !== null) out.set("project", filters.project);
  if (filters.area !== null) out.set("area", filters.area);
  for (const v of filters.status) out.append("status", v);
  for (const v of filters.kind) out.append("kind", v);
  for (const v of filters.priority) out.append("priority", v);
  for (const v of filters.by) out.append("by", v);
  if (filters.from) out.set("from", filters.from);
  if (filters.to) out.set("to", filters.to);
  if (filters.q.trim()) out.set("q", filters.q.trim());
  if (filters.page > 1) out.set("page", String(filters.page));
  return out;
}

/**
 * The filters after one change to a filter, the term or the tab: the page
 * goes back to 1 (design D8, spec "Filters reset the page").
 */
export function withFilter(filters: PlannerFilters, change: Partial<Omit<PlannerFilters, "page">>): PlannerFilters {
  return { ...filters, ...change, page: 1 };
}

/** The list request for the address's filters: exactly what the address holds, page first. */
export function plannerListPath(filters: PlannerFilters): string {
  const q = new URLSearchParams({ page: String(filters.page) });
  for (const [k, v] of writeFilters({ ...filters, page: 1 })) q.append(k, v);
  return `/api/planner?${q.toString()}`;
}

/** Whether a header's filter is on. */
export function isFiltering(filters: PlannerFilters, key: HeaderFilterKey): boolean {
  if (key === "reported") return filters.from !== "" || filters.to !== "";
  return filters[key].length > 0;
}

/** Whether any header filter or the term is on (the tab and the page are not filters). */
export function anyFilter(filters: PlannerFilters): boolean {
  return (["status", "kind", "priority", "by", "reported"] as const).some((k) => isFiltering(filters, k)) || filters.q !== "";
}

/** The change that clears one header's filter. */
export function clearHeader(key: HeaderFilterKey): Partial<PlannerFilters> {
  return key === "reported" ? { from: "", to: "" } : { [key]: [] };
}
