import type { PlannerItem, PlannerKind, PlannerListPage, PlannerPriority, PlannerProject, PlannerRow, PlannerStatus } from "../types.js";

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

/**
 * An item's status in words. An item whose conversation is an investigation
 * reads "Investigating" where a shaped one reads "Shaping"; both are the one
 * stored status `shaping`.
 */
export function itemStatusLabel(item: Pick<PlannerItem, "status" | "conversation">): string {
  return item.status === "shaping" && item.conversation?.kind === "investigate" ? "Investigating" : plannerStatusLabel(item.status);
}

/**
 * The dot a status shows in the Planner grid (epic #279, design Task 3, D7).
 * Shaping and Investigating share one tone: they are the one stored status.
 */
export type StatusTone = "new" | "shaping" | "progress" | "confirm" | "closed";

const STATUS_TONE: Record<PlannerStatus, StatusTone> = {
  new: "new",
  shaping: "shaping",
  in_progress: "progress",
  needs_confirmation: "confirm",
  closed: "closed",
};

export function statusTone(status: PlannerStatus): StatusTone {
  return STATUS_TONE[status];
}

/** The status picker's choices for one item, worded the same way. */
export function itemStatuses(item: Pick<PlannerItem, "conversation">): Array<{ code: PlannerStatus; label: string }> {
  return PLANNER_STATUSES.map((s) => ({ code: s.code, label: itemStatusLabel({ ...item, status: s.code }) }));
}

/** The page of a conversation started from an item. */
export function conversationPath(c: { id: string; kind: "shape" | "investigate" }): string {
  return `/${c.kind === "investigate" ? "investigate" : "shape"}/${c.id}`;
}

/** One area tab over the grid (epic #252, design D2): All, an area by name, or No area. */
export interface PlannerTab {
  /** Stable id for the tab control. */
  id: string;
  label: string;
  /** The `area` the address and the list request carry; null = All (no area parameter). */
  area: string | null;
  count: number;
}

/**
 * The area tabs for the list's `areas` (design "Task 4"): All first, only when
 * there is more than one tab, then each area as the API orders them (by name,
 * "No area" last). Each count is the API's; All's is their sum (design D3).
 */
export function plannerTabs(areas: PlannerListPage["areas"]): PlannerTab[] {
  const tabs: PlannerTab[] = areas.map((a) => ({
    id: a.area === "" ? "none" : `area:${a.area}`,
    label: a.area === "" ? "No area" : a.area,
    area: a.area,
    count: a.count,
  }));
  if (tabs.length <= 1) return tabs;
  return [{ id: "all", label: "All", area: null, count: tabs.reduce((n, t) => n + t.count, 0) }, ...tabs];
}

/**
 * The tab the address chooses. No `area` opens the first tab: All, or the one
 * area when there is only one (the two list the same items, design D2). An
 * area the organisation does not use chooses no tab.
 */
export function selectedTab(tabs: PlannerTab[], area: string | null): PlannerTab | undefined {
  if (area === null) return tabs[0];
  return tabs.find((t) => t.area === area);
}

/**
 * What a row's Comments cell shows (design D6, D7): the newest comment, a
 * person's with its date first and an imported line alone (its text already
 * starts with the sheet's date), and how many more there are. Null when the
 * item has no comment; status lines never count.
 */
export function commentCellText(row: Pick<PlannerRow, "latestComment" | "commentLines">): { text: string; more: number } | null {
  const c = row.latestComment;
  if (!c) return null;
  const text = c.authorKind === "import" ? c.body : `${formatReportedOn(c.createdAt.slice(0, 10))} — ${c.body}`;
  return { text: text.replace(/\s+/g, " ").trim(), more: Math.max(0, row.commentLines - 1) };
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

/** Kinds and priorities in the order the add and edit forms offer them. */
export const PLANNER_KINDS: ReadonlyArray<{ code: PlannerKind; label: string }> = (["idea", "bug", "query"] as const).map((code) => ({
  code,
  label: PLANNER_KIND_LABEL[code],
}));

export const PLANNER_PRIORITIES: ReadonlyArray<{ code: PlannerPriority; label: string }> = (["urgent", "high", "medium", "low"] as const).map(
  (code) => ({ code, label: PLANNER_PRIORITY_LABEL[code] }),
);

/**
 * Who may add, edit, comment and change status (design D3): members, admins
 * and owners. Viewers read. The server checks the same rule; this only decides
 * which controls the page draws. Delete is `isOrgAdminRole` (lib/labels.ts).
 */
export function canWritePlanner(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "member";
}

/** The message the add and edit forms show for an empty title, before calling the API. */
export const TITLE_REQUIRED_MESSAGE = "The title is required.";

/** Shown when an item has no project picked, before calling the API. */
export const PROJECT_REQUIRED_MESSAGE = "Pick at least one project.";

/** The project a new item goes to without asking: the one being viewed, or the only one there is. */
export function entryProject(projects: PlannerProject[], viewing: string | null): string | null {
  const viewed = projects.find((p) => p.id === viewing);
  return (viewed ?? (projects.length === 1 ? projects[0] : undefined))?.id ?? null;
}
